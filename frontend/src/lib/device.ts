import type { DeviceKind } from '../../../backend/src/protocol.ts';

const NAME_KEY = 'device-name';
const ID_KEY = 'device-id';

const ua = navigator.userAgent;
// iPads present themselves as Macs, but Macs have no touch screen.
const isIPad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

export const deviceKind: DeviceKind =
  isIPad || (/Android/.test(ua) && !/Mobile/.test(ua))
    ? 'tablet'
    : /iPhone|Android|Mobile/.test(ua)
      ? 'phone'
      : 'computer';

function guessName(): string {
  if (isIPad) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return deviceKind === 'tablet' ? 'Android tablet' : 'Android phone';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/CrOS/.test(ua)) return 'Chromebook';
  return 'Linux PC';
}

export function savedName(): string {
  return localStorage.getItem(NAME_KEY) || guessName();
}

export function saveName(name: string): void {
  localStorage.setItem(NAME_KEY, name);
}

/** One id per tab, so that two tabs count as two devices. A reload keeps it. */
export function deviceId(): string {
  let id = sessionStorage.getItem(ID_KEY);
  if (!id) {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    id = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem(ID_KEY, id);
  }
  return id;
}
