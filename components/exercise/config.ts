import { ops, parseNumber } from '../../base/math.ts';
import type { Op } from '../../base/math.ts';

export type Form = 'integer' | 'decimal' | 'fraction';
export type AnswerForm = Form | 'remainder';
export type Mode = 'batch' | 'live';
export type Scheme = 'unit' | 'percent' | 'signed';
export type Family = 'add' | 'mul';
export type CountRange = [number, number];
export const families: Family[] = ['add', 'mul'];
const familyOps: Record<Family, Op[]> = { add: ['+', '-'], mul: ['*', '/'] };
const defaultFamilyRanges: Record<Family, CountRange> = { add: [1, 3], mul: [1, 3] };
export const maxPerOperation = 6, maxPerFamily = 2 * maxPerOperation, maxTotal = 2 * maxPerFamily;
export const hintDelay = { defaultMs: 1000, minMs: 100, maxMs: 10000, stepMs: 100 };
export const forms: Form[] = ['integer', 'decimal', 'fraction'];
export const answerForms: AnswerForm[] = [...forms, 'remainder'];
export const names: Record<AnswerForm, string> = { integer: '整数', decimal: '有限小数', fraction: '分数', remainder: '商和余数' };
export const levels = [1, 10, 100, 1000, 10000];
export const schemeNames: Record<Scheme, string> = { unit: '每题 1 分制', percent: '100 分制', signed: '对题加分、错题减分' };
export interface ExerciseRules {
  ranges: Record<Op, CountRange>;
  totalRange?: CountRange;
  mergeCounts?: boolean;
  familyRanges?: Record<Family, CountRange>;
  magnitude: Record<Family, number>;
  lower: Record<Family, boolean>;
  forms: Form[];
  answers: AnswerForm[];
  fractionScale: 'parts' | 'value';
  negative: boolean;
  brackets: boolean;
  count: number;
}
export interface Config extends ExerciseRules {
  presetName?: string;
  mathSize: number;
  uiSize: number;
  hintDelayMs?: number;
  mode: Mode;
  scoring: Record<Mode, boolean>;
  scheme: Scheme;
  gain: string;
  loss: string;
  calculator: boolean;
}
export const defaults: Config = {
  ranges: { '+': [0, 2], '-': [0, 2], '*': [0, 2], '/': [0, 2] },
  totalRange: [3, 5], mergeCounts: false, familyRanges: defaultFamilyRanges,
  magnitude: { add: 100, mul: 100 }, lower: { add: false, mul: false },
  forms: ['integer'], answers: ['integer'], fractionScale: 'parts',
  negative: false, brackets: true, count: 20, mathSize: 24, uiSize: 16, hintDelayMs: hintDelay.defaultMs,
  mode: 'batch', scoring: { batch: true, live: false }, scheme: 'unit',
  gain: '1', loss: '1', calculator: false
};
export function effectiveHintDelayMs(config: Config) { return config.hintDelayMs ?? hintDelay.defaultMs; }
export function family(op: Op): Family { return op === '+' || op === '-' ? 'add' : 'mul'; }
export function band(config: Config, group: Family): [number, number] {
  const top = config.magnitude[group];
  return [config.lower[group] || top === 1 ? 0 : top / 10, top];
}
export function sumCountRanges(ranges: CountRange[]): CountRange {
  return ranges.reduce<CountRange>(([lo, hi], [min, max]) => [lo + min, hi + max], [0, 0]);
}
export function totalCountRange(c: ExerciseRules): CountRange {
  if (c.totalRange !== undefined) return c.totalRange;
  // Older sheets used every possible sum of the individual ranges, with at least one operation.
  const [min, max] = sumCountRanges(ops.map(op => c.ranges[op]));
  return [Math.max(1, min), max];
}
export function mergedCountRanges(c: ExerciseRules): Record<Family, CountRange> {
  return c.familyRanges ?? defaultFamilyRanges;
}
export function operationGroups(c: ExerciseRules) {
  if (c.mergeCounts) {
    const ranges = mergedCountRanges(c);
    return families.map(f => ({ operators: familyOps[f], range: ranges[f] }));
  }
  return ops.map(op => ({ operators: [op], range: c.ranges[op] }));
}
export function generationKey(c: ExerciseRules) {
  return JSON.stringify([totalCountRange(c), operationGroups(c), c.magnitude, c.lower, c.forms, c.answers, c.fractionScale, c.negative, c.brackets, c.count]);
}
const within = (n: number, a: number, b: number) => Number.isInteger(n) && n >= a && n <= b;
const validRange = (r: CountRange, min: number, max: number) => Array.isArray(r) && r.length === 2
  && within(r[0], min, max) && within(r[1], r[0], max);
export function exerciseRulesError(c: ExerciseRules): string {
  const ranges = operationGroups(c).map(group => group.range);
  const limit = c.mergeCounts ? maxPerFamily : maxPerOperation;
  if (!ranges.every(range => validRange(range, 0, limit))) return (c.mergeCounts ? '每类运算的合计' : '每种运算的') + '次数须在 0～' + limit + ' 之间，最少次数不能大于最多次数。';
  const [min, max] = sumCountRanges(ranges);
  if (max === 0) return '请将至少一种运算的最多次数设为 1 或更大。';
  const total = totalCountRange(c);
  if (!validRange(total, 1, maxTotal)) return '总运算次数须为 1～' + maxTotal + ' 的整数，最少次数不能大于最多次数。';
  if (total[0] > max || total[1] < min) return '当前各项次数合计可取 ' + Math.max(1, min) + '～' + max + ' 次，与总运算次数没有交集。请调整其中一个范围。';
  if (!levels.includes(c.magnitude.add) || !levels.includes(c.magnitude.mul)) return '请选择有效的数量级。';
  if (!c.forms.length || c.forms.some(x => !forms.includes(x))) return '请至少选择一种题面形式。';
  if (!c.answers.length || c.answers.some(x => !answerForms.includes(x))) return '请至少选择一种答案形式。';
  if (c.answers.includes('remainder') && !c.forms.includes('integer')) return '商余题使用整数题面，请勾选“整数”或取消“商和余数”。';
  if (!within(c.count, 1, 60)) return '总题数须为 1～60 的整数。';
  return '';
}
export function configError(c: Config): string {
  const issue = exerciseRulesError(c);
  if (issue) return issue;
  if (!within(c.mathSize, 16, 40) || !within(c.uiSize, 14, 22)) return '题目字号范围为 16～40，界面字号范围为 14～22。';
  if (c.hintDelayMs !== undefined && (!within(c.hintDelayMs, hintDelay.minMs, hintDelay.maxMs) || c.hintDelayMs % hintDelay.stepMs !== 0)) {
    return '悬停与长按阈值须为 0.1～10.0 秒，步长为 0.1 秒。';
  }
  if (!['batch', 'live'].includes(c.mode) || !Object.hasOwn(schemeNames, c.scheme)) return '请选择有效的批改与计分方式。';
  if (![c.gain, c.loss].every(s => typeof s === 'string' && s.length <= 15 && (parseNumber(s)?.n ?? 0n) > 0n)) return '每题加分和扣分均须填写大于 0 的数，可使用小数。';
  return '';
}
