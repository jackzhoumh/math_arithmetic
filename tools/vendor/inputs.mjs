import {execFile, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {copyFile, lstat, mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {setTimeout} from 'node:timers/promises';
import {promisify} from 'node:util';
import {cache, matches, readJson, root} from './catalog.mjs';

const exec = promisify(execFile);
const objects = path.join(cache, 'objects');
export const defaultBundle = path.join(root, 'out', 'vendor-inputs.tar.gz');
const bundleMember = /^(?:sha256-[a-f0-9]{64}|sha512-[a-f0-9]{128})-[A-Za-z0-9][A-Za-z0-9_.+-]*$/;
const resolveBundle = (file = process.env.MATH_DEPS_BUNDLE) => file ? path.resolve(root, file) : defaultBundle;
export const offlineRequested = () => process.env.MATH_DEPS_OFFLINE === '1';

export async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function temporary(prefix, action) {
  await mkdir(cache, {recursive: true});
  const directory = await mkdtemp(path.join(cache, prefix + '-'));
  try { return await action(directory); }
  finally { await rm(directory, {recursive: true, force: true}); }
}

export function run(executable, args, {cwd = root, env = process.env} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {cwd, env, stdio: 'inherit'});
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(Error(path.basename(executable) + ' exited with ' + (signal ?? code)));
    });
  });
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

export async function withBuildLock(action) {
  const lock = path.join(cache, 'workspace.lock');
  const ownerFile = 'owner.json';
  const deadline = Date.now() + 10 * 60_000;
  await temporary('lock', async candidate => {
    await writeFile(path.join(candidate, ownerFile), JSON.stringify({pid: process.pid, id: randomUUID()}));
    for (;;) {
      try {
        await rename(candidate, lock);
        break;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        let owner;
        try { owner = await readJson(path.join(lock, ownerFile)); }
        catch (readError) {
          if (readError.code !== 'ENOENT') throw readError;
        }
        if (owner && (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || !/^[0-9a-f-]{36}$/.test(owner.id))) {
          throw Error('Invalid build lock: ' + lock);
        }
        if (owner && !alive(owner.pid)) {
          // Keep the retired lock nonempty. Another waiter that saw the same owner
          // cannot move a new owner's lock over it.
          try { await rename(lock, path.join(cache, 'retired-' + owner.id)); }
          catch (renameError) {
            if (!['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(renameError.code)) throw renameError;
          }
        }
        if (Date.now() >= deadline) throw Error('Timed out waiting for the build lock: ' + lock);
        await setTimeout(200);
      }
    }
    try { await action(); }
    finally { await rename(lock, candidate); }
  });
}

function unique(inputs) {
  return [...new Map(inputs.map(input => [input.key, input])).values()];
}

const inputName = input => input.label + ' (' + input.file + ')';

async function statedMembers(bundle) {
  const {stdout} = await exec('tar', ['-tvzf', bundle], {maxBuffer: 8 * 1024 * 1024});
  const names = new Set();
  for (const line of stdout.trimEnd().split(/\r?\n/)) {
    const name = line.split(/\s+/).at(-1);
    if (!line.startsWith('-') || !bundleMember.test(name) || names.has(name)) {
      throw Error('Invalid or duplicate member in offline bundle ' + bundle + ': ' + name);
    }
    names.add(name);
  }
  return names;
}

async function fromBundle(bundle, missing) {
  const entries = await statedMembers(bundle);
  const absent = missing.filter(input => !entries.has(input.key));
  if (absent.length) throw Error('Offline bundle ' + bundle + ' lacks: ' +
    absent.map(inputName).join(', '));
  await temporary('bundle-import', async dir => {
    const list = path.join(dir, 'members.txt');
    await writeFile(list, missing.map(input => input.key).join('\n') + '\n');
    await run('tar', ['--no-same-owner', '-xzf', bundle, '-C', dir, '-T', list]);
    for (const input of missing) {
      const file = path.join(dir, input.key);
      const stat = await lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || !(await matches(file, input))) {
        throw Error('Offline bundle checksum mismatch for ' + input.label + ': ' + input.file);
      }
    }
    for (const input of missing) await rename(path.join(dir, input.key), path.join(objects, input.key));
  });
}

class DownloadUnavailable extends Error {}

function networkFailure(error) {
  return new DownloadUnavailable(error.cause?.message ?? error.message, {cause: error});
}

async function get(url, signal) {
  for (let redirect = 0; redirect <= 5; redirect++) {
    const source = new URL(url);
    if (source.protocol !== 'https:' || source.username || source.password) throw Error('Dependency downloads require HTTPS');
    const response = await fetch(source, {signal, redirect: 'manual'}).catch(error => { throw networkFailure(error); });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const next = response.headers.get('location');
    await response.body?.cancel();
    if (!next) break;
    url = new URL(next, url).href;
  }
  throw Error('Invalid redirect for locked dependency');
}

async function download(input) {
  const output = path.join(objects, input.key);
  const staging = output + '.' + randomUUID() + '.tmp';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const signal = AbortSignal.timeout(120_000);
      const response = await get(input.url, signal);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new DownloadUnavailable('HTTP ' + response.status);
      }
      try {
        await pipeline(Readable.fromWeb(response.body), createWriteStream(staging, {flags: 'wx'}));
      } catch (error) {
        if (signal.aborted || error instanceof TypeError) throw networkFailure(error);
        throw error;
      }
      if (!(await matches(staging, input))) throw Error('Downloaded bytes differ from the locked digest or length');
      await rename(staging, output);
      return;
    } catch (error) {
      const message = 'Cannot retrieve ' + inputName(input) + ': ' + error.message;
      if (!(error instanceof DownloadUnavailable)) throw Error(message, {cause: error});
      if (attempt === 2) throw new DownloadUnavailable(message, {cause: error});
    } finally {
      await rm(staging, {force: true});
    }
  }
}

