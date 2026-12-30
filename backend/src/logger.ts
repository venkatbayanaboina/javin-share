const LEVELS: Record<string, number> = { debug: 0, info: 1, warn: 2, error: 3 };

let currentLevel = LEVELS.info;

export function setLogLevel(level: string): void {
  if (LEVELS[level] !== undefined) {
    currentLevel = LEVELS[level];
  }
}

function log(level: string, ...args: unknown[]): void {
  if (LEVELS[level] >= currentLevel) {
    const fn = level === 'error' ? console.error : console.log;
    fn(...args);
  }
}

export const logger = {
  debug: (...args: unknown[]) => log('debug', ...args),
  info: (...args: unknown[]) => log('info', ...args),
  warn: (...args: unknown[]) => log('warn', ...args),
  error: (...args: unknown[]) => log('error', ...args),
};
