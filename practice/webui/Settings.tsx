import { useState } from 'react';
import { Alert, Button, Checkbox, Drawer, Form, Input, InputNumber, Modal, Radio, Select, Slider, Switch, Tabs } from 'antd';
import type { ReactNode } from 'react';
import { LockOutlined } from '@ant-design/icons';
import { answerForms, configError, effectiveHintDelayMs, exerciseRulesError, families, forms, generationKey, hintDelay, levels, maxPerFamily, maxPerOperation,
  maxTotal, mergedCountRanges, names, schemeNames, totalCountRange } from '../../components/exercise/config.ts';
import type { Config, CountRange, Scheme } from '../../components/exercise/config.ts';
import { applyBuiltIn, presetRules } from '../../components/exercise/difficulty.ts';
import type { DifficultyPreset } from '../../components/exercise/difficulty.ts';
import { ops, symbols } from '../../base/math.ts';
import { ChangePasswordDialog } from './PasswordDialogs.tsx';
import { StorageWarning } from './StorageWarning.tsx';
import { RuntimeLog } from './RuntimeLog.tsx';
import { Hint } from './FeatureHint.tsx';
import { HelpButton } from './Help.tsx';
import { DifficultySelect, SavePresetDialog } from './DifficultySettings.tsx';
const hintSecondsRange = { min: hintDelay.minMs / 1000, max: hintDelay.maxMs / 1000, step: hintDelay.stepMs / 1000 };
function SettingLine({ label, children, hint, topic }: { label: string; children: ReactNode; hint?: string; topic: string }) {
  return <Hint topic={topic}><div className="setting-line"><div><strong>{label}</strong>{hint && <small>{hint}</small>}</div>{children}</div></Hint>;
}
function CountRow({ name, label = name, symbol, value, min = 0, max, onChange }: {
  name: string; label?: string; symbol?: string; value: CountRange; min?: number; max: number; onChange: (value: CountRange) => void;
}) {
  const topic = name === '总运算' ? 'totalOps' : name.endsWith('合计') ? 'mergedOps' : 'separateOps';
  return <div data-help={topic} className="op-row" role="group" aria-label={label}><strong>{symbol && <b>{symbol}</b>}{label}</strong>
    {([0, 1] as const).map(i => <Hint key={i} topic={topic} extra={name + (i ? '最多次数。' : '最少次数。')}><InputNumber aria-label={name + (i ? '最多次数' : '最少次数')}
      min={min} max={max} precision={0} value={value[i]} onChange={v => {
        const pair: CountRange = [...value]; pair[i] = v ?? min; onChange(pair);
      }} /></Hint>)}
  </div>;
}
export function Settings({ openHelp, helpOpen, config, close, apply, externalError, pending, passwordConfigured, onPasswordSaved, points, clearPoints }: {
  openHelp: (chapter: string) => void; helpOpen: boolean; config: Config; close: () => void; apply: (c: Config) => void; externalError: string; pending: boolean;
  passwordConfigured: boolean; onPasswordSaved: () => void; points: string; clearPoints: () => Promise<void>;
}) {
  const [tab, setTab] = useState('rules');
  const helpSections: Record<string, string> = { rules: 'settings', grade: 'grade', view: 'display', logs: 'logs' };
  const initial = { ...config, hintDelayMs: effectiveHintDelayMs(config), totalRange: totalCountRange(config), mergeCounts: config.mergeCounts ?? false, familyRanges: mergedCountRanges(config) };
  const [draft, set] = useState<Config>(() => initial);
  const [preferred, setPreferred] = useState<DifficultyPreset | undefined>(() =>
    config.presetName ? { name: config.presetName, rules: presetRules(config) } : undefined);
  const [naming, setNaming] = useState(false), [presetNotice, setPresetNotice] = useState('');
  const [error, setError] = useState(''), [discard, setDiscard] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false), [passwordSaved, setPasswordSaved] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false), [clearing, setClearing] = useState(false);
  const [clearMessage, setClearMessage] = useState('');
  const passwordAction = passwordConfigured ? '修改密码' : '设置密码';
  const update = <K extends keyof Config>(k: K, value: Config[K]) => {
    set(c => ({ ...c, [k]: value })); setError('');
  };
  const delaySeconds = effectiveHintDelayMs(draft) / 1000;
  function updateHintDelay(seconds: number | null) {
    const ms = seconds === null ? hintDelay.defaultMs : Math.round(seconds * 1000 / hintDelay.stepMs) * hintDelay.stepMs;
    update('hintDelayMs', ms);
  }
  const activeName = preferred && JSON.stringify(preferred.rules) === JSON.stringify(presetRules(draft)) ? preferred.name : undefined;
  const submission = { ...draft, presetName: activeName };
  function choosePreset(preset: DifficultyPreset, builtin: boolean) {
    setPreferred(builtin ? undefined : preset);
    set(c => builtin ? applyBuiltIn(c, preset) : { ...c, ...presetRules(preset.rules) });
    setPresetNotice(''); setError('');
  }
  const newRules = generationKey(draft) !== generationKey(config);
  const saveText = newRules ? '保存并换一组' : '保存设置';
  const requestClose = () => JSON.stringify(submission) === JSON.stringify(initial) ? close() : setDiscard(true);
  function save() {
    const issue = configError(draft);
    if (issue) { setError(issue); return; }
    apply(submission);
  }
  const formRules = <>
    <h3>难度模式</h3>
    <div className="difficulty-controls">
      <DifficultySelect rules={draft} activeName={activeName} choose={choosePreset} />
      <Hint topic="savePreset"><Button disabled={pending} onClick={() => {
        const issue = exerciseRulesError(draft);
        setError(issue); if (!issue) setNaming(true);
      }}>另存为自定义</Button></Hint>
    </div>
    {presetNotice && <p className="setting-note" role="status">{presetNotice}</p>}
    <h3>运算次数</h3>
    <SettingLine topic="countMode" label="合并设置加减、乘除次数">
      <Switch aria-label="合并设置加减、乘除次数" checked={draft.mergeCounts ?? false} onChange={v => update('mergeCounts', v)} />
    </SettingLine>
    <div className="op-row op-labels"><span>每道题</span><span>最少次数</span><span>最多次数</span></div>
    <CountRow name="总运算" label="总运算次数" value={totalCountRange(draft)} min={1} max={maxTotal}
      onChange={value => update('totalRange', value)} />
    {draft.mergeCounts ? families.map(f => <CountRow key={f} name={f === 'add' ? '加减合计' : '乘除合计'}
      value={mergedCountRanges(draft)[f]} max={maxPerFamily}
      onChange={value => update('familyRanges', { ...mergedCountRanges(draft), [f]: value })} />)
      : ops.map((op, i) => <CountRow key={op} name={['加法', '减法', '乘法', '除法'][i]} symbol={symbols[op]}
        value={draft.ranges[op]} max={maxPerOperation} onChange={value => update('ranges', { ...draft.ranges, [op]: value })} />)}
    <h3>数量级</h3>
    {families.map(f => <div className="range-row" key={f}>
      <span>{f === 'add' ? '加减' : '乘除'}</span>
      <Hint topic="magnitude" extra={f === 'add' ? '加减数量级。' : '乘除数量级。'}><Select optionRender={option => <span data-help="magnitude">{option.label}</span>} aria-label={(f === 'add' ? '加减' : '乘除') + '数量级'} value={draft.magnitude[f]} options={levels.map(v => ({ value: v, label: String(v), title: '' }))}
        onChange={v => update('magnitude', { ...draft.magnitude, [f]: v })} /></Hint>
      <Hint topic="lower"><Checkbox checked={draft.lower[f]} onChange={e => update('lower', { ...draft.lower, [f]: e.target.checked })}>包含低档数值</Checkbox></Hint>
    </div>)}
    <h3>题面与答案</h3>
    <Form.Item label="题面形式"><Checkbox.Group value={draft.forms}
      onChange={v => update('forms', v)}>{forms.map(v => <Hint key={v} topic="forms" extra={names[v] + '题面。'}><Checkbox value={v}>{names[v]}</Checkbox></Hint>)}</Checkbox.Group></Form.Item>
    <Form.Item label="答案形式"><Checkbox.Group value={draft.answers}
      onChange={v => update('answers', v)}>{answerForms.map(v => <Hint key={v} topic="answers" extra={names[v] + '作答。'}><Checkbox value={v}>{names[v]}</Checkbox></Hint>)}</Checkbox.Group></Form.Item>
    {draft.forms.includes('fraction') && <Form.Item label="分数分档方式"><Radio.Group value={draft.fractionScale}
      onChange={e => update('fractionScale', e.target.value)} ><Hint topic="parts"><Radio value="parts">分子、分母分别按档</Radio></Hint>
      <Hint topic="value"><Radio value="value">按分数实际值</Radio></Hint></Radio.Group></Form.Item>}
    <SettingLine topic="brackets" label="允许括号"><Switch aria-label="允许括号" checked={draft.brackets} onChange={v => update('brackets', v)} /></SettingLine>
    <SettingLine topic="negative" label="允许负数"><Switch aria-label="允许负数" checked={draft.negative} onChange={v => update('negative', v)} /></SettingLine>
  </>;
  const grading = <>
    <h3>批改方式</h3>
    <Radio.Group className="choice-list" value={draft.mode} onChange={e => update('mode', e.target.value)}>
      <Hint topic="batch"><Radio value="batch"><strong>统一批改</strong><small>检查整组答案，漏答和未填完整均计错。</small></Radio></Hint>
      <Hint topic="live"><Radio value="live"><strong>实时批改</strong><small>确认答案或离开整道题时批改。</small></Radio></Hint>
    </Radio.Group>
    <h3>计分</h3>
    <SettingLine topic="scoring" label="启用计分" hint={'单独记住' + (draft.mode === 'batch' ? '统一' : '实时') + '批改模式的设置'}>
      <Switch aria-label="启用计分" checked={draft.scoring[draft.mode]} onChange={v => update('scoring', { ...draft.scoring, [draft.mode]: v })} />
    </SettingLine>
    {draft.scoring[draft.mode] && <>
      <Form.Item label="计分模式"><Radio.Group className="choice-list" value={draft.scheme} onChange={e => update('scheme', e.target.value)}
        >{(Object.keys(schemeNames) as Scheme[]).map(v => <Hint key={v} topic={v}><Radio value={v}>{schemeNames[v]}</Radio></Hint>)}</Radio.Group></Form.Item>
      <div className="setting-pair">{(['gain', 'loss'] as const).map(key => <Form.Item key={key} label={key === 'gain' ? '每题加分' : '每题扣分'}>
        <Hint topic={key}><Input aria-label={key === 'gain' ? '每题加分' : '每题扣分'} inputMode="decimal" maxLength={15} value={draft[key]} onChange={e => update(key, e.target.value)} /></Hint>
      </Form.Item>)}</div><p className="setting-note">累计积分按这两个分值结算，支持小数，余额可以为负。</p>
    </>}
    <h3>累计积分</h3>
    <SettingLine topic="points" label="当前余额" hint="跨组累计，每题按开启计分时的首次批改加扣。">
      <strong className="points-balance" aria-label="累计积分余额">{points}</strong>
    </SettingLine>
    <Hint topic="clearPoints"><Button danger disabled={pending || clearing || points === '0'} onClick={() => { setClearMessage(''); setConfirmClear(true); }}>清除积分</Button></Hint>
    {clearMessage && <p role="status">{clearMessage}</p>}
  </>;
  const display = <>
    <h3>页面排版</h3>
    {([{ k: 'count', label: '总题数', min: 1, max: 60 }, { k: 'mathSize', label: '题目字号', min: 16, max: 40 },
      { k: 'uiSize', label: '界面字号', min: 14, max: 22 }] as const).map(item =>
      <SettingLine key={item.k} topic={item.k} label={item.label} hint={item.k === 'count' ? '每组生成的题目总数，按屏幕大小自动分页' : '单位 px'}>
        <InputNumber aria-label={item.label} min={item.min} max={item.max} precision={0} value={draft[item.k]}
          onChange={v => update(item.k, v ?? item.min)} />
      </SettingLine>)}
    <div className="size-preview"><span style={{ fontSize: draft.uiSize }}>字号预览</span><strong style={{ fontSize: draft.mathSize }}>8 × (6 − 2) =</strong></div>
    <h3>练习工具</h3>
    <SettingLine topic="hintDelay" label="悬停与长按阈值" hint="0.1～10.0 秒，每步 0.1 秒">
      <div className="hint-delay-controls">
        <Slider orientation="vertical" ariaLabelForHandle="悬停与长按阈值" ariaValueTextFormatterForHandle={v => v.toFixed(1) + ' 秒'}
          {...hintSecondsRange} value={delaySeconds} onChange={updateHintDelay} tooltip={{ open: false }} />
        <InputNumber aria-label="悬停与长按阈值" suffix="秒" precision={1} changeOnWheel {...hintSecondsRange}
          value={delaySeconds} onChange={updateHintDelay} />
      </div>
    </SettingLine>
    <SettingLine topic="enableCalc" label="显示科学计算器" hint="启用后可从练习页打开离线计算器">
      <Switch aria-label="显示科学计算器" checked={draft.calculator} onChange={v => update('calculator', v)} />
    </SettingLine>
  </>;
  return <><Drawer open title="练习设置" placement="right" size="min(460px, 100vw)" onClose={requestClose} keyboard={!helpOpen && !changingPassword && !confirmClear && !naming}
    extra={<div className="setting-tools"><HelpButton compact open={() => openHelp(helpSections[tab])} /><Hint topic="password"><Button size="small" aria-label={passwordAction} icon={<LockOutlined />} onClick={() => { setPasswordSaved(false); setChangingPassword(true); }}>{passwordAction}</Button></Hint></div>}
    className="settings-drawer" footer={<>
      {passwordSaved && <Alert role="status" type="success" title="密码已保存，下次进入设置时使用此密码。" showIcon />}
      {(error || externalError) && <Alert type="error" role="alert" title={error || externalError} showIcon />}
      <div className="dialog-actions"><Button onClick={requestClose}>取消</Button><Button type="primary" loading={pending} onClick={save}>{saveText}</Button></div>
    </>}>
    <StorageWarning />
    <Form layout="vertical" component="div"><Tabs activeKey={tab} onChange={setTab} tabBarGutter={12} items={[{ key: 'rules', label: '出题规则', children: formRules },
      { key: 'grade', label: '批改与计分', children: grading }, { key: 'view', label: '显示与工具', children: display },
      { key: 'logs', label: '日志', destroyOnHidden: true, children: <RuntimeLog /> }]} /></Form>
  </Drawer>
    {naming && <SavePresetDialog rules={draft} initialName={preferred?.name ?? ''} close={() => setNaming(false)}
      onSaved={preset => {
        setPreferred(preset); setNaming(false); setPresetNotice('“' + preset.name + '”已存入我的方案。');
      }} />}
    {confirmClear && <Modal open centered title="清除累计积分？" okText="确认清除" cancelText="取消" okButtonProps={{ danger: true }}
      confirmLoading={clearing} onCancel={() => { if (!clearing) setConfirmClear(false); }} onOk={async () => {
        if (clearing) return;
        setClearing(true);
        try { await clearPoints(); setClearMessage('累计积分已清零。'); }
        catch { setError('清除积分失败，请重试。'); }
        finally { setClearing(false); setConfirmClear(false); }
      }}>当前余额为 {points} 分。清除会立即生效，已批改的题目和本组成绩会保留。</Modal>}
    {changingPassword && <ChangePasswordDialog creating={!passwordConfigured} close={() => setChangingPassword(false)}
      success={() => { onPasswordSaved(); setChangingPassword(false); setPasswordSaved(true); }} />}
    {discard && <Modal open centered title="保存本次设置？" onCancel={() => setDiscard(false)} footer={[
      <Button key="cancel" onClick={() => setDiscard(false)}>继续编辑</Button>, <Button key="drop" onClick={close}>放弃更改</Button>,
      <Button type="primary" key="save" onClick={() => { setDiscard(false); save(); }}>{saveText}</Button>
    ]}>选择“放弃更改”会撤销本次尚未保存的设置。</Modal>}
  </>;
}
