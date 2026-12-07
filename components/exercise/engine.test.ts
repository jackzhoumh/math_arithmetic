import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { band, configError, defaults, effectiveHintDelayMs, family, generationKey, levels, totalCountRange } from './config.ts';
import type { Config, AnswerForm, CountRange } from './config.ts';
import { applyBuiltIn, builtInDifficulty, difficultyPresets, presetRules } from './difficulty.ts';
import { expressionText, expressionTokens, generate, generateAsync } from './generate.ts';
import type { Expr, Question } from './generate.ts';
import { calculate, decimalText, equal, ops, parseNumber, rational, symbols } from '../../base/math.ts';
import type { Op, Rational } from '../../base/math.ts';
import { emptyEntry, grade, judge, modified, score, switchFractionForm, tally } from './grade.ts';
import type { Entry, Pair } from './grade.ts';
import { browserCache } from '../../base/browser-cache.ts';
import { practiceKey } from '../../base/backup-storage.ts';
import { loadSession, nextGroup, saveSession } from '../../practice/session/session.ts';

const cfg = (values: Partial<Config> = {}): Config => ({ ...structuredClone(defaults), ...values });
const exactOps = (plus: number, minus: number, times: number, div: number): Config['ranges'] =>
  ({ '+': [plus, plus], '-': [minus, minus], '*': [times, times], '/': [div, div] });

test('sliced and synchronous generation reproduce full trees and failures from the previous release', async () => {
  const cases: [string, Config][] = [
    ['default', cfg({ count: 10 })],
    ['mixed', cfg({ count: 10, negative: true, forms: ['integer', 'decimal', 'fraction'], answers: ['integer', 'fraction', 'decimal', 'remainder'] })],
    ['unit', cfg({ count: 4, magnitude: { add: 1, mul: 1 }, ranges: exactOps(0, 0, 0, 1), totalRange: [1, 1] })],
    ['division-fallback-3', cfg({ count: 3, brackets: false, magnitude: { add: 10, mul: 10 }, ranges: exactOps(0, 4, 0, 1), totalRange: [5, 5] })],
    ['impossible', cfg({ count: 2, brackets: false, magnitude: { add: 10000, mul: 10000 }, ranges: exactOps(0, 0, 0, 2), totalRange: [2, 2] })]
  ];
  const digests = [
    '9fd761cc07c847f407e74015e6241c314b6c517193de9a62b887c53e09f393ac',
    'f1761f4f6b984ee3003428d99ad58b705e8317eda0238f097ebcdc44296778b2',
    '87f1472cd6c475e6c97035b126172e3e39a6e4595e3d167b5e008278e3e3d2a8'
  ];
  for (const version of [1, 2, 3] as const) {
    const results = [];
    for (const [seed, c] of cases) {
      let sheet: Question[];
      try { sheet = generate(c, seed, version); }
      catch (error) {
        const message = (error as Error).message;
        await assert.rejects(generateAsync(c, seed, version), { message });
        results.push(message);
        continue;
      }
      assert.deepEqual(await generateAsync(c, seed, version), sheet);
      results.push(sheet);
    }
    const json = JSON.stringify(results, (_, v) => typeof v === 'bigint' ? String(v) : v);
    assert.equal(createHash('sha256').update(json).digest('hex'), digests[version - 1]);
  }
});

