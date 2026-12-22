import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes} from 'node:crypto';
import {section} from '../../build/release.mjs';
import {fromBase64, unpackXz} from './xz.ts';

test('native and portable Base64 conversion agree on padded and multi-buffer resources', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
  let calls = 0;
  try {
    for (const native of [true, false]) {
      Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, value: native ? (text: string) => {
        calls++;
        return new Uint8Array(Buffer.from(text, 'base64'));
      } : undefined });
      for (const size of [0, 1, 2, 3, 90001]) {
        const bytes = randomBytes(size);
        assert.deepEqual(Buffer.from(fromBase64(bytes.toString('base64'))), bytes);
      }
    }
    assert.equal(calls, 5);
  } finally {
    if (descriptor) Object.defineProperty(Uint8Array, 'fromBase64', descriptor);
    else Reflect.deleteProperty(Uint8Array, 'fromBase64');
  }
});

test('portable XZ consumes full multi-buffer sections and enforces CRC32, bounds and stream end', async () => {
  const raw = randomBytes(170000);
  const {data} = await section(raw);
  const packed = Buffer.from(data, 'base64');
  // Node has no release-injected WASM asset. The normal known-answer probe selects JS.
  assert.deepEqual(Buffer.from(await unpackXz(packed, raw.length)), raw);
  await assert.rejects(unpackXz(packed, raw.length - 1));
  await assert.rejects(unpackXz(packed, raw.length + 1));
  await assert.rejects(unpackXz(Buffer.concat([packed, packed]), raw.length));
  const truncated = Buffer.concat([packed.subarray(0, packed.length - 20), packed.subarray(-12)]);
  await assert.rejects(unpackXz(truncated, raw.length));
  const invalid = Buffer.from(packed);
  const index = packed.length - 12 - (packed.readUInt32LE(packed.length - 8) + 1) * 4;
  invalid[index - 1] ^= 1;
  await assert.rejects(unpackXz(invalid, raw.length), /CRC32/);
  assert.deepEqual(Buffer.from(await unpackXz(packed, raw.length)), raw);
});
