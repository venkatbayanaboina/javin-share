import crypto from 'node:crypto';
import type { Response } from 'express';
import type { Role } from '../protocol.ts';

/**
 * Access is proven by a random token in an HttpOnly cookie, never by a role or an id that a browser
 * sends. The computer that runs the server gets a host token, everyone else a client token after a
 * correct PIN.
 */
const COOKIE_NAME = 'javin';
const COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_TOKENS = 500;

export class Tokens {
  readonly #roles = new Map<string, Role>();

  /** The valid token in a Cookie header. */
  read(cookieHeader: string | undefined): { token: string; role: Role } | null {
    for (const part of cookieHeader?.split(';') ?? []) {
      const [name, value] = part.trim().split('=');
      const role = name === COOKIE_NAME ? this.#roles.get(value) : undefined;
      if (role) return { token: value, role };
    }
    return null;
  }

  issue(role: Role): string {
    const token = crypto.randomBytes(32).toString('base64url');
    this.#roles.set(token, role);
    if (this.#roles.size > MAX_TOKENS) {
      const oldest = [...this.#roles].find(([, r]) => r === 'client');
      if (oldest) this.#roles.delete(oldest[0]);
    }
    return token;
  }

  revoke(token: string): void {
    this.#roles.delete(token);
  }
}

export function setTokenCookie(res: Response, token: string): void {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: COOKIE_MAX_AGE_MS,
  });
}
