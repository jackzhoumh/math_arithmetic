import { band, configError, family, operationGroups, sumCountRanges, totalCountRange } from './config.ts';
import type { AnswerForm, Config, Form } from './config.ts';
import { calculate, decimalText, ops, rational, symbols } from '../../base/math.ts';
import type { Op, Rational } from '../../base/math.ts';
import { seeded128 } from './seed.ts';
export { newSeed } from './seed.ts';

type Random = () => number;
export function seeded(seed: string): Random {
  let state = 2166136261;
  for (const c of seed) state = Math.imul(state ^ c.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let v = Math.imul(state ^ state >>> 15, 1 | state);
    v ^= v + Math.imul(v ^ v >>> 7, 61 | v);
    return ((v ^ v >>> 14) >>> 0) / 4294967296;
  };
}
function integer(r: Random, min: number, max: number) { return min + Math.floor(r() * (max - min + 1)); }
function pick<T>(r: Random, items: T[]): T { return items[integer(r, 0, items.length - 1)]; }
function shuffle<T>(r: Random, items: T[]) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = integer(r, 0, i);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export interface Literal { kind: 'number'; form: Form; top: string; bottom?: string; value: Rational }
export interface Branch { kind: 'op'; op: Op; left: Expr; right: Expr; value: Rational }
export type Expr = Literal | Branch;
type Shape = null | { op: Op; left: Shape; right: Shape };
export interface Question { tree: Branch; kind: AnswerForm; quotient?: bigint; remainder?: bigint }
export type GeneratorVersion = 1 | 2 | 3;
export const currentGeneratorVersion: GeneratorVersion = 3;
const precedence = (op: Op) => family(op) === 'add' ? 1 : 2;

// With brackets off, the last lowest-precedence operator is the root.
function shape(r: Random, operations: Op[], groupFreely: boolean): Shape {
  if (!operations.length) return null;
  let root = operations.length - 1;
  if (groupFreely) root = integer(r, 0, root);
  else {
    for (let i = operations.length - 1; i >= 0; i--) {
      if (precedence(operations[i]) === 1) { root = i; break; }
    }
  }
  return { op: operations[root], left: shape(r, operations.slice(0, root), groupFreely), right: shape(r, operations.slice(root + 1), groupFreely) };
}

function operationPlan(c: Config, r: Random) {
  const groups = operationGroups(c);
  const [min, max] = sumCountRanges(groups.map(group => group.range));
  const [requestedMin, requestedMax] = totalCountRange(c);
  const low = Math.max(min, requestedMin), high = Math.min(max, requestedMax);
  const indices = groups.map((_, i) => i);
  return {
    allowsDivision: groups.some(({ operators, range }) => operators.includes('/') && range[1] > 0 && (range[0] > 0 || high > min)),
    draw(): Op[] {
      // The original draw order reproduces saved seeds when no total restricts the four ranges.
      if (!c.mergeCounts && low === Math.max(1, min) && high === max) {
        const operators = ops.flatMap(op => Array<Op>(integer(r, ...c.ranges[op])).fill(op));
        if (!operators.length) operators.push(pick(r, ops.filter(op => c.ranges[op][1] > 0)));
        return operators;
      }
      const total = integer(r, low, high);
      const counts = groups.map(group => group.range[0]);
      for (let n = min; n < total; n++) {
        const available = indices.filter(i => counts[i] < groups[i].range[1]);
        counts[pick(r, available)]++;
      }
      return groups.flatMap(({ operators }, i) => Array.from({ length: counts[i] }, () => pick(r, operators)));
    }
  };
}

function makeShape(c: Config, r: Random, want: AnswerForm, operators: Op[]) {
  const list = shuffle(r, operators);
  const div = list.indexOf('/');
  if (want === 'remainder' && div !== -1 && (c.brackets || list.every(op => family(op) === 'mul'))) {
    list.splice(div, 1);
    return { op: '/' as Op, left: shape(r, list, c.brackets), right: null };
  }
  return shape(r, list, c.brackets && r() < 0.65)!;
}
function leaf(form: Form, n: number, d = 1): Literal {
  const value = rational(BigInt(n), BigInt(d));
  if (form === 'fraction') return { kind: 'number', form, top: String(n), bottom: String(d), value };
  const text = decimalText(value)!;
  return { kind: 'number', form, top: form === 'decimal' && value.d === 1n ? text + '.0' : text, value };
}

