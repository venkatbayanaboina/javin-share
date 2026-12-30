import crypto from 'node:crypto';
import { config } from '../config.ts';
import { logger } from '../logger.ts';
import type { Device, DeviceKind, Role, ServerEvents, SessionState } from '../protocol.ts';
import { Transfers } from '../transfer/transfers.ts';
import { isSafeId } from '../utils/ids.ts';
import { computerName, generatePIN } from '../utils/network.ts';
import { PinGuard } from './pin-guard.ts';
import { Tokens } from './tokens.ts';

const MAX_NAME_LENGTH = 40;
const MAX_DEVICES = 50;
/** Tabs of one browser that can take part at the same time. */
const MAX_DEVICES_PER_TOKEN = 5;

/** The connection to one browser tab. */
export interface Connection {
  send<E extends keyof ServerEvents>(event: E, ...args: Parameters<ServerEvents[E]>): void;
  close(): void;
}

interface Member {
  device: Device;
  token: string;
  connection: Connection | null;
  removeTimer: NodeJS.Timeout | null;
}

function cleanName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const name = value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return name || fallback;
}

/** The one session of this server: who is in it, and what they send each other. */
export class Session {
  readonly tokens = new Tokens();
  readonly pinGuard = new PinGuard();
  readonly transfers: Transfers;
  readonly #members = new Map<string, Member>();
  /** Which browser each device id belongs to. Kept after the device has gone. */
  readonly #owners = new Map<string, string>();
  #pin = generatePIN();
  #pinExpiresAt = Date.now() + config.pin.expiryMs;

  constructor() {
    this.transfers = new Transfers((id, event, ...args) => {
      this.#members.get(id)?.connection?.send(event, ...args);
    });
  }

  // --- PIN ------------------------------------------------------------------------------------

  /** The PIN only controls who can still join. Everyone already in stays when it changes. */
  currentPin(): { pin: string; expiresInMs: number } {
    if (Date.now() >= this.#pinExpiresAt) this.#renewPin();
    return { pin: this.#pin, expiresInMs: this.#pinExpiresAt - Date.now() };
  }

  checkPin(input: unknown): boolean {
    if (typeof input !== 'string') return false;
    const given = crypto.createHash('sha256').update(input).digest();
    const expected = crypto.createHash('sha256').update(this.currentPin().pin).digest();
    return crypto.timingSafeEqual(given, expected);
  }

  #renewPin(): void {
    this.#pin = generatePIN();
    this.#pinExpiresAt = Date.now() + config.pin.expiryMs;
  }

  // --- Devices --------------------------------------------------------------------------------

  get hostName(): string {
    const host = [...this.#members.values()].find((m) => m.device.role === 'host');
    return host?.device.name ?? computerName();
  }

  devices(): Device[] {
    return [...this.#members.values()].map((m) => m.device);
  }

  /** Whether a device belongs to the browser that holds this token. */
  owns(token: string | undefined, deviceId: unknown): deviceId is string {
    return token !== undefined && this.#owners.get(deviceId as string) === token;
  }

  /** Returns what the device should show, or null when it may not take part under this id. */
  join(
    access: { token: string; role: Role },
    connection: Connection,
    request: { deviceId?: unknown; name?: unknown; kind?: unknown },
  ): SessionState | null {
    const { deviceId } = request;
    if (!isSafeId(deviceId)) return null;
    const owner = this.#owners.get(deviceId);
    if (owner !== undefined && owner !== access.token) return null;

    let member = this.#members.get(deviceId);
    if (member) {
      // The same tab with a new connection, before the old one was noticed to be dead.
      const old = member.connection;
      member.connection = connection;
      if (old !== connection) old?.close();
      if (member.removeTimer) clearTimeout(member.removeTimer);
      member.removeTimer = null;
    } else {
      const ofToken = [...this.#members.values()].filter((m) => m.token === access.token);
      if (this.#members.size >= MAX_DEVICES || ofToken.length >= MAX_DEVICES_PER_TOKEN) {
        // Tabs that were closed a moment ago still count, but make way.
        const gone = ofToken.find((m) => !m.device.online);
        if (!gone) return null;
        this.#remove(gone);
      }
      const kinds: DeviceKind[] = ['phone', 'tablet', 'computer'];
      member = {
        device: {
          id: deviceId,
          name: '',
          kind: kinds.find((kind) => kind === request.kind) ?? 'computer',
          role: access.role,
          online: true,
        },
        token: access.token,
        connection,
        removeTimer: null,
      };
      this.#members.set(deviceId, member);
      this.#owners.set(deviceId, access.token);
    }
    member.device.online = true;
    member.device.name = cleanName(request.name, member.device.name || 'Device');
    this.#devicesChanged(deviceId);
    return {
      me: member.device,
      devices: this.devices(),
      transfers: this.transfers.listFor(deviceId),
    };
  }

  rename(deviceId: string, name: unknown): void {
    const member = this.#members.get(deviceId);
    if (!member) return;
    member.device.name = cleanName(name, member.device.name);
    this.#devicesChanged();
  }

  /** The connection broke. The device is expected back, so it stays for a while. */
  disconnected(deviceId: string, connection: Connection): void {
    const member = this.#members.get(deviceId);
    if (member?.connection !== connection) return;
    member.connection = null;
    member.device.online = false;
    const wait = this.transfers.isSending(deviceId)
      ? config.transfer.resumeWindowMs
      : config.deviceGraceMs;
    member.removeTimer = setTimeout(() => {
      this.#remove(member);
      this.transfers.deviceLost(deviceId);
      this.#devicesChanged();
    }, wait);
    this.#devicesChanged();
  }

  leave(deviceId: string): void {
    const member = this.#members.get(deviceId);
    if (!member) return;
    this.#remove(member);
    this.transfers.deviceLeft(deviceId);
    this.#devicesChanged();
  }

  /** Remove a device and everything else open in its browser. It needs a new PIN to come back. */
  expel(deviceId: unknown): void {
    const target = this.#members.get(deviceId as string);
    if (!target || target.device.role === 'host') return;
    logger.info(`${target.device.name} was removed from the session`);
    this.tokens.revoke(target.token);
    this.#renewPin();
    for (const member of [...this.#members.values()]) {
      if (member.token !== target.token) continue;
      const { connection, device } = member;
      connection?.send('ended', { reason: 'removed' });
      this.#remove(member);
      this.transfers.deviceLeft(device.id);
      connection?.close();
    }
    this.#devicesChanged();
  }

  end(): void {
    for (const member of [...this.#members.values()]) {
      member.connection?.send('ended', { reason: 'ended' });
      this.#remove(member);
    }
    this.transfers.dispose();
  }

  #remove(member: Member): void {
    if (member.removeTimer) clearTimeout(member.removeTimer);
    this.#members.delete(member.device.id);
  }

  #devicesChanged(except?: string): void {
    const devices = this.devices();
    for (const { connection, device } of this.#members.values()) {
      if (device.id !== except) connection?.send('devices', devices);
    }
  }
}
