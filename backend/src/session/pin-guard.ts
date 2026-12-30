import { config } from '../config.ts';
import { logger } from '../logger.ts';

interface Attempts {
  failures: number;
  windowStart: number;
  lockedUntil: number;
}

/**
 * Limits how often the PIN can be guessed: per address, and over all addresses together so that
 * using many of them does not help.
 */
export class PinGuard {
  readonly #byAddress = new Map<string, Attempts>();
  readonly #everyone: Attempts = { failures: 0, windowStart: 0, lockedUntil: 0 };

  /** How long this address has to wait before it may try again. 0 when it may try now. */
  waitMs(address: string): number {
    const now = Date.now();
    const until = Math.max(
      this.#byAddress.get(address)?.lockedUntil ?? 0,
      this.#everyone.lockedUntil,
    );
    return Math.max(0, until - now);
  }

  failed(address: string): void {
    this.#prune();
    const attempts = this.#byAddress.get(address) ?? {
      failures: 0,
      windowStart: Date.now(),
      lockedUntil: 0,
    };
    this.#byAddress.set(address, attempts);
    if (this.#count(attempts, config.pin.maxAttempts)) {
      logger.warn(`Too many wrong PINs from ${address}`);
    }
    if (this.#count(this.#everyone, config.pin.maxAttemptsTotal)) {
      logger.warn('Too many wrong PINs from all devices together');
    }
  }

  succeeded(address: string): void {
    this.#byAddress.delete(address);
  }

  /** Returns true when this failure starts a lockout. */
  #count(attempts: Attempts, limit: number): boolean {
    const now = Date.now();
    if (now - attempts.windowStart > config.pin.windowMs) {
      attempts.failures = 0;
      attempts.windowStart = now;
    }
    if (++attempts.failures < limit) return false;
    attempts.failures = 0;
    attempts.windowStart = now;
    attempts.lockedUntil = now + config.pin.lockoutMs;
    return true;
  }

  #prune(): void {
    const now = Date.now();
    for (const [address, { windowStart, lockedUntil }] of this.#byAddress) {
      if (lockedUntil < now && now - windowStart > config.pin.windowMs) {
        this.#byAddress.delete(address);
      }
    }
  }
}
