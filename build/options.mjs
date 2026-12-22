import {readFile} from 'node:fs/promises';

export async function webCryptoMode(args) {
  const {webCrypto} = JSON.parse(await readFile(new URL('../config/build-options.json', import.meta.url), 'utf8'));
  if (typeof webCrypto?.enabled !== 'boolean') throw new Error('webCrypto.enabled 必须为布尔值');
  const valid = ['--with-web-crypto', '--no-web-crypto'];
  if (args.some(flag => !valid.includes(flag)) || new Set(args).size > 1) {
    throw new Error('请选择一个构建参数 ' + valid.join(' 或 '));
  }
  return args.length ? args[0] === valid[0] : webCrypto.enabled;
}
