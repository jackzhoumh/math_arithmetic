import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publish, releaseFiles } from './publish.mjs';
import { webCryptoMode } from './options.mjs';
import { verifiedDecoder } from './xz-decoder.mjs';
import { root, vendorPath } from '../tools/vendor/catalog.mjs';
import { withPreparedInputs } from '../tools/vendor/prepare.mjs';

process.chdir(root);
const native = await webCryptoMode(process.argv.slice(2));
await withPreparedInputs('release', async ({calc: calcInfo, calculator: calcRoot}) => {
  const {build} = await import('esbuild');
  const {sha, section, releaseShellDigests, shellAnchor, protectSources} = await import('./release.mjs');
  const {domCatalog, id} = await import('./private-dom.mjs');
  const {verifyRelease} = await import('./verify-release.mjs');
  const protect = protectSources(root, native);
  const read = filename => readFile(filename, 'utf8');
  const upstream = path.join(calcRoot, 'src');
  const calcEntry = path.join(upstream, 'app.js');
  const calcImport = './' + path.relative(root, calcEntry).split(path.sep).join('/');
  const browser = {
    absWorkingDir: root, bundle: true, minify: true, platform: 'browser', format: 'iife',
    target: ['safari16', 'chrome105', 'firefox105'], legalComments: 'inline',
    plugins: [protect],
    define: { 'process.env.NODE_ENV': '"production"' },
    supported: { 'inline-script': true, 'inline-style': true }
  };
  const app = await build({ ...browser, entryPoints: ['practice/app/App.tsx'], outfile: 'out/app.js', write: false, metafile: true });
  const appJS = app.outputFiles.find(file => path.extname(file.path) === '.js').text;
  const appCSS = app.outputFiles.find(file => path.extname(file.path) === '.css').text;

  // Bundle the original ESM application and its vendored math.js for offline file:// use.
  const calc = await build({
    ...browser, stdin: {
      contents: 'import ' + JSON.stringify(calcImport) + '; import "./components/calculator/zh.js";',
      resolveDir: root
    },
    write: false, alias: { mathjs: path.resolve(upstream, 'vendor/mathjs.js') },
    plugins: [protect, { name: 'embed-calc', setup(api) {
      api.onLoad({ filter: /[\\/]src[\\/]app\.js$/ }, async ({ path: filename }) => {
        if (filename !== calcEntry) return;
        const contents = (await read(filename)).replace(/^if \('serviceWorker' in navigator\).*$/m, '');
        return { contents, resolveDir: path.dirname(filename) };
      });
    } }]
  });
  const sourceHTML = await read(upstream + '/index.html');
  const body = sourceHTML.slice(sourceHTML.indexOf('<body>') + 6, sourceHTML.indexOf('<script type="module"'));
  const math = (await read(upstream + '/vendor/math.js')).replace(/\/\/# sourceMappingURL=.*$/gm, '');
  const code = (math + '\n;\n' + calc.outputFiles[0].text).replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n');
  const hash = sha(code, 'sha256', 'base64');
  const html = [
    '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>科学计算器</title><link rel="icon" href="data:,">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'sha256-' + hash + '\'; style-src \'unsafe-inline\'; img-src data: blob:; base-uri \'none\'; form-action \'none\'">',
    '<style>', await read(upstream + '/styles.css'), '</style></head><body>', body,
    '<script>' + code + '</script></body></html>'
  ].join('\n');

  const sections = await Promise.all([appCSS, appJS, html].map(section));
  const manifest = JSON.stringify({ version: 1, webCrypto: native, codec: 'xz-lzma2-6-crc32', sections: sections.map(s => s.info) });
  const manifestHash = sha(manifest);
  const loader = await build({ ...browser, entryPoints: ['practice/app/bootstrap.ts'], write: false, metafile: true,
    define: { ...browser.define, __MANIFEST_HASH__: JSON.stringify(manifestHash),
      __XZ_WASM__: JSON.stringify(await verifiedDecoder()) } });
  const loaderOutput = Object.values(loader.metafile.outputs)[0];
  if (!Object.entries(loaderOutput.inputs).some(([name, usage]) =>
      name.endsWith('out/vendor-cache/generated/xz-decoder/decoder.generated.js') && usage.bytesInOutput > 0) || loaderOutput.imports.length) {
    throw Error('The JavaScript XZ decoder must be bundled in the single-file loader');
  }
  const loaderJS = loader.outputFiles[0].text;
  const packages = new Set();
  for (const out of [...Object.values(app.metafile.outputs), ...Object.values(loader.metafile.outputs)]) for (const [filename, usage] of Object.entries(out.inputs)) {
    const dir = filename.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    if (dir && usage.bytesInOutput) packages.add(dir);
  }
  // The release embeds the upstream decoder binary and its JS translation directly.
  const xzPackage = path.dirname(fileURLToPath(import.meta.resolve('xz-decompress'))) + '/../..';
  packages.add(path.relative(root, path.resolve(xzPackage)));
  const notices = [
    'Project code · Apache-2.0\n' + await read('LICENSE'),
    await read('THIRD_PARTY_NOTICES.md')
  ];
  for (const dir of [...packages].sort()) {
    const pkg = JSON.parse(await read(path.join(dir, 'package.json')));
    const license = (await readdir(dir)).find(f => /^(licen[sc]e|copying)(\.(md|txt|mit))?$/i.test(f));
    const licenseFile = license ? path.join(dir, license) : path.join('third_party/licenses', pkg.name.replace(/^@/, '').replace('/', '-') + '-' + pkg.version + '.txt');
    notices.push(pkg.name + ' ' + pkg.version + '\n' + await read(licenseFile));
  }
  notices.push(calcInfo.name + ' · ' + calcInfo.origin + ' @ ' + calcInfo.revision + '\n' + await read(path.join(calcRoot, 'LICENSE')),
    await read(upstream + '/vendor/math.js.LICENSE.txt'), await read(vendorPath(calcInfo.mathjs.source + '/LICENSE')));
  notices.push(await read(vendorPath('mathjs/NOTICE')));
  const bundled = JSON.parse(await read(vendorPath('mathjs/source.json'))).runtimeSources;
  for (const [label, record] of Object.entries(bundled)) {
    const source = JSON.parse(await read(vendorPath(record)));
    const names = Object.keys(source.licenses);
    const files = names.length ? names.map(name => path.join(path.dirname(record), name)) :
      ['licenses/' + label.replace('@', '-') + '.txt'];
    const texts = await Promise.all(files.map(file => read(vendorPath(file))));
    notices.push([label + ' · ' + source.npm[label].license, source.origin, ...texts].join('\n'));
  }
  const noticeText = notices.join('\n\n');
  const scripts = [loaderJS, appJS, code].map(js => "'sha256-" + sha(js, 'sha256', 'base64') + "'").join(' ');
  const slots = {
    CSP: "default-src 'none'; script-src " + scripts + " 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'self' about:; base-uri 'none'; form-action 'none'",
    ANCHOR: 'v4:@original@:@kdocs@:@feishu@', ROOT: id('root'), NOTICES_ID: id('third-party-notices'),
    NOTICES: noticeText.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    MANIFEST: manifest, STYLE: sections[0].data, APP: sections[1].data, CALC: sections[2].data, LOADER: loaderJS
  };
  // Compact only the template, before inserting license text or executable payloads.
  const template = (await read('practice/app/shell.html')).trim().replace(/>\s+</g, '><') + '\n';
  for (const key of Object.keys(slots)) {
    if (template.split('{{' + key + '}}').length !== 2) throw new Error('Missing or duplicate HTML slot ' + key);
  }
  function render(anchor) {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
      if (!Object.hasOwn(slots, key)) throw new Error('Unknown HTML slot ' + key);
      return key === 'ANCHOR' ? anchor : slots[key];
    });
  }
  const shells = releaseShellDigests(render(slots.ANCHOR));
  const bytes = Buffer.from(render(shellAnchor(shells)));
  await verifyRelease(bytes, {manifestHash, rootId: slots.ROOT, noticesId: slots.NOTICES_ID});
  await writeFile('out/dom-names.json', domCatalog());
  await publish(bytes);
  console.log('Published ' + releaseFiles.join(', ') + ' (' + bytes.length + ' bytes, Web Crypto ' + (native ? 'on' : 'off') + ').');
  console.log('SHA-512 ' + sha(bytes));
});
