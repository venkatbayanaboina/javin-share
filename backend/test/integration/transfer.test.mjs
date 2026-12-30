import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { after, before, describe, it } from 'node:test';
import { config } from '../../src/config.ts';
import { sha256, startFileShare, storedFiles, until, wait } from '../helpers/fileshare.mjs';

const MB = 1024 * 1024;
const file = (name, size, type) => ({ name, data: crypto.randomBytes(size), type });

describe('transfer', () => {
  let share, host, phone, tablet;
  before(async () => {
    share = await startFileShare();
    host = await share.host('Mac');
    phone = await share.guest('Phone');
    tablet = await share.guest('Tablet');
  });
  after(() => share.close());

  const arrived = (browser, { files }, contents) =>
    until(() => files.every((f) => browser.received.has(f.id)), 'files', 15_000).then(() =>
      files.forEach((f, i) =>
        assert.equal(sha256(browser.received.get(f.id)), sha256(contents[i].data)),
      ),
    );

  it('sends several files to several devices with one question', async () => {
    const contents = [
      file('one.bin', 3 * MB + 17),
      file('two.jpg', 100, 'image/jpeg'),
      file('empty.txt', 0),
      file('big.bin', 40 * MB),
    ];
    const offer = await host.offer(contents);
    await Promise.all([phone.answerOffer(), tablet.answerOffer()]);
    await Promise.all([arrived(phone, offer, contents), arrived(tablet, offer, contents)]);
    await host.status(offer.transferId, 'done');
    await until(() => storedFiles().length === 0, 'files to be deleted');
    const { files } = host.transfers.get(offer.transferId);
    assert.ok(files.every((f) => f.status === 'gone' && f.uploaded === f.size));
    assert.ok(files.every((f) => f.received[phone.id] === f.size));
  });

  it('delivers bytes before the upload has finished', async () => {
    const data = crypto.randomBytes(4 * MB);
    phone.passive = host.passive = true;
    const offer = await host.offer([{ name: 'live.bin', data }]);
    tablet.answerOffer(false);
    await phone.answerOffer();
    const { fileId, url } = await until(() =>
      phone.downloads.find((d) => d.fileId === offer.files[0].id),
    );
    const upload = host.openUpload(fileId, 0, data.length);
    upload.write(data.subarray(0, 2 * MB));
    const res = await phone.request(url);
    const reader = res.body.getReader();
    let got = 0;
    while (got < 2 * MB) got += (await reader.read()).value.length;
    assert.equal(got, 2 * MB);
    upload.end(data.subarray(2 * MB));
    for (let part; !(part = await reader.read()).done; ) got += part.value.length;
    assert.equal(got, data.length);
    phone.passive = host.passive = false;
    await host.status(offer.transferId, 'done');
  });

  it('continues an upload that broke off, while the receiver waits', async () => {
    const data = crypto.randomBytes(6 * MB);
    host.passive = true;
    const offer = await host.offer([{ name: 'broken.bin', data }]);
    tablet.answerOffer(false);
    await phone.answerOffer();
    const { id } = offer.files[0];
    await until(() => host.uploads.some((u) => u.fileId === id));

    const broken = host.openUpload(id, 0, data.length);
    broken.write(data.subarray(0, 2 * MB + 5));
    const url = `/api/files/${id}`;
    const status = async () => (await host.request(url)).json();
    await until(async () => (await status()).bytesReceived === 2 * MB + 5);
    broken.destroy();

    const wrong = await host.upload(id, 7);
    assert.equal(wrong.status, 409);
    const { bytesReceived } = await wrong.json();
    assert.equal(bytesReceived, 2 * MB + 5);
    const done = await host.upload(id, bytesReceived);
    assert.equal((await done.json()).complete, true);
    assert.equal((await status()).complete, true);
    await arrived(phone, offer, [{ data }]);
    host.passive = false;
  });

  it('continues a download from any byte and counts it as received', async () => {
    const data = crypto.randomBytes(MB);
    phone.passive = true;
    const offer = await host.offer([{ name: 'range.bin', data }]);
    tablet.answerOffer(false);
    await phone.answerOffer();
    const { id } = offer.files[0];
    const { url } = await until(() => phone.downloads.find((d) => d.fileId === id));
    await host.status(offer.transferId, 'done');

    const beyond = await phone.request(url, { headers: { range: `bytes=${2 * MB}-` } });
    assert.equal(beyond.status, 416);
    const first = await phone.request(url, {
      headers: { range: 'bytes=0-999', 'accept-encoding': 'gzip' },
    });
    assert.equal(first.status, 206);
    // Compressed bytes would neither match the range nor the size of the file.
    assert.equal(first.headers.get('content-encoding'), null);
    const start = Buffer.from(await first.arrayBuffer());
    const rest = await phone.request(url, {
      headers: { range: 'bytes=1000-', 'if-range': first.headers.get('etag') },
    });
    const end = Buffer.from(await rest.arrayBuffer());
    assert.equal(sha256(Buffer.concat([start, end])), sha256(data));
    phone.passive = false;
    await until(() => storedFiles().length === 0, 'the file to be deleted');
  });

  it('gives files only to devices that accepted, and takes them only from the sender', async () => {
    const data = crypto.randomBytes(5000);
    phone.passive = true;
    const offer = await host.offer([{ name: 'private.bin', data }]);
    await tablet.answerOffer(false);
    await phone.answerOffer();
    const { id } = offer.files[0];
    await until(() => phone.downloads.some((d) => d.fileId === id));

    const as = (browser, device) =>
      browser.request(`/api/files/${id}/download?device=${device.id}`);
    assert.equal((await as(tablet, tablet)).status, 404);
    assert.equal((await as(tablet, phone)).status, 403);
    assert.equal((await as(share.newBrowser(), phone)).status, 403);
    assert.equal((await tablet.request(`/api/files/${id}`)).status, 404);
    assert.equal((await tablet.upload(id, 0, Buffer.from('evil'))).status, 404);
    assert.equal((await tablet.upload('never-offered', 0, Buffer.from('x'))).status, 404);
    // Someone else cannot offer a file under the same id either.
    const copy = await tablet.socket.emitWithAck('offer', {
      files: [{ id, name: 'x', size: 4 }],
    });
    assert.equal(copy.ok, false);

    phone.passive = false;
    const res = await as(phone, phone);
    assert.equal(sha256(Buffer.from(await res.arrayBuffer())), sha256(data));
  });

  it('never serves a type that a browser would run', async () => {
    const offer = await host.offer([
      file('page.html', 10, 'text/html'),
      file('a.svg', 10, 'image/svg+xml'),
    ]);
    tablet.answerOffer(false);
    phone.passive = true;
    await phone.answerOffer();
    for (const { id } of offer.files) {
      const { url } = await until(() => phone.downloads.find((d) => d.fileId === id));
      const res = await phone.request(url);
      assert.equal(res.headers.get('content-type'), 'application/octet-stream');
      assert.match(res.headers.get('content-disposition'), /^attachment/);
      await res.arrayBuffer();
    }
    phone.passive = false;
  });

  it('refuses more bytes than were offered', async () => {
    host.passive = true;
    const offer = await host.offer([file('small.bin', 10)]);
    tablet.answerOffer(false);
    await phone.answerOffer();
    const { id } = offer.files[0];
    await until(() => host.uploads.some((u) => u.fileId === id));
    assert.equal((await host.upload(id, 0, Buffer.alloc(11))).status, 413);
    // Without a length nobody knows how much is coming.
    const chunked = await host.request(`/api/files/${id}`, {
      method: 'POST',
      duplex: 'half',
      body: new Blob([Buffer.alloc(11)]).stream(),
    });
    assert.equal(chunked.status, 400);
    host.passive = false;
    await host.upload(id);
    await host.status(offer.transferId, 'done');
  });

  it('starts without those who have not answered, who can still join in', async () => {
    const data = crypto.randomBytes(2 * MB);
    host.passive = true;
    const offer = await host.offer([{ name: 'late.bin', data }]);
    await phone.answerOffer();
    await until(() =>
      host.transfers.get(offer.transferId).receivers.some((r) => r.answer === 'accepted'),
    );
    host.socket.emit('start-now', { transferId: offer.transferId });
    await host.status(offer.transferId, 'sending');
    await tablet.answerOffer();
    await until(() => tablet.downloads.some((d) => d.fileId === offer.files[0].id));
    host.passive = false;
    await host.upload(offer.files[0].id);
    await Promise.all([arrived(phone, offer, [{ data }]), arrived(tablet, offer, [{ data }])]);
  });

  it('ends an offer that everyone declines', async () => {
    const offer = await host.offer([file('no.bin', 10)]);
    await Promise.all([phone.answerOffer(false), tablet.answerOffer(false)]);
    await host.status(offer.transferId, 'declined');
    assert.equal((await host.upload(offer.files[0].id)).status, 410);
  });

  it('stops for everyone when the sender cancels, and for one when a receiver does', async () => {
    host.passive = true;
    const offer = await host.offer([file('stop.bin', MB), file('stop2.bin', MB)]);
    await Promise.all([phone.answerOffer(), tablet.answerOffer()]);
    await host.status(offer.transferId, 'sending');
    phone.socket.emit('cancel', { transferId: offer.transferId });
    await until(() => phone.answerIn(phone.transfers.get(offer.transferId)) === 'stopped');
    assert.equal(tablet.transfers.get(offer.transferId).status, 'sending');
    host.socket.emit('cancel', { transferId: offer.transferId });
    await tablet.status(offer.transferId, 'cancelled');
    await until(() => storedFiles().length === 0);
    host.passive = false;
  });

  it('lets another device send at the same time', async () => {
    const [a, b] = [file('a.bin', 5 * MB), file('b.bin', 5 * MB)];
    const [fromHost, fromPhone] = await Promise.all([host.offer([a]), phone.offer([b])]);
    await Promise.all([
      phone.answerOffer(),
      host.answerOffer(),
      tablet
        .answerOffer()
        .then(() => wait(20))
        .then(() => tablet.answerOffer()),
    ]);
    await Promise.all([
      arrived(phone, fromHost, [a]),
      arrived(tablet, fromHost, [a]),
      arrived(host, fromPhone, [b]),
      arrived(tablet, fromPhone, [b]),
    ]);
  });

  it('repeats missed requests after a lost connection', async () => {
    host.passive = phone.passive = true;
    const data = crypto.randomBytes(MB);
    const offer = await host.offer([{ name: 'again.bin', data }]);
    tablet.answerOffer(false);
    await phone.answerOffer();
    const { id } = offer.files[0];
    const asked = (list) => list.filter((r) => r.fileId === id).length;
    await until(() => asked(host.uploads) === 1 && asked(phone.downloads) === 1);
    host.close();
    phone.close();
    await until(() => tablet.devices.filter((d) => !d.online).length === 2);
    host.passive = phone.passive = false;
    await Promise.all([host.join('Mac'), phone.join('Phone')]);
    await arrived(phone, offer, [{ data }]);
  });
});