export async function ensureInputs(inputs, {offline = offlineRequested()} = {}) {
  const selected = unique(inputs);
  const locations = new Map(selected.map(input => [input.key, path.join(objects, input.key)]));
  const missing = [];
  for (const input of selected) {
    const cached = locations.get(input.key);
    if (await matches(cached, input)) continue;
    if (input.bundled && await exists(input.bundled)) {
      await installFile(input.bundled, cached, input);
    } else {
      missing.push(input);
    }
  }
  if (!missing.length) return locations;
  await mkdir(objects, {recursive: true});
  const bundle = resolveBundle();
  const hasBundle = await exists(bundle);
  if (offline && !hasBundle) {
    const details = missing.map(inputName).join(', ');
    if (process.env.MATH_DEPS_BUNDLE) throw Error('Offline bundle does not exist: ' + bundle + '. Missing: ' + details);
    throw Error('Missing locked offline inputs: ' + details);
  }

  let fallback = missing;
  if (!offline) {
    console.log('Downloading ' + missing.length + ' locked inputs');
    const unavailable = new Set();
    const queue = missing.values();
    const workers = Array.from({length: Math.min(8, missing.length)}, async () => {
      for (const input of queue) {
        try { await download(input); }
        catch (error) {
          if (!hasBundle || !(error instanceof DownloadUnavailable)) throw error;
          unavailable.add(input.key);
        }
      }
    });
    const results = await Promise.allSettled(workers);
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    fallback = missing.filter(input => unavailable.has(input.key));
  }
  if (fallback.length) {
    console.log('Reading ' + fallback.length + ' locked inputs from ' + bundle);
    await fromBundle(bundle, fallback);
  }
  return locations;
}

export async function exportBundle(inputs, file) {
  const output = resolveBundle(file);
  const selected = unique(inputs);
  const paths = await ensureInputs(selected);
  await mkdir(path.dirname(output), {recursive: true});
  await temporary('bundle-export', async dir => {
    const list = path.join(dir, 'members.txt');
    await writeFile(list, [...paths.keys()].sort().join('\n') + '\n');
    const staging = output + '.' + randomUUID() + '.tmp';
    try {
      await run('tar', ['-czf', staging, '-C', objects, '-T', list]);
      await rename(staging, output);
    } finally {
      await rm(staging, {force: true});
    }
  });
  console.log('Wrote ' + selected.length + ' verified inputs to ' + output);
}

export async function installFile(source, output, input) {
  await mkdir(path.dirname(output), {recursive: true});
  const pending = output + '.' + randomUUID() + '.tmp';
  try {
    await copyFile(source, pending);
    if (input && !(await matches(pending, input))) throw Error('Bundled input checksum mismatch for ' + inputName(input));
    await rename(pending, output);
  } finally {
    await rm(pending, {force: true});
  }
}
