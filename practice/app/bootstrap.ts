import {fromBase64, unpackXz, XzUnavailable} from '../../components/compression/xz.ts';
import {feishuDigest, projectFeishu, kdocsCspComment, maskedAnchor, readShellAnchor, shellWarnings, type ShellBaseline} from '../../base/release-shell.ts';
import { digest512, utf8 } from '../../base/crypto.ts';
import type { StartupTiming } from '../session/runtime-log.ts';

type Section = { bytes: number; sha512: string; packedBytes: number; packedSha512: string };
declare const __MANIFEST_HASH__: string;

// WebKit splits long license text at 64 KiB. Adjacent text nodes represent the
// same HTML text; preserve every character and every intervening element/comment.
function children(parent: Node) {
  const result: unknown[] = [];
  for (const node of parent.childNodes) {
    const value = project(node), last = result.length - 1;
    if (typeof value === 'string' && typeof result[last] === 'string') result[last] += value;
    else if (value !== '') result.push(value);
  }
  return result;
}

function project(node: Node): unknown {
  if (node.nodeType === Node.DOCUMENT_NODE) return children(node);
  if (node instanceof DocumentType) return ['!', node.name, node.publicId, node.systemId];
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
  if (node.nodeType === Node.COMMENT_NODE) return ['#', node.nodeValue];
  const element = node as Element;
  const anchor = element.localName === 'meta' && element.getAttribute('name') === 'math-integrity';
  const attrs = element.getAttributeNames().sort().map(name => {
    const value = element.getAttribute(name);
    return [name, anchor && name === 'content' ? maskedAnchor(value ?? '') : value];
  });
  return [element.localName, attrs, children(element instanceof HTMLTemplateElement ? element.content : element)];
}

function failure(stage: string) {
  return new Error('练习文件完整性校验失败（' + stage + '）。请重新获取完整的网页后再打开。');
}

async function verifyShell(): Promise<ShellBaseline> {
  const anchors = document.querySelectorAll<HTMLMetaElement>('meta[name=math-integrity]');
  const refs = anchors.length === 1 && readShellAnchor(anchors[0].content);
  if (!refs) throw failure('外壳基线记录异常');
  const [first, second] = document.head.childNodes;
  const isPolicy = (n?: Node): n is HTMLMetaElement =>
    n instanceof HTMLMetaElement && n.httpEquiv.toLowerCase() === 'content-security-policy';
  const original = isPolicy(second);
  const kdocs = second?.nodeType === Node.COMMENT_NODE && second.nodeValue === kdocsCspComment;
  const feishu = isPolicy(first);
  // Project the entire DOM synchronously. Only material already bound to the
  // approved host digest may occupy the two v4 host positions.
  const tree = children(document);
  let proof: string | undefined;
  if (feishu) {
    try { proof = projectFeishu(tree); }
    catch { throw failure('网页结构与已登记外壳不匹配'); }
  }
  const bytes = utf8(JSON.stringify(tree));
  if (proof !== undefined && await digest512(utf8(proof)) !== feishuDigest)
    throw failure('网页结构与已登记外壳不匹配');
  const digest = await digest512(bytes);
  if (original && digest === refs.original) return 'original';
  if (kdocs && digest === refs.kdocs) return 'kdocs';
  if (feishu && digest === refs.feishu) return 'feishu';
  throw failure('网页结构与已登记外壳不匹配');
}

async function start() {
  const startupTimings: StartupTiming[] = [];
  let begin = performance.now();
  const baseline = await verifyShell();
  startupTimings.push({ operation: '外壳校验', start: begin, end: performance.now(),
    status: baseline === 'original' ? '完成' : '警告', detail: {original: '原版外壳', kdocs: '金山预览外壳', feishu: '飞书预览外壳'}[baseline] });
  const warning = shellWarnings[baseline];
  if (warning) {
    console.warn(warning);
    const status = document.querySelector('[role=alert]');
    if (status) status.textContent = warning;
  }
  begin = performance.now();
  const records = document.querySelectorAll('script[type="application/json"]');
  const manifestText = records[0]?.textContent;
  if (records.length !== 1 || !manifestText || await digest512(utf8(manifestText)) !== __MANIFEST_HASH__) {
    throw failure('资源清单');
  }
  const manifest = JSON.parse(manifestText) as {sections: Section[]};
  const blocks = [...document.querySelectorAll('script[type="application/octet-stream"]')];
  const names = ['样式', '练习应用', '科学计算器'];
  if (blocks.length !== names.length || manifest.sections.length !== blocks.length) throw failure('资源数量');
  const packed = await Promise.all(blocks.map(async (block, i) => {
    const data = block.textContent!, info = manifest.sections[i];
    if (!Number.isSafeInteger(info.bytes) || info.bytes <= 0 || !Number.isSafeInteger(info.packedBytes) ||
        info.packedBytes <= 0 || data.length !== 4 * Math.ceil(info.packedBytes / 3)) throw failure(names[i] + '压缩长度');
    const bytes = fromBase64(data);
    if (bytes.length !== info.packedBytes || await digest512(bytes) !== info.packedSha512) throw failure(names[i] + '压缩资源');
    return bytes;
  }));
  startupTimings.push({ operation: '资源校验', start: begin, end: performance.now(), detail: '清单及三个压缩资源' });
  async function unpack(i: number) {
    const info = manifest.sections[i];
    try {
      const bytes = await unpackXz(packed[i], info.bytes);
      if (await digest512(bytes) !== info.sha512) throw Error();
      return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    } catch (reason) {
      if (reason instanceof XzUnavailable) throw reason;
      throw failure(names[i] + '解压内容');
    }
  }
  begin = performance.now();
  const [style, app] = await Promise.all([unpack(0), unpack(1)]);
  startupTimings.push({ operation: '启动资源解压', start: begin, end: performance.now(), detail: '样式与练习应用' });
  const sheet = document.createElement('style');
  sheet.textContent = style;
  document.head.append(sheet);
  let calculator: Promise<string> | undefined;
  const entry = Object.assign(document.createElement('script'), {
    shellBaseline: baseline, startupTimings, started: false, loadCalculator: () => calculator ??= unpack(2),
  });
  entry.textContent = app;
  document.body.append(entry);
  if (!entry.started) throw Error('当前预览环境未能启动练习应用，请使用系统浏览器打开原始网页。');
}

document.addEventListener('DOMContentLoaded', () => {
  void start().catch(reason => {
    const alert = document.querySelector('[role=alert]') ?? document.body.appendChild(document.createElement('p'));
    alert.setAttribute('role', 'alert');
    alert.textContent = reason instanceof Error && (reason instanceof XzUnavailable ||
      reason.message.startsWith('练习文件完整性校验失败') || reason.message.startsWith('当前预览环境')) ?
        reason.message : '练习文件完整性校验失败。请重新获取完整的网页后再打开。';
  });
}, { once: true });
