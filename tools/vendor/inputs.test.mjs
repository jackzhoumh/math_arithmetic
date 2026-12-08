import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, rm, truncate, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {setTimeout} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {npmReady} from './prepare.mjs';

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'math-vendor-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const directory = path.join(root, 'tools', 'vendor');
  await mkdir(directory, {recursive: true});
  for (const file of ['inputs.mjs', 'catalog.mjs']) {
    await copyFile(new URL(file, import.meta.url), path.join(directory, file));
  }
  const catalogue = await import(pathToFileURL(path.join(directory, 'catalog.mjs')));
  const inputs = await import(pathToFileURL(path.join(directory, 'inputs.mjs')));
  return {...catalogue, ...inputs};
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('offline preparation verifies the entire requested set before updating the cache', async t => {
  const fixture = await workspace(t);
  const {asset, cache, defaultBundle, ensureInputs, exportBundle, exists, run, temporary} = fixture;
  const previousBundle = process.env.MATH_DEPS_BUNDLE;
  delete process.env.MATH_DEPS_BUNDLE;
  t.after(() => {
    if (previousBundle !== undefined) process.env.MATH_DEPS_BUNDLE = previousBundle;
  });

  const first = asset('first@1.0.0', 'https://example.invalid/first.tgz', sha256('first'));
  const second = asset('second@1.0.0', 'https://example.invalid/second.tgz', sha256('second'));
  const objects = path.join(cache, 'objects');
  await assert.rejects(ensureInputs([first], {offline: true}), /Missing locked offline inputs: first@1\.0\.0/);
  await mkdir(objects, {recursive: true});
  await writeFile(path.join(objects, first.key), 'first');
  await exportBundle([first]);
  await rm(objects, {recursive: true});
  await assert.rejects(ensureInputs([first, second], {offline: true}), /lacks: second@1\.0\.0/);
  assert.equal(await exists(path.join(objects, first.key)), false);

  await temporary('fixture', async dir => {
    await writeFile(path.join(dir, first.key), 'first');
    await writeFile(path.join(dir, second.key), 'wrong');
    await run('tar', ['-czf', defaultBundle, '-C', dir, first.key, second.key]);
    await assert.rejects(ensureInputs([first, second], {offline: true}), /checksum mismatch for second/);
    assert.equal(await exists(path.join(objects, first.key)), false);

    await writeFile(path.join(dir, second.key), 'second');
    await run('tar', ['-czf', defaultBundle, '-C', dir, first.key, second.key, second.key]);
    await assert.rejects(ensureInputs([first, second], {offline: true}), /Invalid or duplicate member/);

    await run('tar', ['-czf', defaultBundle, '-C', dir, first.key, second.key]);
    const installed = await ensureInputs([first, second], {offline: true});
    assert.equal(await readFile(installed.get(first.key), 'utf8'), 'first');
    assert.equal(await readFile(installed.get(second.key), 'utf8'), 'second');
    await rm(defaultBundle);
    assert.deepEqual(await ensureInputs([first, second], {offline: true}), installed);
  });
});

test('bundle export and offline import share repository-relative and absolute paths', async t => {
  const {asset, cache, defaultBundle, ensureInputs, exists, exportBundle, root} = await workspace(t);
  const mounted = await mkdtemp(path.join(tmpdir(), 'math-vendor-mount-'));
  const previousBundle = process.env.MATH_DEPS_BUNDLE;
  t.after(async () => {
    if (previousBundle === undefined) delete process.env.MATH_DEPS_BUNDLE;
    else process.env.MATH_DEPS_BUNDLE = previousBundle;
    await rm(mounted, {recursive: true, force: true});
  });

  const input = asset('sample', 'https://example.invalid/sample.tgz', sha256('sample'));
  const objects = path.join(cache, 'objects');
  const relative = path.join('out', '离线 归档', 'inputs.tar.gz');
  const absolute = path.join(mounted, 'inputs.tar.gz');
  for (const [setting, expected] of [[relative, path.join(root, relative)], [absolute, absolute]]) {
    process.env.MATH_DEPS_BUNDLE = setting;
    await mkdir(objects, {recursive: true});
    await writeFile(path.join(objects, input.key), 'sample');
    await exportBundle([input]);
    assert.equal(await exists(expected), true);
    assert.equal(await exists(defaultBundle), false);

    await rm(objects, {recursive: true});
    const installed = await ensureInputs([input], {offline: true});
    assert.equal(await readFile(installed.get(input.key), 'utf8'), 'sample');
  }
});

