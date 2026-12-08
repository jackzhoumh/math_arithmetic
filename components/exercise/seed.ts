import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { defaults, generationKey } from './config.ts';
import type { Config } from './config.ts';

export interface SeedEnvironment {
  os?: { name?: string; version?: string };
  cpu?: { architecture?: string; bitness?: string; logicalProcessors?: number };
  gpu?: string;
}

const wordRange = 2 ** 32;
const wordBuffer = new Uint32Array(1);
const randomWord = () => crypto.getRandomValues(wordBuffer)[0];
const random128 = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
const digest128 = (text: string) => sha256(new TextEncoder().encode(text)).subarray(0, 16);
const zeroSeed = '0'.repeat(32);
let pageSalt: string;

export function shuffleSeedFields<T>(fields: T[], drawWord = randomWord) {
  for (let remaining = fields.length; remaining > 1; remaining--) {
    // Only accept complete buckets so each swap index has exactly the same probability.
    const limit = wordRange - wordRange % remaining;
    let word: number;
    do { word = drawWord(); } while (word >= limit);
    const index = word % remaining;
    [fields[remaining - 1], fields[index]] = [fields[index], fields[remaining - 1]];
  }
  return fields;
}

export function newSeed(group: number, config: Config = defaults, environment: SeedEnvironment = {}) {
  pageSalt ??= random128();
  const rules = generationKey(config);
  let seed: string;
  do {
    const fields = Object.entries({
      random: random128(), salt: pageSalt, ...environment,
      time: [Date.now(), performance.now()], rules, group
    });
    seed = bytesToHex(digest128(JSON.stringify(shuffleSeedFields(fields))));
  } while (seed === zeroSeed);
  return seed;
}

const rotateLeft = (word: number, bits: number) => (word << bits) | (word >>> (32 - bits));

// xoshiro128** 1.1 by Blackman and Vigna: https://prng.di.unimi.it/xoshiro128starstar.c
export function seeded128(seed: string) {
  const bytes = /^[0-9a-f]{32}$/.test(seed) ? hexToBytes(seed) : digest128(seed);
  const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let a = words.getUint32(0), b = words.getUint32(4), c = words.getUint32(8), d = words.getUint32(12);
  if ((a | b | c | d) === 0) a = 1; // Explicit input can supply zero even though new groups never do.
  return () => {
    const result = Math.imul(rotateLeft(Math.imul(b, 5), 7), 9) >>> 0;
    const shift = b << 9;
    c ^= a;
    d ^= b;
    b ^= c;
    a ^= d;
    c ^= shift;
    d = rotateLeft(d, 11);
    return result / wordRange;
  };
}