interface Context { c: Config; r: Random; want: AnswerForm; simple: boolean; preferNonUnitQuotients: boolean }
type Edge = 'any' | 'large' | 'small';
function draw(ctx: Context, op: Op, edge: Edge): Literal {
  const { c, r, want, simple } = ctx;
  const [lo, hi] = band(c, family(op));
  const form = want === 'remainder' ? 'integer' : pick(r, c.forms);
  const sign = c.negative && want !== 'remainder' && r() < 0.17 ? -1 : 1;
  const margin = Math.floor((hi - lo - 1) * 0.03);
  let whole = integer(r, lo + 1, hi);
  if (simple && edge === 'large') whole = integer(r, hi - margin, hi);
  if (simple && edge === 'small') whole = integer(r, lo + 1, lo + 1 + margin);
  if (form === 'integer') return leaf(form, sign * whole);
  if (form === 'decimal') {
    if (simple) return leaf(form, sign * whole);
    const scale = pick(r, [2, 2, 4, 10, 10, 100]);
    const part = integer(r, 1, scale - 1);
    return leaf(form, sign * ((whole - 1) * scale + part), scale);
  }
  if (c.fractionScale === 'value') {
    const d = integer(r, 2, 12);
    return leaf(form, sign * (simple ? whole * d : (whole - 1) * d + integer(r, 1, d - 1)), d);
  }
  const d = integer(r, lo + 1, hi);
  if (simple) {
    const factor = edge === 'large' ? Math.floor(hi / (lo + 1)) : 1;
    const den = integer(r, lo + 1, Math.floor(hi / factor));
    return leaf(form, sign * den * factor, den);
  }
  // Familiar ratios mix with fully independent numerators and denominators.
  if (r() < 0.35) {
    const unit = integer(r, Math.floor(lo / 2) + 1, Math.max(Math.floor(lo / 2) + 1, Math.floor(hi / 4)));
    const a = integer(r, 2, 4) * unit, b = integer(r, 2, 4) * unit;
    if (a > lo && a <= hi && b > lo && b <= hi) return leaf(form, sign * a, b);
  }
  return leaf(form, sign * whole, d);
}

