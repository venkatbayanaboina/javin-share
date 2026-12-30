import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type {
  ClientEvents,
  Device,
  FileInfo,
  ServerEvents,
  Transfer,
} from '../../../backend/src/protocol.ts';
import { getWelcome } from './api.ts';
import { deviceId, deviceKind, saveName, savedName } from './device.ts';
import { uploadFile } from './upload.ts';
import type { Upload } from './upload.ts';

export type Phase =
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'refused'
  | 'ended'
  | 'removed'
  | 'left';

export interface Snapshot {
  phase: Phase;
  me: Device | null;
  devices: Device[];
  /** Newest first. */
  transfers: Transfer[];
  /** Bytes per second by transfer id, smoothed. */
  speeds: Record<string, number>;
  /** Devices whose files this one accepts without asking. */
  trusted: ReadonlySet<string>;
  /** Files that should be downloading but are not, by id. */
  stalled: ReadonlySet<string>;
}

const EMPTY: Snapshot = {
  phase: 'connecting',
  me: null,
  devices: [],
  transfers: [],
  speeds: {},
  trusted: new Set(),
  stalled: new Set(),
};

const STALLED_AFTER_MS = 6000;
const SPEED_VALID_MS = 3000;

function uploadedBytes(transfer: Transfer): number {
  return transfer.files.reduce((sum, file) => sum + file.uploaded, 0);
}

export function receivedBytes(transfer: Transfer, id: string): number {
  return transfer.files.reduce((sum, file) => sum + (file.received[id] ?? 0), 0);
}

/** What has arrived, seen by one device: its own share, or for the sender that of the slowest. */
export function arrivedBytes(transfer: Transfer, me: string): number {
  if (transfer.sender.id !== me) return receivedBytes(transfer, me);
  const accepted = transfer.receivers.filter((r) => r.answer === 'accepted');
  if (accepted.length === 0) return uploadedBytes(transfer);
  return Math.min(...accepted.map((r) => receivedBytes(transfer, r.id)));
}

export function totalBytes(transfer: Transfer): number {
  return transfer.files.reduce((sum, file) => sum + file.size, 0);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong.';
}

/** The connection to the session. Everything the page shows comes from its snapshot. */
export class SessionClient {
  #snapshot = EMPTY;
  #listeners = new Set<() => void>();
  #socket: Socket<ServerEvents, ClientEvents> | null = null;
  /** Files chosen on this device, until they have been uploaded. */
  #files = new Map<string, { transferId: string; file: File }>();
  #uploads = new Map<string, Upload>();
  #samples = new Map<string, { bytes: number; at: number }>();
  /** When each requested download last moved, by file id. */
  #downloads = new Map<string, number>();
  #stallTimer: number | undefined;
  #answered = new Set<string>();
  #problems = new Set<(message: string) => void>();

  getSnapshot = (): Snapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Messages that are not part of any transfer. */
  onProblem(listener: (message: string) => void): () => void {
    this.#problems.add(listener);
    return () => this.#problems.delete(listener);
  }

