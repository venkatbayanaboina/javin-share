import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const frontend = path.join(import.meta.dirname, '..', 'frontend');
const built = path.join(frontend, 'dist', 'index.html');

const SOURCES = ['src', 'public', 'index.html', 'package-lock.json', 'vite.config.ts'];
// The page and the server share their message types.
const SHARED = path.join(import.meta.dirname, 'src', 'protocol.ts');

function newestChange(target) {
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(...fs.readdirSync(target).map((name) => newestChange(path.join(target, name))));
}

/** Build the page when that has not happened yet, or when its source has changed since. */
export function buildFrontend() {
  const exists = fs.existsSync(built);
  const sources = [...SOURCES.map((name) => path.join(frontend, name)), SHARED];
  const builtAt = exists ? fs.statSync(built).mtimeMs : 0;
  if (sources.every((source) => newestChange(source) <= builtAt)) return;

  console.log(exists ? 'Updating the page...' : 'Preparing the page. This happens only once...');
  try {
    // An .env of an earlier version may say `development`, which makes the page large and slow.
    const env = { ...process.env, NODE_ENV: 'production' };
    const run = (command) => execSync(command, { cwd: frontend, stdio: 'pipe', env });
    const lock = path.join(frontend, 'package-lock.json');
    const installed = path.join(frontend, 'node_modules', '.package-lock.json');
    if (!fs.existsSync(installed) || newestChange(lock) > newestChange(installed)) {
      run('npm ci --include=dev --no-audit --no-fund');
    }
    run('npm run build');
  } catch (err) {
    console.error(String(err.stderr || err.stdout || err.message));
    if (!exists) {
      console.error('The page could not be built. The first start needs an internet connection.');
      process.exit(1);
    }
    console.error('The page could not be updated, so the previous version is used.');
  }
}
