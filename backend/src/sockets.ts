import type { Server as HttpsServer } from 'node:https';
import { Server } from 'socket.io';
import type { Socket } from 'socket.io';
import { isOwnHost, isOwnOrigin } from './http/guards.ts';
import { logger } from './logger.ts';
import type { ClientEvents, ServerEvents } from './protocol.ts';
import type { Connection, Session } from './session/session.ts';

/** An offer of 1000 files with long names fits. */
const MAX_MESSAGE_BYTES = 512 * 1024;
const JOIN_WITHIN_MS = 15 * 1000;
const MAX_SOCKETS_PER_TOKEN = 10;
const VOLATILE_EVENTS = new Set<keyof ServerEvents>(['progress']);

type AppSocket = Socket<ClientEvents, ServerEvents>;
type Payload = Record<string, unknown>;
type Handler = (payload: Payload, reply: (answer: object) => void) => void;

export function createSocketServer(server: HttpsServer, session: Session, onEnd: () => void) {
  const io = new Server<ClientEvents, ServerEvents>(server, {
    // Together these notice a dropped connection after at most 30 seconds, on both sides.
    pingInterval: 10 * 1000,
    pingTimeout: 20 * 1000,
    transports: ['websocket'],
    serveClient: false,
    maxHttpBufferSize: MAX_MESSAGE_BYTES,
    // Refused before there is a connection, so that strangers cannot send anything at all.
    allowRequest: (req, callback) => {
      const { host, origin, cookie } = req.headers;
      const access = session.tokens.read(cookie);
      const allowed = isOwnHost(host) && isOwnOrigin(origin, host) && access !== null;
      const count = allowed
        ? [...io.of('/').sockets.values()].filter((s) => tokenOf(session, s) === access.token)
        : [];
      callback(null, allowed && count.length < MAX_SOCKETS_PER_TOKEN);
    },
  });
  io.on('connection', (socket) => serve(socket, session, onEnd));
  return io;
}

function tokenOf(session: Session, socket: AppSocket): string | undefined {
  return session.tokens.read(socket.handshake.headers.cookie)?.token;
}

function serve(socket: AppSocket, session: Session, onEnd: () => void): void {
  const { cookie } = socket.handshake.headers;
  /** Set by `join`. Every other message acts for this device, whatever the browser says. */
  let me: string | null = null;
  const joinTimer = setTimeout(() => socket.disconnect(true), JOIN_WITHIN_MS);

  const connection: Connection = {
    send: (event, ...args) => {
      (VOLATILE_EVENTS.has(event) ? socket.volatile : socket).emit(event, ...args);
    },
    close: () => socket.disconnect(true),
  };

  const isHost = () => session.tokens.read(cookie)?.role === 'host';
  const { transfers } = session;

  const handlers: Record<keyof ClientEvents, Handler> = {
    join: (request, reply) => {
      const access = session.tokens.read(cookie);
      const state = access && !me ? session.join(access, connection, request) : null;
      if (!state) return reply({ ok: false, error: 'not_allowed' });
      clearTimeout(joinTimer);
      me = state.me.id;
      reply({ ok: true, state });
      transfers.resume(me);
    },
    rename: ({ name }) => session.rename(me!, name),
    leave: () => session.leave(me!),
    offer: ({ files }, reply) => {
      const devices = session.devices();
      const sender = devices.find((d) => d.id === me);
      if (!sender) return reply({ ok: false, error: 'Not connected.' });
      const receivers = devices.filter((d) => d.id !== me && d.online);
      const result = transfers.offer(sender, receivers, files);
      if ('error' in result) reply({ ok: false, error: result.error });
      else reply({ ok: true, transferId: result.id });
    },
    answer: ({ transferId, accept }) => transfers.answer(me!, transferId, accept === true),
    'start-now': ({ transferId }) => transfers.startNow(me!, transferId),
    cancel: ({ transferId }) => transfers.cancel(me!, transferId),
    'remove-device': ({ deviceId }) => {
      if (isHost()) session.expel(deviceId);
    },
    'end-session': () => {
      if (isHost()) onEnd();
    },
  };

  // One place for all messages: nothing a browser sends may throw, since that would stop the server.
  socket.onAny((event: string, ...args: unknown[]) => {
    const handler = Object.hasOwn(handlers, event) ? handlers[event as keyof ClientEvents] : null;
    if (!handler || (event !== 'join' && !me)) return;
    const last = args.at(-1);
    const reply = typeof last === 'function' ? (answer: object) => last(answer) : () => {};
    const payload = args[0] && typeof args[0] === 'object' ? (args[0] as Payload) : {};
    try {
      handler(payload, reply);
    } catch (err) {
      logger.error(`Message ${event} failed:`, err);
      reply({ ok: false, error: 'Something went wrong. Try again.' });
    }
  });
  socket.on('error', (err) => logger.warn('Socket error:', err.message));
  socket.on('disconnect', () => {
    clearTimeout(joinTimer);
    if (me) session.disconnected(me, connection);
  });
}
