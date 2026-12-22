import path from 'node:path';
import {checkDecoderToolchain} from '../../build/xz-decoder.mjs';
import {loadCatalogue, root, verifySourceArchives} from './catalog.mjs';
import {ensureInputs, run, withBuildLock} from './inputs.mjs';
import {bundleDependencies, withPreparedInputs} from './prepare.mjs';

const [command, ...args] = process.argv.slice(2);
const browser = args.includes('--browser');
const browserFlagOnly = () => {
  if (args.length > 1 || (args.length === 1 && !browser)) throw Error('Expected the optional --browser flag');
};

if (command === 'verify') {
  if (args.length) throw Error('vendor:verify takes no arguments');
  const catalogue = await loadCatalogue();
  checkDecoderToolchain(catalogue.binaryen);
  const {files, downloads, distributionOnly} = await verifySourceArchives(catalogue);
  if (downloads.length) await withBuildLock(() => ensureInputs(downloads));
  console.log('Verified ' + catalogue.pins.size + ' npm pins, ' + Object.keys(catalogue.mathjs.runtimeSources).length +
    ' embedded Math.js dependencies, ' + files + ' source, patch and license files, and ' + downloads.length +
    ' download-only archives. Distribution-only records: ' + distributionOnly + '.');
} else if (command === 'bundle') {
  browserFlagOnly();
  await bundleDependencies({browser});
} else if (command === 'offline' || command === 'browser') {
  browserFlagOnly();
  await withPreparedInputs(command === 'offline' ? 'release' : 'browser', ({python}) => {
    if (python) console.log('Browser regression interpreter: ' + python);
    else console.log('Verified release inputs are ready.');
  }, {offline: command === 'offline' || process.env.MATH_DEPS_OFFLINE === '1', browser});
} else if (command === 'check') {
  await withPreparedInputs('npm', () => run(process.execPath,
    [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', ...args]));
} else if (command === 'test') {
  await withPreparedInputs('decoder', () => run(process.execPath, ['--experimental-strip-types', '--test', ...args,
    'components/exercise/engine.test.ts', 'components/exercise/seed.test.ts', 'components/security/access.test.ts',
    'components/security/integrity.test.ts', 'components/compression/xz.test.ts', 'practice/session/session.test.ts',
    'build/release.test.mjs', 'tools/pages/release.test.mjs', 'tools/vendor/inputs.test.mjs']));
} else if (command === 'verify-release') {
  await withPreparedInputs('npm', () => run(process.execPath, ['build/verify-release.mjs', ...args]));
} else {
  throw Error('Unknown dependency command: ' + command);
}
