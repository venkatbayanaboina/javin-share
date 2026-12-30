import os from 'node:os';
import QRCode from 'qrcode';
import { config } from '../config.ts';
import type { Invite } from '../protocol.ts';
import { getLocalIP } from '../utils/network.ts';
import type { Session } from './session.ts';

function localName(): string | null {
  if (config.customHost) return config.customHost;
  const hostname = os.hostname();
  if (!hostname || hostname === 'localhost') return null;
  return hostname.includes('.') ? hostname : `${hostname}.local`;
}

export function pageUrl(host: string): string {
  return `https://${host}:${config.port}`;
}

/** Everything another device needs to join. The address is read again in case the Wi-Fi changed. */
export async function createInvite(session: Session): Promise<Invite> {
  const { pin, expiresInMs } = session.currentPin();
  const url = pageUrl(getLocalIP());
  const name = localName();
  return {
    pin,
    expiresInMs,
    url,
    localUrl: name && pageUrl(name),
    qrDataUrl: await QRCode.toDataURL(`${url}/#pin=${pin}`, {
      margin: 0,
      width: 480,
      color: { dark: '#10231f', light: '#ffffff' },
    }),
  };
}
