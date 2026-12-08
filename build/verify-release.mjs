// Verify the final single file independently of the strings used to assemble it.
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {parse} from 'parse5';
import lzma from 'lzma-native';
import {readShellAnchor, shellOrder} from '../base/release-shell.ts';
import {releaseFiles} from './publish.mjs';
import {releaseShellDigests, sha} from './release.mjs';

const attr = (node, key) => node.attrs.find(a => a.name === key)?.value;
const textOf = node => node.childNodes.map(child => child.value).join('');
const utf8 = new TextDecoder('utf-8', {fatal: true});
const sectionNames = ['样式', '练习应用', '科学计算器'];

function* elements(node) {
  if (node.tagName) yield node;
  // A template's content is inert and is excluded by document.querySelectorAll, too.
  for (const child of node.childNodes ?? []) yield* elements(child);
}

function one(nodes, label) {
  if (nodes.length !== 1) throw Error(label + '数量异常');
  return nodes[0];
}

function inlineScript(nodes, label) {
  const script = one(nodes.filter(n => n.tagName === 'script' && !attr(n, 'type')), label);
  if (attr(script, 'src') !== undefined) throw Error(label + '必须内嵌在成品中');
  return textOf(script);
}

function scriptPolicy(nodes, programs, label) {
  const policy = one(nodes.filter(n => n.tagName === 'meta' && attr(n, 'http-equiv')?.toLowerCase() === 'content-security-policy'), label + ' CSP');
  const directives = (attr(policy, 'content') ?? '').split(';').map(s => s.trim().split(/\s+/));
  const sources = directives.find(words => words[0].toLowerCase() === 'script-src') ?? [];
  const actual = new Set(sources.filter(word => /^'sha(?:256|384|512)-/.test(word)));
  const expected = new Set(programs.map(program => "'sha256-" + sha(program, 'sha256', 'base64') + "'"));
  if (actual.size !== expected.size || [...expected].some(hash => !actual.has(hash))) {
    throw Error(label + ' CSP 与本版脚本指纹不一致');
  }
}

async function verifiedText(block, row, name) {
  const encoded = textOf(block), packed = Buffer.from(encoded, 'base64');
  if (!row || !Number.isSafeInteger(row.bytes) || row.bytes <= 0 || packed.length !== row.packedBytes ||
      packed.toString('base64') !== encoded || sha(packed) !== row.packedSha512 || packed[6] !== 0 || packed[7] !== 1) {
    throw Error(name + '压缩资源与清单不一致');
  }
  const stream = Readable.from([packed]).pipe(lzma.createDecompressor());
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > row.bytes) throw Error(name + '解压后超出清单长度');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  if (size !== row.bytes || sha(raw) !== row.sha512) throw Error(name + '原文与清单不一致');
  return utf8.decode(raw);
}

export async function verifyRelease(bytes, {manifestHash, rootId, noticesId, webCrypto} = {}) {
  const html = utf8.decode(bytes);
  const nodes = [...elements(parse(html))];
  const anchor = one(nodes.filter(n => n.tagName === 'meta' && attr(n, 'name') === 'math-integrity'), '外壳摘要槽');
  const recorded = readShellAnchor(attr(anchor, 'content') ?? '');
  if (anchor.parentNode?.tagName !== 'head' || !recorded) throw Error('外壳摘要槽无效');
  const expected = releaseShellDigests(html);
  for (const shell of shellOrder) {
    if (recorded[shell] !== expected[shell]) throw Error(shell + ' 外壳 SHA-512 与最终文件不一致');
  }
  if (rootId !== undefined || noticesId !== undefined) {
    const body = one(nodes.filter(n => n.tagName === 'body'), '文档主体');
    const liveBody = new Set(elements(body));
    for (const [id, label, template] of [[rootId, '本版练习挂载节点', false], [noticesId, '本版许可模板', true]]) {
      if (id === undefined) continue;
      const target = one(nodes.filter(n => attr(n, 'id') === id), label);
      if (!liveBody.has(target) || (target.tagName === 'template') !== template) throw Error(label + '位置或类型异常');
    }
  }

  const scripts = nodes.filter(n => n.tagName === 'script');
  const manifestText = textOf(one(scripts.filter(n => attr(n, 'type') === 'application/json'), '资源清单'));
  if (manifestHash !== undefined && sha(manifestText) !== manifestHash) {
    throw Error('资源清单与本次编译的启动脚本不一致');
  }
  const manifest = JSON.parse(manifestText);
  const blocks = scripts.filter(n => attr(n, 'type') === 'application/octet-stream');
  if (manifest.version !== 1 || manifest.codec !== 'xz-lzma2-6-crc32' || !Array.isArray(manifest.sections) ||
      blocks.length !== sectionNames.length || manifest.sections.length !== blocks.length) throw Error('资源清单格式无效');
  if (webCrypto !== undefined && manifest.webCrypto !== webCrypto) throw Error('成品 Web Crypto 模式与构建配置不一致');
  const [, app, calculator] = await Promise.all(blocks.map((block, i) => verifiedText(block, manifest.sections[i], sectionNames[i])));
  const calcNodes = [...elements(parse(calculator))];
  const calcScript = inlineScript(calcNodes, '计算器脚本');
  scriptPolicy(calcNodes, [calcScript], '计算器');
  scriptPolicy(nodes, [inlineScript(scripts, '启动脚本'), app, calcScript], '主页面');
  return recorded;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [main, ...copies] = await Promise.all(releaseFiles.map(file => readFile(new URL('../' + file, import.meta.url))));
  if (copies.some(copy => !copy.equals(main))) throw Error('发布入口的文件内容不一致');
  const digests = await verifyRelease(main);
  for (const shell of shellOrder) console.log(shell + ' SHA-512 ' + digests[shell]);
  console.log(releaseFiles.length + ' 个发布入口校验通过，整文件 SHA-512 ' + sha(main));
}
