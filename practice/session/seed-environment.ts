import type { SeedEnvironment } from '../../components/exercise/seed.ts';

interface PlatformHints {
  platform?: string;
  platformVersion?: string;
  architecture?: string;
  bitness?: string;
}
type BrowserNavigator = Navigator & {
  userAgentData?: { platform?: string; getHighEntropyValues?: (hints: string[]) => Promise<PlatformHints> };
};

function optional<T>(read: () => T): T | undefined {
  try { return read(); } catch { return undefined; }
}

async function withinBudget<T>(read: () => Promise<T> | undefined): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = read();
    if (!query) return undefined;
    const deadline = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 200); });
    return await Promise.race([query, deadline]);
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

function webglRenderer(): string | undefined {
  return optional(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') ?? canvas.getContext('webgl2');
    if (!gl) return undefined;
    try {
      const debug = optional(() => gl.getExtension('WEBGL_debug_renderer_info'));
      const unmasked = debug && optional(() => gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
      return unmasked || gl.getParameter(gl.RENDERER) || undefined;
    } finally { optional(() => gl.getExtension('WEBGL_lose_context')?.loseContext()); }
  });
}

async function readEnvironment(): Promise<SeedEnvironment> {
  const nav: BrowserNavigator | undefined = globalThis.navigator;
  if (!nav) return {};
  const uaData = optional(() => nav.userAgentData);
  const [hints, adapter] = await Promise.all([
    withinBudget(() => uaData?.getHighEntropyValues?.(['platformVersion', 'architecture', 'bitness'])),
    withinBudget(() => nav.gpu?.requestAdapter())
  ]);
  const ua = optional(() => nav.userAgent) ?? '';
  const platform = optional(() => nav.platform) ?? '';
  const osToken = ua.match(/\b(Windows NT|Android|CPU (?:iPhone )?OS|Mac OS X|CrOS \S+)\s+([\d._]+)/);
  const name = hints?.platform || optional(() => uaData?.platform) || osToken?.[1] || platform;
  const version = hints?.platformVersion || osToken?.[2].replaceAll('_', '.');
  const architecture = hints?.architecture || (platform + ' ' + ua).match(/\b(x86_64|x64|x86|i[3-6]86|aarch64|arm64|armv\d+\w*|Win64|WOW64)\b/i)?.[1];
  const bitness = hints?.bitness || undefined;
  const logicalProcessors = optional(() => nav.hardwareConcurrency) || undefined;
  const info = optional(() => adapter?.info);
  const gpu = optional(() => info?.description) || webglRenderer() ||
    optional(() => [info?.vendor, info?.architecture, info?.device].filter(Boolean).join(' '));
  const environment: SeedEnvironment = {};
  if (name || version) environment.os = { name: name || undefined, version };
  if (architecture || bitness || logicalProcessors) environment.cpu = { architecture, bitness, logicalProcessors };
  if (gpu) environment.gpu = gpu;
  return environment;
}

let environment: Promise<SeedEnvironment> | undefined;
export function getSeedEnvironment() {
  return environment ??= readEnvironment();
}
