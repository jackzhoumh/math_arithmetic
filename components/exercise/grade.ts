import type { Config, Mode } from './config.ts';
import type { Question } from './generate.ts';
import { calculate, cleanNumber, decimalText, equal, parseNumber, rational } from '../../base/math.ts';

export type Pair = [string, string];
export type AnswerInput = Pair | [string, string, string];
export type Mark = 'correct' | 'wrong' | 'blank' | 'incomplete';
export interface Entry { input: AnswerInput; alternateFraction?: AnswerInput; first?: Mark; latest?: Mark; checked?: AnswerInput; waiting?: boolean }
export const emptyEntry = (): Entry => ({ input: ['', ''] });
export function fieldCount(q: Question, p?: AnswerInput) {
  return q.kind === 'fraction' ? (p?.length ?? 2) : q.kind === 'remainder' ? 2 : 1;
}
export function complete(q: Question, p: AnswerInput) {
  return p.slice(0, fieldCount(q, p)).every(value => value.trim() !== '');
}

function fractionParts(p: AnswerInput) {
  const n = parseNumber(p[p.length - 2]!, true), d = parseNumber(p[p.length - 1]!, true);
  if (!n || !d || !d.n) return null;
  if (p.length === 2) return { n: d.n < 0n ? -n.n : n.n, d: d.n < 0n ? -d.n : d.n };
  const whole = parseNumber(p[0], true);
  if (!whole || d.n < 0n || n.n < 0n || n.n >= d.n) return null;
  // A leading minus applies to the entire mixed number, including −0 又 1/3.
  const part = cleanNumber(p[0]).startsWith('-') ? -n.n : n.n;
  return { n: whole.n * d.n + part, d: d.n };
}

export function switchFractionForm(entry: Entry, mixed: boolean): Entry {
  const p = entry.input;
  if ((p.length === 3) === mixed) return entry;
  let next: AnswerInput;
  const parts = fractionParts(p);
  if (entry.alternateFraction?.length === (mixed ? 3 : 2)) next = entry.alternateFraction;
  else if (!parts) next = mixed ? ['', p[0], p[1]] : [p[1], p[2] ?? ''];
  else if (mixed) {
    const magnitude = parts.n < 0n ? -parts.n : parts.n;
    next = [(parts.n < 0n ? '-' : '') + String(magnitude / parts.d), String(magnitude % parts.d), String(parts.d)];
  } else next = [String(parts.n), String(parts.d)];
  return { ...entry, input: next, alternateFraction: p };
}

export function judge(q: Question, p: AnswerInput): Mark {
  if (!p.some(s => s.trim())) return 'blank';
  if (!complete(q, p)) return 'incomplete';
  if (q.kind === 'fraction') {
    const parts = fractionParts(p);
    return parts && equal(rational(parts.n, parts.d), q.tree.value) ? 'correct' : 'wrong';
  }
  const a = parseNumber(p[0], q.kind !== 'decimal');
  if (!a) return 'wrong';
  let ok: boolean;
  if (q.kind === 'remainder') {
    const b = parseNumber(p[1], true);
    if (!b) return 'wrong';
    ok = a.n === q.quotient && b.n === q.remainder;
  } else ok = equal(a, q.tree.value);
  return ok ? 'correct' : 'wrong';
}
export function grade(q: Question, entry: Entry, mode: Mode): Entry {
  const result = judge(q, entry.input);
  if (mode === 'live' && (result === 'blank' || result === 'incomplete')) return entry.waiting ? entry : { ...entry, waiting: true };
  return { ...entry, first: entry.first ?? result, latest: result, checked: [...entry.input], waiting: false };
}
export function modified(entry: Entry) {
  const { input, checked } = entry;
  if (!checked) return false;
  if (input.length === checked.length) return input.some((s, i) => cleanNumber(s) !== cleanNumber(checked[i]!));
  const a = fractionParts(input), b = fractionParts(checked);
  if (a && b) return a.n * b.d !== b.n * a.d;
  return input.some(s => s.trim()) || checked.some(s => s.trim());
}
export function tally(entries: Entry[], which: 'first' | 'latest') {
  let graded = 0, correct = 0;
  for (const entry of entries) {
    if (entry[which] !== undefined) graded++;
    if (entry[which] === 'correct') correct++;
  }
  return { graded, correct, wrong: graded - correct };
}
export function netPoints(c: Config, correct: number, wrong: number) {
  const plus = calculate('*', rational(BigInt(correct)), parseNumber(c.gain)!);
  const minus = calculate('*', rational(BigInt(wrong)), parseNumber(c.loss)!);
  return calculate('-', plus, minus);
}
export function score(c: Config, total: number, counts: ReturnType<typeof tally>) {
  const { correct, wrong } = counts;
  let earned: string, full: string;
  if (c.scheme === 'percent') {
    earned = String(Math.round(correct * 10000 / total) / 100);
    full = '100';
  } else if (c.scheme === 'signed') {
    earned = decimalText(netPoints(c, correct, wrong))!;
    full = decimalText(calculate('*', rational(BigInt(total)), parseNumber(c.gain)!))!;
  } else { earned = String(correct); full = String(total); }
  return { earned: counts.graded ? earned : '—', full };
}
