import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {checkDecoderToolchain, decoderReady, decoderTools, generateDecoder} from '../../build/xz-decoder.mjs';
import {cache, generated, host, loadCatalogue, matches, platformTool, platformWheels, readJson, root, sourceInput} from './catalog.mjs';
import {ensureInputs, exists, exportBundle, installFile, run, temporary, withBuildLock} from './inputs.mjs';

const exec = promisify(execFile);
const installed = path.join(root, 'node_modules');
const npmPackages = catalogue => catalogue.npm.filter(row => row.compatible);
const npmInputs = packages => packages.map(row => row.input);
const calcDirectory = calc => path.join(cache, 'sources', calc.archiveSha256);

async function packageDirectories(directory) {
  const folders = async parent => {
    try {
      const entries = await readdir(parent, {withFileTypes: true});
      return entries.filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  };
  const names = [];
  for (const {name} of await folders(directory)) {
    if (name.startsWith('@')) {
      for (const child of await folders(path.join(directory, name))) names.push(name + '/' + child.name);
    } else {
      names.push(name);
    }
  }
  return names;
}

export async function npmReady(directory, expected) {
  const file = path.join(directory, '.package-lock.json');
  if (!await exists(file)) return false;
  let actual;
  try { actual = (await readJson(file)).packages; }
  catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  if (!actual || Object.keys(actual).length !== expected.length) return false;
  const pending = new Map(expected.map(row => [row.location, row]));
  for (const {location, entry} of expected) {
    if (actual[location]?.integrity !== entry.integrity || actual[location]?.version !== entry.version) return false;
  }
  async function checkTree(modules, prefix) {
    for (const name of await packageDirectories(modules)) {
      const location = prefix + name;
      const locked = pending.get(location);
      if (!locked) return false;
      const packageDir = path.join(modules, name);
      let installedPackage;
      try { installedPackage = await readJson(path.join(packageDir, 'package.json')); }
      catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
        throw error;
      }
      if (installedPackage.name !== locked.name || installedPackage.version !== locked.entry.version) return false;
      pending.delete(location);
      if (!(await checkTree(path.join(packageDir, 'node_modules'), location + '/node_modules/'))) return false;
    }
    return true;
  }
  return await checkTree(directory, 'node_modules/') && pending.size === 0;
}

