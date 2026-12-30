import fs from 'node:fs';
import path from 'node:path';
import open from 'open';
import { config } from './config.ts';
import { logger, setLogLevel } from './logger.ts';
import { createFileShare } from './server.ts';
import { pageUrl } from './session/invite.ts';
import { startMdnsResponder } from './mdns.ts';
import { deleteLeftoverFiles } from './transfer/relay.ts';
import { getLocalIP } from './utils/network.ts';

setLogLevel(config.logLevel);
fs.mkdirSync(config.uploadsDir, { recursive: true, mode: 0o700 });

function readTls() {
  try {
    return {
      key: fs.readFileSync(path.join(config.certsDir, 'key.pem')),
      cert: fs.readFileSync(path.join(config.certsDir, 'cert.pem')),
    };
  } catch {
    logger.error(
      `No certificate found in ${config.certsDir}. Start the app once with the launcher for ` +
        'your system in the launchers folder, which creates one.',
    );
    process.exit(1);
  }
}

const { server, stop } = createFileShare(readTls(), () => {
  mdns?.destroy();
  deleteLeftoverFiles();
  logger.info('JAVIN FileShare has stopped.');
  process.exit();
});
const mdns = startMdnsResponder(config.customHost, getLocalIP(), logger);

process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
// A forgotten error must neither end everyone's transfers without a word nor leave files behind.
process.on('unhandledRejection', (reason) => logger.error('Unexpected error:', reason));
process.on('uncaughtException', (err) => {
  logger.error('Stopping after an unexpected error:', err);
  process.exitCode = 1;
  void stop();
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  logger.error(`Port ${config.port} is in use. Is JAVIN FileShare already running?`);
  process.exit(1);
});

server.listen(config.port, config.host, async () => {
  // Only now: a second copy that could not get the port must not delete files in use.
  deleteLeftoverFiles();
  const url = pageUrl(config.customHost || getLocalIP());
  logger.info(`JAVIN FileShare is running on ${url}`);
  if (!config.openBrowser) return;
  // Works without the network, and does not depend on other devices finding this one by name.
  await open(pageUrl('localhost')).catch((err) =>
    logger.info(`Could not open the browser: ${err.message}`),
  );
});
