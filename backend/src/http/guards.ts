import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.ts';

const HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' data:",
    "manifest-src 'self'",
    // Older versions of Safari do not count WebSockets as 'self'.
    "connect-src 'self' wss:",
    // Downloads run in a hidden frame.
    "frame-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.set(HEADERS);
  next();
}

const IP_ADDRESS = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i;

/**
 * Whether a Host header names this computer. A website that points its own name at this computer
 * could otherwise read answers meant for the host.
 */
export function isOwnHost(header: string | undefined): boolean {
  const name = header?.replace(/:\d+$/, '').toLowerCase();
  if (!name) return false;
  // Names on the local network end in .local or have no dot, which public websites cannot use.
  return (
    IP_ADDRESS.test(name) ||
    name === config.customHost?.toLowerCase() ||
    name.endsWith('.local') ||
    !name.includes('.')
  );
}

export function checkHost(req: Request, res: Response, next: NextFunction): unknown {
  if (isOwnHost(req.headers.host)) return next();
  return res.status(421).json({ error: 'Unknown address.' });
}

/** Browsers name the page that opens a WebSocket. Only our own pages may. */
export function isOwnOrigin(origin: string | undefined, host: string | undefined): boolean {
  return origin === undefined || origin === `https://${host}`;
}

const REFUSED_BODY_MS = 2000;
const BODY_MS = 10 * 1000;

/**
 * An upload can be refused long before all of it has arrived. Closing the connection right away
 * would often lose the answer, and reading everything could mean many gigabytes: read on briefly.
 */
export function limitRefusedBody(req: Request, res: Response, next: NextFunction): void {
  res.on('finish', () => {
    if (req.complete) return;
    const timer = setTimeout(() => req.destroy(), REFUSED_BODY_MS);
    req.on('close', () => clearTimeout(timer));
  });
  next();
}

/** Uploads may take hours, so the server has no general limit. Everything else is tiny. */
export function limitBodyTime(req: Request, _res: Response, next: NextFunction): void {
  const timer = setTimeout(() => {
    if (!req.complete) req.destroy();
  }, BODY_MS);
  timer.unref();
  req.on('close', () => clearTimeout(timer));
  next();
}
