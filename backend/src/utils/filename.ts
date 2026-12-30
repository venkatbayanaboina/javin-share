import path from 'node:path';

const MAX_FILENAME_LENGTH = 255;

/** A name without folders or control characters, safe to save under and to put in a header. */
export function sanitizeFilename(name: unknown): string {
  if (!name || typeof name !== 'string') return 'download';

  // Characters that reverse the text direction can make "gpj.exe" look like "exe.jpg".
  let base = path
    .basename(name.replace(/\\/g, '/'))
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '');
  base = base.trim();
  if (!base || base === '.' || base === '..') return 'download';
  if (base.length > MAX_FILENAME_LENGTH) {
    const ext = path.extname(base).slice(0, 20);
    base = base.slice(0, MAX_FILENAME_LENGTH - ext.length) + ext;
  }
  return base.toWellFormed();
}

/** RFC 5987 filename* for Content-Disposition. */
export function contentDispositionAttachment(filename: string): string {
  const safe = sanitizeFilename(filename);
  const encoded = encodeURIComponent(safe).replace(/['()]/g, escape);
  // Headers cannot carry other characters: browsers take the name from filename* instead.
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '\\$&');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const PASSIVE_TYPE =
  /^(image\/(?!svg)[\w.+-]+|video\/[\w.+-]+|audio\/[\w.+-]+|application\/(pdf|zip))$/;

/** The sender names the type, so only types that cannot carry scripts for our pages are used. */
export function safeContentType(type: string | undefined): string {
  return type && PASSIVE_TYPE.test(type) ? type : 'application/octet-stream';
}
