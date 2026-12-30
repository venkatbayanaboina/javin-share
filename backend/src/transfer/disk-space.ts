import fs from 'node:fs';
import { config } from '../config.ts';
import { logger } from '../logger.ts';

/**
 * Bytes that can still be stored in the uploads folder, after the space kept free for the system.
 * Unknown on file systems that do not report it, which must not block transfers.
 */
export function usableBytes(): number {
  try {
    const { bavail, bsize } = fs.statfsSync(config.uploadsDir);
    return Math.max(0, bavail * bsize - config.transfer.minFreeBytes);
  } catch (err) {
    logger.warn('Could not read free disk space:', (err as Error).message);
    return Infinity;
  }
}
