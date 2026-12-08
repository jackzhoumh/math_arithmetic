import test from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { changePassword, hasSettingsPassword, passwordLength, unlock, verifySettingsPassword } from './access.ts';

function fixture() {
  const data = new Map<string, string>();
  const store = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }
  };
  return { data, store };
}

test('custom passwords accept one and ten characters and persist only a salted verifier', async () => {
  const { data, store } = fixture();
  const ten = '题🌙A!42#xyz';
  assert.equal(passwordLength(ten), 10);
  await changePassword('学', store);
  assert.ok(await unlock('学', store));
  const first = JSON.parse([...data.values()][0]);
  await changePassword(ten, store);
  const second = JSON.parse([...data.values()][0]);
  assert.notEqual(second.salt, first.salt);
  assert.deepEqual(Object.keys(second).sort(), ['salt', 'verifier']);
  assert.equal(second.verifier, pbkdf2Sync(ten, Buffer.from(second.salt, 'hex'), 80000, 32, 'sha256').toString('hex'));
  assert.ok(await unlock(ten, store));
  assert.equal(await unlock('学', store), false);
  for (const invalid of ['', ten + '1']) {
    await assert.rejects(changePassword(invalid, store), /1～10/);
    assert.equal(await unlock(invalid, store), false);
  }
  assert.ok(await unlock(ten, store));
});

test('failed persistence preserves the previously working password', async () => {
  const { data, store } = fixture();
  await changePassword('previous', store);
  const before = [...data.entries()];
  const readOnly = { ...store, setItem() { throw new Error('Storage unavailable'); } };
  await assert.rejects(changePassword('next', readOnly), /Storage unavailable/);
  assert.deepEqual([...data.entries()], before);
  assert.ok(await unlock('previous', store));
  assert.equal(await unlock('next', store), false);
});

test('a fresh browser has no password record and checking access never creates one', async () => {
  const { data, store } = fixture();
  assert.equal(await hasSettingsPassword(store), false);
  for (const value of ['', '12345678', 'any-input']) {
    assert.equal(await verifySettingsPassword(value, store), 'not-configured');
  }
  assert.equal(data.size, 0);
});

test('setting a password enables exact verification including spaces and full-width digits', async () => {
  const { store } = fixture();
  await changePassword(' １２３４５６７８ ', store);
  assert.ok(await hasSettingsPassword(store));
  assert.equal(await verifySettingsPassword('', store), 'invalid-length');
  assert.equal(await verifySettingsPassword(' １２３４５６７８ ', store), 'ok');
  for (const value of ['１２３４５６７８', ' 12345678 ', '12345678']) {
    assert.equal(await verifySettingsPassword(value, store), 'wrong-custom');
  }
});

test('an existing v1 custom password stays active on upgrade; unreadable records stay protected', async () => {
  const { store } = fixture();
  const key = 'four-operations.settings-password.v1';
  const password = '旧密码🌙';
  const salt = '23'.repeat(16);
  const verifier = pbkdf2Sync(password, Buffer.from(salt, 'hex'), 80000, 32, 'sha256').toString('hex');
  const previous = JSON.stringify({ salt, verifier });
  store.setItem(key, previous);
  assert.ok(await hasSettingsPassword(store));
  assert.equal(await verifySettingsPassword('different', store), 'wrong-custom');
  assert.ok(await unlock(password, store));
  assert.equal(store.getItem(key), previous);
  store.setItem(key, '{}');
  await assert.rejects(hasSettingsPassword(store));
  await assert.rejects(verifySettingsPassword(password, store));
});
