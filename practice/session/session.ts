import { configError, defaults, effectiveHintDelayMs, exerciseRulesError } from '../../components/exercise/config.ts';
import type { Config, ExerciseRules } from '../../components/exercise/config.ts';
import { presetRules } from '../../components/exercise/difficulty.ts';
import type { DifficultyPreset } from '../../components/exercise/difficulty.ts';
import { currentGeneratorVersion, generateAsync, newSeed } from '../../components/exercise/generate.ts';
import type { GeneratorVersion, Question } from '../../components/exercise/generate.ts';
import { emptyEntry, netPoints } from '../../components/exercise/grade.ts';
import type { Entry } from '../../components/exercise/grade.ts';
import { browserCache } from '../../base/browser-cache.ts';
import { practiceKey } from '../../base/backup-storage.ts';
import { calculate, decimalText, parseNumber } from '../../base/math.ts';
import { getSeedEnvironment } from './seed-environment.ts';

export interface Session { config: Config; group: number; seed: string; generatorVersion: GeneratorVersion; questions: Question[]; entries: Entry[] }
type Saved = Pick<Session, 'config' | 'group' | 'seed' | 'entries'> & {
  generatorVersion?: GeneratorVersion; points?: string; customPresets?: DifficultyPreset[];
};
export async function nextGroup(config: Config, group: number, seed?: string, generatorVersion: GeneratorVersion = currentGeneratorVersion, signal?: AbortSignal): Promise<Session> {
  const groupSeed = seed ?? newSeed(group, config, await getSeedEnvironment());
  const questions = await generateAsync(config, groupSeed, generatorVersion, signal);
  return { config, group, seed: groupSeed, generatorVersion, questions, entries: questions.map(emptyEntry) };
}
export async function loadSession(signal?: AbortSignal) {
  const raw = browserCache.peek(practiceKey);
  if (!raw) return nextGroup(defaults, 1, undefined, undefined, signal);
  const saved = JSON.parse(raw);
  if (configError(saved.config) || !Number.isSafeInteger(saved.group) || saved.group < 1 || typeof saved.seed !== 'string') {
    throw new Error('已保存的练习无法恢复。');
  }
  // Sheets saved before generator versions must replay the original draws for their answers.
  const session = await nextGroup(saved.config, saved.group, saved.seed, saved.generatorVersion ?? 1, signal);
  if (!Array.isArray(saved.entries) || saved.entries.length !== session.questions.length) throw new Error('已保存的作答数量无效。');
  session.entries = saved.entries.map((e: Entry, i: number) => {
    const valid = (p: unknown) => Array.isArray(p) && (p.length === 2 || session.questions[i].kind === 'fraction' && p.length === 3)
      && p.every(v => typeof v === 'string');
    if (!valid(e?.input) || (e.checked !== undefined && !valid(e.checked)) || (e.alternateFraction !== undefined && !valid(e.alternateFraction))) {
      throw new Error('已保存的作答格式无效。');
    }
    return e;
  });
  return session;
}
const sameGroup = (a: Saved, b: Saved) => a.group === b.group && a.seed === b.seed &&
  (a.generatorVersion ?? 1) === (b.generatorVersion ?? 1);

