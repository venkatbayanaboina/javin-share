import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { ByteStore, ByteStoreEvents } from './byte-store.ts';

export interface MemoryStoreOptions {
  /** Bytes held for a receiver before the sender is paused. */
  bufferBytes: number;
  /** A receiver that takes nothing for this long while the sender waits is dropped. */
  stallMs: number;
}

/**
 * Passes bytes straight to the receivers and keeps none, for files that do not fit on the disk.
 * Receivers have to be connected before the upload starts, and the slowest one sets the pace.
 */
export class MemoryStore extends EventEmitter<ByteStoreEvents> implements ByteStore {
  received = 0;
  error: Error | null = null;
  readonly #options: MemoryStoreOptions;
  #ended = false;
  #paused = false;
  #stallTimer: NodeJS.Timeout | null = null;
  #readers = new Set<MemoryReader>();

  constructor(options: MemoryStoreOptions) {
    super();
    this.setMaxListeners(0);
    this.#options = options;
  }

  write(chunk: Buffer): boolean {
    if (this.error || this.#ended) return true;
    this.received += chunk.length;
    for (const reader of this.#readers) if (!reader.destroyed) reader.push(chunk);
    this.emit('grow');
    if (!this.#paused && this.#fullReaders().length) {
      this.#paused = true;
      this.#stallTimer = setTimeout(() => {
        for (const reader of this.#fullReaders()) reader.destroy(new Error('Receiver stalled'));
      }, this.#options.stallMs);
    }
    return !this.#paused;
  }

  async settled(): Promise<void> {}

  finish(): void {
    if (this.#ended || this.error) return;
    this.#ended = true;
    if (this.#stallTimer) clearTimeout(this.#stallTimer);
    for (const reader of this.#readers) if (!reader.destroyed) reader.push(null);
    this.emit('end');
  }

  async destroy(reason = new Error('Transfer stopped')): Promise<void> {
    if (this.error) return;
    this.error = reason;
    if (this.#stallTimer) clearTimeout(this.#stallTimer);
    for (const reader of [...this.#readers]) reader.destroy(reason);
    this.emit('failed', reason);
  }

  canReadFrom(start: number): boolean {
    return !this.error && start === this.received;
  }

  createReader(): Readable {
    const reader = new MemoryReader(this.#options.bufferBytes, () => this.#resume());
    this.#readers.add(reader);
    reader.once('close', () => {
      this.#readers.delete(reader);
      this.#resume();
    });
    return reader;
  }

  #fullReaders(): MemoryReader[] {
    return [...this.#readers].filter((r) => !r.destroyed && r.readableLength >= r.limit);
  }

  #resume(): void {
    if (!this.#paused || this.#fullReaders().length) return;
    this.#paused = false;
    if (this.#stallTimer) clearTimeout(this.#stallTimer);
    this.emit('drain');
  }
}

class MemoryReader extends Readable {
  readonly limit: number;
  #onRoom: () => void;

  constructor(limit: number, onRoom: () => void) {
    super({ highWaterMark: limit });
    this.limit = limit;
    this.#onRoom = onRoom;
  }

  /** Called when the buffer is below the limit. Bytes are pushed by the store. */
  override _read(): void {
    process.nextTick(this.#onRoom);
  }
}
