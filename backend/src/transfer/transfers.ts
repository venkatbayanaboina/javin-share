import { nanoid } from 'nanoid';
import { config } from '../config.ts';
import { logger } from '../logger.ts';
import type { Device, FileInfo, ServerEvents, Transfer, TransferFile } from '../protocol.ts';
import { sanitizeFilename } from '../utils/filename.ts';
import { isSafeId } from '../utils/ids.ts';
import { usableBytes } from './disk-space.ts';
import { FileRelay } from './relay.ts';
import type { RelayMode } from './relay.ts';

const MAX_FILES_PER_OFFER = 1000;
const MAX_OPEN_PER_SENDER = 5;
const MAX_FINISHED_KEPT = 50;
/** Small files are uploaded side by side, so that the pauses between them do not add up. */
const PARALLEL_FILES = 4;
const PARALLEL_BYTES = 32 * 1024 * 1024;
/** Browsers open at most six connections to one server, and the page needs some itself. */
const DOWNLOADS_PER_RECEIVER = 3;

type Emit = <E extends keyof ServerEvents>(
  deviceId: string,
  event: E,
  ...args: Parameters<ServerEvents[E]>
) => void;

interface Entry {
  transfer: Transfer;
  answerBy: number;
  answerTimer: NodeJS.Timeout | null;
  /** By file id. Only files that are on their way. */
  relays: Map<string, FileRelay>;
}

/** Another device may answer or fetch files. */
const isOpen = (t: Transfer) => t.status === 'offered' || t.status === 'sending';

function formatGb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

function parseFiles(value: unknown): FileInfo[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FILES_PER_OFFER) {
    return null;
  }
  const files: FileInfo[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    const { id, name, size, type } = (entry ?? {}) as Partial<FileInfo>;
    if (!isSafeId(id) || ids.has(id)) return null;
    if (typeof name !== 'string' || !Number.isSafeInteger(size) || size! < 0) return null;
    ids.add(id);
    files.push({
      id,
      name: sanitizeFilename(name),
      size: size!,
      type: typeof type === 'string' ? type.slice(0, 100) : undefined,
    });
  }
  return files;
}

/** Everything that is offered, sent and received in the session. */
export class Transfers {
  readonly #entries = new Map<string, Entry>();
  readonly #emit: Emit;

  constructor(emit: Emit) {
    this.#emit = emit;
  }