describe('many files', () => {
  it('hands a receiver a few files at a time and never loses one', async () => {
    const share = await startFileShare();
    const [host, phone] = [await share.host(), await share.guest('Phone')];
    phone.passive = true;
    const contents = Array.from({ length: 60 }, (_, i) => file(`photo ${i}.jpg`, 2000 + i));
    const offer = await host.offer(contents);
    await phone.answerOffer();
    await host.status(offer.transferId, 'done');
    // Everything is uploaded, but only three downloads have been requested.
    await wait(50);
    assert.equal(phone.downloads.length, 3);
    phone.passive = false;
    for (const request of phone.downloads.slice(0, 3)) await phone.download(request);
    await until(() => phone.received.size === 60, 'all files');
    offer.files.forEach((f, i) =>
      assert.equal(sha256(phone.received.get(f.id)), sha256(contents[i].data)),
    );
    await until(() => storedFiles().length === 0);
    await share.close();
  });

  it('keeps a queued file until its turn, and goes on after cancelled ones', async () => {
    const before = config.transfer.resumeWindowMs;
    config.transfer.resumeWindowMs = 200;
    const share = await startFileShare();
    const [host, phone] = [await share.host(), await share.guest('Phone')];
    phone.passive = true;
    const data = crypto.randomBytes(1000);
    const offer = await host.offer(Array.from({ length: 5 }, (_, i) => ({ name: `${i}`, data })));
    await phone.answerOffer();
    await host.status(offer.transferId, 'done');
    // The first three are never fetched and expire. The other two then get their turn.
    await until(() => phone.downloads.length === 5);
    for (const request of phone.downloads.slice(3)) {
      assert.equal((await phone.download(request)).status, 200);
    }
    assert.equal((await phone.download(phone.downloads[0])).status, 404);
    config.transfer.resumeWindowMs = before;
    await share.close();
  });
});