// Express a chosen value without changing the requested printed form or band.
function represent(ctx: Context, form: Form, v: Rational, lo: bigint, hi: bigint): Literal | null {
  if (!v.n || (!ctx.c.negative || ctx.want === 'remainder') && v.n < 0n) return null;
  const n = v.n < 0n ? -v.n : v.n;
  if (form === 'fraction' && ctx.c.fractionScale === 'parts') {
    const min = lo / (n < v.d ? n : v.d) + 1n;
    const max = hi / (n > v.d ? n : v.d);
    if (max < min) return null;
    const k = BigInt(integer(ctx.r, Number(min), Number(max)));
    return { kind: 'number', form, top: String(k * v.n), bottom: String(k * v.d), value: v };
  }
  if (n <= lo * v.d || n > hi * v.d) return null;
  if (form === 'integer') return v.d === 1n ? { kind: 'number', form, top: String(v.n), value: v } : null;
  if (form === 'fraction') return v.d <= 100n ? { kind: 'number', form, top: String(v.n), bottom: String(v.d), value: v } : null;
  const txt = decimalText(v);
  if (txt === null || (txt.split('.')[1]?.length ?? 0) > 3) return null;
  return { kind: 'number', form, top: v.d === 1n ? txt + '.0' : txt, value: v };
}
function fitDivision(ctx: Context, left: Expr, right: Expr): [Expr, Expr] {
  // Construct an exact quotient instead of waiting for two large random numbers to divide.
  const factors = shuffle(ctx.r, [2, 3, 4, 5, 6, 7, 8, 9]);
  if (!ctx.preferNonUnitQuotients && ctx.r() < 0.15) factors.unshift(1); else factors.push(1);
  const [lo, hi] = band(ctx.c, 'mul');
  const low = BigInt(lo), high = BigInt(hi);
  for (const k of factors) {
    // The operands are already reduced. Only the small factor can cancel.
    const factor = BigInt(k);
    if (left.kind === 'number') {
      const scale = rational(factor, right.value.d);
      const dividend = represent(ctx, left.form, { n: right.value.n * scale.n, d: scale.d }, low, high);
      if (dividend) return [dividend, right];
    }
    if (right.kind === 'number') {
      const scale = rational(left.value.n, factor);
      const divisor = represent(ctx, right.form, { n: scale.n, d: left.value.d * scale.d }, low, high);
      if (divisor) return [left, divisor];
    }
    if (ctx.preferNonUnitQuotients && k > 1 && left.kind === 'number' && right.kind === 'number'
        && left.form === 'integer' && right.form === 'integer') {
      // Pick both integers together when neither drawn operand fits this factor.
      const maxDivisor = Math.floor(hi / k);
      if (maxDivisor > lo) {
        const divisor = integer(ctx.r, lo + 1, maxDivisor);
        return [leaf('integer', (left.value.n < 0n ? -k : k) * divisor),
          leaf('integer', right.value.n < 0n ? -divisor : divisor)];
      }
    }
  }
  return [left, right];
}
function realise(ctx: Context, node: NonNullable<Shape>, final: boolean, edge: Edge = 'any'): Branch | null {
  const { op } = node;
  // A long chain of subtractions can be feasible only near opposite ends of a band.
  const leftEdge = op === '-' || op === '/' ? 'large' : edge;
  const rightEdge = op === '-' || op === '/' ? 'small' : edge;
  let left: Expr | null = node.left ? realise(ctx, node.left, false, leftEdge) : draw(ctx, op, leftEdge);
  let right: Expr | null = node.right ? realise(ctx, node.right, false, rightEdge) : draw(ctx, op, rightEdge);
  if (!left || !right) return null;
  if (op === '/') {
    if (!right.value.n) return null;
    const exact = ctx.want === 'integer' || ctx.want === 'remainder' && !final;
    if (exact) {
      const numerator = left.value.n * right.value.d, denominator = left.value.d * right.value.n;
      const fit = numerator % denominator === 0n ? ctx.preferNonUnitQuotients && numerator === denominator : ctx.simple || ctx.r() < 0.84;
      if (fit) [left, right] = fitDivision(ctx, left, right);
    }
  }
  let value = calculate(op, left.value, right.value);
  const positive = !ctx.c.negative || ctx.want === 'remainder';
  if (positive && value.n < 0n && op === '-' && (ctx.c.brackets || left.kind === 'number' && right.kind === 'number')) {
    [left, right] = [right, left];
    value = { n: -value.n, d: value.d };
  }
  if (positive && value.n < 0n) return null;
  if (ctx.want === 'remainder' && !final && value.d !== 1n) return null;
  return { kind: 'op', op, left, right, value };
}

export function expressionTokens(root: Expr): (Literal | string)[] {
  const result: (Literal | string)[] = [];
  function visit(node: Expr, parent?: Op, right = false) {
    if (node.kind === 'number') { result.push(node); return; }
    const wrap = parent !== undefined && (precedence(node.op) < precedence(parent) || right && precedence(node.op) === precedence(parent));
    if (wrap) result.push('(');
    visit(node.left, node.op);
    result.push(symbols[node.op]);
    visit(node.right, node.op, true);
    if (wrap) result.push(')');
  }
  visit(root);
  return result;
}
export function expressionText(root: Expr) {
  return expressionTokens(root).map(t => typeof t === 'string' ? t : t.top + (t.bottom ? '/' + t.bottom : '')).join(' ');
}
function* candidate(c: Config, r: Random, want: AnswerForm, plan: ReturnType<typeof operationPlan>, preferNonUnitQuotients: boolean): Generator<void, Question | null> {
  for (let attempt = 0; attempt < 145; attempt++) {
    if (attempt % 4 === 0) yield;
    const ctx = { c, r, want, simple: attempt > 92 && attempt % 2 === 0, preferNonUnitQuotients };
    const tree = realise(ctx, makeShape(c, r, want, plan.draw()), true);
    if (!tree) continue;
    if (want === 'remainder' && tree.op === '/') {
      const a = tree.left.value, b = tree.right.value;
      if (a.d !== 1n || b.d !== 1n || b.n <= 0n || a.n < 0n) continue;
      const remainder = a.n % b.n;
      if (attempt < 8 && (!remainder || a.n < b.n)) continue;
      return { tree, kind: want, quotient: a.n / b.n, remainder };
    }
    const kind = want === 'remainder' ? 'integer' : want;
    if (kind === 'integer' && tree.value.d !== 1n) continue;
    if (kind === 'decimal' && decimalText(tree.value) === null) continue;
    if (kind !== 'integer' && tree.value.d === 1n && attempt < 8) continue;
    if (want === 'remainder' && plan.allowsDivision && attempt < 16) continue;
    return { tree, kind };
  }
  return null;
}
function countUnitDivisions(expr: Expr): number {
  if (expr.kind === 'number') return 0;
  const unit = expr.op === '/' && expr.value.n === expr.value.d;
  return Number(unit) + countUnitDivisions(expr.left) + countUnitDivisions(expr.right);
}

