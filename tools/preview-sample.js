// Read only this attachment. No network, parent-frame, browser storage or clipboard access.
import {sha256, sha512} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {kdocsCspComment, maskedAnchor, feishuDigest, projectFeishu} from '../base/release-shell.ts';

const loader = document.currentScript;
const bytes = text => new TextEncoder().encode(text);
const digest = text => bytesToHex(sha512(bytes(text)));
const short = text => bytesToHex(sha256(bytes(text))).slice(0, 16);

function children(parent) {
  const list = [];
  for (const child of parent.childNodes) {
    const item = project(child), last = list.length - 1;
    if (typeof item === 'string' && typeof list[last] === 'string') list[last] += item;
    else if (item !== '') list.push(item);
  }
  return list;
}

// Same canonical document shape as the publication. Hash before displaying the report.
function project(n) {
  if (n.nodeType === 9) return children(n);
  if (n.nodeType === 10) return ['!', n.name, n.publicId, n.systemId];
  if (n.nodeType === 3) return n.nodeValue;
  if (n.nodeType === 8) return ['#', n.nodeValue];
  const anchor = n.localName === 'meta' && n.getAttribute('name') === 'math-integrity';
  const attrs = n.getAttributeNames().sort().map(k => {
    const v = n.getAttribute(k);
    return [k, anchor && k === 'content' ? maskedAnchor(v) : v];
  });
  return [n.localName, attrs, children(n instanceof HTMLTemplateElement ? n.content : n)];
}