test('online preparation downloads first and only falls back for unavailable inputs', async t => {
  const {asset, cache, defaultBundle, ensureInputs, exists, exportBundle, run, temporary} = await workspace(t);
  const previousBundle = process.env.MATH_DEPS_BUNDLE;
  process.env.MATH_DEPS_BUNDLE = defaultBundle;
  t.after(() => {
    if (previousBundle === undefined) delete process.env.MATH_DEPS_BUNDLE;
    else process.env.MATH_DEPS_BUNDLE = previousBundle;
  });

  const first = asset('first', 'https://example.invalid/first.tgz', sha256('first'));
  const second = asset('second', 'https://example.invalid/second.tgz', sha256('second'));
  const third = asset('third', 'https://example.invalid/third.tgz', sha256('third'));
  await temporary('fixture', async dir => {
    await writeFile(path.join(dir, first.key), 'first');
    await writeFile(path.join(dir, second.key), 'second');
    await run('tar', ['-czf', defaultBundle, '-C', dir, first.key, second.key]);
  });
  const fetch = t.mock.method(globalThis, 'fetch', url => {
    if (url.href === first.url) return Promise.resolve(new Response('first'));
    if (url.href === third.url) return Promise.resolve(new Response('third'));
    return Promise.resolve(new Response(null, {status: 503}));
  });

  const installed = await ensureInputs([first, second, third], {offline: false});
  assert.deepEqual(await Promise.all([...installed.values()].map(file => readFile(file, 'utf8'))), ['first', 'second', 'third']);
  assert.deepEqual(new Set(fetch.mock.calls.map(call => call.arguments[0].href)), new Set([first.url, second.url, third.url]));

  const requests = fetch.mock.callCount();
  await rm(installed.get(second.key));
  await ensureInputs([first, second, third], {offline: true});
  assert.equal(fetch.mock.callCount(), requests);

  await rm(installed.get(first.key));
  await ensureInputs([first], {offline: true});
  assert.equal(fetch.mock.callCount(), requests);
  await exportBundle([first, second, third]);
  await rm(path.join(cache, 'objects'), {recursive: true});
  await ensureInputs([third], {offline: true});
  assert.equal(fetch.mock.callCount(), requests);

  fetch.mock.mockImplementation(() => Promise.resolve(new Response('tampered')));
  await assert.rejects(ensureInputs([first], {offline: false}), /Cannot retrieve first .*locked digest or length/);
  assert.equal(await exists(installed.get(first.key)), false);
});

test('bundled source is verified before replacing an invalid cache entry', async t => {
  const {ensureInputs, exists, sourceInput, vendorPath, cache} = await workspace(t);
  await mkdir(vendorPath('calc'), {recursive: true});
  const input = sourceInput({
    name: 'Calc', version: '1.0.0', localArchive: 'calc/calc-1.0.0.tar.gz',
    archiveUrl: 'https://example.invalid/1.0.0', archiveSha256: sha256('source'), archiveSize: 6
  });
  const file = path.join(cache, 'objects', input.key);
  await writeFile(input.bundled, 'edited');
  await assert.rejects(ensureInputs([input], {offline: true}), /Bundled input checksum mismatch for Calc@1\.0\.0/);
  assert.equal(await exists(file), false);
  await writeFile(input.bundled, 'source');
  await ensureInputs([input], {offline: true});
  assert.equal(await readFile(file, 'utf8'), 'source');
  await writeFile(file, 'edited');
  await ensureInputs([input], {offline: true});
  assert.equal(await readFile(file, 'utf8'), 'source');
});

test('source verification applies the archive limit to main and submodule inputs', async t => {
  const {archiveLimit, vendorPath, verifySourceArchives} = await workspace(t);
  await mkdir(vendorPath('example'), {recursive: true});
  const main = 'example/example-1.0.0.tar.gz';
  const module = 'example/submodule-dependency.tar.gz';
  await writeFile(vendorPath(main), 'source');
  await writeFile(vendorPath(module), 'dependency');
  const source = {
    name: 'example', version: '1.0.0', kind: 'upstream',
    localArchive: main, archiveSha256: sha256('source'),
    submoduleSources: {dependency: {localArchive: module, sha256: sha256('dependency')}}
  };
  const records = new Map([['example/source.json', source]]);
  assert.equal((await verifySourceArchives({records})).files, 2);

  await truncate(vendorPath(main), archiveLimit);
  await assert.rejects(verifySourceArchives({records}), /90 MiB.*example-1\.0\.0\.tar\.gz/);
  await rm(vendorPath(main));
  delete source.localArchive;
  source.archiveFile = 'example-1.0.0.tar.gz';
  source.archiveUrl = 'https://example.invalid/source';
  source.archiveSize = archiveLimit;

  await truncate(vendorPath(module), archiveLimit + 1);
  await assert.rejects(verifySourceArchives({records}), /90 MiB.*submodule-dependency\.tar\.gz/);
  await rm(vendorPath(module));
  source.submoduleSources.dependency = {
    archiveFile: 'submodule-dependency.tar.gz', archiveUrl: 'https://example.invalid/dependency',
    archiveSize: archiveLimit + 1, sha256: sha256('dependency')
  };
  const {downloads} = await verifySourceArchives({records});
  assert.deepEqual(downloads.map(({file, size}) => [file, size]), [
    ['example-1.0.0.tar.gz', archiveLimit], ['submodule-dependency.tar.gz', archiveLimit + 1]
  ]);
  delete source.submoduleSources.dependency.archiveUrl;
  await assert.rejects(verifySourceArchives({records}), /Missing locked download.*dependency/);

  await mkdir(vendorPath('example/1.0.0'));
  await writeFile(vendorPath('example/1.0.0/source.json'), '{}');
  await assert.rejects(verifySourceArchives({records}), /Expected a flat library directory/);
});

