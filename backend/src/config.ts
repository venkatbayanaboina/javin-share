import fs from 'node:fs';
import path from 'node:path';

const backendRoot = path.join(import.meta.dirname, '..');
const projectRoot = path.join(backendRoot, '..');

/** Settings from .env. Variables that are already set win. */
function loadEnvFile(): void {
  const file = path.join(projectRoot, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    process.env[match[1]] ??= match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}
loadEnvFile();

const { env } = process;

function number(name: string, fallback: number): number {
  const value = Number(env[name]);
  return env[name] && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function folder(value: string | undefined, name: string): string {
  return value ? path.resolve(projectRoot, value) : path.join(backendRoot, name);
}

const MINUTE = 60 * 1000;
const MB = 1024 * 1024;

export const config = {
  port: number('PORT', 4000),
  host: env.HOST || '0.0.0.0',
  customHost: env.CUSTOM_HOST || null,
  logLevel: env.LOG_LEVEL || 'info',
  openBrowser: env.OPEN_BROWSER !== 'false',

  pin: {
    expiryMs: number('PIN_EXPIRY_MS', 5 * MINUTE),
    maxAttempts: number('PIN_MAX_ATTEMPTS', 8),
    maxAttemptsTotal: number('PIN_MAX_ATTEMPTS_TOTAL', 60),
    windowMs: number('PIN_RATE_WINDOW_MS', 15 * MINUTE),
    lockoutMs: number('PIN_LOCKOUT_MS', 5 * MINUTE),
  },

  /** How long a device that lost its connection stays in the list. */
  deviceGraceMs: number('DEVICE_GRACE_MS', 30 * 1000),
  /** How long receivers have to accept an offer. */
  answerWindowMs: number('ANSWER_WINDOW_MS', MINUTE),
  maxUploadBytes: number('MAX_FILE_SIZE_BYTES', 50 * 1024 * MB),

  transfer: {
    /** `memory` never stores files. The default stores them until every receiver is done. */
    mode: env.TRANSFER_MODE === 'memory' ? 'memory' : 'disk',
    memoryWhenDiskFull: env.TRANSFER_MEMORY_WHEN_DISK_FULL !== 'false',
    memoryBufferBytes: number('TRANSFER_MEMORY_BUFFER_BYTES', 8 * MB),
    /** Browsers open at most six connections to one server, and the page needs some itself. */
    downloadsPerReceiver: Math.max(1, number('MAX_CONCURRENT_DOWNLOADS', 3)),
    /** Memory mode: how long the upload waits for receivers to connect. */
    connectMs: number('TRANSFER_CONNECT_MS', 30 * 1000),
    /** How long an interrupted upload or download can still be resumed. */
    resumeWindowMs: number('TRANSFER_RESUME_WINDOW_MS', 5 * MINUTE),
    /** A connection that delivers nothing for this long is treated as dropped. */
    idleTimeoutMs: number('TRANSFER_IDLE_TIMEOUT_MS', 30 * 1000),
    /** A download that takes no bytes for this long belongs to a device that is gone. */
    deadDownloadMs: number('TRANSFER_DEAD_DOWNLOAD_MS', 10 * MINUTE),
    /** Disk space that transfers never use. */
    minFreeBytes: number('TRANSFER_MIN_FREE_BYTES', 512 * MB),
  },

  uploadsDir: folder(env.UPLOADS_DIR, 'uploads'),
  certsDir: folder(env.CERTS_DIR, 'certs'),
  frontendDir: path.join(projectRoot, 'frontend', 'dist'),
};
