/** What the server and the browser say to each other. Types only, imported by both sides. */

export type Role = 'host' | 'client';
export type DeviceKind = 'phone' | 'tablet' | 'computer';

export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  role: Role;
  /** False for a few seconds after a device lost its connection, before it is removed. */
  online: boolean;
}

export interface FileInfo {
  id: string;
  name: string;
  size: number;
  type?: string;
}

/** uploaded: the server has all of it. gone: uploaded, and deleted since. */
export type FileStatus = 'waiting' | 'sending' | 'uploaded' | 'gone' | 'failed';

export interface TransferFile extends FileInfo {
  status: FileStatus;
  /** Bytes the server has received from the sender. */
  uploaded: number;
  /** Bytes each receiver has, by device id. */
  received: Record<string, number>;
}

/**
 * offered: waiting for answers. sending: under way. done: every file has been uploaded, though
 * slower receivers may still be downloading.
 */
export type TransferStatus = 'offered' | 'sending' | 'done' | 'declined' | 'cancelled' | 'failed';
/** stopped: accepted at first, then left. */
export type Answer = 'pending' | 'accepted' | 'declined' | 'stopped';

export interface Receiver {
  id: string;
  name: string;
  kind: DeviceKind;
  answer: Answer;
}

export interface Transfer {
  id: string;
  sender: { id: string; name: string; kind: DeviceKind };
  receivers: Receiver[];
  files: TransferFile[];
  status: TransferStatus;
  /** Why it did not work, in words for the user. */
  reason?: string;
  /** How much longer receivers can answer. Relative, because device clocks differ. */
  answerWithinMs?: number;
  createdAt: number;
}

export interface SessionState {
  me: Device;
  devices: Device[];
  /** Newest first. */
  transfers: Transfer[];
}

export interface Invite {
  pin: string;
  expiresInMs: number;
  /** Opens the join page with the PIN filled in. */
  qrDataUrl: string;
  url: string;
  localUrl: string | null;
}

/** Tells a browser what to show first. */
export interface Welcome {
  /** True on the computer that runs the server. */
  hostComputer: boolean;
  /** This browser already belongs to the running session. */
  member: boolean;
  hostName: string;
}

export type Reply<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export interface ClientEvents {
  join: (
    request: { deviceId: string; name: string; kind: DeviceKind },
    reply: (r: Reply<{ state: SessionState }>) => void,
  ) => void;
  rename: (request: { name: string }) => void;
  leave: () => void;
  offer: (
    request: { files: FileInfo[] },
    reply: (r: Reply<{ transferId: string }>) => void,
  ) => void;
  answer: (request: { transferId: string; accept: boolean }) => void;
  /** Stop waiting and send to those who have accepted. */
  'start-now': (request: { transferId: string }) => void;
  /** The sender stops the transfer, or a receiver leaves it. */
  cancel: (request: { transferId: string }) => void;
  /** Host only. */
  'remove-device': (request: { deviceId: string }) => void;
  /** Host only. Ends the session for everyone and stops the server. */
  'end-session': () => void;
}

export interface ServerEvents {
  devices: (devices: Device[]) => void;
  /** A transfer is new or something other than progress has changed. */
  transfer: (transfer: Transfer) => void;
  'transfer-file': (update: { transferId: string; file: TransferFile }) => void;
  progress: (update: {
    transferId: string;
    fileId: string;
    uploaded: number;
    received: Record<string, number>;
  }) => void;
  /** To the sender: upload this file, starting at `offset`. */
  upload: (request: { transferId: string; fileId: string; offset: number }) => void;
  /** To a receiver: download this file. */
  download: (request: { transferId: string; fileId: string; url: string }) => void;
  ended: (why: { reason: 'ended' | 'removed' }) => void;
}