  /** What a device sees when it (re)joins. Newest first. */
  listFor(deviceId: string): Transfer[] {
    return [...this.#entries.values()]
      .filter((entry) => this.#involves(entry, deviceId))
      .map((entry) => this.#view(entry))
      .reverse();
  }

  /** Whether a device still has something to upload, and may come back to do so. */
  isSending(deviceId: string): boolean {
    return [...this.#entries.values()].some(
      ({ transfer }) => transfer.sender.id === deviceId && transfer.status === 'sending',
    );
  }

  // --- Offers ---------------------------------------------------------------------------------

  /** Returns the new transfer's id, or why it is not possible. */
  offer(sender: Device, receivers: Device[], input: unknown): { id: string } | { error: string } {
    const files = parseFiles(input);
    if (!files) {
      return { error: `Choose between 1 and ${MAX_FILES_PER_OFFER} files.` };
    }
    if (receivers.length === 0) return { error: 'No other device is connected.' };
    if (files.some((file) => this.#findFile(file.id))) return { error: 'Invalid files.' };
    const tooLarge = files.find((file) => file.size > config.maxUploadBytes);
    if (tooLarge) {
      return {
        error: `${tooLarge.name} is too large. The limit is ${formatGb(config.maxUploadBytes)}.`,
      };
    }
    const largest = files.reduce((max, file) => Math.max(max, file.size), 0);
    if (!this.#chooseMode(largest)) {
      return { error: `The host computer does not have ${formatGb(largest)} of free disk space.` };
    }
    const open = [...this.#entries.values()].filter(
      ({ transfer }) => transfer.sender.id === sender.id && isOpen(transfer),
    );
    if (open.length >= MAX_OPEN_PER_SENDER) {
      return { error: 'Wait until your other files have been sent.' };
    }

    const entry: Entry = {
      transfer: {
        id: nanoid(12),
        sender: { id: sender.id, name: sender.name, kind: sender.kind },
        receivers: receivers.map(({ id, name, kind }) => ({ id, name, kind, answer: 'pending' })),
        files: files.map((file) => ({ ...file, status: 'waiting', uploaded: 0, received: {} })),
        status: 'offered',
        createdAt: Date.now(),
      },
      answerBy: Date.now() + config.answerWindowMs,
      answerTimer: null,
      relays: new Map(),
    };
    entry.answerTimer = setTimeout(() => this.#begin(entry), config.answerWindowMs);
    this.#entries.set(entry.transfer.id, entry);
    this.#changed(entry);
    return { id: entry.transfer.id };
  }

  answer(deviceId: string, transferId: unknown, accept: boolean): void {
    const entry = this.#entries.get(transferId as string);
    const receiver = entry?.transfer.receivers.find((r) => r.id === deviceId);
    if (!entry || !isOpen(entry.transfer) || receiver?.answer !== 'pending') return;

    receiver.answer = accept ? 'accepted' : 'declined';
    if (entry.transfer.status === 'sending') {
      // Late, but files stay on the disk until everyone has answered.
      if (accept) {
        for (const relay of entry.relays.values()) {
          if (relay.mode === 'disk') relay.addReceiver(deviceId);
        }
        this.#requestDownloads(deviceId);
      }
      this.#changed(entry);
      this.#releaseDelivered(entry);
      return;
    }
    this.#changed(entry);
    if (!entry.transfer.receivers.some((r) => r.answer === 'pending')) this.#begin(entry);
  }

  /** The sender does not want to wait for the remaining answers. */
  startNow(deviceId: string, transferId: unknown): void {
    const entry = this.#entries.get(transferId as string);
    if (entry?.transfer.sender.id !== deviceId || entry.transfer.status !== 'offered') return;
    if (entry.transfer.receivers.some((r) => r.answer === 'accepted')) this.#begin(entry);
  }

  /** The sender stops the transfer, or a receiver leaves it. */
  cancel(deviceId: string, transferId: unknown): void {
    const entry = this.#entries.get(transferId as string);
    if (!entry) return;
    if (entry.transfer.sender.id === deviceId) {
      if (isOpen(entry.transfer)) this.#finish(entry, 'cancelled');
    } else {
      this.#dropReceiver(entry, deviceId);
    }
  }

  // --- Sending --------------------------------------------------------------------------------

  #begin(entry: Entry): void {
    const { transfer } = entry;
    if (transfer.status !== 'offered') return;
    if (entry.answerTimer) clearTimeout(entry.answerTimer);
    entry.answerTimer = null;
    if (!transfer.receivers.some((r) => r.answer === 'accepted')) {
      this.#finish(entry, 'declined');
      return;
    }
    transfer.status = 'sending';
    this.#changed(entry);
    this.#startFiles(entry);
  }

  /** Start as many files as may run side by side, or finish when all have been uploaded. */
  #startFiles(entry: Entry): void {
    const { transfer } = entry;
    while (transfer.status === 'sending') {
      const next = transfer.files.find((f) => f.status === 'waiting');
      const running = transfer.files.filter((f) => f.status === 'sending');
      if (!next) {
        if (running.length === 0) this.#finish(entry, 'done');
        return;
      }
      const bytes = running.reduce((sum, f) => sum + f.size, next.size);
      if (running.length > 0 && (running.length >= PARALLEL_FILES || bytes > PARALLEL_BYTES)) {
        return;
      }
      this.#startFile(entry, next);
    }
  }

  /** Files that do not fit on the disk are passed through memory instead. */
  #chooseMode(size: number): RelayMode | null {
    if (config.transfer.mode === 'memory') return 'memory';
    let reserved = 0;
    for (const { relays } of this.#entries.values()) {
      for (const relay of relays.values()) reserved += relay.reservedBytes;
    }
    if (size <= usableBytes() - reserved) return 'disk';
    return config.transfer.memoryWhenDiskFull ? 'memory' : null;
  }

  #startFile(entry: Entry, file: TransferFile): void {
    const { transfer, relays } = entry;
    const mode = this.#chooseMode(file.size);
    if (!mode) {
      this.#finish(entry, 'failed', 'The host computer does not have enough free disk space.');
      return;
    }
    const receivers = transfer.receivers.filter((r) => r.answer === 'accepted').map((r) => r.id);
    let relay: FileRelay;
    try {
      relay = new FileRelay(file, mode, receivers);
    } catch (err) {
      logger.error('Could not store a file:', (err as Error).message);
      this.#finish(entry, 'failed', 'The host computer could not store the file.');
      return;
    }
    relays.set(file.id, relay);
    file.status = 'sending';

    relay.on('ready', () => this.#requestUpload(entry, file.id));
    relay.on('progress', (receiver) => this.#progress(entry, file, relay, receiver));
    relay.on('uploaded', () => {
      file.status = 'uploaded';
      this.#fileChanged(entry, file, relay);
      this.#releaseDelivered(entry);
      this.#startFiles(entry);
    });
    relay.on('delivered', (receiver) => {
      this.#fileChanged(entry, file, relay);
      this.#releaseDelivered(entry);
      this.#requestDownloads(receiver);
    });
    relay.on('lost', (receiver) => {
      this.#fileChanged(entry, file, relay);
      this.#requestDownloads(receiver);
      if (!relay.uploaded && relay.delivered) {
        this.#finish(entry, 'failed', 'The connection to the receiver was lost.');
      } else {
        this.#releaseDelivered(entry);
      }
    });
    relay.on('failed', (reason) => this.#finish(entry, 'failed', reason));
    relay.on('expired', () => {
      this.#release(entry, file, relay);
      for (const { id } of transfer.receivers) this.#requestDownloads(id);
    });

    this.#fileChanged(entry, file, relay);
    for (const id of receivers) this.#requestDownloads(id);
    relay.start();
  }

  #requestUpload(entry: Entry, fileId: string): void {
    const { transfer, relays } = entry;
    const offset = relays.get(fileId)!.bytesReceived;
    this.#emit(transfer.sender.id, 'upload', { transferId: transfer.id, fileId, offset });
  }

  #requestDownload(entry: Entry, fileId: string, deviceId: string): void {
    const url = `/api/files/${fileId}/download?device=${encodeURIComponent(deviceId)}`;
    this.#emit(deviceId, 'download', { transferId: entry.transfer.id, fileId, url });
  }

  /**
   * Tell a receiver to fetch the next files, a few at a time. In memory mode the upload waits for
   * every receiver, so those cannot queue.
   */
  #requestDownloads(deviceId: string): void {
    const waiting = [...this.#entries.values()].flatMap((entry) =>
      [...entry.relays].map(([fileId, relay]) => ({ entry, fileId, relay })),
    );
    let running = waiting.filter(({ relay }) =>
      ['asked', 'connected'].includes(relay.stateOf(deviceId) ?? ''),
    ).length;
    for (const { entry, fileId, relay } of waiting) {
      if (relay.stateOf(deviceId) !== 'queued') continue;
      if (relay.mode === 'disk' && running >= DOWNLOADS_PER_RECEIVER) continue;
      running++;
      relay.markAsked(deviceId);
      this.#requestDownload(entry, fileId, deviceId);
    }
  }

  /** Delete uploaded files that everyone has. */
  #releaseDelivered(entry: Entry): void {
    const { transfer, relays } = entry;
    const undecided = isOpen(transfer) && transfer.receivers.some((r) => r.answer === 'pending');
    for (const [fileId, relay] of [...relays]) {
      if (!relay.uploaded || !relay.delivered) continue;
      if (undecided && relay.mode === 'disk') continue;
      this.#release(entry, transfer.files.find((f) => f.id === fileId)!, relay);
    }
  }

  #release(entry: Entry, file: TransferFile, relay: FileRelay): void {
    entry.relays.delete(file.id);
    this.#readProgress(entry, file, relay);
    file.status = 'gone';
    relay.dispose();
    this.#toMembers(entry, 'transfer-file', { transferId: entry.transfer.id, file });
  }

