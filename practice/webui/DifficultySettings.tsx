import { useState, useSyncExternalStore } from 'react';
import { Hint } from './FeatureHint.tsx';
import { Alert, Input, Modal, Select } from 'antd';
import { browserCache } from '../../base/browser-cache.ts';
import { builtInDifficulty, difficultyPresets } from '../../components/exercise/difficulty.ts';
import type { DifficultyPreset } from '../../components/exercise/difficulty.ts';
import { generationKey, totalCountRange } from '../../components/exercise/config.ts';
import type { ExerciseRules } from '../../components/exercise/config.ts';
import { PresetNameConflict, saveCustomPreset, savedPresets } from '../session/session.ts';

function presetOption(preset: DifficultyPreset, source: 'builtin' | 'saved') {
  const { name, rules } = preset, [min, max] = totalCountRange(rules);
  const steps = min === max ? String(min) : min + '～' + max;
  return { title: '', value: source + '/' + name, label: name + ' · ' + rules.count + ' 题 · 每题 ' + steps + ' 次', preset, source };
}
const builtinOptions = difficultyPresets.map(p => presetOption(p, 'builtin'));

export function DifficultySelect({ rules, activeName, choose }: {
  rules: ExerciseRules; activeName?: string; choose: (preset: DifficultyPreset, builtin: boolean) => void;
}) {
  const saved = useSyncExternalStore(browserCache.subscribe, savedPresets);
  const active = saved.find(p => p.name === activeName);
  const builtin = builtInDifficulty(rules);
  const value = active && generationKey(active.rules) === generationKey(rules) ? 'saved/' + active.name :
    builtin ? 'builtin/' + builtin : undefined;
  const options = [{ label: '内置难度', options: builtinOptions }];
  if (saved.length) options.push({ label: '我的方案', options: saved.map(p => presetOption(p, 'saved')) });
  return <Hint topic="presets"><Select optionRender={option => <span data-help="presets">{option.label}</span>} aria-label="难度模式" placeholder="自定义" value={value} virtual={false} options={options}
    onSelect={value => {
      const option = options.flatMap(group => group.options).find(item => item.value === value);
      if (option) choose(option.preset, option.source === 'builtin');
    }} /></Hint>;
}

export function SavePresetDialog({ rules, initialName, close, onSaved }: {
  rules: ExerciseRules; initialName: string; close: () => void; onSaved: (preset: DifficultyPreset) => void;
}) {
  const [name, setName] = useState(initialName), [issue, setIssue] = useState('');
  const [confirmed, setConfirmed] = useState<DifficultyPreset>(), [busy, setBusy] = useState(false);
  async function save() {
    if (busy) return;
    setBusy(true);
    try { onSaved(await saveCustomPreset(name, rules, confirmed)); }
    catch (error) {
      setConfirmed(error instanceof PresetNameConflict ? error.existing : undefined);
      setIssue(error instanceof Error ? error.message : '方案保存失败，请重试。');
    } finally { setBusy(false); }
  }
  return <Modal open centered title="另存为自定义" okText={confirmed ? '确认更新' : '保存方案'} cancelText="取消"
    confirmLoading={busy} onOk={save} onCancel={() => { if (!busy) close(); }}>
    <label>方案名称<Hint topic="presetName"><Input autoFocus value={name} disabled={busy} onPressEnter={save} onChange={e => {
      setName(e.target.value); setConfirmed(undefined); setIssue('');
    }} /></Hint></label>
    {issue && <Alert role="alert" type={confirmed ? 'warning' : 'error'} title={issue} showIcon />}
  </Modal>;
}
