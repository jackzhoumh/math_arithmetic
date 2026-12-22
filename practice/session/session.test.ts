import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../../components/exercise/config.ts';
import { emptyEntry } from '../../components/exercise/grade.ts';
import type { Entry, Mark } from '../../components/exercise/grade.ts';
import { clearPoints, mergePractice, PresetNameConflict, saveCustomPreset, savedPresets } from './session.ts';
import { browserCache } from '../../base/browser-cache.ts';
import { practiceKey } from '../../base/backup-storage.ts';
import { historyLimit, recentRows, week } from './log-history.ts';
import type { LogRow } from './log-history.ts';

const sheet = () => ({ group: 1, seed: 'first', config: { ...defaults, count: 4, gain: '2', loss: '0.5' },
  entries: Array.from({ length: 4 }, emptyEntry) });
const marked = (first: Mark): Entry => ({ ...emptyEntry(), first, latest: first });

test('stale saves and new groups preserve a separately changed hint delay', () => {
  const before = sheet();
  delete before.config.hintDelayMs;
  const current = { ...before, config: { ...before.config, hintDelayMs: 400 } };
  const draft = { ...before, config: { ...before.config, hintDelayMs: 1000, uiSize: 18 } };
  assert.equal(mergePractice(current, before, before).config.hintDelayMs, 400);
  assert.equal(mergePractice(current, draft, before).config.hintDelayMs, 400);
  assert.equal(mergePractice(current, { ...draft, group: 2, seed: 'second' }, before).config.hintDelayMs, 400);
  assert.equal(mergePractice(current, { ...draft, config: { ...draft.config, hintDelayMs: 900 } }, before).config.hintDelayMs, 900);
});

test('a first grade settles once, at the configured rate, across corrections, groups and resets', () => {
  const before = sheet();
  const graded = { ...before, entries: ['correct', 'correct', 'wrong', 'blank'].map(m => marked(m as Mark)) };
  const saved = mergePractice(before, graded, before);
  assert.equal(saved.points, '3');
  const changed = { ...graded, config: { ...graded.config, gain: '50' },
    entries: graded.entries.map(e => ({ ...e, latest: 'correct' as const })) };
  assert.equal(mergePractice(saved, changed, graded).points, '3');
  const cleared = { ...saved, points: '0' };
  assert.equal(mergePractice(cleared, graded, before).points, '0');
  const newGroup = { ...sheet(), group: 2, seed: 'new' };
  assert.equal(mergePractice(saved, newGroup, graded).points, '3');
  assert.throws(() => mergePractice(newGroup, changed, graded), /其他标签页/);
  assert.equal(mergePractice({ ...graded }, changed, graded).points, undefined);
});

test('disabled first grades are consumed and later grades accumulate exactly on the committed balance', () => {
  const before = sheet(), config = { ...before.config, mode: 'live' as const, gain: '0.1', loss: '0.025' };
  const off = { ...before, config, entries: [marked('correct'), ...before.entries.slice(1)] };
  const unscored = mergePractice(before, off, before);
  const enabled = { ...off, config: { ...config, scoring: { live: true, batch: true } } };
  assert.equal(mergePractice(unscored, enabled, off).points, undefined);
  const shared = { ...unscored, points: '-0.15' };
  const correct = { ...enabled, entries: [off.entries[0], marked('correct'), ...off.entries.slice(2)] };
  const wrong = { ...enabled, entries: [off.entries[0], off.entries[1], marked('wrong'), off.entries[3]] };
  const firstTab = mergePractice(shared, correct, enabled);
  const secondTab = mergePractice(firstTab, wrong, enabled);
  assert.equal(secondTab.points, '-0.075');
  assert.equal(secondTab.entries[1].first, 'correct');
  assert.equal(mergePractice(secondTab, correct, enabled).points, '-0.075');
});

test('log history retains the seven-day boundary, newest coalesced events and at most 1000 entries', () => {
  const now = 2 * week;
  const row = (id: string, at: number, count = 1): LogRow =>
    ({ id, run: 'run', at, operation: '自动保存', status: '完成', duration: 2, detail: '', count });
  const oldest = row('old', now - week), updated = row('save', now, 2);
  assert.deepEqual(recentRows([oldest, row('expired', oldest.at - 1), updated, row('save', now - 10)], now), [updated, oldest]);
  const many = Array.from({ length: historyLimit + 7 }, (_, i) => row(String(i), now - i));
  const kept = recentRows([...many, { ...updated, duration: NaN }], now);
  assert.equal(kept.length, 1000);
  assert.deepEqual(kept, many.slice(0, 1000));
});

test('named presets merge against the authenticated record, with explicit confirmation for each overwritten version', async () => {
  const current = { ...sheet(), points: '2.5' };
  await browserCache.setItem(practiceKey, JSON.stringify(current));
  const first = await saveCustomPreset('  口算  ', defaults);
  await saveCustomPreset('分数专项', { ...defaults, forms: ['fraction'], count: 12 });
  assert.deepEqual(savedPresets().map(p => p.name), ['口算', '分数专项']);
  const stored = () => JSON.parse(browserCache.peek(practiceKey)!);
  const { customPresets, ...practice } = stored();
  assert.deepEqual(practice, current);
  await assert.rejects(saveCustomPreset('口算', defaults), PresetNameConflict);
  const updated = await saveCustomPreset('口算', { ...defaults, count: 6 }, first);
  await assert.rejects(saveCustomPreset('口算', defaults, first), (e: unknown) =>
    e instanceof PresetNameConflict && e.existing.rules.count === 6);
  await assert.rejects(saveCustomPreset(' ', defaults), /名称/);
  await assert.rejects(saveCustomPreset('无效', { ...defaults, answers: [] }), /答案形式/);
  assert.deepEqual(savedPresets(), [updated, customPresets[1]]);
  const stale = { ...current, customPresets };
  assert.deepEqual(mergePractice(stored(), stale, current).customPresets, savedPresets());
  assert.deepEqual(mergePractice(stored(), { ...stale, group: 2, seed: 'new' }, stale).customPresets, savedPresets());
  await clearPoints();
  assert.deepEqual(stored().customPresets, [updated, customPresets[1]]);
});
