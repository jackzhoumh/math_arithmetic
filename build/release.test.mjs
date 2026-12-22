import assert from 'node:assert/strict';
import {feishuDigest, hostMarker, projectFeishu, readShellAnchor} from '../base/release-shell.ts';
import {test} from 'node:test';
import {domCatalog, privateCSS} from './private-dom.mjs';
import {releaseShellDigests, section, sha, shellAnchor, shellDigest} from './release.mjs';

import {verifyRelease} from './verify-release.mjs';

const policy = '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;">';
const draft = '<!doctype html><html><head><meta charset="utf-8">' + policy +
  '<meta name="math-integrity" content="v4:original:kdocs:feishu"><title>四则运算</title></head><body></body></html>';

test('private CSS rewrites nested selectors and preserves public classes and attributes', () => {
  const css = privateCSS('@media (min-width: 300px) {\n' +
    '  :is(.worksheet, .ant-input)#settings[data-answer][aria-label] { color: blue }\n' +
    '  .worksheet[data-answer] { color: red }\n' +
    '}');
  const {classes, ids, attributes} = JSON.parse(domCatalog());
  assert.equal(css, '@media (min-width: 300px) {\n' +
    `  :is(.${classes.worksheet}, .ant-input)#${ids.settings}[${attributes['data-answer']}][aria-label] { color: blue }\n` +
    `  .${classes.worksheet}[${attributes['data-answer']}] { color: red }\n` +
    '}');
  assert.notEqual(classes.worksheet, 'worksheet');
  assert.notEqual(ids.settings, 'settings');
  assert.notEqual(attributes['data-answer'], 'data-answer');
});

test('three distinct shell baselines admit only the corresponding complete document', () => {
  const comment = '<!-- [sanitized: meta CSP removed] -->';
  const refs = releaseShellDigests(draft);
  const html = draft.replace('v4:original:kdocs:feishu', shellAnchor(refs));
  assert.equal(new Set(Object.values(refs)).size, 3);
  assert.equal(shellDigest(html), refs.original);
  assert.equal(shellDigest(html.replace(policy, comment)), refs.kdocs);
  for (const other of ['', comment + comment, '<!--[sanitized: meta CSP removed]-->', '<meta name="extra">']) {
    assert(!Object.values(refs).includes(shellDigest(html.replace(policy, other))));
  }
  assert.throws(() => releaseShellDigests(html.replace(policy, comment)), /reviewed CSP/);
});

test('Feishu binds the ordered host and every application node separately', () => {
  const meta = (name, content) => ['meta', [['content', content], ['name', name]], []];
  const nodes = [meta('policy', 'test'), ['script', [], ['test();']],
    ['style', [], ['body{}']], ['style', [], ['@media print{}']]];
  const head = ['head', [], [...nodes.slice(0, 3), ['meta', [['charset', 'utf-8']], []],
    meta('math-integrity', 'v4:::'), ['title', [], ['四则运算']]]];
  const tree = [['!', 'html', '', ''], ['html', [], [head, nodes[3], ['body', [], []]]]];
  const original = structuredClone(tree);
  const proof = projectFeishu(tree);
  assert.equal(proof, JSON.stringify(nodes));
  assert.notEqual(sha(proof), feishuDigest);
  assert.deepEqual(head[2][0], hostMarker('head'));
  assert.equal(sha(JSON.stringify(tree)), releaseShellDigests(draft).feishu);
  assert.throws(() => projectFeishu(tree));
  for (let i = 0; i < 4; i++) {
    const copy = structuredClone(original);
    const node = i === 3 ? copy[1][2][1] : copy[1][2][0][2][i];
    node[1].push(['data-test', 'changed']);
    assert.notEqual(projectFeishu(copy), proof);
  }
  const moved = structuredClone(original);
  moved[1][2].reverse();
  assert.throws(() => projectFeishu(moved));
  assert.notEqual(releaseShellDigests(draft.replace('<body>', '<body lang="zh">')).feishu,
    releaseShellDigests(draft).feishu);
  assert.equal(readShellAnchor(shellAnchor(releaseShellDigests(draft)).replace('v4:', 'v3:')), undefined);
});

async function releaseFixture(id) {
  const loader = '/* loader ' + id + ' */', app = '/* app ' + id + ' */', calc = '/* calculator ' + id + ' */';
  const policyFor = programs => '<meta http-equiv="Content-Security-Policy" content="script-src ' +
    programs.map(program => "'sha256-" + sha(program, 'sha256', 'base64') + "'").join(' ') + '">';
  const calculator = '<html><head>' + policyFor([calc]) + '</head><body><script>' + calc + '</script></body></html>';
  const parts = await Promise.all(['.' + id + '{}', app, calculator].map(section));
  const manifest = JSON.stringify({version: 1, webCrypto: true, codec: 'xz-lzma2-6-crc32', sections: parts.map(p => p.info)});
  const source = draft.replace(policy, () => policyFor([loader, app, calc])).replace('<body></body>', () =>
    '<body><div id="' + id + '"></div><script type="application/json">' + manifest + '</script>' +
    parts.map(p => '<script type="application/octet-stream">' + p.data + '</script>').join('') +
    '<script>' + loader + '</script></body>');
  const refs = releaseShellDigests(source);
  return {source, refs, manifestHash: sha(manifest), html: source.replace('v4:original:kdocs:feishu', shellAnchor(refs))};
}

test('release rotation refreshes each named slot and rejects one stale slot on the final bytes', async () => {
  const [old, current] = await Promise.all(['old-private-id', 'new-private-id'].map(releaseFixture));
  assert.notEqual(sha(old.html), sha(current.html));
  assert.notEqual(old.manifestHash, current.manifestHash);
  for (const release of [old, current]) {
    assert.deepEqual(await verifyRelease(Buffer.from(release.html), {manifestHash: release.manifestHash}), release.refs);
  }
  for (const name of ['original', 'kdocs', 'feishu']) {
    assert.notEqual(old.refs[name], current.refs[name]);
    const stale = {...current.refs, [name]: old.refs[name]};
    const mixed = current.html.replace(shellAnchor(current.refs), shellAnchor(stale));
    await assert.rejects(verifyRelease(Buffer.from(mixed)), new RegExp(name + ' 外壳'));
  }
  await assert.rejects(verifyRelease(Buffer.from(current.html), {manifestHash: old.manifestHash}), /资源清单与本次编译/);
  await assert.rejects(verifyRelease(Buffer.from(current.html), {rootId: 'old-private-id'}), /本版练习挂载节点/);
  await assert.doesNotReject(verifyRelease(Buffer.from(current.html), {webCrypto: true}));
  await assert.rejects(verifyRelease(Buffer.from(current.html), {webCrypto: false}), /Web Crypto 模式/);
});

test('a valid shell cannot publish a CSP for an old loader or an inconsistent resource', async () => {
  const {source} = await releaseFixture('verify');
  for (const [draft, error] of [
    [source.replace('/* loader verify */', '/* next revision */'), /主页面 CSP/],
    [source.replace(/("packedSha512":")[0-9a-f]{128}/, '$1' + 'e'.repeat(128)), /压缩资源与清单/],
    [source.replace('<body>', '<body><meta name="math-integrity" content="v4:::">'), /外壳摘要槽数量/],
  ]) {
    const html = draft.replace('v4:original:kdocs:feishu', shellAnchor(releaseShellDigests(draft)));
    await assert.rejects(verifyRelease(Buffer.from(html)), error);
  }
});
