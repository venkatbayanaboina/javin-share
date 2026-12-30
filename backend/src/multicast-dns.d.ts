// The package has no types. This covers what mdns.service.ts uses.
declare module 'multicast-dns' {
  import type { EventEmitter } from 'node:events';

  interface MulticastDns extends EventEmitter {
    respond(response: { answers: object[] }): void;
    destroy(): void;
  }

  export default function mdns(): MulticastDns;
}
