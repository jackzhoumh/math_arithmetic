// Generate a diagnostic attachment from the current distribution without rebuilding it.
import {build} from 'esbuild';
import {parse, serialize} from 'parse5';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {releaseShellDigests, shellAnchor, sha} from '../build/release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = await readFile(path.join(root, 'index.html'), 'utf8');
const document = parse(source);
const child = (parent, tag) => parent.childNodes.find(n => n.tagName === tag);
const attr = (node, name) => node.attrs.find(a => a.name === name);
const html = child(document, 'html'), head = child(html, 'head'), body = child(html, 'body');
const policy = head.childNodes[1];
const anchor = head.childNodes.find(n => n.attrs?.some(a => a.name === 'name' && a.value === 'math-integrity'));
const scripts = body.childNodes.filter(n => n.tagName === 'script');
if (scripts.length !== 5 || !anchor || attr(policy, 'http-equiv')?.value !== 'Content-Security-Policy') {
  throw Error('无法识别当前发布结构');
}
const published = releaseShellDigests(source);
const previous = attr(anchor, 'content').value.startsWith('v2:');
const anchorFor = refs => previous ? 'v2:' + refs.original + ':' + refs.kdocs : shellAnchor(refs);
if (attr(anchor, 'content').value !== anchorFor(published)) throw Error('发布文件的外壳校验失败');
const loader = scripts[4];
const oldLoaderHash = sha(loader.childNodes[0].value, 'sha256', 'base64');
const originalCsp = attr(policy, 'content').value;
if (!originalCsp.includes("'sha256-" + oldLoaderHash + "'")) throw Error('发布文件的启动脚本与 CSP 不符');
const status = child(child(body, 'div'), 'p');
const oldStatus = status.childNodes[0].value;
const waiting = '正在生成附件预览诊断。如果一直显示这行文字，请回报“诊断未启动”。';

// The embedded comparison document is inert and small. Retain exact fingerprints of
// the four published resource blocks and all license text. The loader describes itself
// separately because its bytes include this comparison document.
for (const script of scripts.slice(0, 4)) {
  const text = script.childNodes[0];
  text.value = '@sha512/' + sha(text.value);
}
const licenseText = child(child(body, 'template').content, 'pre').childNodes[0];
licenseText.value = '@sha512/' + sha(licenseText.value);
loader.childNodes[0].value = '@diagnostic-loader';
attr(policy, 'content').value = originalCsp.replace(oldLoaderHash, '@self');
attr(anchor, 'content').value = previous ? 'v2::' : 'v3:::';
status.childNodes[0].value = waiting;
const probe = await build({
  absWorkingDir: root, entryPoints: ['tools/preview-sample.js'], bundle: true, write: false,
  minify: true, legalComments: 'inline', format: 'iife', platform: 'browser',
  target: ['safari16', 'chrome105', 'firefox105'], supported: {'inline-script': true},
  define: {__REFERENCE__: JSON.stringify(serialize(document)), __RELEASE__: JSON.stringify(sha(source).slice(0, 16))}
});
const code = probe.outputFiles[0].text, hash = sha(code, 'sha256', 'base64');
const draft = source.replace(oldStatus, () => waiting)
  .replace("'sha256-" + oldLoaderHash + "'", () => "'sha256-" + hash + "'")
  .replace(/<script>[\s\S]*?<\/script>/, () => '<script>' + code + '</script>');
const originalAnchor = anchorFor(published);
const sample = releaseShellDigests(draft);
const result = draft.replace(originalAnchor, () => anchorFor(sample));
const assets = text => [...text.matchAll(/<script type="application\/(?:json|octet-stream)">([^<]*)<\/script>/g)].map(m => m[1]);
if (JSON.stringify(assets(result)) !== JSON.stringify(assets(source)) || assets(result).length !== 4) {
  throw Error('诊断附件与发布文件的清单或资源段不一致');
}
const output = path.join(root, 'out/diagnostics/math-preview-sample.html');
await mkdir(path.dirname(output), {recursive: true});
await writeFile(output, result);
console.log('诊断附件 ' + output + '\n诊断脚本 SHA-256 ' + sha(code, 'sha256') + '\n附件 SHA-512 ' + sha(result));
