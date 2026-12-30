import os from 'os';
import type { Request } from 'express';

/**
 * Client IP for rate limiting and the local-host check. Uses the connection itself: clients reach
 * this server directly, so an X-Forwarded-For header could only be a forged one.
 */
export function getClientIp(req: Request): string {
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * Helper to check if request is originating from the local machine.
 */
export function isLocalRequest(req: Request): boolean {
  const ip = getClientIp(req);
  if (!ip || ip === 'unknown') return false;

  // Clean IPv6 loopback prefix mapping if present (e.g. ::ffff:127.0.0.1)
  const cleanIp = ip.startsWith('::ffff:') ? ip.slice(7) : ip;

  if (cleanIp === '127.0.0.1' || cleanIp === '::1' || cleanIp === 'localhost') {
    return true;
  }

  // Retrieve local network interface IPs to recognize local requests using LAN IP
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] ?? []) {
      if (net.address === cleanIp || net.address === ip) {
        return true;
      }
    }
  }

  return false;
}
