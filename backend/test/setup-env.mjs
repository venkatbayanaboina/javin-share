import path from 'node:path';

Object.assign(process.env, {
  UPLOADS_DIR: path.join(import.meta.dirname, '..', 'uploads-test', String(process.pid)),
  OPEN_BROWSER: 'false',
  CUSTOM_HOST: 'share.test.local',
  // The tests run against the real HTTPS server with a certificate made for them.
  NODE_TLS_REJECT_UNAUTHORIZED: '0',
  NODE_NO_WARNINGS: '1',
});
process.removeAllListeners('warning');
