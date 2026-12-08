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
  return ['v3', ...shellOrder.map(shell => digests[shell])].join(':');
}

export function readShellAnchor(value: string): ShellDigests | undefined {
  const [version, ...hashes] = value.split(':');
  if (version !== 'v3' || hashes.length !== shellOrder.length ||
      !hashes.every(hash => /^[0-9a-f]{128}$/.test(hash)) || new Set(hashes).size !== hashes.length) return;
  return Object.fromEntries(shellOrder.map((shell, i) => [shell, hashes[i]])) as ShellDigests;
}

export function maskedAnchor(value: string) {
  if (value.startsWith('v3:')) return 'v3:::';
  return value.startsWith('v2:') ? 'v2::' : '';
}
