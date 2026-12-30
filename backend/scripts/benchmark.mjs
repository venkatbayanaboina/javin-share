/**
 * How fast the server passes files on, without Wi-Fi in between.
 *
 *   npm run benchmark              500 MB in the large files
 *   npm run benchmark -- 2000      2 GB
 *
 * Senders and receivers run in this same process, so the server alone is faster than this.
 */
import crypto from 'node:crypto';
import https from 'node:https';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { startFileShare, until } from '../test/helpers/fileshare.mjs';

const MB = 1024 * 1024;
const largeMb = Number(process.argv[2]) || 500;
const chunk = crypto.randomBytes(MB);

function* megabytes(count) {
  for (let i = 0; i < count; i++) yield chunk;
}

async function receive(browser, { url }, onFirstByte) {
  const agent = new https.Agent({ keepAlive: false });
  const options = { headers: { cookie: browser.cookie }, agent };
  const res = await new Promise((resolve, reject) =>
    https.get(browser.base + url, options, resolve).on('error', reject),
  );
  let bytes = 0;
  const count = new Writable({
    write(data, _encoding, done) {
      if (bytes === 0) onFirstByte();
      bytes += data.length;
      done();
    },
  });
  await pipeline(res, count);
  return bytes;
}

async function measure(label, { files, sizeMb, receivers }) {
  const share = await startFileShare();
  const host = await share.host();
  host.passive = true;
  const guests = [];
  for (let i = 0; i < receivers; i++) guests.push(await share.guest(`Receiver ${i + 1}`));

  let received = 0;
  let firstByteAt = 0;
  let failure = null;
  const start = performance.now();
  for (const guest of guests) {
    guest.passive = true;
    guest.socket.on('download', (request) => {
      receive(guest, request, () => (firstByteAt ||= performance.now())).then(
        (bytes) => (received += bytes),
        (err) => (failure = err),
      );
    });
  }
  host.socket.on('upload', ({ fileId, offset }) => {
    Readable.from(megabytes(sizeMb)).pipe(host.openUpload(fileId, offset, sizeMb * MB));
  });

  const cpu = process.cpuUsage();
  const contents = Array.from({ length: files }, (_, i) => ({ name: `${i}`, size: sizeMb * MB }));
  await host.offer(contents);
  await Promise.all(guests.map((guest) => guest.answerOffer()));
  const expected = files * sizeMb * MB * receivers;
  await until(
    () => {
      if (failure) throw failure;
      return received === expected;
    },
    'all files',
    300_000,
  );
  const seconds = (performance.now() - start) / 1000;
  const { user, system } = process.cpuUsage(cpu);
  console.log(
    `${label.padEnd(34)} ${seconds.toFixed(2).padStart(6)} s  ` +
      `${Math.round((files * sizeMb) / seconds)
        .toString()
        .padStart(5)} MB/s to each  ` +
      `first byte ${Math.round(firstByteAt - start)} ms  ` +
      `CPU ${((user + system) / 1e6).toFixed(1)} s`,
  );
  await share.close();
}

await measure(`1 file of ${largeMb} MB, 1 receiver`, { files: 1, sizeMb: largeMb, receivers: 1 });
await measure(`1 file of ${largeMb} MB, 4 receivers`, { files: 1, sizeMb: largeMb, receivers: 4 });
await measure('10 files of 1 MB, 1 receiver', { files: 10, sizeMb: 1, receivers: 1 });
await measure('200 files of 1 MB, 1 receiver', { files: 200, sizeMb: 1, receivers: 1 });
await measure('200 files of 1 MB, 4 receivers', { files: 200, sizeMb: 1, receivers: 4 });
process.exit();
