import type { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';

export interface ByteStoreEvents {
  /** More bytes can be read. */
  grow: [];
  /** write() returned false earlier and may be called again. */
  drain: [];
  /** No more bytes will come. */
  end: [];
  /** The store cannot continue, for example because the disk is full. */
  failed: [Error];
}

/** Holds the bytes of one file while it is uploaded, and lets any number of receivers read them. */
export interface ByteStore extends EventEmitter<ByteStoreEvents> {
  /** Bytes taken from the sender. A resumed upload continues here. */
  readonly received: number;
  readonly error: Error | null;
  /** Returns false when the sender should pause until `drain`. */
  write(chunk: Buffer): boolean;
  /** Resolves when everything received can be read, or the store has failed. */
  settled(): Promise<void>;
  /** Mark the file as complete. Call after settled(). */
  finish(): void;
  /** Stop all readers and release resources. */
  destroy(reason?: Error): Promise<void>;
  /** Whether a receiver can still start reading at this byte. */
  canReadFrom(start: number): boolean;
  /** Bytes from start up to (not including) end. Waits for bytes that have not arrived yet. */
  createReader(start: number, end: number): Readable;
}
