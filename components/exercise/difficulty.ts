import { defaults, generationKey, mergedCountRanges, totalCountRange } from './config.ts';
import type { Config, ExerciseRules } from './config.ts';

export interface DifficultyPreset { name: string; rules: ExerciseRules }

// Save both count modes. Personal settings and the applied name belong to the sheet.
export function presetRules(c: ExerciseRules): ExerciseRules {
  return {
    ranges: c.ranges, totalRange: totalCountRange(c), mergeCounts: c.mergeCounts ?? false, familyRanges: mergedCountRanges(c),
    magnitude: c.magnitude, lower: c.lower, forms: c.forms, answers: c.answers,
    fractionScale: c.fractionScale, negative: c.negative, brackets: c.brackets, count: c.count
  };
}

function preset(name: string, changes: Partial<ExerciseRules>): DifficultyPreset {
  return { name, rules: presetRules({ ...defaults, ...changes }) };
}
export const difficultyPresets = [
  preset('入门', { count: 10, totalRange: [1, 1], ranges: { '+': [0, 1], '-': [0, 1], '*': [0, 0], '/': [0, 0] },
    magnitude: { add: 10, mul: 10 }, lower: { add: true, mul: true }, brackets: false }),
  preset('简单', { count: 15, totalRange: [1, 2], ranges: { '+': [0, 2], '-': [0, 2], '*': [0, 1], '/': [0, 1] },
    magnitude: { add: 100, mul: 10 }, lower: { add: true, mul: true }, brackets: false }),
  preset('标准', {}),
  preset('困难', { count: 25, totalRange: [4, 6], mergeCounts: true, familyRanges: { add: [2, 4], mul: [1, 2] },
    magnitude: { add: 1000, mul: 100 }, forms: ['integer', 'decimal'], answers: ['integer', 'decimal'] }),
  preset('挑战', { count: 30, totalRange: [5, 7], mergeCounts: true, familyRanges: { add: [2, 4], mul: [2, 3] },
    magnitude: { add: 1000, mul: 100 }, forms: ['integer', 'decimal', 'fraction'], answers: ['integer', 'decimal', 'fraction'],
    fractionScale: 'value', negative: true })
];
const builtInNames = new Map(difficultyPresets.map(p => [generationKey(p.rules), p.name]));

export function builtInDifficulty(rules: ExerciseRules) { return builtInNames.get(generationKey(rules)); }

export function applyBuiltIn(c: Config, { rules }: DifficultyPreset): Config {
  const inactive = rules.mergeCounts ? { ranges: c.ranges } : { familyRanges: mergedCountRanges(c) };
  return { ...c, ...rules, ...inactive, presetName: undefined };
}
