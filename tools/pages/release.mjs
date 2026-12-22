import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const releaseFile = path.join(root, 'index.html');
const manifestFile = path.join(root, 'deploy/pages/manifest.json');
const output = path.join(root, 'out/pages');
const sourcePaths = [
  'LICENSE', 'THIRD_PARTY_NOTICES.md',
  '.gitattributes', 'package.json', 'package-lock.json', 'tsconfig.json', 'base', 'build', 'components',
  'config', 'practice', 'third_party', 'tools/vendor', ':(exclude,glob)practice/test/**',
  ':(exclude,glob)**/*.test.ts', ':(exclude,glob)**/*.test.mjs'
];

function git(args, input) {
  return execFileSync('git', ['--no-optional-locks', ...args], {cwd: root, input});
}

function sha(algorithm, bytes) {
  return createHash(algorithm).update(bytes).digest('hex');
}

function indexedSources() {
  // Git's NUL-delimited index records include the paths, modes and object IDs.
  const entries = git(['ls-files', '--stage', '-z', '--', ...sourcePaths]);
  if (!entries.length) throw Error('Pages 找不到已纳入 Git 的构建输入');
  const modified = git(['diff', '--no-ext-diff', '--name-only', '-z', '--', ...sourcePaths]);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z', '--', ...sourcePaths]);
  return {sha256: sha('sha256', entries), clean: !modified.length && !untracked.length};
}

async function readRegularFile(file) {
  try {
    return (await lstat(file)).isFile() ? await readFile(file) : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeAtomically(file, bytes) {
  const staging = await mkdtemp(path.join(path.dirname(file), '..', '.pages-'));
  try {
    const temporaryFile = path.join(staging, path.basename(file));
    await writeFile(temporaryFile, bytes);
    await rename(temporaryFile, file);
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
}

async function register(source) {
  if (!source.clean) throw Error('请先将本次发布的全部构建输入加入 Git 暂存区');
  const html = await readRegularFile(releaseFile);
  const staged = /^100(?:644|755) ([a-f0-9]+) 0\tindex\.html\n$/.exec(
    git(['ls-files', '--stage', '--', 'index.html']).toString()
  );
  if (!html?.length || !staged || staged[1] !== git(['hash-object', '--stdin'], html).toString().trim()) {
    throw Error('请将完整的根目录 index.html 加入 Git 暂存区');
  }
  const {withPreparedInputs} = await import('../vendor/prepare.mjs');
  const {webCryptoMode} = await import('../../build/options.mjs');
  await withPreparedInputs('npm', async () => {
    const {verifyRelease} = await import('../../build/verify-release.mjs');
    await verifyRelease(html, {webCrypto: await webCryptoMode([])});
  });
  const manifest = {format: 1, sourceSha256: source.sha256, htmlSha512: sha('sha512', html)};
  await mkdir(path.dirname(manifestFile), {recursive: true});
  await writeAtomically(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`已登记 index.html，${html.length} 字节，SHA-512 ${manifest.htmlSha512}`);
}

async function reusableRelease(source) {
  if (!source.clean) return {reason: '构建输入与 Git 索引不一致'};
  const bytes = await readRegularFile(manifestFile);
  if (!bytes) return {reason: '发布清单缺失'};
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) return {reason: '发布清单格式无效'};
    throw error;
  }
  if (manifest?.format !== 1 || typeof manifest.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sourceSha256) ||
      typeof manifest.htmlSha512 !== 'string' || !/^[a-f0-9]{128}$/.test(manifest.htmlSha512)) {
    return {reason: '发布清单格式无效'};
  }
  if (manifest.sourceSha256 !== source.sha256) return {reason: '构建输入已变化'};
  const html = await readRegularFile(releaseFile);
  if (!html?.length) return {reason: '根目录成品缺失或为空'};
  if (sha('sha512', html) !== manifest.htmlSha512) return {reason: '根目录成品的 SHA-512 与发布清单不一致'};
  return {html};
}

async function buildRelease() {
  const npm = process.platform === 'win32'
    ? [process.execPath, path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : ['npm'];
  const [executable, ...prefix] = npm;
  const result = spawnSync(executable, [...prefix, 'run', 'build'], {cwd: root, stdio: 'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`Pages 构建失败 (${result.signal ?? result.status})`);
  const html = await readRegularFile(path.join(root, 'dist/index.html'));
  if (!html?.length) throw Error('构建未生成有效的 dist/index.html');
  return html;
}

async function prepare(source) {
  const commit = git(['rev-parse', 'HEAD']).toString().trim();
  const cached = await reusableRelease(source);
  if (!cached.html) console.log(`Pages 回退构建，${cached.reason}`);
  const html = cached.html ?? await buildRelease();
  await mkdir(output, {recursive: true});
  if (!(await lstat(output)).isDirectory() || (await readdir(output, {withFileTypes: true}))
    .some(entry => entry.name !== 'index.html' || !entry.isFile())) {
    throw Error('Pages 发布目录只允许常规文件 index.html');
  }
  await writeAtomically(path.join(output, 'index.html'), html);
  console.log(`Pages ${cached.html ? '复用' : '重建'}，提交 ${commit}，${html.length} 字节，SHA-512 ${sha('sha512', html)}`);
}

const [command, ...args] = process.argv.slice(2);
if (args.length || !['register', 'prepare'].includes(command)) {
  throw Error('用法 node tools/pages/release.mjs <register|prepare>');
}
const source = indexedSources();
if (command === 'register') await register(source);
else await prepare(source);