const valueOf = (n, key) => n[1].find(a => a[0] === key)?.[1];
const kind = n => typeof n === 'string' ? '#text' : n[0];
function key(n) {
  if (kind(n) === 'meta') return 'meta:' + (valueOf(n, 'http-equiv') || valueOf(n, 'name') || (valueOf(n, 'charset') ? 'charset' : ''));
  if (kind(n) === 'script') return 'script:' + (valueOf(n, 'type') || 'executable');
  return kind(n);
}
const label = value => /^[a-zA-Z#][a-zA-Z0-9:_.-]{0,48}$/.test(value) ? value : '自定义名称#' + short(value);
function safeValue(name, value) {
  if (value === '') return '空值';
  if (['lang', 'dir', 'charset', 'type', 'http-equiv', 'name', 'referrerpolicy', 'crossorigin', 'rel'].includes(name) &&
      /^(?:zh-CN|en|en-US|ltr|rtl|auto|utf-8|content-security-policy|content-type|referrer|viewport|theme-color|math-integrity|text\/javascript|module|application\/json|application\/octet-stream|no-referrer|origin|strict-origin-when-cross-origin|anonymous|icon|stylesheet)$/i.test(value)) return value;
  return value.length + '字符#' + short(value);
}
function describe(node) {
  const tag = kind(node);
  if (tag === '#') return node[1] === kdocsCspComment ? '已登记的金山 CSP 注释' : '注释 ' + safeValue('', node[1]);
  if (tag === '#text') return '文本 ' + safeValue('', node);
  if (tag === '!') return '文档类型声明';
  const fields = node[1].slice(0, 8).map(([name, value]) => label(name) + '=' + safeValue(name, value));
  const info = fields.length ? ' ' + fields.join(' ') : '';
  return '<' + label(tag) + info + '> #' + short(JSON.stringify(node));
}

function index(nodes) {
  const seen = new Map(), indexed = new Map();
  for (const [position, node] of nodes.entries()) {
    const id = key(node), count = (seen.get(id) || 0) + 1;
    seen.set(id, count);
    indexed.set(id + ':' + count, {node, position: position + 1});
  }
  return indexed;
}

function differences(before, after, path, lines) {
  const left = index(before), right = index(after);
  const common = map => [...map.keys()].filter(k => left.has(k) && right.has(k));
  if (JSON.stringify(common(left)) !== JSON.stringify(common(right))) lines.push(path + ' 共同节点的相对顺序改变');
  for (const [k, a] of left) {
    const b = right.get(k), from = a.node;
    if (!b) { lines.push(path + '[' + a.position + '] 缺少 ' + describe(from)); continue; }
    const to = b.node, next = path + '/' + (kind(to) === '!' ? 'doctype' : label(kind(to))) + '[' + b.position + ']';
    if (typeof from === 'string') {
      const matches = from === '@diagnostic-loader' ? to === loader?.textContent :
        from.startsWith('@sha512/') ? digest(to) === from.slice(8) : from === to;
      if (!matches) lines.push(next + ' 内容变化，实测 ' + safeValue('', to));
    } else if (from[0] === '!' || from[0] === '#') {
      if (JSON.stringify(from) !== JSON.stringify(to)) lines.push(next + ' 变化为 ' + describe(to));
    } else {
      const expected = new Map(from[1]), actual = new Map(to[1]);
      for (const name of new Set([...expected.keys(), ...actual.keys()])) {
        if (expected.get(name) === actual.get(name)) continue;
        const change = !actual.has(name) ? '缺少' : !expected.has(name) ? '新增' : '改动';
        lines.push(next + ' ' + change + '属性 ' + label(name) + (actual.has(name) ? ' = ' + safeValue(name, actual.get(name)) : ''));
      }
      differences(from[2], to[2], next, lines);
    }
  }
  for (const [k, b] of right) if (!left.has(k)) lines.push(path + '[' + b.position + '] 新增 ' + describe(b.node));
}

function report() {
  const actual = project(document);
  let snapshot = digest(JSON.stringify(actual));
  const projected = project(document);
  if (document.head.firstChild instanceof HTMLMetaElement &&
      document.head.firstChild.httpEquiv.toLowerCase() === 'content-security-policy') {
    try {
      if (digest(projectFeishu(projected)) === feishuDigest)
        snapshot = digest(JSON.stringify(projected));
    } catch { /* Report unrecognized previews with their original structure. */ }
  }
  const anchors = document.querySelectorAll('meta[name="math-integrity"]');
  const refs = anchors.length === 1 ? anchors[0].content.split(':') : [];
  const match = ({1: '原版', 2: '金山', 3: '飞书'})[refs.indexOf(snapshot)] || '未登记';
  const reference = new DOMParser().parseFromString(__REFERENCE__, 'text/html');
  const csp = reference.head.querySelector('meta[http-equiv]');
  const scriptBytes = sha256(bytes(loader?.textContent || ''));
  csp.content = csp.content.replace('@self', btoa(String.fromCharCode(...scriptBytes)));
  const lines = [];
  differences(project(reference), actual, '文档', lines);
  const selector = 'script[type="application/json"],script[type="application/octet-stream"]';
  const assets = [...document.querySelectorAll(selector)];
  const expected = [...reference.querySelectorAll(selector)];
  const verified = expected.filter((s, i) => assets[i] && s.textContent === '@sha512/' + digest(assets[i].textContent)).length;
  const result = ['附件预览诊断结果', '发布版本 ' + __RELEASE__ + '　外壳匹配 ' + match,
    '清单和资源段一致 ' + verified + '/4　实际段数 ' + assets.length,
    '与原版的结构差异 ' + lines.length + ' 处', ...lines.slice(0, 14)];
  if (lines.length > 14) result.push('报告显示前 14 处差异');
  result.push('本次外壳 SHA-512 ' + snapshot, '诊断脚本 SHA-256 ' + bytesToHex(scriptBytes));
  return result.join('\n');
}

document.addEventListener('DOMContentLoaded', () => {
  let result;
  try { result = report(); } catch { result = '诊断未能读取附件自身的网页结构。'; }
  const alert = document.querySelector('[role="alert"]') || document.body.appendChild(document.createElement('p'));
  alert.textContent = result;
  alert.style.whiteSpace = 'pre-wrap';
  alert.style.overflowWrap = 'anywhere';
}, {once: true});
