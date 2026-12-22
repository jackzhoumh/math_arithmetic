// Exact preview values observed in independent openings of the same attachment.
export const kdocsCspComment = ' [sanitized: meta CSP removed] ';
export const shellWarnings = {
  original: '',
  kdocs: '已匹配金山预览外壳。原网页的内容安全策略（CSP）标签已缺失，请确认文件来源。',
  feishu: '已匹配飞书附件预览。页面使用飞书的内容安全策略（CSP），复制与打印由飞书管理。'
};
export type ShellBaseline = keyof typeof shellWarnings;
export type ShellDigests = Record<ShellBaseline, string>;
export const shellOrder = ['original', 'kdocs', 'feishu'] as const;

export function shellAnchor(digests: ShellDigests) {
  return ['v4', ...shellOrder.map(shell => digests[shell])].join(':');
}

export function readShellAnchor(value: string): ShellDigests | undefined {
  const [version, ...hashes] = value.split(':');
  if (version !== 'v4' || hashes.length !== shellOrder.length ||
      !hashes.every(hash => /^[0-9a-f]{128}$/.test(hash)) || new Set(hashes).size !== hashes.length) return;
  return Object.fromEntries(shellOrder.map((shell, i) => [shell, hashes[i]])) as ShellDigests;
}

export function maskedAnchor(value: string) {
  if (value.startsWith('v4:')) return 'v4:::';
  if (value.startsWith('v3:')) return 'v3:::';
  return value.startsWith('v2:') ? 'v2::' : '';
}

// SHA-512 of the ordered JSON projection of the four approved host nodes.
// No third-party markup or executable preview script is bundled.
export const feishuDigest = 'c9a11a6f3e81d7db87c13df39fada622b24b9f6a529cd6b2a90e568e2b2e936d33faef22472479d177742f7cb28ece0412ca736d6d2a7cf74281599c4bfe4d99';

// These records cannot be produced by projecting an HTML element. Both locations
// are bound into the whole-document digest, including all surrounding siblings.
export function hostMarker(position: 'head' | 'print') {
  return ['!feishu-v4', position, feishuDigest];
}

export function projectFeishu(tree: unknown[]): string {
  const root = tree.find(n => Array.isArray(n) && n[0] === 'html') as unknown[] | undefined;
  const children = root?.[2];
  if (!Array.isArray(children)) throw Error('预览页面结构不完整');
  const head = children[0]?.[2];
  if (children[0]?.[0] !== 'head' || !Array.isArray(head) ||
      head[0]?.[0] !== 'meta' || head[1]?.[0] !== 'script' || head[2]?.[0] !== 'style' ||
      children[1]?.[0] !== 'style' || children[2]?.[0] !== 'body')
    throw Error('预览节点位置不匹配');
  const proof = JSON.stringify([head[0], head[1], head[2], children[1]]);
  head.splice(0, 3, hostMarker('head'));
  children[1] = hostMarker('print');
  return proof;
}
