import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

test('Pages checks the registered source and raw HTML before choosing a build', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'math-pages-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const html = '<!doctype html>\r\n<title>四则运算</title>\r\n';
  const rebuilt = '<!doctype html>\n<title>重建</title>\n';
  const manifestPath = 'deploy/pages/manifest.json';
  const pagePath = 'out/pages/index.html';
  const file = name => path.join(root, name);
  const put = (name, text) => writeFile(file(name), text);
  const get = name => readFile(file(name), 'utf8');
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'});
  const release = (command, env = {}) => spawnSync(process.execPath, ['tools/pages/release.mjs', command], {
    cwd: root, encoding: 'utf8', env: {...process.env, ...env}
  });

  for (const directory of ['build', 'base', 'tools/pages', 'tools/vendor']) await mkdir(file(directory), {recursive: true});
  await copyFile(new URL('./release.mjs', import.meta.url), file('tools/pages/release.mjs'));
  await put('.gitattributes', '/index.html -text\n');
  await put('.gitignore', '/dist/\n/out/\n');
  await put('package.json', JSON.stringify({scripts: {build: 'node build/mock-build.mjs'}}));
  await put('base/model.ts', 'export const version = 1;\n');
  await put('index.html', html);
  await put('tools/vendor/prepare.mjs', 'export const withPreparedInputs = (_profile, verify) => verify();\n');
  await put('build/options.mjs', 'export const webCryptoMode = () => true;\n');
  await put('build/verify-release.mjs', `export function verifyRelease(bytes, {webCrypto}) {
    if (!webCrypto || bytes.toString() !== ${JSON.stringify(html)}) throw Error('Invalid release');
  }\n`);
  await put('build/mock-build.mjs', `import {mkdir, writeFile} from 'node:fs/promises';
    if (process.env.MATH_PAGES_TEST_FAIL === '1') process.exit(23);
    await mkdir('dist', {recursive: true});
    await writeFile('dist/index.html', ${JSON.stringify(rebuilt)});\n`);
  git('init', '-q');
  git('config', 'user.name', 'Pages Test');
  git('config', 'user.email', 'pages-test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('add', '.');

  await t.test('requires complete staged sources and the staged HTML', async () => {
    await put('base/pending.ts', 'export const pending = true;\n');
    assert.match(release('register').stderr, /全部构建输入/);
    await rm(file('base/pending.ts'));
    await put('index.html', html + '<!-- unstaged -->');
    assert.match(release('register').stderr, /根目录 index\.html 加入/);
    await put('index.html', html);
    const registered = release('register');
    assert.equal(registered.status, 0, registered.stderr);
    git('add', manifestPath);
    git('commit', '-qm', 'Register release');
  });

  await t.test('copies exactly without a project build, including after editing documentation and tests', async () => {
    const first = release('prepare');
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Pages 复用.*SHA-512/);
    assert.equal(await get(pagePath), html);
    assert.deepEqual(await readdir(file('out/pages')), ['index.html']);
    await assert.rejects(readFile(file('dist/index.html')), {code: 'ENOENT'});

    await put('README.md', '# Docs\n');
    await put('build/mock-build.test.mjs', '// Test change\n');
    git('add', 'README.md', 'build/mock-build.test.mjs');
    git('commit', '-qm', 'Document release');
    const again = release('prepare');
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /Pages 复用/);
    assert.equal(await get(pagePath), html);
  });

  const fallbackCases = [
    ['missing manifest', /清单缺失/, () => rm(file(manifestPath))],
    ['malformed manifest', /清单格式无效/, () => put(manifestPath, '{invalid')],
    ['missing HTML', /成品缺失/, () => rm(file('index.html'))],
    ['changed HTML', /成品的 SHA-512/, () => put('index.html', html + '<!-- changed -->')],
    ['changed build input', /构建输入已变化/, () => put('base/model.ts', 'export const version = 2;\n')]
  ];
  for (const [name, reason, change] of fallbackCases) {
    await t.test('rebuilds for ' + name, async () => {
      await change();
      git('add', '-A');
      try {
        const result = release('prepare');
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, reason);
        assert.match(result.stdout, /Pages 重建.*SHA-512/);
        assert.equal(await get(pagePath), rebuilt);
      } finally {
        git('restore', '--staged', '--worktree', '.');
      }
    });
  }

  await t.test('retains the last prepared page when a required build fails', async () => {
    await rm(file(manifestPath));
    const result = release('prepare', {MATH_PAGES_TEST_FAIL: '1'});
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Pages 构建失败/);
    assert.equal(await get(pagePath), rebuilt);
    assert.deepEqual(await readdir(file('out/pages')), ['index.html']);
  });
});