function npmCommand() {
  if (process.env.npm_execpath) return [process.execPath, process.env.npm_execpath];
  if (process.platform !== 'win32') return ['npm'];
  return [process.execPath, path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')];
}

async function replaceDirectory(source, destination, previous) {
  const hadPrevious = await exists(destination);
  if (hadPrevious) await rename(destination, previous);
  try { await rename(source, destination); }
  catch (error) {
    if (hadPrevious) await rename(previous, destination);
    throw error;
  }
}

async function installNpm(catalogue, packages, files) {
  await temporary('npm-install', async staging => {
    const lock = structuredClone(catalogue.packageLock);
    for (const {location, input} of packages) {
      // Relative file specs avoid npm interpreting escaped workspace characters literally.
      const archive = path.relative(staging, files.get(input.key)).split(path.sep).join('/');
      lock.packages[location].resolved = 'file:' + archive;
    }
    await Promise.all([
      copyFile(path.join(root, 'package.json'), path.join(staging, 'package.json')),
      writeFile(path.join(staging, 'package-lock.json'), JSON.stringify(lock))
    ]);
    const [executable, ...args] = npmCommand();
    await run(executable, [...args, '--prefix', staging, 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
      '--include=dev', '--include=optional', '--cache', path.join(cache, 'npm-cache')], {cwd: staging});
    const next = path.join(staging, 'node_modules');
    if (!(await npmReady(next, packages))) throw Error('The npm installation does not match package-lock.json');
    await run(process.execPath, ['-e', 'require("esbuild").transformSync("const probe = 1"); require("lzma-native")'], {cwd: staging});
    await run(process.execPath, [path.join(next, 'typescript', 'bin', 'tsc'), '--version'], {cwd: staging});

    await replaceDirectory(next, installed, path.join(staging, 'previous-node-modules'));
  });
}

async function findInvalidCalcFile(directory, files) {
  for (const [filename, hash] of Object.entries(files)) {
    const file = path.join(directory, filename);
    if (!(await matches(file, {hash}))) return file;
  }
}

async function materializeCalc(calc, options) {
  const destination = calcDirectory(calc);
  if (!await findInvalidCalcFile(destination, calc.buildFiles)) return destination;
  const input = sourceInput(calc);
  const archive = (await ensureInputs([input], options)).get(input.key);
  await temporary('calc-source', async staging => {
    const content = path.join(staging, 'source');
    await mkdir(content);
    const files = Object.keys(calc.buildFiles).map(filename => calc.archiveRoot + '/' + filename);
    await run('tar', ['--no-same-owner', '-xzf', archive, '-C', content, '--strip-components=1', '--', ...files]);
    const invalid = await findInvalidCalcFile(content, calc.buildFiles);
    if (invalid) throw Error('Calc source file differs from its archive: ' + invalid);
    await mkdir(path.dirname(destination), {recursive: true});
    await replaceDirectory(content, destination, path.join(staging, 'previous-source'));
  });
  return destination;
}

async function prepareAbi() {
  const source = path.join(root, 'components', 'compression', 'xz-abi.d.ts');
  const destination = path.join(generated, 'decoder.generated.d.ts');
  if (!await exists(destination) || !(await readFile(source)).equals(await readFile(destination))) {
    await installFile(source, destination);
  }
}

async function materializeDecoder(binaryen, archive) {
  await temporary('binaryen', async staging => {
    const archiveRoot = 'binaryen-version_' + binaryen.version;
    const members = decoderTools.map(tool => archiveRoot + '/bin/' + tool);
    if (process.platform === 'darwin') members.push(archiveRoot + '/lib');
    await run('tar', ['--no-same-owner', '-xzf', archive, '-C', staging, '--strip-components=1', '--', ...members]);
    await generateDecoder(path.join(staging, 'bin'), binaryen);
  });
}

async function prepareBrowser(python, options) {
  const command = process.env.MATH_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const {stdout} = await exec(command, ['-c', 'import sys; print(sys.implementation.name, *sys.version_info[:2])']);
  if (stdout.trim() !== 'cpython 3 12') throw Error('Browser regression requires CPython 3.12');
  const wheels = platformWheels(python);
  const wheelLock = createHash('sha256').update(wheels.map(wheel => wheel.hash).join('\n')).digest('hex');
  const environment = path.join(cache, 'python', host + '-' + wheelLock);
  const binary = path.join(environment, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
  const receipt = path.join(environment, 'ready');
  if (await exists(receipt) && await exists(binary)) return binary;

  const files = await ensureInputs(wheels, options);
  await rm(environment, {recursive: true, force: true});
  await mkdir(path.dirname(environment), {recursive: true});
  try {
    await run(command, ['-m', 'venv', environment]);
    await temporary('wheels', async staging => {
      for (const wheel of wheels) await copyFile(files.get(wheel.key), path.join(staging, wheel.file));
      const requirements = path.join(staging, 'requirements.txt');
      await writeFile(requirements, wheels.map(wheel => wheel.label + ' --hash=sha256:' + wheel.hash).join('\n') + '\n');
      await run(binary, ['-m', 'pip', '--isolated', 'install', '--disable-pip-version-check', '--no-cache-dir', '--no-index',
        '--find-links', staging, '--only-binary=:all:', '--require-hashes', '-r', requirements]);
      await run(binary, ['-m', 'pip', '--isolated', 'check']);
    });
    await writeFile(receipt, wheelLock + '\n');
    return binary;
  } catch (error) {
    await rm(environment, {recursive: true, force: true});
    throw error;
  }
}

export async function withPreparedInputs(profile, action, options = {}) {
  await withBuildLock(async () => {
    const catalogue = await loadCatalogue();
    const calculator = profile === 'release' ? await materializeCalc(catalogue.calc, options) : undefined;
    if (profile !== 'browser') {
      const selected = npmPackages(catalogue);
      const needsNpm = !(await npmReady(installed, selected));
      const decoder = ['release', 'decoder'].includes(profile);
      if (decoder) checkDecoderToolchain(catalogue.binaryen);
      const needsDecoder = decoder && !(await decoderReady());
      const tool = needsDecoder ? platformTool(catalogue.binaryen) : undefined;
      const inputs = [...(needsNpm ? npmInputs(selected) : []), ...(tool ? [tool] : [])];
      const files = await ensureInputs(inputs, options);
      if (needsNpm) await installNpm(catalogue, selected, files);
      await prepareAbi();
      if (tool) await materializeDecoder(catalogue.binaryen, files.get(tool.key));
    }
    const python = options.browser || profile === 'browser' ? await prepareBrowser(catalogue.python, options) : undefined;
    await action({calc: catalogue.calc, calculator, python});
  });
}

export async function bundleDependencies({browser = false, output} = {}) {
  await withBuildLock(async () => {
    const catalogue = await loadCatalogue();
    checkDecoderToolchain(catalogue.binaryen);
    const inputs = [sourceInput(catalogue.calc), ...npmInputs(npmPackages(catalogue)), platformTool(catalogue.binaryen)];
    if (browser) inputs.push(...platformWheels(catalogue.python));
    await exportBundle(inputs, output);
  });
}
