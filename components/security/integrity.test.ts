import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { authenticate, digest512, passwordVerifier, utf8 } from '../../base/crypto.ts';
import { makeProfile, openCopy, openRecord, replica, seal, validLegacy, validProfile } from '../../base/record-auth.ts';
import { practiceKey, passwordKey } from '../../base/backup-storage.ts';
import { defaults } from '../exercise/config.ts';

const secret = '42'.repeat(32), salt = '23'.repeat(16);
const saved = JSON.stringify({ config: { ...defaults, count: 10, hintDelayMs: undefined }, group: 2, seed: 'old group', entries: Array.from({ length: 10 }, () => ({ input: ['', ''] })) });

test('concurrent messages share one native key import and retry failed or changed keys', async () => {
  const original = Object.getOwnPropertyDescriptor(crypto, 'subtle'), real = crypto.subtle;
  let imports = 0, fail = true;
  const api = {
    async importKey(...args: Parameters<typeof real.importKey>) {
      imports++;
      if (fail) { fail = false; throw new DOMException('unavailable', 'NotSupportedError'); }
      return Reflect.apply(real.importKey, real, args);
    },
    sign: real.sign.bind(real)
  };
  try {
    Object.defineProperty(crypto, 'subtle', { configurable: true, value: api });
    for (const key of [secret, secret, salt, secret]) {
      const messages = ['a', 'b', 'c'];
      assert.deepEqual(await Promise.all(messages.map(m => authenticate(key, m))),
        messages.map(m => createHmac('sha256', Buffer.from(key, 'hex')).update(m).digest('hex')));
    }
    assert.equal(imports, 4);
  } finally {
    if (original) Object.defineProperty(crypto, 'subtle', original);
    else Reflect.deleteProperty(crypto, 'subtle');
  }
});

test('native and software backends match independent SHA-512, HMAC and 80000-round Unicode password vectors', async () => {
  const inherited = Object.getOwnPropertyDescriptor(crypto, 'subtle');
  const text = '练习 A🌙';
  try {
    for (const api of [crypto.subtle, undefined, {
      digest() { throw new DOMException('', 'NotSupportedError'); },
      importKey() { throw new DOMException('', 'NotSupportedError'); }
    }]) {
      Object.defineProperty(crypto, 'subtle', { configurable: true, value: api });
      assert.equal(await digest512(utf8(text)), createHash('sha512').update(text).digest('hex'));
      assert.equal(await authenticate(secret, text), createHmac('sha256', Buffer.from(secret, 'hex')).update(text).digest('hex'));
      assert.equal(await passwordVerifier(text, salt), pbkdf2Sync(text, Buffer.from(salt, 'hex'), 80000, 32, 'sha256').toString('hex'));
    }
  } finally { if (inherited) Object.defineProperty(crypto, 'subtle', inherited); else Reflect.deleteProperty(crypto, 'subtle'); }
});

test('profile, record type, key, revision and complete record contents are authenticated', async () => {
  const p = await makeProfile(secret, true, 42);
  assert.equal(await validProfile(p), true);
  assert.equal(await validProfile({ ...p, passwordRevision: 0 }), false);
  const r = await seal(secret, practiceKey, saved, 1700);
  assert.equal((await openRecord(secret, practiceKey, r.raw))?.body, saved);
  for (const [key, raw, profile] of [
    [passwordKey, r.raw, secret], [practiceKey, r.raw, '12'.repeat(32)], [practiceKey, saved, secret],
    [practiceKey, r.raw.replace('"revision":1700', '"revision":2000'), secret],
    [practiceKey, r.raw.replace('"group":2', '"group":3'), secret],
    [practiceKey, r.raw.replace('"input":["",""]', '"input":["1",""]'), secret]
  ] as const) assert.equal(await openRecord(profile, key, raw), undefined);
});

test('only structurally valid historical data migrates; modified replica selection metadata is rejected', async () => {
  assert.ok(validLegacy(practiceKey, saved));
  assert.equal(validLegacy(practiceKey, saved.replace('"count":10', '"count":10,"hintDelayMs":500')), false);
  const withPoints = JSON.stringify({ ...JSON.parse(saved), points: '-1.25' });
  assert.equal(validLegacy(practiceKey, withPoints), false);
  const withPresets = JSON.stringify({ ...JSON.parse(saved), config: { ...JSON.parse(saved).config, presetName: '口算' }, customPresets: [] });
  assert.equal(validLegacy(practiceKey, withPresets), false);
  const named = await seal(secret, practiceKey, withPresets, 126);
  assert.equal((await openRecord(secret, practiceKey, named.raw))?.body, withPresets);
  assert.equal(await openRecord(secret, practiceKey, named.raw.replace('口算', '专项')), undefined);
  assert.equal(await openRecord(secret, practiceKey, named.raw.replace('"customPresets":[]', '"customPresets":[{}]')), undefined);
  const balance = await seal(secret, practiceKey, withPoints, 127);
  assert.equal((await openRecord(secret, practiceKey, balance.raw))?.body, withPoints);
  assert.equal(await openRecord(secret, practiceKey, balance.raw.replace('-1.25', '8.25')), undefined);
  assert.equal(validLegacy(practiceKey, saved.replace('"count":10', '"count":9')), false);
  assert.equal(validLegacy(passwordKey, saved), false);
  const r = await seal(secret, practiceKey, saved, 125);
  assert.equal(validLegacy(practiceKey, r.raw), false);
  const copy = await replica(secret, practiceKey, r, null);
  assert.ok(await openCopy(secret, practiceKey, copy, false, false));
  for (const mutation of [{ base: 'changed' }, { time: 126 }, { tag: undefined }, { value: saved }]) {
    assert.equal(await openCopy(secret, practiceKey, { ...copy, ...mutation }, false, false), undefined);
  }
  assert.equal(await openCopy(secret, practiceKey, { value: saved, time: 0 }, true, false), undefined);
});
