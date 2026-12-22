import { bytesToHex } from '@noble/hashes/utils.js';
import { authenticate } from './crypto.ts';
import { configError } from '../components/exercise/config.ts';
import { passwordKey } from './backup-storage.ts';
import { parseNumber } from './math.ts';
import type { Copy, RecordKey } from './backup-storage.ts';

export interface Profile { v: 1; key: string; practice: boolean; passwordRevision: number; tag: string }
export interface Verified { raw: string; body: string; revision: number; base?: string | null }
const hex = (value: unknown, length: number) => typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value);
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const message = (kind: string, ...fields: unknown[]) => JSON.stringify(['four-operations.' + kind, 1, ...fields]);
export const newKey = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

export async function makeProfile(key: string, practice: boolean, passwordRevision: number): Promise<Profile> {
  const tag = await authenticate(key, message('profile', practice, passwordRevision));
  return { v: 1, key, practice, passwordRevision, tag };
}
export async function validProfile(p?: Profile) {
  if (p?.v !== 1 || Object.keys(p).length !== 5 || !hex(p.key, 64) || !hex(p.tag, 64) || typeof p.practice !== 'boolean' ||
      !Number.isSafeInteger(p.passwordRevision) || p.passwordRevision < 0) return false;
  return (await makeProfile(p.key, p.practice, p.passwordRevision)).tag === p.tag;
}

// Only genuine pre-authentication records enter this path, once per profile.
export function validLegacy(key: RecordKey, json: string) {
  try {
    const data = JSON.parse(json);
    if (!data || typeof data !== 'object' || Array.isArray(data) || 'integrity' in data) return false;
    if (key === passwordKey) return hex(data.salt, 32) && hex(data.verifier, 64);
    if ('points' in data || 'customPresets' in data || data.config?.presetName !== undefined || data.config?.hintDelayMs !== undefined) return false;
    const version = data.generatorVersion ?? 1, c = data.config;
    if (![1, 2, 3].includes(version) || !positive(data.group) || typeof data.seed !== 'string' || !data.seed ||
        configError(c) || ![c.lower.add, c.lower.mul, c.brackets, c.negative, c.calculator, c.scoring.batch, c.scoring.live].every(v => typeof v === 'boolean') ||
        !['value', 'parts'].includes(c.fractionScale) || !Array.isArray(data.entries) || data.entries.length !== c.count) return false;
    const input = (a: unknown) => Array.isArray(a) && [2, 3].includes(a.length) && a.every(s => typeof s === 'string');
    const mark = (m: unknown) => m === undefined || ['correct', 'wrong', 'blank', 'incomplete'].includes(String(m));
    return data.entries.every((e: Record<string, unknown>) => e && input(e.input) && (e.checked === undefined || input(e.checked)) &&
      (e.alternateFraction === undefined || input(e.alternateFraction)) && mark(e.first) && mark(e.latest) &&
      (e.waiting === undefined || typeof e.waiting === 'boolean'));
  } catch { return false; }
}

export async function seal(secret: string, key: RecordKey, body: string, revision: number): Promise<Verified> {
  const data = JSON.parse(body);
  const tag = await authenticate(secret, message('record', key, revision, data));
  return { body, revision, raw: JSON.stringify({ ...data, integrity: { v: 1, revision, tag } }) };
}

export async function openRecord(secret: string, key: RecordKey, raw: string): Promise<Verified | undefined> {
  let data;
  try { data = JSON.parse(raw); } catch { return; }
  if (!data || typeof data !== 'object') return;
  const { integrity, ...body } = data;
  if (key !== passwordKey && body.points !== undefined &&
      (typeof body.points !== 'string' || !parseNumber(body.points))) return;
  if (integrity?.v !== 1 || Object.keys(integrity).length !== 3 || !positive(integrity.revision) || !hex(integrity.tag, 64)) return;
  if (await authenticate(secret, message('record', key, integrity.revision, body)) !== integrity.tag) return;
  return { raw, revision: integrity.revision, body: JSON.stringify(body) };
}

export async function replica(secret: string, key: RecordKey, record: Verified, base: string | null): Promise<Copy> {
  const copy = { value: record.raw, time: record.revision, base };
  return { ...copy, tag: await authenticate(secret, message('copy', key, copy.time, base, copy.value)) };
}

export async function openCopy(secret: string, key: RecordKey, copy: Copy, primary: boolean, legacy: boolean) {
  if (!copy || typeof copy.value !== 'string') return;
  if (legacy) {
    if (!validLegacy(key, copy.value) || copy.tag !== undefined ||
        (!primary && (!Number.isSafeInteger(copy.time) || copy.time < 0 || copy.base != null && typeof copy.base !== 'string'))) return;
    return { ...await seal(secret, key, copy.value, Math.max(1, copy.time)), base: copy.base };
  }
  const record = await openRecord(secret, key, copy.value);
  if (!record) return;
  if (!primary && (copy.time !== record.revision || (copy.base !== null && typeof copy.base !== 'string') ||
    !hex(copy.tag, 64) || await authenticate(secret, message('copy', key, copy.time, copy.base, copy.value)) !== copy.tag)) return;
  return { ...record, base: copy.base };
}
