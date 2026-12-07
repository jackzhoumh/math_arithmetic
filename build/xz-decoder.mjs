import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const require = createRequire(import.meta.url);
const directory = new URL('../third_party/xz-decoder/', import.meta.url);
const artifact = new URL('decoder.generated.js', directory);
const receipt = JSON.parse(await readFile(new URL('source.json', directory), 'utf8'));
const sum = bytes => createHash('sha256').update(bytes).digest('hex');

async function upstreamBinary() {
  const source = await readFile(require.resolve('xz-decompress'), 'utf8');
  const matches = [...source.matchAll(/data:application\/wasm;base64,([A-Za-z0-9+/=]+)/g)];
  if (matches.length !== 1) throw Error('Expected one embedded XZ decoder');
  const bytes = Buffer.from(matches[0][1], 'base64');
  if (sum(bytes) !== receipt.inputSha256) throw Error('Upstream XZ decoder digest differs');
  return bytes;
}

/** Normal builds read two locked inputs and need no Binaryen installation. */
export async function verifiedDecoder() {
  const wasm = await upstreamBinary();
  if (sum(await readFile(artifact)) !== receipt.outputSha256) throw Error('JavaScript XZ decoder digest differs');
  return wasm.toString('base64');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [bin] = process.argv.slice(2);
  if (!bin || process.argv.length !== 3) throw Error('Supply the pinned Binaryen bin directory');
  const run = (tool, args, input) => {
    const result = spawnSync(path.join(bin, tool), args, {input, maxBuffer: 8 * 1024 * 1024});
    if (result.status !== 0) throw result.error || Error(result.stderr.toString());
    return result.stdout;
  };
  if (run('wasm2js', ['--version']).toString().trim() !== 'wasm2js version 110') throw Error('Expected Binaryen 110');
  const wat = run('wasm-dis', ['-'], await upstreamBinary());
  const js = run('wasm2js', ['-', '-O'], wat);
  if (sum(js) !== receipt.outputSha256) throw Error('Regenerated XZ decoder differs from source.json');
  await writeFile(fileURLToPath(artifact), js);
}