  #set(change: Partial<Snapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of this.#listeners) listener();
  }

  connect(): void {
    this.#socket?.disconnect();
    this.#set({ ...EMPTY, trusted: this.#snapshot.trusted });
    const socket: Socket<ServerEvents, ClientEvents> = io({
      transports: ['websocket'],
      forceNew: true,
      reconnectionDelay: 300,
      reconnectionDelayMax: 1500,
    });
    this.#socket = socket;

    socket.on('connect', () => {
      const request = { deviceId: deviceId(), name: savedName(), kind: deviceKind };
      socket.emit('join', request, (answer) => {
        if (!answer.ok) {
          this.#close('refused');
          return;
        }
        this.#set({ phase: 'live', ...answer.state });
        this.#dropFinishedFiles();
      });
    });
    socket.on('connect_error', () => void this.#checkAccess(socket));
    socket.on('disconnect', () => {
      if (this.#socket === socket) this.#set({ phase: 'reconnecting' });
    });
    socket.on('ended', ({ reason }) => this.#close(reason));

    socket.on('devices', (devices) => {
      const me = devices.find((d) => d.id === this.#snapshot.me?.id) ?? this.#snapshot.me;
      this.#set({ devices, me });
    });
    socket.on('transfer', (transfer) => this.#putTransfer(transfer));
    socket.on('transfer-file', ({ transferId, file }) => {
      this.#editTransfer(transferId, (t) => ({
        ...t,
        files: t.files.map((f) => (f.id === file.id ? file : f)),
      }));
      if (file.status === 'uploaded' || file.status === 'failed') this.#files.delete(file.id);
    });
    socket.on('progress', ({ transferId, fileId, uploaded, received }) => {
      this.#noteDownload(transferId, fileId, received);
      this.#editTransfer(transferId, (t) => ({
        ...t,
        files: t.files.map((f) => (f.id === fileId ? { ...f, uploaded, received } : f)),
      }));
      this.#measureSpeed(transferId);
    });

    socket.on('upload', ({ transferId, fileId, offset }) => {
      void this.#upload(transferId, fileId, offset);
    });
    socket.on('download', ({ fileId, url }) => {
      this.#downloads.set(fileId, Date.now());
      startDownload(url);
    });
    clearInterval(this.#stallTimer);
    this.#stallTimer = window.setInterval(() => {
      this.#findStalled();
      this.#dropOldSpeeds();
    }, 1000);

    window.addEventListener('online', this.#reconnectNow);
    document.addEventListener('visibilitychange', this.#reconnectIfVisible);
  }

  /** The server does not say why it refuses a connection, so ask whether we are still welcome. */
  async #checkAccess(socket: Socket<ServerEvents, ClientEvents>): Promise<void> {
    const welcome = await getWelcome().catch(() => null);
    if (this.#socket !== socket || !welcome) return;
    if (!welcome.member) this.#close('refused');
  }

  /** The old connection belongs to the previous network, even if nobody has noticed yet. */
  #reconnectNow = (): void => {
    if (this.#socket?.connected) this.#socket.io.engine?.close();
    else this.#socket?.connect();
  };

  /** Phones suspend the connection of a page in the background. */
  #reconnectIfVisible = (): void => {
    if (document.visibilityState === 'visible' && this.#socket && !this.#socket.connected) {
      this.#socket.connect();
    }
  };

  #close(phase: Phase): void {
    window.removeEventListener('online', this.#reconnectNow);
    document.removeEventListener('visibilitychange', this.#reconnectIfVisible);
    clearInterval(this.#stallTimer);
    this.#downloads.clear();
    const socket = this.#socket;
    this.#socket = null;
    socket?.disconnect();
    for (const upload of this.#uploads.values()) upload.cancel();
    this.#uploads.clear();
    this.#files.clear();
    this.#set({ phase });
  }

  // --- Transfers ------------------------------------------------------------------------------

  #putTransfer(transfer: Transfer): void {
    const { transfers, me, trusted } = this.#snapshot;
    const known = transfers.find((t) => t.id === transfer.id);
    this.#set({
      transfers: known
        ? transfers.map((t) => (t.id === transfer.id ? transfer : t))
        : [transfer, ...transfers],
    });
    this.#dropFinishedFiles();

    const answerIn = (t?: Transfer) => t?.receivers.find((r) => r.id === me?.id)?.answer;
    if (answerIn(known) === 'pending' && answerIn(transfer) === 'declined') {
      if (!this.#answered.has(transfer.id)) {
        this.#report(`The offer from ${transfer.sender.name} has ended.`);
      }
    }
    if (answerIn(transfer) === 'pending' && trusted.has(transfer.sender.id)) {
      this.answer(transfer.id, true);
    }
  }

  #editTransfer(id: string, edit: (transfer: Transfer) => Transfer): void {
    this.#set({
      transfers: this.#snapshot.transfers.map((t) => (t.id === id ? edit(t) : t)),
    });
  }

  /** Stop uploading and forget files whose transfer has ended. */
  #dropFinishedFiles(): void {
    for (const [fileId, { transferId }] of this.#files) {
      const transfer = this.#snapshot.transfers.find((t) => t.id === transferId);
      if (transfer?.status === 'offered' || transfer?.status === 'sending') continue;
      this.#files.delete(fileId);
      this.#uploads.get(fileId)?.cancel();
      this.#uploads.delete(fileId);
    }
  }

  #noteDownload(transferId: string, fileId: string, received: Record<string, number>): void {
    const { transfers, me } = this.#snapshot;
    const file = transfers.find((t) => t.id === transferId)?.files.find((f) => f.id === fileId);
    if (!file || !me || !this.#downloads.has(fileId)) return;
    if (received[me.id] !== file.received[me.id]) this.#downloads.set(fileId, Date.now());
  }

  /** Browsers can block or drop a download without telling the page. */
  #findStalled(): void {
    const { transfers, me, stalled } = this.#snapshot;
    if (!me || (this.#downloads.size === 0 && stalled.size === 0)) return;
    const now = Date.now();
    const next = new Set<string>();
    for (const file of transfers.flatMap((t) => t.files)) {
      const movedAt = this.#downloads.get(file.id);
      if (movedAt === undefined) continue;
      const received = file.received[me.id] ?? 0;
      const finished = file.status === 'gone' || file.status === 'failed';
      if (finished) this.#downloads.delete(file.id);
      else if (received < file.uploaded && now - movedAt > STALLED_AFTER_MS) next.add(file.id);
    }
    const changed = next.size !== stalled.size || [...next].some((id) => !stalled.has(id));
    if (changed) this.#set({ stalled: next });
  }

  /** A speed from before an interruption says nothing about now. */
  #dropOldSpeeds(): void {
    const now = performance.now();
    const old = Object.keys(this.#snapshot.speeds).filter(
      (id) => now - (this.#samples.get(id)?.at ?? 0) > SPEED_VALID_MS,
    );
    if (old.length === 0) return;
    const speeds = { ...this.#snapshot.speeds };
    for (const id of old) {
      delete speeds[id];
      this.#samples.delete(id);
    }
    this.#set({ speeds });
  }

  #measureSpeed(transferId: string): void {
    const { transfers, me, speeds } = this.#snapshot;
    const transfer = transfers.find((t) => t.id === transferId);
    if (!transfer || !me) return;
    const bytes = arrivedBytes(transfer, me.id);
    const now = performance.now();
    const last = this.#samples.get(transferId);
    if (!last || bytes < last.bytes) {
      this.#samples.set(transferId, { bytes, at: now });
      return;
    }
    const seconds = (now - last.at) / 1000;
    if (seconds < 0.4) return;
    this.#samples.set(transferId, { bytes, at: now });
    const current = (bytes - last.bytes) / seconds;
    const previous = speeds[transferId];
    this.#set({
      speeds: { ...speeds, [transferId]: previous ? previous * 0.6 + current * 0.4 : current },
    });
  }

  async #upload(transferId: string, fileId: string, offset: number): Promise<void> {
    // Sent again after a reconnect, in case it got lost.
    if (this.#uploads.has(fileId)) return;
    const entry = this.#files.get(fileId);
    if (!entry) {
      // The page was reloaded and the browser no longer has the file.
      this.#socket?.emit('cancel', { transferId });
      return;
    }
    const upload = uploadFile(`/api/files/${fileId}`, entry.file, offset);
    this.#uploads.set(fileId, upload);
    try {
      await upload.done;
    } catch (err) {
      this.#report(errorText(err));
      this.#socket?.emit('cancel', { transferId });
    } finally {
      this.#uploads.delete(fileId);
    }
  }

  #report(message: string): void {
    for (const listener of this.#problems) listener(message);
  }

  // --- Actions --------------------------------------------------------------------------------

  /** Offer files to everyone in the session. Resolves with an error text, or null. */
  async offer(files: File[]): Promise<string | null> {
    const socket = this.#socket;
    if (!socket?.connected) return 'Not connected. Wait a moment and try again.';

    const prefix = `${deviceId().slice(0, 8)}-${Date.now().toString(36)}`;
    const offered: FileInfo[] = files.map((file, i) => ({
      id: `${prefix}-${i}`,
      name: file.name,
      size: file.size,
      type: file.type || undefined,
    }));
    const answer = await socket
      .timeout(10_000)
      .emitWithAck('offer', { files: offered })
      .catch(() => ({ ok: false as const, error: 'The host did not answer. Try again.' }));
    if (!answer.ok) return answer.error;
    offered.forEach(({ id }, i) => {
      this.#files.set(id, { transferId: answer.transferId, file: files[i] });
    });
    return null;
  }

  answer(transferId: string, accept: boolean): void {
    this.#answered.add(transferId);
    this.#socket?.emit('answer', { transferId, accept });
  }

  trust(id: string): void {
    this.#set({ trusted: new Set([...this.#snapshot.trusted, id]) });
  }

  startNow(transferId: string): void {
    this.#socket?.emit('start-now', { transferId });
  }

  cancel(transferId: string): void {
    this.#socket?.emit('cancel', { transferId });
  }

  rename(name: string): void {
    saveName(name);
    this.#socket?.emit('rename', { name });
  }

  /** For a download that did not start or stopped. The browser may ask first. */
  downloadAgain(fileId: string): void {
    this.#downloads.set(fileId, Date.now());
    this.#findStalled();
    startDownload(`/api/files/${fileId}/download?device=${deviceId()}`);
  }

  removeDevice(id: string): void {
    this.#socket?.emit('remove-device', { deviceId: id });
  }

  leave(): void {
    this.#socket?.emit('leave');
    // Let the message out before the connection closes.
    setTimeout(() => this.#close('left'), 100);
  }

  endSession(): void {
    this.#socket?.emit('end-session');
  }
}

/**
 * Hand a download to the browser, which saves it like any other. A frame per file, because a
 * second navigation in the same one would stop a first that has not begun.
 */
function startDownload(url: string): void {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.src = url;
  document.body.append(frame);
  setTimeout(() => frame.remove(), 60_000);
}
