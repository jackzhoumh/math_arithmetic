import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { Readable } from 'node:stream';
import { transform } from 'esbuild';
import { parse } from 'parse5';
import { kdocsCspComment, maskedAnchor } from '../base/release-shell.ts';
export { shellAnchor } from '../base/release-shell.ts';
import lzma from 'lzma-native';
import obfuscator from 'javascript-obfuscator';
import { privateCSS, privateJS } from './private-dom.mjs';

export async function webCryptoMode(args) {
  const { webCrypto } = JSON.parse(await readFile('config/build-options.json', 'utf8'));
  if (typeof webCrypto?.enabled !== 'boolean') throw new Error('webCrypto.enabled 必须为布尔值');
  const valid = ['--with-web-crypto', '--no-web-crypto'];
  if (args.some(flag => !valid.includes(flag)) || new Set(args).size > 1) throw new Error('请选择一个构建参数 ' + valid.join(' 或 '));
  return args.length ? args[0] === valid[0] : webCrypto.enabled;
}

export function protectSources(root, native) {
  return { name: 'protect-owned-sources', setup(api) {
    if (!native) {
      api.onResolve({ filter: /^\.\/native-crypto\.ts$/ }, () => ({ path: 'software', namespace: 'crypto-mode' }));
      api.onLoad({ filter: /.*/, namespace: 'crypto-mode' }, () => ({ contents: 'export function nativeCrypto() { return undefined }' }));
    }
    api.onLoad({ filter: /[\\/]practice[\\/]webui[\\/]style\.css$/ }, async file => ({
      contents: privateCSS(await readFile(file.path, 'utf8')), loader: 'css'
    }));
    api.onLoad({ filter: /\.(?:ts|tsx|js)$/ }, async file => {
      const name = path.relative(root, file.path).split(path.sep).join('/');
      if (!/^(base|components|practice)\//.test(name)) return;
      const loader = path.extname(name).slice(1);
      const { code } = await transform(await readFile(file.path, 'utf8'), { loader, jsx: 'automatic', format: 'esm', target: 'es2022' });
      const input = /^(practice\/(app|webui))\//.test(name) ? privateJS(code) : code;
      const result = obfuscator.obfuscate(input, {
        seed: 41026, target: 'browser-no-eval', ignoreImports: true, compact: true, simplify: false,
        identifierNamesGenerator: 'mangled-shuffled', identifiersPrefix: 'o' + createHash('sha256').update(name).digest('hex').slice(0, 6),
        stringArray: true, stringArrayThreshold: 0.45, stringArrayRotate: false, stringArrayShuffle: false,
        stringArrayCallsTransform: false, stringArrayWrappersCount: 1, stringArrayEncoding: [],
        deadCodeInjection: false, controlFlowFlattening: false, selfDefending: false, debugProtection: false
      });
      return { contents: result.getObfuscatedCode(), resolveDir: path.dirname(file.path), loader: 'js' };
    });
  }};
}

export const sha = (data, algorithm = 'sha512', encoding = 'hex') => createHash(algorithm).update(data).digest(encoding);

export async function section(source) {
  const bytes = Buffer.from(source);
  const stream = Readable.from([bytes]).pipe(lzma.createStream('easyEncoder', { preset: 6, check: lzma.CHECK_CRC32, synchronous: true }));
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const packed = Buffer.concat(chunks);
  return { data: packed.toString('base64'), info: { bytes: bytes.length, sha512: sha(bytes), packedBytes: packed.length, packedSha512: sha(packed) } };
}

// The captured host code is input data for the build and its tests. The exercise
// never imports it. Pin the complete sample before using any of its nodes.
const captured = gunzipSync(readFileSync(new URL('./fixtures/feishu-shell.json.gz', import.meta.url)));
if (sha(captured) !== 'f2f054aa32893f2c6126795bc449886e10efd3f605437de3387e6251ba0e34253134a8d03a8029672d938fc3646055f941e0ca00fa2f6d7a0fe42ec0662457ae') {
  throw Error('飞书外壳采样摘要不一致');
}
const feishuNodes = JSON.parse(captured.toString('utf8')).nodes;
// Bootstrap identifies the Feishu slot using the same reviewed policy used to build its digest.
export const feishuPreviewPolicy = feishuNodes[0][1].find(([name]) => name === 'content')[1];

// Build and browser hash the entire ordered tree. Only the digest slot is blanked.
function project(node) {
  if (node.nodeName === '#document') return node.childNodes.map(project);
  if (node.nodeName === '#documentType') return ['!', node.name, node.publicId, node.systemId];
  if (node.nodeName === '#text') return node.value;
  if (node.nodeName === '#comment') return ['#', node.data];
  const anchor = node.tagName === 'meta' && node.attrs.some(a => a.name === 'name' && a.value === 'math-integrity');
  const attrs = node.attrs.map(a => {
    const value = anchor && a.name === 'content' ? maskedAnchor(a.value) : a.value;
    return [a.name, value];
  }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return [node.tagName, attrs, (node.content ?? node).childNodes.map(project)];
}

export function shellDigest(html) {
  return sha(JSON.stringify(project(parse(html))));
}

export function releaseShellDigests(html) {
  const document = parse(html);
  const root = document.childNodes.find(node => node.tagName === 'html');
  const head = root?.childNodes.find(node => node.tagName === 'head');
  const isPolicy = node => node.tagName === 'meta' && node.attrs.some(
    a => a.name === 'http-equiv' && a.value.toLowerCase() === 'content-security-policy');
  const slot = head?.childNodes[1];
  if (!slot || !isPolicy(slot) || head.childNodes.filter(isPolicy).length !== 1) {
    throw Error('The release shell differs from the reviewed CSP layout');
  }
  const tree = project(document), htmlChildren = tree[document.childNodes.indexOf(root)][2];
  const headIndex = root.childNodes.indexOf(head), headChildren = htmlChildren[headIndex][2];
  const original = sha(JSON.stringify(tree));
  headChildren[1] = ['#', kdocsCspComment];
  const kdocs = sha(JSON.stringify(tree));

  // In Feishu the replacement policy, guard and style precede charset. The
  // guard appends a separate style under <html> while the head is being parsed.
  headChildren.splice(1, 1);
  headChildren.unshift(...feishuNodes.slice(0, 3));
  htmlChildren.splice(headIndex + 1, 0, feishuNodes[3]);
  return {original, kdocs, feishu: sha(JSON.stringify(tree))};
}