function* sheetSteps(c: Config, seed: string, version: GeneratorVersion): Generator<void, Question[]> {
  const error = configError(c);
  if (error) throw new Error(error);
  const r = version === 3 ? seeded128(seed) : seeded(seed);
  const seen = new Set<string>(), questions: Question[] = [];
  const plan = operationPlan(c, r);
  const preferNonUnitQuotients = version !== 1;
  let choices: AnswerForm[] = [];
  let originalSheet: Question[] | undefined;
  while (questions.length < c.count) {
    if (!choices.length) choices = shuffle(r, c.answers);
    const preferred = choices.pop()!;
    let chosen: Question | null = null;
    for (const form of [preferred, ...c.answers.filter(x => x !== preferred)]) {
      let fewestUnits = Infinity, chosenIsDuplicate = true;
      // Keep a valid fallback for bands such as 1 ÷ 1. Duplicates alone get the original five draws.
      for (let i = 0; i < (fewestUnits === 0 ? 5 : 24); i++) {
        const q = yield* candidate(c, r, form, plan, preferNonUnitQuotients);
        if (!q) break;
        if (preferNonUnitQuotients && chosen?.kind === form && q.kind !== form) continue;
        const units = preferNonUnitQuotients ? countUnitDivisions(q.tree) : 0;
        const duplicate = seen.has(expressionText(q.tree));
        if (units < fewestUnits || units === fewestUnits && (chosenIsDuplicate || !duplicate)) {
          chosen = q;
          fewestUnits = units;
          chosenIsDuplicate = duplicate;
        }
        if (units === 0 && !duplicate) break;
      }
      if (chosen) break;
    }
    if (!chosen && preferNonUnitQuotients) {
      // The local choice of a larger quotient can make a later subtraction infeasible.
      originalSheet ??= yield* sheetSteps(c, seed, 1);
      chosen = originalSheet[questions.length];
    }
    if (!chosen) throw new Error('当前次数、数量级与答案形式未能组合出有效题目。请调整除法次数，或开启括号、包含低档数值。');
    seen.add(expressionText(chosen.tree));
    questions.push(chosen);
  }
  return questions;
}

export function generate(c: Config, seed: string, version: GeneratorVersion = currentGeneratorVersion): Question[] {
  const steps = sheetSteps(c, seed, version);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export async function generateAsync(c: Config, seed: string, version: GeneratorVersion = currentGeneratorVersion, signal?: AbortSignal): Promise<Question[]> {
  const steps = sheetSteps(c, seed, version);
  let channel: MessageChannel | undefined;
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('出题已取消', 'AbortError');
      const deadline = performance.now() + 8;
      do {
        const step = steps.next();
        if (step.done) return step.value;
      } while (performance.now() < deadline);
      // A new task gives the page a chance to paint and accept cancellation.
      if (typeof MessageChannel === 'undefined') await new Promise(done => setTimeout(done, 0));
      else {
        const { port1, port2 } = channel ??= new MessageChannel();
        await new Promise<void>(done => { port1.onmessage = () => done(); port2.postMessage(null); });
      }
    }
  } finally {
    channel?.port1.close();
    channel?.port2.close();
  }
}
