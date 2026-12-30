import https from 'node:https';
import { createApp } from './http/app.ts';
import { Session } from './session/session.ts';
import { createSocketServer } from './sockets.ts';

const MAX_CONNECTIONS = 1000;

export interface FileShare {
  server: https.Server;
  session: Session;
  /** Tell every device that the session is over and stop. */
  stop(): Promise<void>;
}

export function createFileShare(tls: https.ServerOptions, onStop = () => {}): FileShare {
  const session = new Session();
  const server = https.createServer(
    {
      ...tls,
      // Node ends requests that take longer than 5 minutes, which large uploads over Wi-Fi do.
      // Uploads have their own check for dead connections, other requests a limit of 10 seconds.
      requestTimeout: 0,
      headersTimeout: 20 * 1000,
      // Longer than people need to answer an offer, so that the next upload starts at once.
      keepAliveTimeout: 65 * 1000,
      // Phones without AES hardware are much faster with ChaCha20, and say so.
      honorCipherOrder: false,
    },
    createApp(session),
  );
  server.maxConnections = MAX_CONNECTIONS;

  let stopped: Promise<void> | null = null;
  const stop = () => {
    stopped ??= (async () => {
      session.end();
      // Give the goodbye message a moment to leave.
      await new Promise((resolve) => setTimeout(resolve, 200));
      await io.close();
      server.closeAllConnections();
      onStop();
    })();
    return stopped;
  };
  const io = createSocketServer(server, session, () => void stop());
  return { server, session, stop };
}