  /** No more uploads. Files that have arrived in full still go to their receivers. */
  #finish(
    entry: Entry,
    status: 'done' | 'declined' | 'cancelled' | 'failed',
    reason?: string,
  ): void {
    const { transfer, relays } = entry;
    if (!isOpen(transfer)) return;
    if (entry.answerTimer) clearTimeout(entry.answerTimer);
    entry.answerTimer = null;
    transfer.status = status;
    transfer.reason = reason;
    for (const receiver of transfer.receivers) {
      if (receiver.answer === 'pending') receiver.answer = 'declined';
    }
    for (const file of transfer.files) {
      if (file.status === 'uploaded' || file.status === 'gone') continue;
      file.status = 'failed';
      const relay = relays.get(file.id);
      relays.delete(file.id);
      relay?.dispose(new Error(reason ?? 'Transfer stopped'));
    }
    logger.info(`Transfer ${transfer.id} ${status}${reason ? `: ${reason}` : ''}`);
    this.#changed(entry);
    this.#releaseDelivered(entry);
    this.#forgetOld();
  }

  #forgetOld(): void {
    const finished = [...this.#entries.values()].filter(
      (entry) => !isOpen(entry.transfer) && entry.relays.size === 0,
    );
    for (const { transfer } of finished.slice(0, -MAX_FINISHED_KEPT)) {
      this.#entries.delete(transfer.id);
    }
  }

  // --- Devices --------------------------------------------------------------------------------

  /** Repeat requests that a device may have missed while it was offline. */
  resume(deviceId: string): void {
    for (const entry of this.#entries.values()) {
      for (const [fileId, relay] of entry.relays) {
        if (entry.transfer.sender.id === deviceId) {
          if (relay.needsUpload) this.#requestUpload(entry, fileId);
        } else if (relay.stateOf(deviceId) === 'asked') {
          this.#requestDownload(entry, fileId, deviceId);
        }
      }
    }
    this.#requestDownloads(deviceId);
  }

  /**
   * A device has been offline for too long. Downloads continue without the page, and what a
   * receiver has accepted stays available for a while.
   */
  deviceLost(deviceId: string): void {
    for (const entry of [...this.#entries.values()]) {
      const { transfer } = entry;
      if (transfer.sender.id === deviceId) {
        this.#finish(entry, 'failed', `The connection to ${transfer.sender.name} was lost.`);
      } else if (transfer.receivers.some((r) => r.id === deviceId && r.answer === 'pending')) {
        this.answer(deviceId, transfer.id, false);
      }
    }
  }

  /** A device has left on purpose or was removed. */
  deviceLeft(deviceId: string): void {
    for (const entry of [...this.#entries.values()]) {
      if (entry.transfer.sender.id === deviceId) {
        if (isOpen(entry.transfer)) this.#finish(entry, 'cancelled');
      } else {
        this.#dropReceiver(entry, deviceId);
      }
    }
  }

  #dropReceiver(entry: Entry, deviceId: string): void {
    const { transfer, relays } = entry;
    const receiver = transfer.receivers.find((r) => r.id === deviceId);
    if (!receiver) return;
    if (receiver.answer === 'pending') {
      this.answer(deviceId, transfer.id, false);
      return;
    }
    const active = isOpen(transfer) || relays.size > 0;
    if (receiver.answer !== 'accepted' || !active) return;
    receiver.answer = 'stopped';
    for (const relay of relays.values()) relay.removeReceiver(deviceId);
    const waiting = transfer.receivers.some(
      (r) => r.answer === 'accepted' || r.answer === 'pending',
    );
    if (!waiting && isOpen(transfer)) {
      this.#finish(entry, 'failed', `${receiver.name} stopped the transfer.`);
      return;
    }
    this.#changed(entry);
    this.#releaseDelivered(entry);
  }

  // --- Requests -------------------------------------------------------------------------------

  #findFile(fileId: string): { entry: Entry; file: TransferFile } | null {
    for (const entry of this.#entries.values()) {
      const file = entry.transfer.files.find((f) => f.id === fileId);
      if (file) return { entry, file };
    }
    return null;
  }

  /** The relay of a file, for its sender. */
  findUpload(
    fileId: string,
  ): { senderId: string; relay: FileRelay | undefined; complete: boolean } | null {
    const found = this.#findFile(fileId);
    if (!found) return null;
    const { entry, file } = found;
    return {
      senderId: entry.transfer.sender.id,
      relay: entry.relays.get(fileId),
      complete: file.status === 'uploaded' || file.status === 'gone',
    };
  }

  /** The relay of a file, if this device has accepted it and the file is still there. */
  findDownload(fileId: string, deviceId: string): FileRelay | null {
    const entry = this.#findFile(fileId)?.entry;
    const accepted = entry?.transfer.receivers.some(
      (r) => r.id === deviceId && r.answer === 'accepted',
    );
    return (accepted && entry?.relays.get(fileId)) || null;
  }

  dispose(): void {
    for (const { answerTimer, relays } of this.#entries.values()) {
      if (answerTimer) clearTimeout(answerTimer);
      for (const relay of relays.values()) relay.dispose();
    }
    this.#entries.clear();
  }

  // --- Telling the devices --------------------------------------------------------------------

  #involves({ transfer }: Entry, deviceId: string): boolean {
    return transfer.sender.id === deviceId || transfer.receivers.some((r) => r.id === deviceId);
  }

  #toMembers<E extends keyof ServerEvents>(
    { transfer }: Entry,
    event: E,
    ...args: Parameters<ServerEvents[E]>
  ): void {
    this.#emit(transfer.sender.id, event, ...args);
    for (const { id, answer } of transfer.receivers) {
      // Whoever declined only needs to hear how the offer ended.
      if (event === 'transfer' || answer === 'accepted') this.#emit(id, event, ...args);
    }
  }

  #view(entry: Entry): Transfer {
    const { transfer, answerBy } = entry;
    if (transfer.status !== 'offered') return transfer;
    return { ...transfer, answerWithinMs: Math.max(0, answerBy - Date.now()) };
  }

  #changed(entry: Entry): void {
    this.#toMembers(entry, 'transfer', this.#view(entry));
  }

  #readProgress({ transfer }: Entry, file: TransferFile, relay: FileRelay): void {
    file.uploaded = relay.bytesReceived;
    for (const { id, answer } of transfer.receivers) {
      if (answer === 'accepted') file.received[id] = relay.bytesSentTo(id);
    }
  }

  #fileChanged(entry: Entry, file: TransferFile, relay: FileRelay): void {
    this.#readProgress(entry, file, relay);
    this.#toMembers(entry, 'transfer-file', { transferId: entry.transfer.id, file });
  }

  /** For the sender, and for the receiver it is about or those whose download has not begun. */
  #progress(entry: Entry, file: TransferFile, relay: FileRelay, receiver?: string): void {
    this.#readProgress(entry, file, relay);
    const { uploaded, received } = file;
    const update = { transferId: entry.transfer.id, fileId: file.id, uploaded, received };
    this.#emit(entry.transfer.sender.id, 'progress', update);
    for (const { id } of entry.transfer.receivers) {
      const concerned = receiver ? id === receiver : relay.stateOf(id) === 'asked';
      if (concerned) this.#emit(id, 'progress', update);
    }
  }
}
