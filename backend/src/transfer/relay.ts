import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream';
import type { Request, Response } from 'express';
import { nanoid } from 'nanoid';
import { config } from '../config.ts';
import { logger } from '../logger.ts';
import type { FileInfo } from '../protocol.ts';
import { contentDispositionAttachment, safeContentType } from '../utils/filename.ts';
import { usableBytes } from './disk-space.ts';
import { ByteCoverage, requestedRange } from './http-range.ts';
import type { ByteRange } from './http-range.ts';
import type { ByteStore } from './stores/byte-store.ts';
import { DiskStore } from './stores/disk-store.ts';
import { MemoryStore } from './stores/memory-store.ts';

const PROGRESS_INTERVAL_MS = 150;
/** Files in the uploads folder belong to this app only if they carry this prefix. */
const STORED_FILE_PREFIX = 'javin-';

export type RelayMode = 'disk' | 'memory';

type UploadOutcome = 'done' | 'interrupted' | 'too-large' | 'store-failed' | 'replaced';

interface RelayEvents {
  /** The sender may start: always at once on disk, when the receivers are connected in memory. */
  ready: [];
  /** Bytes have arrived, or have been sent to this receiver. */
  progress: [receiver?: string];
  uploaded: [];
  /** A receiver has the whole file. */
  delivered: [receiver: string];
  /** A receiver lost its connection and cannot continue. Only in memory mode. */
  lost: [receiver: string];
  /** The upload cannot be completed. */
  failed: [reason: string];
  /** Uploaded, but nobody has fetched the rest for the length of the resume window. */
  expired: [];
}

interface Receiver {
  sent: ByteCoverage;
  downloads: Set<Response>;
  /** Has been told to download. Receivers get a few files at a time. */
  asked: boolean;
  /** Has asked for the file at least once. */
  connected: boolean;
  done: boolean;
}

export interface UploadStatus {
  /** Where the sender has to continue. */
  bytesReceived: number;
  complete: boolean;
}

/**
 * Passes one file from the sender to its receivers, who get it while it is still being uploaded.
 * The upload can break off and continue from the last byte the server has; receivers just wait.
 *
 * On disk, each receiver downloads at its own speed and can resume. In memory, for files that do
 * not fit on the disk, everyone moves at the speed of the slowest and receivers cannot resume.
 */
export class FileRelay extends EventEmitter<RelayEvents> {
  readonly file: FileInfo;
  readonly mode: RelayMode;
  uploaded = false;
  readonly #path: string;
  readonly #store: ByteStore;
  readonly #receivers = new Map<string, Receiver>();
  #upload: { stop(): Promise<void> } | null = null;
  #ready = false;
  #connectTimer: NodeJS.Timeout | null = null;
  #expiryTimer: NodeJS.Timeout | null = null;
  #disposed = false;

