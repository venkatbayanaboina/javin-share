import type { Request } from 'express';

export interface ByteRange {
  start: number;
  /** Not included. */
  end: number;
  partial: boolean;
}

/** The bytes a request asks for, or null when the range does not fit the file. */
export function requestedRange(req: Request, size: number, etag?: string): ByteRange | null {
  const whole = { start: 0, end: size, partial: false };
  const header = req.headers.range;
  if (!header) return whole;
  // A resumed download must not be continued with bytes of another file.
  const ifRange = req.headers['if-range'];
  if (ifRange && ifRange !== etag) return whole;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  // Several ranges in one request are optional in HTTP: answer with the whole file.
  if (!match || (!match[1] && !match[2])) return whole;

  if (!match[1]) {
    const start = Math.max(0, size - Number(match[2]));
    return start < size ? { start, end: size, partial: true } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]) + 1, size) : size;
  return start < end ? { start, end, partial: true } : null;
}

/** Which bytes of a file have been sent, over any number of requests. */
export class ByteCoverage {
  #ranges: [start: number, end: number][] = [];

  add(start: number, end: number): void {
    if (end <= start) return;
    const merged: [number, number][] = [];
    for (const range of [...this.#ranges, [start, end] as [number, number]].sort(
      (a, b) => a[0] - b[0],
    )) {
      const last = merged.at(-1);
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([...range]);
    }
    this.#ranges = merged;
  }

  get bytes(): number {
    return this.#ranges.reduce((sum, [start, end]) => sum + end - start, 0);
  }
}