test('npm catalogue rejects multiple versions of the same scoped package', async t => {
  const {loadCatalogue, root, vendorPath} = await workspace(t);
  const write = async (relative, value) => {
    const destination = path.join(root, relative);
    await mkdir(path.dirname(destination), {recursive: true});
    await writeFile(destination, JSON.stringify(value));
  };
  const integrity = 'sha512-' + createHash('sha512').update('example').digest('base64');
  const project = {name: 'example', version: '1.0.0'};
  const packageEntry = version => ({version, integrity, resolved: 'https://example.invalid/example-' + version + '.tgz'});
  await write('package.json', project);
  await write('package-lock.json', {lockfileVersion: 3, packages: {
    '': project,
    'node_modules/@example/helper': packageEntry('1.0.0'),
    'node_modules/consumer/node_modules/@example/helper': packageEntry('2.0.0')
  }});
  await write('third_party/manifest.json', {format: 2, calculator: 'calc', binaryen: 'binaryen', python: [], npm: {
    '@example/helper@1.0.0': 'example-helper', '@example/helper@2.0.0': 'example-helper-old'
  }});
  await write('third_party/calc/source.json', {mathjs: {source: 'mathjs', version: '1.0.0'}, buildFiles: {'src/vendor/math.js': 'hash'}});
  await write('third_party/mathjs/source.json', {version: '1.0.0', browserDistribution: {sha256: 'hash'}, runtimeSources: {}});
  await write('third_party/binaryen/source.json', {});
  for (const [library, version] of [['example-helper', '1.0.0'], ['example-helper-old', '2.0.0']]) {
    await write('third_party/' + library + '/source.json', {npm: {['@example/helper@' + version]: {integrity}}});
  }
  await assert.rejects(loadCatalogue(), /Multiple locked versions for @example\/helper: 1\.0\.0, 2\.0\.0/);

  const manifest = JSON.parse(await readFile(vendorPath('manifest.json'), 'utf8'));
  manifest.npm['@example/helper@2.0.0'] = 'example-helper/2.0.0';
  await write('third_party/manifest.json', manifest);
  await assert.rejects(loadCatalogue(), /Invalid locked path: example-helper\/2\.0\.0/);
});

test('npm cache reuse rejects stale nested or mismatched packages', async t => {
  const {root} = await workspace(t);
  const modules = path.join(root, 'node_modules');
  const lock = path.join(modules, '.package-lock.json');
  const location = 'node_modules/@example/helper';
  const entry = {version: '2.0.0', integrity: 'locked'};
  await mkdir(path.join(root, location), {recursive: true});
  await writeFile(lock, JSON.stringify({packages: {[location]: entry}}));
  const metadata = path.join(root, location, 'package.json');
  await writeFile(metadata, JSON.stringify({name: '@example/helper', version: '2.0.0'}));
  const expected = [{location, name: '@example/helper', entry}];
  assert.equal(await npmReady(modules, expected), true);

  const extra = location + '/node_modules/@example/helper';
  await mkdir(path.join(root, extra), {recursive: true});
  await writeFile(path.join(root, extra, 'package.json'), JSON.stringify({name: '@example/helper', version: '1.0.0'}));
  assert.equal(await npmReady(modules, expected), false);
  await rm(path.join(root, location, 'node_modules'), {recursive: true});

  await writeFile(lock, JSON.stringify({packages: {[location]: entry, [extra]: {version: '1.0.0'}}}));
  assert.equal(await npmReady(modules, expected), false);
  await writeFile(lock, JSON.stringify({packages: {[location]: entry}}));
  await writeFile(metadata, JSON.stringify({name: '@example/helper', version: '1.0.0'}));
  assert.equal(await npmReady(modules, expected), false);
});

test('builds serialize preparation and can recover an interrupted owner', async t => {
  const {cache, exists, withBuildLock} = await workspace(t);
  const lock = path.join(cache, 'workspace.lock');
  await mkdir(lock, {recursive: true});
  const finished = spawnSync(process.execPath, ['-e', '']);
  assert.equal(finished.status, 0);
  const stale = randomUUID();
  await writeFile(path.join(lock, 'owner.json'), JSON.stringify({pid: finished.pid, id: stale}));
  let active = 0;
  let completed = 0;
  await Promise.all([0, 1, 2].map(() => withBuildLock(async () => {
    assert.equal(++active, 1);
    await setTimeout(30);
    active--;
    completed++;
  })));
  assert.equal(completed, 3);
  assert.equal(await exists(lock), false);
  assert.equal(await exists(path.join(cache, 'retired-' + stale)), true);
});