describe('transfer limits', () => {
  it('passes files through memory when the disk is too full', async () => {
    const before = config.transfer.minFreeBytes;
    config.transfer.minFreeBytes = Number.MAX_SAFE_INTEGER;
    const share = await startFileShare();
    const [host, phone] = [await share.host(), await share.guest('Phone')];
    const data = crypto.randomBytes(20 * MB);
    const offer = await host.offer([{ name: 'memory.bin', data }]);
    await phone.answerOffer();
    await until(() => phone.received.has(offer.files[0].id), 'the file', 15_000);
    assert.equal(sha256(phone.received.get(offer.files[0].id)), sha256(data));
    await until(() => storedFiles().length === 0, 'files to be deleted');

    config.transfer.memoryWhenDiskFull = false;
    const refused = await host.offer([{ name: 'memory.bin', data }]);
    assert.equal(refused.ok, false);
    config.transfer.memoryWhenDiskFull = true;
    config.transfer.minFreeBytes = before;
    await share.close();
  });

  it('gives up when the sender does not come back, and tells the receiver', async () => {
    const before = config.transfer.resumeWindowMs;
    config.transfer.resumeWindowMs = 150;
    const share = await startFileShare();
    const [host, phone] = [await share.host(), await share.guest('Phone')];
    host.passive = true;
    const offer = await host.offer([file('gone.bin', 1000)]);
    await phone.answerOffer();
    const { reason } = await phone.status(offer.transferId, 'failed');
    assert.match(reason, /did not come back/);
    await until(() => storedFiles().length === 0, 'files to be deleted');
    config.transfer.resumeWindowMs = before;
    await share.close();
  });

  it('answers for devices that do not', async () => {
    const before = config.answerWindowMs;
    config.answerWindowMs = 150;
    const share = await startFileShare();
    const [host, phone] = [await share.host(), await share.guest('Phone')];
    const offer = await host.offer([file('ignored.bin', 1000)]);
    await phone.status(offer.transferId, 'declined');
    config.answerWindowMs = before;
    await share.close();
  });

  it('tells everyone when the host ends the session', async () => {
    const share = await startFileShare();
    const [host, phone] = [await share.host(), await share.guest('Phone')];
    const closed = once(share.server, 'close');
    host.socket.emit('end-session');
    await until(() => phone.events.some(([event]) => event === 'ended'));
    await closed;
    await share.close();
  });
});
