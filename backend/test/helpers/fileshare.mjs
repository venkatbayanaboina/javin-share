import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { io } from 'socket.io-client';
import { config } from '../../src/config.ts';
import { setLogLevel } from '../../src/logger.ts';
import { createFileShare } from '../../src/server.ts';

setLogLevel('error');

function createCertificate() {
  const dir = config.uploadsDir;
  fs.mkdirSync(dir, { recursive: true });
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  const options =
    '-x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=localhost';
  execFileSync('openssl', ['req', ...options.split(' '), '-keyout', key, '-out', cert], {
    stdio: 'ignore',
  });
  const tls = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(key);
  fs.rmSync(cert);
  return tls;
}

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, what = 'condition', ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(10);
  }
}

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
export const storedFiles = () => fs.readdirSync(config.uploadsDir);

/** A running server and the browsers that use it. */
export async function startFileShare() {
  const share = createFileShare(createCertificate());
  share.server.listen(0, '127.0.0.1');
  await once(share.server, 'listening');
  const base = `https://localhost:${share.server.address().port}`;
  const browsers = [];

  const newBrowser = () => {
    const browser = new Browser(base);
    browsers.push(browser);
    return browser;
  };
  return {
    ...share,
    base,
    newBrowser,
    async host(name = 'Host') {
      const browser = newBrowser();
      await browser.post('/api/session');
      await browser.join(name);
      return browser;
    },
    async guest(name) {
      const browser = newBrowser();
      await browser.post('/api/join', { pin: share.session.currentPin().pin });
      await browser.join(name);
      return browser;
    },
    async close() {
      for (const browser of browsers) browser.close();
      await share.stop();
      fs.rmSync(config.uploadsDir, { recursive: true, force: true });
    },
  };
}

/** Does what the page does, without the page. */
export class Browser {
  cookie = '';
  id = `device-${crypto.randomUUID().slice(0, 8)}`;
  devices = [];
  transfers = new Map();
  /** fileId -> what arrived */
  received = new Map();
  uploads = [];
  downloads = [];
  events = [];
  /** Set to stop answering `upload` and `download` by itself. */
  passive = false;
  #files = new Map();

  constructor(base) {
    this.base = base;
  }

  async request(url, options = {}) {
    const res = await fetch(this.base + url, {
      redirect: 'manual',
      ...options,
      headers: { cookie: this.cookie, ...options.headers },
    });
    const [cookie] = res.headers.getSetCookie();
    if (cookie) this.cookie = cookie.split(';')[0];
    return res;
  }

  post(url, body = {}) {
    return this.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** Opens a socket, or rejects when the server refuses it. */
  openSocket(headers = {}) {
    const socket = io(this.base, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      rejectUnauthorized: false,
      extraHeaders: { cookie: this.cookie, ...headers },
    });
    return new Promise((resolve, reject) => {
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', reject);
    });
  }

  async join(name = 'Device', id = this.id) {
    this.name = name;
    this.id = id;
    const socket = await this.openSocket();
    this.socket = socket;
    socket.onAny((event, ...args) => this.events.push([event, ...args]));
    socket.on('devices', (devices) => (this.devices = devices));
    socket.on('transfer', (t) => this.transfers.set(t.id, t));
    socket.on('transfer-file', ({ transferId, file }) => this.#setFile(transferId, file));
    socket.on('progress', ({ transferId, fileId, uploaded, received }) => {
      const file = this.transfers.get(transferId)?.files.find((f) => f.id === fileId);
      if (file) this.#setFile(transferId, { ...file, uploaded, received });
    });
    socket.on('upload', (request) => {
      this.uploads.push(request);
      if (!this.passive) void this.upload(request.fileId, request.offset);
    });
    socket.on('download', (request) => {
      this.downloads.push(request);
      if (!this.passive) void this.download(request).catch(() => {});
    });
    const answer = await socket.emitWithAck('join', { deviceId: id, name, kind: 'phone' });
    if (answer.ok) {
      this.devices = answer.state.devices;
      this.transfers = new Map(answer.state.transfers.map((t) => [t.id, t]));
    }
    return answer;
  }

  #setFile(transferId, file) {
    const transfer = this.transfers.get(transferId);
    if (!transfer) return;
    const files = transfer.files.map((f) => (f.id === file.id ? file : f));
    this.transfers.set(transferId, { ...transfer, files });
  }

  async offer(contents) {
    const files = contents.map(({ name, data, size, type }) => {
      const id = `f-${crypto.randomUUID()}`;
      this.#files.set(id, data);
      return { id, name, size: size ?? data.length, type };
    });
    const answer = await this.socket.emitWithAck('offer', { files });
    return { ...answer, files };
  }

  /** Waits for the next offer to this device and answers it. */
  async answerOffer(accept = true) {
    const transfer = await until(
      () => [...this.transfers.values()].find((t) => this.answerIn(t) === 'pending'),
      'an offer',
    );
    this.socket.emit('answer', { transferId: transfer.id, accept });
    return transfer.id;
  }

  answerIn(transfer) {
    return transfer.receivers.find((r) => r.id === this.id)?.answer;
  }

  upload(fileId, offset = 0, data = this.#files.get(fileId).subarray(offset)) {
    return this.request(`/api/files/${fileId}`, {
      method: 'POST',
      headers: { 'x-upload-offset': String(offset) },
      body: data,
    });
  }

  /** Starts an upload whose body is written by the test. */
  openUpload(fileId, offset, length) {
    const req = https.request(`${this.base}/api/files/${fileId}`, {
      method: 'POST',
      headers: { cookie: this.cookie, 'content-length': length, 'x-upload-offset': offset },
      agent: false,
    });
    req.on('error', () => {});
    return req;
  }

  async download({ fileId, url }, headers = {}) {
    const res = await this.request(url, { headers });
    if (!res.ok) return res;
    this.received.set(fileId, Buffer.from(await res.arrayBuffer()));
    return res;
  }

  status(transferId, status) {
    return until(
      () => this.transfers.get(transferId)?.status === status && this.transfers.get(transferId),
      `transfer to be ${status}, not ${this.transfers.get(transferId)?.status}`,
    );
  }

  close() {
    this.socket?.disconnect();
  }
}
