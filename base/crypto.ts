import { hmac } from '@noble/hashes/hmac.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { nativeCrypto } from './native-crypto.ts';

export const utf8 = (text: string) => new TextEncoder().encode(text);
type Bytes = Uint8Array<ArrayBuffer>;

async function withBackend(operation: (api: SubtleCrypto) => Promise<ArrayBuffer>, fallback: () => Uint8Array | Promise<Uint8Array>) {
  try {
    const api = nativeCrypto();
    if (api) return bytesToHex(new Uint8Array(await operation(api)));
  } catch (error) {
    if (!(error instanceof TypeError) && !['NotSupportedError', 'SecurityError', 'NotAllowedError'].includes((error as Error).name)) throw error;
  }
  return bytesToHex(await fallback());
}

export function digest512(bytes: Bytes) {
  return withBackend(api => api.digest('SHA-512', bytes), () => sha512(bytes));
}

let signingKey: { api: SubtleCrypto; hex: string; material: Promise<CryptoKey> } | undefined;
function hmacKey(api: SubtleCrypto, hex: string) {
  if (signingKey?.api === api && signingKey.hex === hex) return signingKey.material;
  const material = api.importKey('raw', Uint8Array.from(hexToBytes(hex)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  signingKey = { api, hex, material };
  void material.catch(() => { if (signingKey?.material === material) signingKey = undefined; });
  return material;
}

export function authenticate(keyHex: string, message: string) {
  const bytes = utf8(message);
  return withBackend(async api => api.sign('HMAC', await hmacKey(api, keyHex), bytes),
    () => hmac(sha256, hexToBytes(keyHex), bytes));
}

export function passwordVerifier(password: string, saltHex: string) {
  const bytes = utf8(password), salt = Uint8Array.from(hexToBytes(saltHex)), iterations = 80000;
  return withBackend(async api => {
    const key = await api.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
    return api.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  }, () => pbkdf2Async(sha256, bytes, salt, { c: iterations, dkLen: 32 }));
}
