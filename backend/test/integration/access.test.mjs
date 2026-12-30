import assert from 'node:assert/strict';
import tls from 'node:tls';
import { after, before, describe, it } from 'node:test';
import { config } from '../../src/config.ts';
import { startFileShare, until, wait } from '../helpers/fileshare.mjs';

describe('access', () => {
  let share;
  before(async () => (share = await startFileShare()));
  after(() => share.close());

  it('lets a device in only with the right PIN', async () => {
    const browser = share.newBrowser();
    await assert.rejects(browser.openSocket());
    const { pin } = share.session.currentPin();
    const wrong = await browser.post('/api/join', { pin: pin === '123456' ? '123457' : '123456' });
    assert.equal(wrong.status, 400);
    assert.equal(browser.cookie, '');

    assert.equal((await browser.post('/api/join', { pin })).status, 200);
    assert.equal((await browser.join('Phone')).ok, true);
  });

  it('sets a cookie that scripts and other websites cannot use', async () => {
    const { pin } = share.session.currentPin();
    const res = await share.newBrowser().post('/api/join', { pin });
    const cookie = res.headers.getSetCookie()[0];
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(part));
  });

  it('shows the PIN only to the host', async () => {
    const host = await share.host();
    const guest = await share.guest('Guest');
    assert.equal((await share.newBrowser().request('/api/invite')).status, 403);
    assert.equal((await guest.request('/api/invite')).status, 403);
    const invite = await (await host.request('/api/invite')).json();
    assert.equal(invite.pin, share.session.currentPin().pin);
    assert.ok(invite.expiresInMs > 0);
  });

  it('refuses sockets opened by other websites', async () => {
    const guest = await share.guest('Guest');
    await assert.rejects(guest.openSocket({ origin: 'https://evil.example' }));
    (await guest.openSocket({ origin: share.base })).disconnect();
  });

  it('refuses requests under a foreign host name', async () => {
    const ask = (host) =>
      new Promise((resolve) => {
        const { port } = share.server.address();
        const socket = tls.connect(port, '127.0.0.1', { rejectUnauthorized: false });
        socket.write(`GET /api/welcome HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        socket.once('data', (data) => resolve(Number(data.toString().split(' ')[1])));
      });
    assert.equal(await ask('evil.example'), 421);
    assert.equal(await ask('192.168.1.7:4000'), 200);
    assert.equal(await ask(config.customHost), 200);
  });

  it('does not let a member take the id of another device, even after it left', async () => {
    const host = await share.host();
    const guest = await share.guest('Guest');
    assert.equal((await guest.join('Fake', host.id)).ok, false);
    host.socket.emit('leave');
    await until(() => !share.session.devices().some((d) => d.id === host.id));
    const thief = await share.guest('Thief');
    assert.equal((await thief.join('Fake', host.id)).ok, false);
  });

  it('lets only the host remove devices, who then need the new PIN', async () => {
    const host = await share.host();
    const [guest, other] = [await share.guest('Guest'), await share.guest('Other')];
    const { pin } = share.session.currentPin();

    guest.socket.emit('remove-device', { deviceId: other.id });
    guest.socket.emit('end-session');
    await wait(50);
    assert.ok(other.socket.connected);

    host.socket.emit('remove-device', { deviceId: guest.id });
    await until(() => guest.events.some(([e, why]) => e === 'ended' && why.reason === 'removed'));
    await assert.rejects(guest.openSocket());
    assert.equal((await guest.post('/api/join', { pin })).status, 400);
    assert.ok(other.socket.connected);
  });

  it('survives malformed messages', async () => {
    const guest = await share.guest('Guest');
    const evil = { toString: null, valueOf: null };
    for (const event of ['join', 'rename', 'offer', 'answer', 'start-now', 'cancel', 'nonsense']) {
      for (const payload of [undefined, null, 5, 'x', [], evil]) {
        guest.socket.emit(event, payload, 5);
        guest.socket.emit(event, payload);
      }
      guest.socket.emit(event, { deviceId: evil, name: evil, files: [evil], transferId: evil });
    }
    guest.socket.emit('constructor', {});
    const answer = await guest.socket.emitWithAck('offer', { files: [null] });
    assert.equal(answer.ok, false);
    assert.equal((await guest.request('/api/v1/health')).status, 200);
  });

  it('keeps names short and in one line', async () => {
    const guest = await share.guest('Guest');
    guest.socket.emit('rename', { name: `a\nb\u202e${'x'.repeat(500)}` });
    const own = () => share.session.devices().find((d) => d.id === guest.id).name;
    await until(() => own() !== 'Guest');
    assert.equal(own().length, 40);
    assert.match(own(), /^a b x+$/);
  });

  it('limits the devices of one browser', async () => {
    const guest = await share.guest('Guest');
    const answers = [];
    for (let i = 0; i < 6; i++) answers.push((await guest.join('Tab', `tab-${i}`)).ok);
    assert.deepEqual(answers, [true, true, true, true, false, false]);
  });

  it('sends security headers and hides everything but the built app', async () => {
    const browser = share.newBrowser();
    const res = await browser.request('/api/welcome');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
    for (const url of ['/package.json', '/node_modules/react/package.json', '/src/main.tsx']) {
      assert.equal((await browser.request(url)).status, 404);
    }
    assert.equal((await browser.request('/join-pin.html')).headers.get('location'), '/');
  });

  it('never leaves its folders, whatever a request asks for', async () => {
    const guest = await share.guest('Guest');
    const device = `device=${guest.id}`;
    for (const id of ['..%2f..%2fcerts%2fkey.pem', '%2e%2e%2fkey.pem', '%00', 'a%5c..%5cb']) {
      assert.equal((await guest.request(`/api/files/${id}`)).status, 404);
      assert.equal((await guest.request(`/api/files/${id}/download?${device}`)).status, 404);
      assert.equal((await guest.upload(id, 0, Buffer.from('x'))).status, 404);
    }
    for (const id of ['../../x', 'a/b', '', 'x'.repeat(200), 7, null]) {
      const files = [{ id, name: 'x', size: 1 }];
      assert.equal((await guest.socket.emitWithAck('offer', { files })).ok, false);
    }
    for (const url of ['/..%2f..%2fbackend%2fcerts%2fkey.pem', '/assets/..%2f..%2fpackage.json']) {
      assert.ok([403, 404].includes((await guest.request(url)).status));
    }
  });

  it('answers broken requests without details', async () => {
    const res = await share.newBrowser().request('/api/join', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"pin":',
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Bad request' });
  });
});

describe('stopping', () => {
  it('does not wait for requests that never end', async () => {
    const share = await startFileShare();
    const { port } = share.server.address();
    const socket = tls.connect(port, '127.0.0.1', { rejectUnauthorized: false });
    socket.on('error', () => {});
    socket.write('POST /api/join HTTP/1.1\r\nHost: localhost\r\nContent-Length: 50\r\n\r\n{');
    await until(() => new Promise((resolve) => share.server.getConnections((_, n) => resolve(n))));
    await wait(50);
    const start = Date.now();
    await share.close();
    assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
  });
});

describe('PIN guessing', () => {
  it('does not believe a device that claims another address', async () => {
    const share = await startFileShare();
    const guess = (n) =>
      share.newBrowser().request('/api/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${n}` },
        body: '{"pin":"wrong"}',
      });
    for (let i = 0; i < config.pin.maxAttempts; i++) await guess(i);
    assert.equal((await guess(99)).status, 429);
    await share.close();
  });

  it('locks an address after too many wrong PINs', async () => {
    const share = await startFileShare();
    const browser = share.newBrowser();
    const statuses = [];
    for (let i = 0; i <= config.pin.maxAttempts; i++) {
      statuses.push((await browser.post('/api/join', { pin: 'wrong' })).status);
    }
    assert.deepEqual(statuses.slice(-2), [400, 429]);
    const { pin } = share.session.currentPin();
    assert.equal((await browser.post('/api/join', { pin })).status, 429);
    await share.close();
  });

  it('replaces the PIN when it expires and keeps the session', async (t) => {
    const share = await startFileShare();
    const guest = await share.guest('Guest');
    const { pin, expiresInMs } = share.session.currentPin();
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + expiresInMs + 1 });
    assert.equal(share.session.checkPin(pin), false);
    assert.equal(share.session.checkPin(share.session.currentPin().pin), true);
    assert.equal((await (await guest.request('/api/welcome')).json()).member, true);
    t.mock.timers.reset();
    await share.close();
  });
});