  constructor(file: FileInfo, mode: RelayMode, receivers: Iterable<string>) {
    super();
    this.file = file;
    this.mode = mode;
    this.#path = path.join(config.uploadsDir, STORED_FILE_PREFIX + nanoid());
    this.#store =
      mode === 'disk'
        ? new DiskStore(this.#path)
        : new MemoryStore({
            bufferBytes: config.transfer.memoryBufferBytes,
            stallMs: config.transfer.idleTimeoutMs,
          });
    for (const id of receivers) this.addReceiver(id);
  }

  /** Call once after the listeners have been attached. */
  start(): void {
    this.#armExpiry();
    if (this.mode === 'disk') this.#setReady();
    else {
      this.#connectTimer = setTimeout(() => this.#dropUnconnected(), config.transfer.connectMs);
    }
  }

  get bytesReceived(): number {
    return this.#store.received;
  }

  /** Disk space this upload will still need. */
  get reservedBytes(): number {
    return this.mode === 'disk' && !this.uploaded ? this.file.size - this.bytesReceived : 0;
  }

  /** Waiting for the sender, who may have missed the request. */
  get needsUpload(): boolean {
    return this.#ready && !this.uploaded && !this.#upload;
  }

  bytesSentTo(receiver: string): number {
    return this.#receivers.get(receiver)?.sent.bytes ?? 0;
  }

  /** What a receiver still has to do for this file, or null when that is nothing. */
  stateOf(id: string): 'queued' | 'asked' | 'connected' | null {
    const receiver = this.#receivers.get(id);
    if (!receiver || receiver.done) return null;
    if (receiver.connected) return 'connected';
    return receiver.asked ? 'asked' : 'queued';
  }

  markAsked(id: string): void {
    const receiver = this.#receivers.get(id);
    if (receiver) receiver.asked = true;
    this.#armExpiry();
  }

  /** Nobody is waiting for bytes of this file any more. */
  get delivered(): boolean {
    return [...this.#receivers.values()].every((r) => r.done);
  }

  addReceiver(id: string): void {
    if (this.#receivers.has(id)) return;
    this.#receivers.set(id, {
      sent: new ByteCoverage(),
      downloads: new Set(),
      asked: false,
      connected: false,
      done: false,
    });
  }

  removeReceiver(id: string): void {
    const receiver = this.#receivers.get(id);
    if (!receiver) return;
    this.#receivers.delete(id);
    for (const res of receiver.downloads) res.destroy();
    if (this.mode === 'memory') this.#checkConnected();
  }

  #setReady(): void {
    if (this.#ready || this.#disposed) return;
    this.#ready = true;
    if (this.#connectTimer) clearTimeout(this.#connectTimer);
    this.emit('ready');
  }

  // --- Memory mode: the upload starts when the receivers are connected ------------------------

  #checkConnected(): void {
    const waiting = [...this.#receivers.values()].filter((r) => !r.done);
    if (waiting.length > 0 && waiting.every((r) => r.connected)) this.#setReady();
  }

  #dropUnconnected(): void {
    for (const [id, receiver] of [...this.#receivers]) {
      if (receiver.connected || this.#disposed) continue;
      this.#receivers.delete(id);
      this.emit('lost', id);
    }
    if (!this.#disposed) this.#checkConnected();
  }

  // --- Upload ---------------------------------------------------------------------------------

  get uploadStatus(): UploadStatus {
    return { bytesReceived: this.bytesReceived, complete: this.uploaded };
  }

  /** The request body is the file, from the offset in X-Upload-Offset to its end. */
  async handleUpload(req: Request, res: Response): Promise<void> {
    const offset = Number(req.get('x-upload-offset') || 0);
    const length = Number(req.get('content-length') ?? NaN);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length)) {
      return refuse(req, res, 400, 'Invalid upload.');
    }
    // A sender that lost its connection comes back before the server notices the old one is dead.
    await this.#upload?.stop();
    if (this.#disposed) return refuse(req, res, 410, 'This transfer has ended.');

    if (this.uploaded && offset === this.bytesReceived) {
      return refuse(req, res, 200, null, this.uploadStatus);
    }
    if (offset !== this.bytesReceived) {
      return refuse(req, res, 409, 'Wrong upload offset.', this.uploadStatus);
    }
    if (offset + length > this.file.size) {
      return refuse(req, res, 413, 'The file is larger than announced.');
    }
    if (this.mode === 'disk' && length > usableBytes()) {
      const reason = 'Not enough free disk space on the host computer.';
      this.#fail(reason);
      return refuse(req, res, 507, reason);
    }

    const received = await this.#receive(req);
    await this.#store.settled();
    if (received === 'replaced') return;
    const outcome = this.#store.error ? 'store-failed' : received;

    if (outcome === 'done') {
      if (this.bytesReceived === this.file.size) this.#completeUpload();
      else this.#armExpiry();
      res.json(this.uploadStatus);
    } else if (outcome === 'interrupted') {
      logger.info(`Upload ${this.file.id} interrupted at ${this.bytesReceived} bytes`);
      this.#armExpiry();
      res.destroy();
    } else if (outcome === 'too-large') {
      const reason = 'The file is larger than announced.';
      this.#fail(reason);
      refuse(req, res, 413, reason);
    } else if (this.#disposed) {
      refuse(req, res, 410, 'This transfer has ended.');
    } else {
      const { code, message } = this.#store.error as NodeJS.ErrnoException;
      logger.error(`Could not store ${this.file.id}:`, message);
      const full = code === 'ENOSPC';
      const reason = full
        ? 'The disk of the host computer is full.'
        : 'The host computer could not store the file.';
      this.#fail(reason);
      refuse(req, res, full ? 507 : 500, reason);
    }
  }

  /** Move the request body into the store until it ends, breaks off or is replaced. */
  #receive(req: Request): Promise<UploadOutcome> {
    const store = this.#store;
    this.#clearExpiry();

    return new Promise((resolve) => {
      const idle = setTimeout(() => finish('interrupted'), config.transfer.idleTimeoutMs);
      let lastReport = 0;
      const finish = (outcome: UploadOutcome) => {
        clearTimeout(idle);
        req.off('data', onData).off('end', onEnd).off('error', onClose).off('close', onClose);
        store.off('drain', onDrain).off('failed', onFailed);
        req.on('error', () => {});
        if (this.#upload === upload) this.#upload = null;
        if (outcome === 'interrupted' || outcome === 'replaced') req.destroy();
        else if (outcome !== 'done') req.pause();
        resolve(outcome);
      };

      const onData = (chunk: Buffer) => {
        if (store.received + chunk.length > this.file.size) return finish('too-large');
        idle.refresh();
        if (!store.write(chunk)) {
          // The sender waits for a receiver, so silence says nothing about its connection.
          req.pause();
          clearTimeout(idle);
        }
        const now = Date.now();
        if (now - lastReport < PROGRESS_INTERVAL_MS) return;
        lastReport = now;
        this.emit('progress');
      };
      const onDrain = () => {
        idle.refresh();
        req.resume();
      };
      const onEnd = () => finish('done');
      const onFailed = () => finish('store-failed');
      // `close` also fires after the whole body was read, while the last bytes are still queued.
      const onClose = () => {
        if (!req.complete) finish('interrupted');
      };

      const upload = {
        stop: async () => {
          finish('replaced');
          await store.settled();
        },
      };
      this.#upload = upload;

      req.on('end', onEnd).on('error', onClose).on('close', onClose);
      store.on('drain', onDrain).on('failed', onFailed);
      if (req.destroyed && !req.complete) return finish('interrupted');
      req.on('data', onData);
    });
  }

  #completeUpload(): void {
    this.#store.finish();
    this.uploaded = true;
    logger.info(`Upload ${this.file.id} complete: ${this.file.size} bytes`);
    this.#armExpiry();
    this.emit('uploaded');
  }

  // --- Download -------------------------------------------------------------------------------

  handleDownload(req: Request, res: Response, id: string): void {
    const receiver = this.#receivers.get(id);
    if (!receiver || !this.#store.canReadFrom(0)) {
      res.status(410).json({ error: 'This file is no longer available.' });
      return;
    }
    const range = this.#sendHeaders(req, res);
    if (!range) return;

    receiver.connected = true;
    receiver.downloads.add(res);
    this.#armExpiry();
    // A phone that left the Wi-Fi never closes its connection. Generous, because a browser may
    // also pause while it asks where to save.
    res.setTimeout(config.transfer.deadDownloadMs, () => res.destroy());
    this.#send(res, this.#store.createReader(range.start, range.end), range, id, (ok) => {
      receiver.downloads.delete(res);
      this.#armExpiry();
      if (this.#receivers.get(id) !== receiver || receiver.done) return;
      this.emit('progress', id);
      // Download managers fetch one file in several pieces, so look at all of them together.
      if (ok && receiver.sent.bytes >= this.file.size) {
        receiver.done = true;
        this.emit('delivered', id);
      } else if (!ok && this.mode === 'memory' && !this.#disposed) {
        this.#receivers.delete(id);
        this.emit('lost', id);
      }
    });
    if (this.mode === 'memory') this.#checkConnected();
  }

  /** Returns the bytes to send, or null when the request has been answered already. */
  #sendHeaders(req: Request, res: Response): ByteRange | null {
    const { id, name, size, type } = this.file;
    const etag = `"${id}"`;
    const range =
      this.mode === 'disk'
        ? requestedRange(req, size, etag)
        : { start: 0, end: size, partial: false };
    if (!range) {
      res.status(416).setHeader('Content-Range', `bytes */${size}`);
      res.end();
      return null;
    }

    res.status(range.partial ? 206 : 200);
    if (range.partial) {
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end - 1}/${size}`);
    }
    if (this.mode === 'disk') {
      // Lets the browser continue a download that broke off.
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('ETag', etag);
    }
    res.setHeader('Content-Length', range.end - range.start);
    res.setHeader('Content-Type', safeContentType(type));
    res.setHeader('Content-Disposition', contentDispositionAttachment(name));
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    if (req.method === 'HEAD') {
      res.end();
      return null;
    }
    return range;
  }

  #send(
    res: Response,
    reader: Readable,
    range: ByteRange,
    id: string,
    onEnd: (ok: boolean) => void,
  ): void {
    const { sent } = this.#receivers.get(id)!;
    let position = range.start;
    let lastReport = 0;
    // Send the headers now: the first bytes may only come once every receiver is connected.
    res.flushHeaders();

    pipeline(reader, res, (err) => {
      if (err) logger.info(`Download of ${this.file.id} stopped at ${position}: ${err.message}`);
      sent.add(range.start, position);
      onEnd(!err);
    });
    reader.on('data', (chunk: Buffer) => {
      position += chunk.length;
      const now = Date.now();
      if (now - lastReport < PROGRESS_INTERVAL_MS) return;
      lastReport = now;
      sent.add(range.start, position);
      this.emit('progress', id);
    });
  }

  // --- Lifetime -------------------------------------------------------------------------------

  #clearExpiry(): void {
    if (this.#expiryTimer) clearTimeout(this.#expiryTimer);
    this.#expiryTimer = null;
  }

  /** Give up on a file that nobody has touched for the length of the resume window. */
  #armExpiry(): void {
    this.#clearExpiry();
    const downloading = [...this.#receivers.values()].some((r) => r.downloads.size > 0);
    if (this.#disposed || this.#upload || (this.uploaded && downloading)) return;
    this.#expiryTimer = setTimeout(() => {
      const queued = [...this.#receivers.values()].some((r) => !r.asked);
      if (this.uploaded && queued) this.#armExpiry();
      else if (this.uploaded) this.emit('expired');
      else this.#fail('The sender did not come back in time.');
    }, config.transfer.resumeWindowMs);
    this.#expiryTimer.unref();
  }

  #fail(reason: string): void {
    if (this.#disposed) return;
    this.dispose(new Error(reason));
    this.emit('failed', reason);
  }

  /** Stop everything and delete what is stored. */
  dispose(reason?: Error): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#clearExpiry();
    if (this.#connectTimer) clearTimeout(this.#connectTimer);
    // Not the synchronous version: deleting a large file would hold up all other transfers.
    this.#store
      .destroy(reason)
      .then(async () => {
        if (this.mode === 'disk') await fs.promises.rm(this.#path, { force: true });
      })
      .catch((err) => logger.error(`Could not delete ${this.file.id}:`, err.message));
  }
}

/** Answer before the whole body has arrived. The route limits how long the rest is read. */
function refuse(
  req: Request,
  res: Response,
  status: number,
  error: string | null,
  details: object = {},
): void {
  if (res.headersSent || res.destroyed) return;
  req.resume();
  res.status(status).json({ ...details, ...(error && { error }) });
}

/** Files left behind by a server that was stopped mid-transfer. */
export function deleteLeftoverFiles(): void {
  for (const name of fs.readdirSync(config.uploadsDir)) {
    if (!name.startsWith(STORED_FILE_PREFIX)) continue;
    fs.rmSync(path.join(config.uploadsDir, name), { force: true });
    logger.info(`Deleted leftover transfer file ${name}`);
  }
}
