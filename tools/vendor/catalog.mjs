import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat, readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const cache = path.join(root, 'out', 'vendor-cache');
export const generated = path.join(cache, 'generated', 'xz-decoder');
export const host = process.platform + '-' + process.arch;
export const archiveLimit = 90 * 1024 * 1024;
const vendorRoot = path.join(root, 'third_party');
const libc = process.platform === 'linux' ?
  (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl') : undefined;
const segment = /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/;
const archiveExtension = /\.(?:tar(?:\.(?:gz|bz2|xz|zst))?|tgz|zip|src\.rpm|whl)$/;
const sha256 = /^[a-f0-9]{64}$/;
export const readJson = async file => JSON.parse(await readFile(file, 'utf8'));

function validatePath(parts) {
  if (!parts.length || parts.some(part => typeof part !== 'string' || !segment.test(part) || part.endsWith('.'))) {
    throw Error('Invalid locked path: ' + parts.join('/'));
  }
  return parts;
}

export function vendorPath(relative) {
  return path.join(vendorRoot, ...validatePath(relative.split('/')));
}

export async function digest(file, algorithm = 'sha256') {
  const sum = createHash(algorithm);
  for await (const chunk of createReadStream(file)) sum.update(chunk);
  return sum.digest('hex');
}

export async function matches(file, {algorithm = 'sha256', hash, size}) {
  try {
    const stat = await lstat(file);
    return stat.isFile() && (size === undefined || size === stat.size) && await digest(file, algorithm) === hash;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

export function asset(label, url, hash, algorithm = 'sha256', size, filename) {
  const source = new URL(url);
  const file = filename ?? decodeURIComponent(source.pathname.split('/').at(-1));
  validatePath([file]);
  const length = algorithm === 'sha512' ? 128 : 64;
  if (source.protocol !== 'https:' || source.username || source.password ||
      (size !== undefined && (!Number.isSafeInteger(size) || size <= 0)) ||
      !new RegExp('^[0-9a-f]{' + length + '}$').test(hash)) {
    throw Error('Invalid locked input for ' + label);
  }
  return {label, url, hash, algorithm, size, file, key: algorithm + '-' + hash + '-' + file};
}

function supported(values, value) {
  return !values?.length || (!values.includes('!' + value) &&
    (values.includes(value) || values.every(item => item.startsWith('!'))));
}

function librarySource(library) {
  validatePath([library]);
  return library + '/source.json';
}

async function readSourceRecord(relative) {
  const parts = validatePath(relative.split('/'));
  if (parts.length !== 2 || !/(^|\.)source\.json$/.test(parts[1])) {
    throw Error('Expected a source record directly inside a library directory: ' + relative);
  }
  return readJson(vendorPath(relative));
}

function pinVersion(versions, name, version) {
  const previous = versions.get(name);
  if (previous && previous !== version) {
    throw Error('Multiple locked versions for ' + name + ': ' + previous + ', ' + version);
  }
  versions.set(name, version);
}

export async function loadCatalogue() {
  const [manifest, packageLock, project] = await Promise.all([
    readJson(vendorPath('manifest.json')), readJson(path.join(root, 'package-lock.json')), readJson(path.join(root, 'package.json'))
  ]);
  if (manifest.format !== 2 || packageLock.lockfileVersion !== 3) throw Error('Unsupported dependency lock format');
  for (const field of ['name', 'version', 'dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    if (!isDeepStrictEqual(packageLock.packages[''][field], project[field])) throw Error('npm lock is out of date: ' + field);
  }
  const calcPath = librarySource(manifest.calculator);
  const calc = await readSourceRecord(calcPath);
  const mathjsPath = librarySource(calc.mathjs.source);
  const mathjs = await readSourceRecord(mathjsPath);
  if (mathjs.version !== calc.mathjs.version || mathjs.browserDistribution.sha256 !== calc.buildFiles['src/vendor/math.js']) {
    throw Error('Calc and embedded Math.js source records differ');
  }
  const binaryenPath = librarySource(manifest.binaryen);
  const pythonPaths = manifest.python.map(librarySource);
  const paths = new Set([...Object.values(manifest.npm).map(librarySource), ...Object.values(mathjs.runtimeSources),
    binaryenPath, ...pythonPaths]);
  const records = new Map(await Promise.all([...paths].map(async file => [file, await readSourceRecord(file)])));
  records.set(calcPath, calc);
  records.set(mathjsPath, mathjs);
  const pins = new Set();
  const versions = new Map();
  const npm = [];
  for (const [location, entry] of Object.entries(packageLock.packages)) {
    if (!location) continue;
    const name = entry.name ?? location.split('node_modules/').at(-1);
    const pin = name + '@' + entry.version;
    pinVersion(versions, name, entry.version);
    const library = manifest.npm[pin];
    const source = library && records.get(librarySource(library));
    if (source?.npm?.[pin]?.integrity !== entry.integrity) throw Error('Missing or mismatched source record for ' + pin);
    if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity)) throw Error('Missing SHA-512 lock for ' + pin);
    pins.add(pin);
    npm.push({
      location, name, entry, input: asset(pin, entry.resolved, Buffer.from(entry.integrity.slice(7), 'base64').toString('hex'), 'sha512'),
      compatible: supported(entry.os, process.platform) && supported(entry.cpu, process.arch) && supported(entry.libc, libc)
    });
  }
  if (pins.size !== Object.keys(manifest.npm).length) throw Error('npm source records differ from package-lock.json');
  for (const [pin, file] of Object.entries(mathjs.runtimeSources)) {
    const input = records.get(file)?.npm?.[pin];
    if (!input?.integrity) throw Error('Missing source record for embedded Math.js dependency ' + pin);
  }
  const python = pythonPaths.map(file => records.get(file));
  const pythonVersions = new Map();
  for (const {name, version} of python) pinVersion(pythonVersions, name.toLowerCase().replace(/[-_.]+/g, '-'), version);
  return {
    packageLock, npm, pins, records, calc, mathjs, binaryen: records.get(binaryenPath), python
  };
}

export function platformTool(binaryen) {
  const tool = binaryen.tools[host];
  if (!tool) throw Error('Binaryen ' + binaryen.version + ' has no locked tool for ' + host);
  return asset('Binaryen ' + binaryen.version + ' (' + host + ')', tool.url, tool.sha256, 'sha256', tool.size);
}

export function platformWheels(python) {
  return python.map(record => {
    const wheel = record.wheels[host];
    const label = record.name + '==' + record.version;
    if (!wheel) throw Error(label + ' has no locked CPython 3.12 wheel for ' + host);
    return asset(label, wheel.url, wheel.sha256, 'sha256', wheel.size);
  });
}

function describeArchive(source, label) {
  const {localArchive, archiveUrl, archiveSize} = source;
  const hash = source.archiveSha256 ?? source.sha256;
  const parts = localArchive ? validatePath(localArchive.split('/')) : [source.archiveFile];
  const file = parts.at(-1);
  if ((localArchive && parts.length !== 2) || !archiveExtension.test(file)) {
    throw Error('Expected a source archive directly inside a library directory: ' + (localArchive ?? label));
  }
  if (!sha256.test(hash) || (archiveSize !== undefined && (!Number.isSafeInteger(archiveSize) || archiveSize <= 0))) {
    throw Error('Invalid source digest or size for ' + label);
  }
  if (localArchive && archiveSize >= archiveLimit) {
    throw Error('Source archive must be download-only at 90 MiB or larger: ' + localArchive);
  }
  if (!localArchive && (!archiveUrl || !archiveSize)) throw Error('Missing locked download for ' + label);
  return {relative: localArchive, file, url: archiveUrl, hash, size: archiveSize};
}

function archiveInput(label, {relative, file, url, hash, size}) {
  const input = asset(label, url, hash, 'sha256', size, file);
  if (relative) input.bundled = vendorPath(relative);
  return input;
}

export function sourceInput(record) {
  const label = record.name + '@' + record.version + ' source';
  return archiveInput(label, describeArchive(record, label));
}

async function verifyArchiveLayout() {
  for (const entry of await readdir(vendorRoot, {withFileTypes: true, recursive: true})) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const archive = archiveExtension.test(entry.name);
    if (!archive && entry.name !== 'source.json') continue;
    const file = path.join(entry.parentPath, entry.name);
    if (path.dirname(entry.parentPath) !== vendorRoot) {
      throw Error('Expected a flat library directory for ' + path.relative(root, file));
    }
    if (archive && (await lstat(file)).size >= archiveLimit) {
      throw Error('Source archive must be download-only at 90 MiB or larger: ' + path.relative(root, file));
    }
  }
}

export async function verifySourceArchives({records}) {
  await verifyArchiveLayout();
  const files = new Map();
  const downloads = [];
  const add = (relative, hash, size) => {
    const previous = files.get(relative);
    if (!sha256.test(hash) || (previous && (previous.hash !== hash ||
        (size !== undefined && previous.size !== undefined && size !== previous.size)))) {
      throw Error('Invalid source digest for ' + relative);
    }
    files.set(relative, {hash, size: size ?? previous?.size});
  };
  const archive = (source, label) => {
    const input = describeArchive(source, label);
    if (input.relative) add(input.relative, input.hash, input.size);
    else downloads.push(archiveInput(label, input));
  };
  let distributionOnly = 0;
  for (const [file, record] of records) {
    const directory = path.posix.dirname(file);
    const label = record.name + '@' + record.version + ' source';
    if (record.kind === 'published-distribution') {
      if (!record.sourceIssue || record.localArchive || record.archiveFile) throw Error('Invalid distribution-only record: ' + file);
      distributionOnly++;
    } else if (['upstream', 'project-pinned-source'].includes(record.kind)) {
      archive(record, label);
    } else {
      throw Error('Unknown source provenance: ' + file);
    }
    for (const [module, source] of Object.entries(record.submoduleSources ?? {})) archive(source, label + ' (' + module + ')');
    for (const [license, hash] of Object.entries(record.licenses ?? {})) add(directory + '/' + license, hash);
    const recipe = record.vercelRelease;
    if (recipe) archive({localArchive: directory + '/' + recipe.sourceArchive, sha256: recipe.archiveSha256}, label + ' (release input)');
    if (recipe?.patch) add(directory + '/' + recipe.patch, recipe.patchSha256);
  }
  for (const [relative, input] of files) {
    if (!(await matches(vendorPath(relative), input))) throw Error('Missing or damaged source input: third_party/' + relative);
  }
  return {files: files.size, downloads, distributionOnly};
}
