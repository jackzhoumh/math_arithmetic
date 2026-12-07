import { bytesToHex } from '@noble/hashes/utils.js';
import { passwordVerifier } from '../../base/crypto.ts';
import { browserCache } from '../../base/browser-cache.ts';
import { passwordKey } from '../../base/backup-storage.ts';

export const maxPasswordLength = 10;
export const passwordLength = (text: string) => Array.from(text).length;
export function validPassword(value: string) {
  const length = passwordLength(value);
  return length > 0 && length <= maxPasswordLength;
}

type Credential = { salt: string; verifier: string };
interface Store {
  getItem(key: typeof passwordKey): string | null | Promise<string | null>;
  setItem(key: typeof passwordKey, value: string): void | Promise<void>;
}

async function readCustomCredential(store: Store): Promise<Credential | null> {
  const raw = await store.getItem(passwordKey);
  if (raw === null) return null;
  const record = JSON.parse(raw);
  if (typeof record?.salt !== 'string' || typeof record.verifier !== 'string' ||
      !/^[a-f0-9]{32}$/.test(record.salt) || !/^[a-f0-9]{64}$/.test(record.verifier)) {
    throw new Error('本地保存的设置密码记录无效。');
  }
  return record;
}

export async function hasSettingsPassword(store: Store = browserCache) {
  return await readCustomCredential(store) !== null;
}

export function observePasswordPresence(onChange: (present: boolean | null) => void) {
  return browserCache.observePassword(onChange);
}

type PasswordCheck = 'ok' | 'not-configured' | 'invalid-length' | 'wrong-custom';

export async function verifySettingsPassword(input: string, store: Store = browserCache): Promise<PasswordCheck> {
  const record = await readCustomCredential(store);
  if (!record) return 'not-configured';
  if (!validPassword(input)) return 'invalid-length';
  return await passwordVerifier(input, record.salt) === record.verifier ? 'ok' : 'wrong-custom';
}

export async function unlock(password: string, store: Store = browserCache) {
  return await verifySettingsPassword(password, store) === 'ok';
}

export async function changePassword(password: string, store: Store = browserCache) {
  if (!validPassword(password)) throw new Error('密码长度须为 1～10 个字符。');
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const verifier = await passwordVerifier(password, salt);
  await store.setItem(passwordKey, JSON.stringify({ salt, verifier }));
}
