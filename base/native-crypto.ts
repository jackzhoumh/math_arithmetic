// The software-only build substitutes a module that has no reference to SubtleCrypto.
export function nativeCrypto(): SubtleCrypto | undefined {
  return globalThis.crypto?.subtle;
}
