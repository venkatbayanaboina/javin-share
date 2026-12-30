import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { ByteStore, ByteStoreEvents } from './byte-store.ts';

const READ_BYTES = 1024 * 1024;
const WRITE_BATCH_BYTES = 4 * 1024 * 1024;
const WRITE_BATCH_BUFFERS = 512;
/** Over Wi-Fi, bytes trickle in. Writing them in groups takes a quarter less processor time. */
const WRITE_AT_LEAST_BYTES = 256 * 1024;
const WRITE_WITHIN_MS = 10;
/** Pause the sender above the first mark and continue below the second. */
const PAUSE_ABOVE_BYTES = 16 * 1024 * 1024;
const RESUME_BELOW_BYTES = 4 * 1024 * 1024;

/**
 * Appends to a file while receivers read it. A receiver that keeps up is served from the operating
 * system's cache; one that falls behind reads from disk and slows nobody else down.
 */
export class DiskStore extends EventEmitter<ByteStoreEvents> implements ByteStore {
  readonly path: string;
  error: Error | null = null;
  ended = false;
  /** Bytes written to the file, which is what readers may read. */
  size: number;
  #fd: number;
  #queue: Buffer[] = [];
  #queuedBytes = 0;
  #writing = false;
  #flushTimer: NodeJS.Timeout | null = null;
  #paused = false;
  #closed = false;
  #waiting: (() => void)[] = [];

  constructor(path: string, { append = false } = {}) {
    super();
    this.setMaxListeners(0);
    this.path = path;
    this.#fd = fs.openSync(path, append ? 'r+' : 'w');
    this.size = append ? fs.fstatSync(this.#fd).size : 0;
  }

  get received(): number {
    return this.size + this.#queuedBytes;
  }

  write(chunk: Buffer): boolean {
    if (this.error || this.ended) return true;
    this.#queue.push(chunk);
    this.#queuedBytes += chunk.length;
    this.#flushSoon();
    if (this.#queuedBytes > PAUSE_ABOVE_BYTES) this.#paused = true;
    return !this.#paused;
  }

  settled(): Promise<void> {
    if (this.error ? !this.#writing : this.#queuedBytes === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#waiting.push(resolve);
      this.#flush();
    });
  }

  finish(): void {
    if (this.ended || this.error) return;
    this.ended = true;
    this.#close();
    this.emit('end');
  }

  async destroy(reason = new Error('Transfer stopped')): Promise<void> {
    if (!this.error) {
      this.error = reason;
      this.#queue = [];
      this.#cancelFlushTimer();
      this.emit('failed', reason);
    }
    await this.settled();
    this.#close();
  }

  canReadFrom(): boolean {
    return !this.error;
  }

  createReader(start: number, end: number): Readable {
    return new DiskReader(this, start, end);
  }

  #close(): void {
    if (this.#closed) return;
    this.#closed = true;
    fs.closeSync(this.#fd);
  }

  #cancelFlushTimer(): void {
    if (this.#flushTimer) clearTimeout(this.#flushTimer);
    this.#flushTimer = null;
  }

  /** Write now if it is worth it or someone waits, otherwise after a moment. */
  #flushSoon(): void {
    if (this.#queuedBytes >= WRITE_AT_LEAST_BYTES || this.#waiting.length) this.#flush();
    else if (this.#queuedBytes > 0 && !this.#writing) {
      this.#flushTimer ??= setTimeout(() => this.#flush(), WRITE_WITHIN_MS);
    }
  }

  /** Write everything queued in as few calls as possible: chunks arrive in 16 KB pieces. */
  #flush(): void {
    this.#cancelFlushTimer();
    if (this.#writing || this.error || !this.#queue.length) return;
    this.#writing = true;

    let bytes = 0;
    let count = 0;
    while (
      count < this.#queue.length &&
      count < WRITE_BATCH_BUFFERS &&
      (count === 0 || bytes + this.#queue[count].length <= WRITE_BATCH_BYTES)
    ) {
      bytes += this.#queue[count++].length;
    }
    const batch = this.#queue.splice(0, count);

    fs.writev(this.#fd, batch, this.size, (err, written) => {
      this.#writing = false;
      if (this.error) return this.#release();
      if (err) {
        this.error = err;
        this.#queue = [];
        this.emit('failed', err);
        return this.#release();
      }

      this.size += written;
      this.#queuedBytes -= written;
      if (written < bytes) this.#queue.unshift(Buffer.concat(batch).subarray(written));
      this.emit('grow');

      if (this.#paused && this.#queuedBytes < RESUME_BELOW_BYTES) {
        this.#paused = false;
        this.emit('drain');
      }
      this.#flushSoon();
      if (this.#queuedBytes === 0) this.#release();
    });
  }

  #release(): void {
    for (const resolve of this.#waiting.splice(0)) resolve();
  }
}

class DiskReader extends Readable {
  #store: DiskStore;
  #fd: number | null = null;
  #position: number;
  #end: number;
  #waiting = false;
  #reading = false;
  #afterRead: (() => void) | null = null;

  constructor(store: DiskStore, start: number, end: number) {
    super({ highWaterMark: READ_BYTES });
    this.#store = store;
    this.#position = start;
    this.#end = end;
    store.on('grow', this.#wake).on('end', this.#wake).on('failed', this.#wake);
  }

  #wake = (): void => {
    if (!this.#waiting) return;
    this.#waiting = false;
    this._read();
  };

  override _construct(callback: (err?: Error | null) => void): void {
    fs.open(this.#store.path, 'r', (err, fd) => {
      if (!err) this.#fd = fd;
      callback(err);
    });
  }

  override _read(): void {
    if (this.#reading || this.destroyed) return;
    if (this.#store.error) return void this.destroy(this.#store.error);
    if (this.#position >= this.#end) return void this.push(null);

    const available = Math.min(this.#store.size, this.#end) - this.#position;
    if (available <= 0) {
      if (this.#store.ended) this.destroy(new Error('File is shorter than expected'));
      else this.#waiting = true;
      return;
    }

    this.#reading = true;
    const buffer = Buffer.allocUnsafeSlow(Math.min(available, READ_BYTES));
    fs.read(this.#fd!, buffer, 0, buffer.length, this.#position, (err, bytes) => {
      this.#reading = false;
      if (this.#afterRead) return this.#afterRead();
      if (err) return void this.destroy(err);
      if (bytes === 0) return void this.destroy(new Error('File was removed while reading'));
      this.#position += bytes;
      this.push(bytes === buffer.length ? buffer : buffer.subarray(0, bytes));
    });
  }

  override _destroy(err: Error | null, callback: (err?: Error | null) => void): void {
    this.#store.off('grow', this.#wake).off('end', this.#wake).off('failed', this.#wake);
    const close = () => {
      if (this.#fd === null) return callback(err);
      fs.close(this.#fd, (closeErr) => callback(err || closeErr));
    };
    // Closing during a read could hand the descriptor to another file.
    if (this.#reading) this.#afterRead = close;
    else close();
  }
}