test('a complex sheet can be cancelled between candidate attempts', async () => {
  const c = cfg({ count: 60, totalRange: [24, 24], ranges: exactOps(6, 6, 6, 6),
    magnitude: { add: 10000, mul: 10000 }, forms: ['fraction'], answers: ['integer'] });
  const request = new AbortController();
  const pending = generateAsync(c, 'cancel-complex-sheet', 3, request.signal);
  request.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('rational normalization is exact across the small-integer boundary and both denominator signs', () => {
  const limit = 0x7fffffffn;
  const values = [0n, 1n, 2n, 3n, limit - 1n, limit, limit + 1n, 2n ** 120n + 1n];
  for (const n of values) for (const d of values.slice(1)) {
    let a = n, b = d;
    while (b) [a, b] = [b, a % b];
    for (const sign of [-1n, 1n]) {
      assert.deepEqual(rational(n, sign * d), { n: sign * n / a, d: d / a });
      assert.deepEqual(rational(sign * n, d), { n: sign * n / a, d: d / a });
    }
  }
  assert.throws(() => rational(0n, 0n), /分母/);
});
const expectedInput = (q: Question): Pair => {
  if (q.kind === 'remainder') return [String(q.quotient), String(q.remainder)];
  if (q.kind === 'fraction') return [String(q.tree.value.n), String(q.tree.value.d)];
  return [decimalText(q.tree.value)!, ''];
};

// Independently read printed tokens with normal operator precedence and left associativity.
function readPrinted(expr: Expr) {
  const tokens = expressionTokens(expr);
  let i = 0;
  function atom(): Rational {
    const t = tokens[i++];
    if (typeof t !== 'string') return t.bottom ? rational(BigInt(t.top), BigInt(t.bottom)) : parseNumber(t.top)!;
    assert.equal(t, '(');
    const result = sum();
    assert.equal(tokens[i++], ')');
    return result;
  }
  function product() {
    let v = atom();
    while (tokens[i] === '×' || tokens[i] === '÷') { const op = tokens[i++]; v = calculate(op === '×' ? '*' : '/', v, atom()); }
    return v;
  }
  function sum(): Rational {
    let v = product();
    while (tokens[i] === '+' || tokens[i] === '−') { const op = tokens[i++]; v = calculate(op === '+' ? '+' : '-', v, product()); }
    return v;
  }
  const result = sum();
  assert.equal(i, tokens.length);
  return result;
}
function audit(c: Config, q: Question) {
  const counts = { '+': 0, '-': 0, '*': 0, '/': 0 };
  function visit(e: Expr, parent: Op) {
    if (!c.negative || q.kind === 'remainder') assert.ok(e.value.n >= 0n);
    if (e.kind === 'op') {
      counts[e.op]++;
      if (e.op === '/') assert.notEqual(e.right.value.n, 0n);
      if (q.kind === 'remainder' && e !== q.tree) assert.equal(e.value.d, 1n);
      visit(e.left, e.op); visit(e.right, e.op);
    } else {
      assert.ok(c.forms.includes(e.form));
      if (q.kind === 'remainder') assert.equal(e.form, 'integer');
      const [lo, hi] = band(c, family(parent));
      if (e.form === 'fraction' && c.fractionScale === 'parts') {
        for (const s of [e.top, e.bottom!]) assert.ok(Math.abs(Number(s)) > lo && Math.abs(Number(s)) <= hi);
      } else {
        const n = e.value.n < 0n ? -e.value.n : e.value.n;
        assert.ok(n > BigInt(lo) * e.value.d && n <= BigInt(hi) * e.value.d);
      }
    }
  }
  visit(q.tree, q.tree.op);
  const checkCount = (n: number, [min, max]: CountRange) => assert.ok(n >= min && n <= max, n + ' outside ' + [min, max]);
  const add = counts['+'] + counts['-'], mul = counts['*'] + counts['/'];
  if (c.totalRange) checkCount(add + mul, c.totalRange);
  if (c.mergeCounts) {
    checkCount(add, c.familyRanges?.add ?? [1, 3]); checkCount(mul, c.familyRanges?.mul ?? [1, 3]);
  } else for (const op of ops) checkCount(counts[op], c.ranges[op]);
  if (!c.brackets) assert.ok(!expressionText(q.tree).includes('('));
  assert.deepEqual(readPrinted(q.tree), q.tree.value);
  assert.equal(judge(q, expectedInput(q)), 'correct');
  if (q.kind === 'integer') assert.equal(q.tree.value.d, 1n);
  if (q.kind === 'decimal') assert.notEqual(decimalText(q.tree.value), null);
  if (q.kind === 'remainder') {
    assert.equal(q.tree.op, '/');
    assert.ok(q.remainder! >= 0n && q.remainder! < q.tree.right.value.n);
    assert.equal(q.quotient! * q.tree.right.value.n + q.remainder!, q.tree.left.value.n);
  }
  return add + mul;
}
test('seeded sheets reproduce exactly, independent of formatting and score settings', () => {
  const c = cfg();
  const group = generate(c, 'repeat');
  assert.deepEqual(group, generate({ ...c, mode: 'live', scheme: 'percent', mathSize: 37 }, 'repeat'));
  assert.notDeepEqual(group, generate(c, 'different'));
  assert.equal(group.length, 20);
  assert.deepEqual(c.magnitude, { add: 100, mul: 100 });
  assert.deepEqual(c.totalRange, [3, 5]);
  assert.equal(c.mergeCounts, false);
  assert.deepEqual(c.familyRanges, { add: [1, 3], mul: [1, 3] });
  assert.deepEqual(new Set(group.map(q => audit(c, q))), new Set([3, 4, 5]));
});
test('the shared hint delay accepts tenths of a second and older sheets use one second', () => {
  const old = { ...defaults };
  delete old.hintDelayMs;
  assert.equal(configError(old), '');
  assert.equal(effectiveHintDelayMs(old), 1000);
  for (let ms = 100; ms <= 10000; ms += 100) {
    const config = { ...old, hintDelayMs: ms };
    assert.equal(configError(config), '');
    assert.equal(effectiveHintDelayMs(config), ms);
    assert.equal(generationKey(config), generationKey(old));
  }
  for (const ms of [0, 99, 155, 100.5, 10001, Infinity, NaN]) {
    assert.match(configError({ ...old, hintDelayMs: ms }), /悬停与长按阈值/);
  }
});

test('five difficulty presets generate the requested sheets while preserving personal settings and the inactive counts', () => {
  assert.deepEqual(difficultyPresets.map(p => [p.name, p.rules.count, p.rules.totalRange]), [
    ['入门', 10, [1, 1]], ['简单', 15, [1, 2]], ['标准', 20, [3, 5]], ['困难', 25, [4, 6]], ['挑战', 30, [5, 7]]
  ]);
  const current = cfg({ ranges: exactOps(1, 1, 1, 1), familyRanges: { add: [4, 5], mul: [1, 2] },
    mathSize: 33, mode: 'live', gain: '1.25', calculator: true, hintDelayMs: 600, presetName: '旧方案' });
  assert.equal(builtInDifficulty(defaults), '标准');
  for (const preset of difficultyPresets) {
    const c = applyBuiltIn(current, preset);
    assert.equal(builtInDifficulty(c), preset.name);
    assert.equal(c.presetName, undefined);
    assert.deepEqual([c.mathSize, c.mode, c.gain, c.calculator], [33, 'live', '1.25', true]);
    assert.equal(c.hintDelayMs, 600);
    assert.equal('hintDelayMs' in presetRules(c), false);
    assert.deepEqual(c.mergeCounts ? c.ranges : c.familyRanges, c.mergeCounts ? current.ranges : current.familyRanges);
    assert.equal(builtInDifficulty({ ...c, count: c.count + 1 }), undefined);
    const named = { ...c, presetName: '同一套规则' };
    assert.deepEqual(generate(named, 'same'), generate(c, 'same'));
    assert.equal('presetName' in presetRules(named) || 'mathSize' in presetRules(named), false);
    for (let i = 0; i < 40; i++) {
      const seed = createHash('sha256').update('math-difficulty-probe-' + i).digest('hex').slice(0, 32);
      const questions = generate(c, seed);
      assert.equal(questions.length, c.count);
      for (const q of questions) { assert.ok(c.answers.includes(q.kind)); audit(c, q); }
    }
  }
});

test('printed expressions, bands, count modes and answer forms across 3200 seeded questions', () => {
  for (const level of levels) for (const lower of [false, true]) for (const brackets of [false, true])
    for (const fractionScale of ['parts', 'value'] as const) for (const negative of [false, true]) for (const mergeCounts of [false, true]) {
      const c = cfg({ magnitude: { add: level, mul: level === 1 ? 10 : level / 10 }, lower: { add: lower, mul: !lower },
        brackets, negative, fractionScale, mergeCounts, count: 20, forms: ['integer', 'decimal', 'fraction'], answers: ['integer', 'decimal', 'fraction', 'remainder'] });
      for (const q of generate(c, JSON.stringify(c))) audit(c, q);
    }
});
test('total limits intersect the active ranges and only active counts affect the sheet', () => {
  const merged = cfg({ mergeCounts: true, familyRanges: { add: [2, 2], mul: [0, 2] }, totalRange: [3, 3],
    ranges: exactOps(0, 0, 0, 0), count: 30, answers: ['remainder'] });
  const questions = generate(merged, 'group-counts');
  for (const q of questions) { audit(merged, q); assert.equal(q.kind, 'remainder'); }
  const differentSplit = { ...merged, ranges: exactOps(6, 0, 6, 0) };
  assert.equal(generationKey(merged), generationKey(differentSplit));
  assert.deepEqual(questions, generate(differentSplit, 'group-counts'));
  assert.notEqual(generationKey(merged), generationKey({ ...merged, mergeCounts: false }));
  const split = cfg({ ranges: exactOps(1, 1, 1, 1), totalRange: [1, 4] });
  assert.equal(generationKey(split), generationKey({ ...split, familyRanges: { add: [0, 0], mul: [0, 0] } }));
  generate(split, 'intersect').forEach(q => assert.equal(audit(split, q), 4));

  for (const totalRange of [[5, 6], [1, 1]] as CountRange[]) {
    for (const c of [merged, split]) assert.throws(() => generate({ ...c, totalRange }, 'impossible'), /没有交集/);
  }
  for (const totalRange of [[0, 3], [5, 4], [1, 25], [1.5, 3]] as CountRange[]) {
    assert.match(configError(cfg({ totalRange })), /总运算次数/);
  }
  for (const add of [[-1, 1], [3, 2], [0, 13]] as CountRange[]) {
    assert.match(configError(cfg({ mergeCounts: true, familyRanges: { add, mul: [1, 1] } })), /合计次数/);
  }
  for (const mergeCounts of [false, true]) {
    const limit = cfg({ mergeCounts, totalRange: [24, 24], ranges: exactOps(6, 6, 6, 6),
      familyRanges: { add: [12, 12], mul: [12, 12] }, answers: ['fraction'], count: 2 });
    generate(limit, 'upper-limit').forEach(q => assert.equal(audit(limit, q), 24));
  }
});
test('saved sheets replay their generator before and after settings changes, and new groups use the current one', async () => {
  const old = cfg({ ranges: { '+': [0, 1], '-': [0, 1], '*': [0, 1], '/': [0, 1] }, count: 6 });
  delete old.totalRange; delete old.mergeCounts; delete old.familyRanges;
  assert.deepEqual(totalCountRange(old), [1, 4]);
  const seed = 'upgrade-counts';
  const entries: Entry[] = Array.from({ length: old.count }, () => ({ input: ['', ''] }));
  entries[2] = { input: ['1508', ''], checked: ['1508', ''], first: 'wrong', latest: 'correct' };
  await browserCache.setItem(practiceKey, JSON.stringify({ config: old, group: 1, seed, entries }));
  const restored = await loadSession();
  assert.deepEqual(restored.questions.map(q => expressionText(q.tree)), [
    '80 ÷ 16', '81 × 82', '( 57 + 67 ÷ 67 ) × 26', '53 − 46', '( 20 + 52 ) ÷ 36', '62 × 98 + 82'
  ]);
  const saved = { ...old, totalRange: totalCountRange(old), mergeCounts: false, familyRanges: defaults.familyRanges };
  assert.equal(generationKey(old), generationKey(saved));
  await saveSession({ ...restored, config: saved });
  const reopened = await loadSession();
  assert.deepEqual(reopened.questions, restored.questions);
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.entries)), entries);
  await browserCache.setItem(practiceKey, JSON.stringify({ config: saved, group: 1, seed, entries, generatorVersion: 2 }));
  const secondVersion = await loadSession();
  assert.deepEqual(secondVersion.questions.map(q => expressionText(q.tree)), [
    '80 ÷ 16', '90 ÷ 18 + 83', '54 + 100', '96 + 47', '21 + 62', '27 × 50 − 82'
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(secondVersion.entries)), entries);
  const fresh = await nextGroup(saved, 2);
  assert.equal(fresh.generatorVersion, 3);
  assert.match(fresh.seed, /^[0-9a-f]{32}$/);
  await saveSession(fresh);
  assert.deepEqual((await loadSession()).questions, fresh.questions);
});
test('new sheets avoid exact quotients of one at every division, across answer forms', () => {
  function checkDivisions(expr: Expr) {
    if (expr.kind === 'number') return;
    if (expr.op === '/') assert.ok(!equal(expr.left.value, expr.right.value), expressionText(expr));
    checkDivisions(expr.left);
    checkDivisions(expr.right);
  }
  for (const form of ['integer', 'decimal', 'fraction', 'remainder'] as const) {
    const c = cfg({ count: 60, forms: [form === 'remainder' ? 'integer' : form], answers: [form],
      ranges: exactOps(0, 0, 0, 1), totalRange: [1, 1] });
    const sheet = generate(c, 'single-division-' + form);
    for (const q of sheet) {
      audit(c, q);
      assert.equal(q.kind, form);
      checkDivisions(q.tree);
    }
    if (form === 'remainder') assert.ok(sheet.some(q => q.quotient === 1n && q.remainder! > 0n));
  }
  for (const brackets of [false, true]) {
    const c = cfg({ count: 60, ranges: exactOps(1, 0, 1, 2), brackets, negative: true,
      forms: ['integer', 'decimal', 'fraction'], answers: ['fraction'] });
    for (const q of generate(c, 'nested-division')) { audit(c, q); checkDivisions(q.tree); }
  }
  const six = cfg({ ranges: exactOps(0, 0, 0, 6), totalRange: [6, 6], magnitude: { add: 10, mul: 10 } });
  for (const q of generate(six, 'six-divisions')) { audit(six, q); checkDivisions(q.tree); }
});
test('single-value bands retain valid questions and allow other ways to obtain one', () => {
  const c = cfg({ magnitude: { add: 1, mul: 1 }, ranges: exactOps(0, 0, 0, 1), totalRange: [1, 1], count: 12 });
  for (const answer of ['integer', 'remainder'] as const) {
    const sheet = generate({ ...c, answers: [answer] }, 'forced-unit-division');
    assert.equal(sheet.length, c.count);
    for (const q of sheet) {
      assert.equal(expressionText(q.tree), '1 ÷ 1');
      assert.equal(q.kind, answer);
      if (answer === 'remainder') assert.deepEqual([q.quotient, q.remainder], [1n, 0n]);
    }
  }
  for (const q of generate({ ...c, negative: true }, 'negative-quotient')) assert.equal(q.tree.value.n, -1n);
  for (const q of generate({ ...c, ranges: exactOps(0, 0, 1, 0) }, 'unit-product')) {
    assert.equal(expressionText(q.tree), '1 × 1');
  }
  const narrow = cfg({ count: 3, brackets: false, magnitude: { add: 10, mul: 10 },
    ranges: exactOps(0, 4, 0, 1), totalRange: [5, 5] });
  const sheet = generate(narrow, 'division-fallback-3');
  assert.equal(sheet.length, narrow.count);
  sheet.forEach(q => audit(narrow, q));
});
test('fixed operation counts, fractions only, and single-value bands terminate', () => {
  for (const brackets of [true, false]) for (const form of ['integer', 'fraction', 'decimal'] as const) {
    const c = cfg({ brackets, forms: [form], answers: [form], ranges: exactOps(2, 1, 1, 1) });
    generate(c, 'fixed').forEach(q => audit(c, q));
  }
  const one = cfg({ magnitude: { add: 1, mul: 1 }, ranges: exactOps(1, 0, 0, 0), totalRange: [1, 1], count: 12 });
  assert.equal(generate(one, 'tiny').length, 12);
  const conflict = cfg({ ranges: exactOps(0, 0, 0, 2), totalRange: [2, 2], brackets: false, magnitude: { add: 10000, mul: 10000 } });
  assert.throws(() => generate(conflict, 'impossible'), /除法次数/);
  const subtraction = cfg({ brackets: false, magnitude: { add: 10000, mul: 10000 }, ranges: exactOps(0, 6, 0, 0), totalRange: [6, 6] });
  for (const q of generate(subtraction, 'long-subtraction')) audit(subtraction, q);
  assert.match(configError(cfg({ ranges: exactOps(0, 0, 0, 0) })), /至少一种运算/);
  assert.match(configError(cfg({ forms: ['fraction'], answers: ['remainder'] })), /整数题面/);
});
test('exact decimal, equivalent fractions, negative answers and division by zero', () => {
  assert.equal(decimalText(calculate('+', parseNumber('0.1')!, parseNumber('0.2')!)), '0.3');
  assert.equal(decimalText(rational(1n, 3n)), null);
  assert.ok(equal(parseNumber('－０.５０')!, rational(-1n, 2n)));
  const q = generate(defaults, 'grade')[0];
  const withValue = (kind: AnswerForm, value: Rational): Question => ({ tree: { ...q.tree, value }, kind });
  const a = withValue('decimal', rational(3n, 10n));
  assert.equal(judge(a, ['0.30', '']), 'correct');
  assert.equal(judge(a, ['0.30000001', '']), 'wrong');
  const f = withValue('fraction', calculate('+', rational(1n, 3n), rational(1n, 6n)));
  assert.equal(judge(f, ['2', '4']), 'correct');
  assert.equal(judge(f, ['1', '0']), 'wrong');
  assert.equal(judge(f, ['1', '']), 'incomplete');
  assert.equal(judge(withValue('integer', rational(-4n)), ['−4', '']), 'correct');
  assert.equal(judge(withValue('integer', rational(0n)), ['', '']), 'blank');
});
test('proper, improper and mixed fraction answers grade exactly and preserve first/latest judgments', () => {
  const sample = generate(cfg({ answers: ['fraction'] }), 'mixed')[0];
  const question = (n: bigint, d: bigint): Question => ({ ...sample, tree: { ...sample.tree, value: rational(n, d) } });
  const q = question(7n, 3n);
  for (const answer of [['7', '3'], ['2', '1', '3'], ['2', '2', '6']] as const) {
    assert.equal(judge(q, [...answer]), 'correct');
  }
  assert.equal(judge(question(2n, 3n), ['2', '3']), 'correct');
  assert.equal(judge(question(-7n, 3n), ['−2', '1', '3']), 'correct');
  assert.equal(judge(question(-1n, 3n), ['-0', '1', '3']), 'correct');
  assert.equal(judge(question(2n, 1n), ['2', '0', '3']), 'correct');
  assert.equal(judge(q, ['2', '1', '0']), 'wrong');
  assert.equal(judge(q, ['2', '1', '-3']), 'wrong');
  assert.equal(judge(q, ['1', '4', '3']), 'wrong');
  assert.equal(judge(q, ['2', '', '3']), 'incomplete');
  const partial: Entry = { input: ['2', '', '3'] };
  assert.equal(grade(q, partial, 'live').first, undefined);
  const missed = grade(q, partial, 'batch');
  assert.equal(missed.latest, 'incomplete');
  const corrected = grade(q, { ...missed, input: ['7', '3'] }, 'batch');
  const mixed = switchFractionForm(corrected, true);
  assert.deepEqual(mixed.input, ['2', '1', '3']);
  assert.equal(modified(mixed), false);
  assert.deepEqual([mixed.first, mixed.latest], ['incomplete', 'correct']);
  assert.deepEqual(switchFractionForm(mixed, false).input, ['7', '3']);
  assert.deepEqual(switchFractionForm({ input: ['-2', '2', '6'] }, false).input, ['-14', '6']);
  assert.deepEqual(switchFractionForm({ input: ['-1', '3'] }, true).input, ['-0', '1', '3']);
  assert.deepEqual(switchFractionForm(switchFractionForm(partial, false), true).input, partial.input);
});
test('last-step remainder and preceding integer divisions', () => {
  const c = cfg({ answers: ['remainder'], ranges: exactOps(1, 0, 0, 2), count: 15 });
  for (const q of generate(c, 'last-step')) { audit(c, q); assert.equal(q.kind, 'remainder'); }
  const q = { ...generate(c, 'example')[0], quotient: 4n, remainder: 1n };
  assert.equal(judge(q, ['4', '1']), 'correct');
  assert.equal(judge(q, ['4', '']), 'incomplete');
  assert.equal(judge(q, ['3', '6']), 'wrong');
  const onlyAdd = cfg({ answers: ['remainder'], ranges: exactOps(1, 0, 0, 0), totalRange: [1, 1] });
  assert.ok(generate(onlyAdd, 'no-div').every(q => q.kind === 'integer'));
});
test('whole-group grading, missed questions and first/latest scores on all three scales', () => {
  const qs = generate(cfg({ count: 5 }), 'scoring');
  let entries = qs.map((q, i) => grade(q, { input: i < 2 ? expectedInput(q) : i === 2 ? ['-99999', ''] : ['', ''] }, 'batch'));
  const initial = tally(entries, 'latest');
  assert.deepEqual(initial, { graded: 5, correct: 2, wrong: 3 });
  assert.deepEqual(score(defaults, 5, initial), { earned: '2', full: '5' });
  assert.deepEqual(score(cfg({ scheme: 'percent' }), 5, initial), { earned: '40', full: '100' });
  assert.deepEqual(score(cfg({ scheme: 'signed' }), 5, initial), { earned: '-1', full: '5' });
  assert.deepEqual(score(cfg({ scheme: 'signed', gain: '2', loss: '0.5' }), 5, initial), { earned: '2.5', full: '10' });
  entries[3] = grade(qs[3], { ...entries[3], input: expectedInput(qs[3]) }, 'batch');
  entries = entries.map((e, i) => grade(qs[i], e, 'batch'));
  assert.equal(tally(entries, 'first').correct, 2);
  assert.equal(tally(entries, 'latest').correct, 3);
  assert.equal(score(cfg({ scheme: 'percent' }), 3, { graded: 3, correct: 2, wrong: 1 }).earned, '66.67');
});
test('live grading skips incomplete entries and keeps the first valid judgment', () => {
  const q = generate(cfg({ answers: ['fraction'] }), 'live')[0];
  const incomplete: Entry = { input: ['1', ''] };
  const waiting = grade(q, incomplete, 'live');
  assert.deepEqual([waiting.first, waiting.latest, waiting.waiting], [undefined, undefined, true]);
  assert.equal(grade(q, emptyEntry(), 'live').first, undefined);
  assert.equal(grade(q, incomplete, 'batch').first, 'incomplete');
  const wrong = grade(q, { input: ['1', '0'] }, 'live');
  const corrected = grade(q, { ...wrong, input: expectedInput(q) }, 'live');
  assert.equal(corrected.first, 'wrong'); assert.equal(corrected.latest, 'correct');
  assert.deepEqual(grade(q, corrected, 'live'), corrected);
});
