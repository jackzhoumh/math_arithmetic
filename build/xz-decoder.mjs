import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {generated, loadCatalogue, matches, readJson, vendorPath} from '../tools/vendor/catalog.mjs';

const require = createRequire(import.meta.url);
const artifact = path.join(generated, 'decoder.generated.js');
const decoderReceipt = await readJson(vendorPath('xz-decompress/decoder.json'));
const suffix = process.platform === 'win32' ? '.exe' : '';
export const decoderTools = ['wasm-dis' + suffix, 'wasm2js' + suffix];
const sum = bytes => createHash('sha256').update(bytes).digest('hex');

async function upstreamBinary() {
  const source = await readFile(require.resolve('xz-decompress'), 'utf8');
  const matches = [...source.matchAll(/data:application\/wasm;base64,([A-Za-z0-9+/=]+)/g)];
  if (matches.length !== 1) throw Error('Expected one embedded XZ decoder');
  const bytes = Buffer.from(matches[0][1], 'base64');
  if (sum(bytes) !== decoderReceipt.inputSha256) throw Error('Upstream XZ decoder digest differs');
  return bytes;
}

export const decoderReady = () => matches(artifact, {hash: decoderReceipt.outputSha256});

export function checkDecoderToolchain(binaryen) {
  if (binaryen.revision !== decoderReceipt.toolRevision || decoderReceipt.tool !== 'binaryen') {
    throw Error('Binaryen source and decoder recipe differ');
  }
}

export async function verifiedDecoder() {
  const wasm = await upstreamBinary();
  if (!(await decoderReady())) throw Error('JavaScript XZ decoder digest differs');
  return wasm.toString('base64');
}

export async function generateDecoder(bin, binaryen) {
  checkDecoderToolchain(binaryen);
  const run = (tool, args, input) => {
    const result = spawnSync(path.join(bin, tool + suffix), args, {input, maxBuffer: 8 * 1024 * 1024});
    if (result.status !== 0) throw result.error || Error(result.stderr.toString());
    return result.stdout;
  };
  for (const tool of ['wasm-dis', 'wasm2js']) {
    const expected = tool + ' version ' + binaryen.version + ' (version_' + binaryen.version + ')';
    if (run(tool, ['--version']).toString().trim() !== expected) throw Error('Expected ' + expected);
  }
  const wat = run('wasm-dis', ['-'], await upstreamBinary());
  const js = run('wasm2js', ['-', ...decoderReceipt.options], wat).toString().replace(/\r\n/g, '\n');
  if (sum(js) !== decoderReceipt.outputSha256) throw Error('Regenerated XZ decoder differs from decoder.json');
  await mkdir(generated, {recursive: true});
  const staging = artifact + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(staging, js);
    await rename(staging, artifact);
  } finally {
    await rm(staging, {force: true});
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [bin] = process.argv.slice(2);
  if (!bin || process.argv.length !== 3) throw Error('Supply the locked Binaryen bin directory');
  const {binaryen} = await loadCatalogue();
  await generateDecoder(bin, binaryen);
}
