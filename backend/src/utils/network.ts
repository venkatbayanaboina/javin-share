import crypto from 'node:crypto';
import os from 'node:os';

const PRIVATE_ADDRESS = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/;
/** Virtual machines, containers and VPNs: other devices on the Wi-Fi cannot reach these. */
const VIRTUAL_INTERFACE =
  /^(utun|tun|tap|docker|br-|veth|virbr|vmnet|vboxnet|zt|bridge)|vEthernet|VirtualBox|VMware/i;

/** The address of this computer that other devices on the same network can use. */
export function getLocalIP(): string {
  let best = { address: '127.0.0.1', score: -1 };
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const { family, internal, address } of addresses ?? []) {
      if (family !== 'IPv4' || internal) continue;
      const score =
        (VIRTUAL_INTERFACE.test(name) ? 0 : 2) + (PRIVATE_ADDRESS.test(address) ? 1 : 0);
      if (score > best.score) best = { address, score };
    }
  }
  return best.address;
}

export function generatePIN(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

/** What this computer calls itself, for people: "Nanis-MacBook.local" becomes "Nanis-MacBook". */
export function computerName(): string {
  return os.hostname().replace(/\.(local|lan|home)$/i, '') || 'the host computer';
}
