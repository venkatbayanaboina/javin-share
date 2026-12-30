import assert from 'node:assert/strict';
import { it } from 'node:test';
import { requestedRange } from '../../src/transfer/http-range.ts';
import { isLocalRequest } from '../../src/utils/request.ts';

it('recognises the host computer by its connection, never by a header', () => {
  const from = (remoteAddress, forwarded) => ({
    socket: { remoteAddress },
    headers: { 'x-forwarded-for': forwarded },
  });
  assert.equal(isLocalRequest(from('127.0.0.1')), true);
  assert.equal(isLocalRequest(from('::ffff:127.0.0.1')), true);
  assert.equal(isLocalRequest(from('203.0.113.9', '127.0.0.1')), false);
  assert.equal(isLocalRequest(from(undefined, '127.0.0.1')), false);
});

it('reads ranges, and sends the whole file when it cannot', () => {
  const range = (header) => requestedRange({ headers: { range: header } }, 100);
  assert.deepEqual(range('bytes=10-19'), { start: 10, end: 20, partial: true });
  assert.deepEqual(range('bytes=90-500'), { start: 90, end: 100, partial: true });
  assert.deepEqual(range('bytes=-30'), { start: 70, end: 100, partial: true });
  for (const header of ['bytes=100-', 'bytes=20-10', 'bytes=-0']) assert.equal(range(header), null);
  for (const header of [undefined, 'bytes=abc-', 'bytes=-', 'bytes=-5-9', 'bytes=0-1,5-6']) {
    assert.deepEqual(range(header), { start: 0, end: 100, partial: false });
  }
});