// Reconciliation calls this again with verified current data on a concurrent write.
// The stored first mark is the settlement receipt, including grades earned with scoring off.
export function mergePractice(current: Saved | null, next: Saved, previous?: Saved | null): Saved {
  if (!current) return next;
  if (previous === null) return current; // Another tab finished creating the initial sheet.
  let config = next.config;
  if (previous && effectiveHintDelayMs(config) === effectiveHintDelayMs(previous.config) &&
      effectiveHintDelayMs(config) !== effectiveHintDelayMs(current.config)) {
    // Saving other settings or starting a group from an older tab carries forward the latest delay.
    config = { ...config, hintDelayMs: current.config.hintDelayMs };
  }
  if (!sameGroup(current, next)) {
    if (next.group !== current.group + 1 || previous && !sameGroup(current, previous)) {
      throw new Error('其他标签页已更换练习，请刷新以继续当前组。');
    }
    return { ...next, config, points: current.points, customPresets: current.customPresets };
  }
  let correct = 0, wrong = 0;
  const entries = next.entries.map((entry, index) => {
    const stored = current.entries[index], before = previous?.entries[index];
    if (entry === before) return stored;
    if (!stored.first && entry.first && !before?.first) {
      if (entry.first === 'correct') correct++;
      else wrong++;
    }
    const merged = { ...entry, first: stored.first ?? entry.first };
    // An input-only edit from an older tab must retain grades committed in another tab.
    if (before) for (const key of ['input', 'checked', 'latest', 'waiting', 'alternateFraction'] as const) {
      if (entry[key] === before[key]) Object.assign(merged, { [key]: stored[key] });
    }
    return merged;
  });
  let points = current.points;
  if (next.config.scoring[next.config.mode] && (correct || wrong)) {
    points = decimalText(calculate('+', parseNumber(points ?? '0')!, netPoints(next.config, correct, wrong)))!;
  }
  return { ...next, entries, config: previous?.config === next.config ? current.config : config, points,
    customPresets: current.customPresets };
}

export async function saveSession(session: Session, resetDamaged = false, previous?: Session | null): Promise<Session> {
  const { config, group, seed, generatorVersion, entries } = session;
  const next: Saved = { config, group, seed, entries, generatorVersion: generatorVersion === 1 ? undefined : generatorVersion };
  let result = next;
  await browserCache.setItem(practiceKey, raw => {
    result = mergePractice(raw && !resetDamaged ? JSON.parse(raw) : null, next, previous);
    return JSON.stringify(result);
  }, resetDamaged);
  if (!sameGroup(session, result)) return loadSession();
  return JSON.stringify([entries, config]) === JSON.stringify([result.entries, result.config]) ? session :
    { ...session, config: result.config, entries: result.entries };
}

let lastBody: string | null = null, lastPoints = '0', lastPresets: DifficultyPreset[] = [];
function readPracticeSettings() {
  const body = browserCache.peek(practiceKey);
  if (body !== lastBody) {
    const saved: Saved | null = body ? JSON.parse(body) : null;
    lastPoints = saved?.points ?? '0';
    lastPresets = saved?.customPresets ?? [];
    lastBody = body;
  }
}
export function pointsBalance() { readPracticeSettings(); return lastPoints; }
export function savedPresets() { readPracticeSettings(); return lastPresets; }

export class PresetNameConflict extends Error {
  existing: DifficultyPreset;
  constructor(existing: DifficultyPreset) {
    super('已有同名方案，请确认是否用当前规则更新。');
    this.existing = existing;
  }
}
export async function saveCustomPreset(name: string, rules: ExerciseRules, confirmed?: DifficultyPreset) {
  const preset = { name: name.trim(), rules: presetRules(rules) };
  if (!preset.name) throw new Error('请填写方案名称。');
  const issue = exerciseRulesError(preset.rules);
  if (issue) throw new Error(issue);
  let accepted = false;
  await browserCache.setItem(practiceKey, raw => {
    if (!raw) throw new Error('未找到可保存方案的练习记录。');
    const record: Saved = JSON.parse(raw), list = record.customPresets ?? [];
    const existing = list.find(p => p.name === preset.name);
    if (existing) {
      // A retried transaction may already see its own staged copy.
      if (accepted && JSON.stringify(existing) === JSON.stringify(preset)) return raw;
      if (JSON.stringify(existing) !== JSON.stringify(confirmed)) throw new PresetNameConflict(existing);
    }
    accepted = true;
    const customPresets = existing ? list.map(p => p === existing ? preset : p) : [...list, preset];
    return JSON.stringify({ ...record, customPresets });
  });
  return preset;
}

export function clearPoints() {
  return browserCache.setItem(practiceKey, raw => {
    if (!raw) throw new Error('未找到可恢复的练习记录。');
    return JSON.stringify({ ...JSON.parse(raw), points: '0' });
  });
}
