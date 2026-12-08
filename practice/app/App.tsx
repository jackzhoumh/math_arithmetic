import type {ReactNode} from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Button, ConfigProvider, Modal } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { AppstoreOutlined, BookOutlined, CalculatorOutlined, CheckOutlined, FormOutlined, LeftOutlined, RightOutlined, SettingOutlined, SwapOutlined, TrophyOutlined } from '@ant-design/icons';
import { createRoot } from 'react-dom/client';
import {shellWarnings, type ShellBaseline} from '../../base/release-shell.ts';
import { practiceKey } from '../../base/backup-storage.ts';
import { browserCache } from '../../base/browser-cache.ts';
import { defaults, effectiveHintDelayMs, generationKey, names, schemeNames } from '../../components/exercise/config.ts';
import type { Config } from '../../components/exercise/config.ts';
import { builtInDifficulty } from '../../components/exercise/difficulty.ts';
import { complete, fieldCount, grade, modified, score, switchFractionForm, tally } from '../../components/exercise/grade.ts';
import type { AnswerInput } from '../../components/exercise/grade.ts';
import { hasSettingsPassword, observePasswordPresence } from '../../components/security/access.ts';
import { clearPoints, loadSession, nextGroup, pointsBalance, saveSession } from '../session/session.ts';
import type { Session } from '../session/session.ts';
import { runtimeLog, storageNames } from '../session/runtime-log.ts';
import type { EndTiming, StartupTiming } from '../session/runtime-log.ts';
import { Settings } from '../webui/Settings.tsx';
import { PasswordDialog } from '../webui/PasswordDialogs.tsx';
import { StorageWarning } from '../webui/StorageWarning.tsx';
import { cssType, Keypad, QuestionCard, Sizer } from '../webui/Worksheet.tsx';
import type { Layout, Position } from '../webui/Worksheet.tsx';
import { HelpButton, HelpDialog } from '../webui/Help.tsx';
import { afterAnswerBlur, Hint, HintDelayContext, HintLayer, touchActivation } from '../webui/FeatureHint.tsx';
import '../webui/style.css';

type Panel = 'password' | 'settings' | 'calculator' | null;
const manualGroupIntervalMs = 1000;
const modeName = (c: Config) => c.mode === 'batch' ? '统一批改' : '实时批改';
function MarkLogo() {
  return <span className="mark-logo" aria-hidden="true"><i>+</i><i>−</i><i>×</i><i>÷</i></span>;
}
function progress({ config, questions, entries }: Session) {
  const counts = tally(entries, 'latest');
  const scores = config.scoring[config.mode] ? [
    score(config, questions.length, tally(entries, 'first')), score(config, questions.length, counts)
  ] : [];
  const filled = entries.reduce((sum, e, i) => sum + Number(complete(questions[i], e.input)), 0);
  return { filled, counts, scores };
}
function ScoreBlock({ scores, scheme, points, small = false }: {
  scores: ReturnType<typeof score>[]; scheme: Config['scheme']; points: string; small?: boolean
}) {
  if (!scores.length) return null;
  return <section className={small ? 'mobile-scores' : 'score-panel side-white'} aria-label={small ? '本组成绩' : '练习成绩'}>
    {!small && <h3><TrophyOutlined /> 练习成绩</h3>}
    <div className="score-pair">{scores.map((s, i) => <Hint key={i} topic={i ? 'latest' : 'first'}><div>
      <span>{i ? '最新' : '首次'}</span>
      <strong data-score={i ? 'latest' : 'first'}>{s.earned}<small> / {s.full}</small></strong>
    </div></Hint>)}</div>
    <Hint topic="points"><div className="points-total"><span>累计积分</span><strong data-score="points">{points}</strong></div></Hint>
    {!small && <div className="score-scheme">{schemeNames[scheme]}</div>}
  </section>;
}
function Sidebar({ session, summary, points }: { session: Session; summary: ReturnType<typeof progress>; points: string }) {
  const c = session.config, total = session.questions.length;
  const { filled, counts, scores } = summary;
  return <aside className="sidebar">
    <Hint topic="progress"><section className="progress-panel">
      <h3><FormOutlined /> 作答进度</h3>
      <div className="big-progress"><strong>{filled}</strong><span> / {total} 题</span></div>
      <div className="progress-line" role="progressbar" aria-label="已填题目" aria-valuenow={filled} aria-valuemin={0} aria-valuemax={total}><i style={{ width: filled / total * 100 + '%' }} /></div>
      <div className="quick-tally"><span>已批 {counts.graded}</span><span>正确 {counts.correct}</span><span>错误 {counts.wrong}</span></div>
    </section></Hint>
    <ScoreBlock scores={scores} scheme={c.scheme} points={points} />
    <Hint topic="rules"><section className="rules-panel side-white"><h3><BookOutlined /> 本组规则</h3><dl>
      <div><dt>加减数量级</dt><dd>{c.magnitude.add} 档</dd></div>
      <div><dt>乘除数量级</dt><dd>{c.magnitude.mul} 档</dd></div>
      <div><dt>答案形式</dt><dd>{c.answers.map(v => names[v]).join('、')}</dd></div>
    </dl></section></Hint>
  </aside>;
}
const entry = document.currentScript as HTMLScriptElement & {
  shellBaseline: ShellBaseline; startupTimings: StartupTiming[]; started: boolean; loadCalculator: () => Promise<string>;
};
const {loadCalculator, shellBaseline} = entry;
entry.started = true;
for (const timing of entry.startupTimings) runtimeLog.record(timing);
let firstVisible: EndTiming | undefined = runtimeLog.begin('首题显示', 0);

function App({ initialSession }: { initialSession: Session }) {
  const [session, renderSession] = useState(initialSession);
  const liveSession = useRef(session), submitted = useRef(session), acknowledged = useRef(session);
  const writes = useRef(Promise.resolve());
  function setSession(update: Session | ((s: Session) => Session)) {
    const next = typeof update === 'function' ? update(liveSession.current) : update;
    if (next === liveSession.current) return;
    liveSession.current = next;
    renderSession(next);
  }
  const [committed, setCommitted] = useState(initialSession);
  const [panel, setPanel] = useState<Panel>(null), [keyboard, setKeyboard] = useState(false);
  const [passwordConfigured, setPasswordConfigured] = useState(false);
  // Changes in another tab apply to the next entry, without interrupting an open settings draft.
  const knownPasswordless = useRef(false);
  useLayoutEffect(() => observePasswordPresence(present => { knownPasswordless.current = present === false; }), []);
  const [helpChapter, setHelpChapter] = useState<string>();
  const readingHelp = useRef(false), helpOrigin = useRef<HTMLElement | null>(null);
  const [calcFrame, setCalcFrame] = useState<HTMLIFrameElement | null>(null);
  function openHelp(chapter: string) {
    readingHelp.current = true;
    const active = document.activeElement;
    helpOrigin.current = (active instanceof HTMLIFrameElement ? active.contentDocument?.activeElement ?? active : active) as HTMLElement | null;
    setHelpChapter(chapter);
  }
  function resumeFromHelp() {
    if (helpOrigin.current?.isConnected) helpOrigin.current.focus({ preventScroll: true });
    readingHelp.current = false;
  }
  const [calculatorDocument, setCalculatorDocument] = useState<string>();
  const calculatorTiming = useRef<EndTiming | undefined>(undefined);
  useEffect(() => {
    if (panel !== 'calculator' || calculatorDocument) return;
    let active = true;
    void loadCalculator().then(html => { if (active) setCalculatorDocument(html); }).catch(() => {
      if (active) { calculatorTiming.current?.('失败', '计算器资源校验失败'); setPanel(null); setIssue('计算器资源校验失败，请重新获取完整的网页。'); }
    });
    return () => { active = false; };
  }, [panel, calculatorDocument]);
  const [pos, setPos] = useState<Position>({ index: 0, field: 0 });
  const [pending, setPending] = useState<Session | null>(null);
  const groupRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { groupRequest.current?.abort(); groupRequest.current = null; }, []);
  const [preparingGroup, setPreparingGroup] = useState(false);
  const lastManualGroupAt = useRef(-Infinity);
  const closeOnSave = useRef<Session | null>(null);
  const groupTiming = useRef<EndTiming | undefined>(undefined);
  const [issue, setIssue] = useState(''), [notice, setNotice] = useState('');
  const recoveryNotice = useSyncExternalStore(browserCache.subscribe, () => browserCache.notice);
  const points = useSyncExternalStore(browserCache.subscribe, pointsBalance);
  const [warnAfterSave, setWarnAfterSave] = useState(false);
  const [layout, setLayout] = useState<Layout>({ pages: [{ from: 0, to: 1 }], columns: 1, oversized: false, compact: false, unfit: [] });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const space = useRef<HTMLDivElement>(null), focusRequest = useRef<Position | null>(null);
  const work = pending ?? session, c = work.config, total = session.questions.length;
  const pageIndex = Math.max(0, layout.pages.findIndex(p => p.from <= pos.index && pos.index < p.to));
  const currentPage = layout.pages[pageIndex], activeQ = session.questions[pos.index] ?? session.questions[0];
  const keypadQ = pending ? pending.questions.find(q => q.kind === 'fraction') ?? pending.questions[0] : activeQ;
  const needsRoom = layout.unfit.some(index => index >= currentPage.from && index < currentPage.to);
  const summary = useMemo(() => progress(session), [session]);
  const difficulty = useMemo(() => session.config.presetName ?? builtInDifficulty(session.config) ?? '自定义', [session.config]);
  const { filled, counts, scores } = summary;
  useLayoutEffect(() => {
    if (session === submitted.current) return;
    const previous = submitted.current;
    submitted.current = session;
    const explicit = closeOnSave.current === session;
    const groupEnd = previous.seed !== session.seed ? groupTiming.current : undefined;
    const end = runtimeLog.begin(explicit ? '保存设置' : '自动保存');
    const previousMode = browserCache.getMode();
    writes.current = writes.current.then(async () => {
      const value = await saveSession(session, false, acknowledged.current);
      acknowledged.current = session;
      end('完成', storageNames[browserCache.getMode()]);
      groupEnd?.('完成', '第 ' + session.group + ' 组');
      if (liveSession.current === session) {
        acknowledged.current = submitted.current = value;
        if (value !== session) setSession(value);
        setCommitted(value);
      }
      if (closeOnSave.current === session) {
        closeOnSave.current = null;
        setWarnAfterSave(browserCache.getMode() !== 'local' && browserCache.getMode() !== previousMode);
        setPanel(current => current === 'settings' ? null : current);
      }
    }).catch(error => {
      end('失败', '练习记录未保存'); groupEnd?.('失败', '新组未保存');
      closeOnSave.current = null;
      setIssue(error instanceof Error && error.message.includes('其他标签页') ? error.message : '练习记录保存失败，请检查浏览器存储后重试。');
    });
  }, [session]);
  useLayoutEffect(() => {
    if (!firstVisible) return;
    const frame = requestAnimationFrame(() => {
      if (space.current?.querySelector('input')?.getClientRects().length) {
        firstVisible?.('完成', '导航开始至首个可见作答框'); firstVisible = undefined;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [layout, size]);
  useLayoutEffect(() => {
    let frame = 0;
    const resize = () => {
      const visibleHeight = window.visualViewport?.height ?? window.innerHeight;
      const heightLimit = visibleHeight < window.innerHeight - 1 ? visibleHeight + 'px' : '100dvh';
      document.documentElement.style.setProperty('--viewport-h', heightLimit);
      const rect = space.current?.getBoundingClientRect();
      if (rect) {
        const width = Math.floor(rect.width), height = Math.floor(rect.height);
        setSize(old => old.width === width && old.height === height ? old : { width, height });
      }
    };
    const afterResize = () => { resize(); cancelAnimationFrame(frame); frame = requestAnimationFrame(resize); };
    resize();
    const observer = new ResizeObserver(resize);
    if (space.current) observer.observe(space.current);
    window.addEventListener('resize', afterResize); window.visualViewport?.addEventListener('resize', afterResize);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', afterResize); window.visualViewport?.removeEventListener('resize', afterResize); };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3900);
    return () => clearTimeout(timer);
  }, [notice]);
  function inputAt(p: Position) { return document.querySelector<HTMLInputElement>('[data-answer="' + p.index + '-' + p.field + '"]'); }
  useLayoutEffect(() => {
    const p = focusRequest.current;
    if (!p || panel || readingHelp.current) return;
    const el = inputAt(p);
    if (el) { el.focus({ preventScroll: true }); focusRequest.current = null; }
  }, [pos, layout, panel, keyboard]);
  function markLive(index: number) {
    const s = liveSession.current, entry = s.entries[index];
    if (s.config.mode !== 'live' || !entry || entry.checked && !modified(entry)) return;
    const start = performance.now();
    const updated = grade(s.questions[index], entry, 'live');
    if (updated === entry) return;
    setSession({ ...s, entries: s.entries.map((e, i) => i === index ? updated : e) });
    if (!updated.waiting) runtimeLog.record({ operation: '实时批改', start, end: performance.now(), detail: '第 ' + (index + 1) + ' 题' });
  }
  function go(p: Position, focus = true) {
    if (pos.index !== p.index) markLive(pos.index);
    if (focus) focusRequest.current = p;
    setPos(p);
  }
  function edit(p: Position, text: string) {
    setSession(s => {
      const e = s.entries[p.index];
      if (e.input[p.field] === text) return s;
      const input: AnswerInput = [...e.input]; input[p.field] = text;
      const entries = s.entries.slice();
      entries[p.index] = { ...e, input, alternateFraction: undefined };
      return { ...s, entries };
    });
  }
  function confirm(p: Position) {
    const s = liveSession.current, q = s.questions[p.index], entry = s.entries[p.index];
    if (!complete(q, entry.input)) {
      if (s.config.mode === 'live') setNotice('请先填完整这道题。');
      go({ index: p.index, field: entry.input.findIndex(value => !value.trim()) });
      return;
    }
    markLive(p.index);
    if (p.index + 1 < total) go({ index: p.index + 1, field: 0 });
    else { setKeyboard(false); inputAt(p)?.blur(); }
  }
  function virtualKey(key: string) {
    if (key === '确认') { confirm(pos); return; }
    const answer = session.entries[pos.index].input;
    if (key === '普通分数' || key === '带分数') {
      const mixed = key === '带分数';
      if (activeQ.kind !== 'fraction' || mixed === (answer.length === 3)) return;
      const first = { index: pos.index, field: 0 };
      inputAt({ index: pos.index, field: answer.length === 3 ? 1 : 0 })?.focus({ preventScroll: true });
      setSession(s => ({ ...s, entries: s.entries.map((e, i) => i === pos.index ? switchFractionForm(e, mixed) : e) }));
      go(first); return;
    }
    if (key === '切栏') { go({ index: pos.index, field: (pos.field + 1) % fieldCount(activeQ, answer) }); return; }
    const input = inputAt(pos), value = answer[pos.field] ?? '';
    let start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? start;
    let next: string, caret: number;
    if (key === '±') {
      next = value.startsWith('-') || value.startsWith('−') ? value.slice(1) : '-' + value;
      caret = Math.max(0, end + next.length - value.length);
    } else {
      if (key === '退格' && start === end) start = Math.max(0, start - 1);
      const insert = key === '退格' ? '' : key;
      next = value.slice(0, start) + insert + value.slice(end);
      caret = start + insert.length;
    }
    if (next.length > 256) return;
    edit(pos, next);
    input?.focus({ preventScroll: true });
    requestAnimationFrame(() => input?.setSelectionRange(caret, caret));
  }
  function batch() {
    const start = performance.now();
    setSession(s => ({ ...s, entries: s.entries.map((entry, i) => grade(s.questions[i], entry, 'batch')) }));
    runtimeLog.record({ operation: '统一批改', start, end: performance.now(), detail: '共 ' + total + ' 题' });
    setNotice('已批改整组 ' + total + ' 题。');
  }
  function finish(s: Session) {
    const fresh = session.seed !== s.seed;
    if (panel === 'settings') closeOnSave.current = s;
    else setPanel(null);
    setSession(s); setPending(null); setIssue('');
    if (fresh) { focusRequest.current = null; setPos({ index: 0, field: 0 }); setKeyboard(false); }
  }
  function clearGroupRequest() {
    groupRequest.current?.abort();
    groupRequest.current = null;
    setPreparingGroup(false);
  }
  async function apply(config: Config, forceNew = false) {
    if (groupRequest.current || pending || closeOnSave.current) return;
    if (forceNew) {
      const now = performance.now();
      if (now - lastManualGroupAt.current < manualGroupIntervalMs) return;
      lastManualGroupAt.current = now;
    }
    setIssue('');
    let request: AbortController | undefined;
    try {
      const fresh = forceNew || generationKey(config) !== generationKey(session.config);
      let s: Session;
      if (fresh) {
        request = new AbortController();
        groupRequest.current = request;
        setPreparingGroup(true);
        setNotice(''); setWarnAfterSave(false);
        groupTiming.current = runtimeLog.begin('换组');
        const start = performance.now();
        s = await nextGroup(config, session.group + 1, undefined, undefined, request.signal);
        if (groupRequest.current !== request) return;
        runtimeLog.record({ operation: '出题', start, end: performance.now(), detail: s.questions.length + ' 题' });
      } else s = { ...session, config };
      if (fresh || config.uiSize !== session.config.uiSize || config.mathSize !== session.config.mathSize) setPending(s);
      else finish(s);
    } catch (error) {
      if (request && groupRequest.current !== request) return;
      groupTiming.current?.('失败', '出题失败');
      clearGroupRequest();
      setIssue((error as Error).message);
    }
  }
  function report(next: Layout) {
    // The preflight reserves keypad space. The visible worksheet gets its own measurement.
    if (pending) {
      clearGroupRequest();
      if (next.oversized) {
        groupTiming.current?.('失败', '当前屏幕放不下完整单题');
        setPending(null);
        setIssue('当前屏幕放不下完整单题。请减少运算次数或调小题目字号，再生成练习。');
      } else finish(pending);
      return;
    }
    setLayout(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
  }
  function open(p: Panel) {
    if (p === 'calculator') {
      calculatorTiming.current = runtimeLog.begin('打开计算器');
      if (shellBaseline === 'feishu') {
        calculatorTiming.current('警告', '飞书附件预览限制嵌入计算器');
        setIssue(''); setNotice('飞书附件预览限制嵌入页面。请下载原 HTML，用系统浏览器打开后使用科学计算器。');
        return;
      }
    }
    setIssue(''); setNotice(''); setWarnAfterSave(false); setPanel(p);
  }
  async function resetPoints() {
    const end = runtimeLog.begin('清除积分');
    try { await writes.current; await clearPoints(); end('完成', '余额已清零'); }
    catch (error) { end('失败', '清零未保存'); throw error; }
  }
  function rememberPasswordPresence(configured: boolean) {
    knownPasswordless.current = !configured;
    setPasswordConfigured(configured);
  }
  async function openSettings() {
    try {
      await writes.current;
      await browserCache.beforeSettings();
      const configured = !knownPasswordless.current && await hasSettingsPassword();
      rememberPasswordPresence(configured);
      if (!groupRequest.current) open(configured ? 'password' : 'settings');
    } catch {
      setNotice('');
      setIssue('无法读取本浏览器的设置密码记录，请检查本地存储后重试。');
    }
  }
  const theme = useMemo(() => ({ token: { colorPrimary: '#2753c0', colorText: '#192d47', colorBorder: '#cbd7e5',
    borderRadius: 8, fontSize: c.uiSize, fontFamily: '"Inter", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif' } }), [c.uiSize]);
  return <HintDelayContext.Provider value={effectiveHintDelayMs(committed.config)}>
    <ConfigProvider locale={zhCN} theme={theme} button={{ autoInsertSpace: false }}>
    <div className={'app' + (keyboard || pending ? ' typing' : '')} aria-busy={session !== committed} style={cssType(c)}>
      <header className="appbar"><div className="bar-inner">
        <div className="brand"><MarkLogo /><h1>四则运算</h1></div>
        <nav aria-label="练习工具" className={session.config.calculator ? 'extra-tools' : undefined}>
          {session.config.calculator && <Hint topic="openCalc"><Button icon={<CalculatorOutlined />} disabled={preparingGroup} aria-label="科学计算器" onClick={() => open('calculator')}><span className="nav-label">科学计算器</span></Button></Hint>}
          <Hint topic="group"><Button className="next-group" icon={<SwapOutlined />} disabled={preparingGroup}
            onClick={() => void apply(session.config, true)} aria-label="换一组"><span className="nav-label">换一组</span></Button></Hint>
          <HelpButton open={() => openHelp('start')} />
          <Hint topic="settings"><Button icon={<SettingOutlined />} disabled={preparingGroup} onClick={openSettings} aria-label="设置"><span className="nav-label">设置</span></Button></Hint>
        </nav>
      </div></header>
      <main className="workbench"><section className="paper" aria-label="练习题">
        <header className="paper-header"><div className="paper-heading"><div className="paper-icon"><BookOutlined /></div>
          <div><div className="sheet-title"><h2>第 <b>{String(session.group).padStart(2, '0')}</b> 组</h2>
            <Hint topic="difficulty" extra={difficulty}><span className="difficulty-name" aria-label="本组难度">{difficulty}</span></Hint></div>
            <Hint topic="progress"><div className="paper-meta"><span>{modeName(session.config)}</span><i />共 {total} 题<span className="mobile-filled"> · 已填 {filled} 题</span></div></Hint></div></div>
          <span className="paper-pattern" aria-hidden="true" />
          <div className="mobile-info"><ScoreBlock scores={scores} scheme={session.config.scheme} points={points} small />
            {counts.graded > 0 && <span data-help="progress" className="mobile-tally">已批 {counts.graded}/{total} · 对 {counts.correct} · 错 {counts.wrong}</span>}</div>
        </header>
        <div className="question-space" ref={space} onClick={e => {
          if (touchActivation() && (e.target as HTMLElement).closest('[data-answer]')) setKeyboard(true);
        }}>
          {needsRoom ? <div className="fit-message" role="status"><strong>当前屏幕放不下这道题</strong>
            <span>可旋转屏幕，或在设置中调小字号。当前作答已保留。</span>
            <div>{keyboard && <Hint topic="hideKeys"><Button size="small" onClick={() => setKeyboard(false)}>收起数字键盘</Button></Hint>}
              <Hint topic="mathSize"><Button size="small" disabled={preparingGroup} onClick={openSettings}>调整字号</Button></Hint></div></div> :
          <div className={'question-grid' + (layout.compact ? ' compact-math' : '')} style={{ gridTemplateColumns: 'repeat(' + layout.columns + ', minmax(0, 1fr))' }}>
            {session.questions.slice(currentPage.from, currentPage.to).map((q, offset) => {
              const index = currentPage.from + offset;
              return <QuestionCard key={session.seed + ':' + index} q={q} index={index} entry={session.entries[index]}
                active={keyboard && pos.index === index} onInput={edit} onFocus={p => setPos(p)} onConfirm={confirm} onLeave={i => afterAnswerBlur(() => { if (!readingHelp.current) markLive(i); })} />;
            })}
          </div>}
        </div>
        <Sizer width={size.width} height={size.height} questions={work.questions} entries={work.entries} config={c} area={space.current}
          mode={pending ? 'preflight' : keyboard ? 'keypad' : 'worksheet'} report={report} />
        <footer className="paper-footer"><div className="pages"><Hint topic="previous"><Button type="text" aria-label="上一页" disabled={pageIndex === 0}
          icon={<LeftOutlined />} onClick={() => go({ index: layout.pages[pageIndex - 1].from, field: 0 }, keyboard)} /></Hint>
          <Hint topic="pages"><span aria-label="页码">{pageIndex + 1} / {layout.pages.length} 页</span></Hint>
          <Hint topic="next"><Button type="text" aria-label="下一页" disabled={pageIndex === layout.pages.length - 1} icon={<RightOutlined />}
            onClick={() => go({ index: layout.pages[pageIndex + 1].from, field: 0 }, keyboard)} /></Hint></div>
          <div className="main-actions"><Hint topic="keypad"><Button aria-label="数字键盘" aria-pressed={keyboard} className={'keyboard-toggle' + (keyboard ? ' selected' : '')}
            icon={<AppstoreOutlined />} onClick={() => { setKeyboard(!keyboard); if (!keyboard) go(pos); }}><span className="key-label">数字键盘</span></Button></Hint>
            <Hint topic={session.config.mode === 'batch' ? 'batch' : 'confirm'}><Button type="primary" icon={<CheckOutlined />}
              aria-label={session.config.mode === 'batch' ? '检查答案' : '确认本题'}
              onClick={session.config.mode === 'batch' ? batch : () => confirm(pos)}>{session.config.mode === 'batch' ? '检查答案' : '确认本题'}</Button></Hint>
          </div></footer>
        {(keyboard || pending) && <Keypad q={keypadQ} position={pos} mixed={pending ? keypadQ.kind === 'fraction' : session.entries[pos.index].input.length === 3}
          press={virtualKey} close={() => setKeyboard(false)} />}
      </section><Sidebar session={session} summary={summary} points={points} /></main>
      {(notice || recoveryNotice || issue && panel !== 'settings') && <div className="toast"><Alert role="status" type={issue ? 'error' : 'info'} title={issue || notice || recoveryNotice} showIcon closable onClose={() => { setNotice(''); setIssue(''); browserCache.dismissNotice(); }} /></div>}
      {warnAfterSave && !panel && !notice && !recoveryNotice && !issue && <div className="toast"><StorageWarning onClose={() => setWarnAfterSave(false)} /></div>}
      {panel === 'password' && <PasswordDialog close={() => setPanel(null)} success={configured => {
        rememberPasswordPresence(configured); open('settings');
      }} />}
      {panel === 'settings' && <Settings openHelp={openHelp} helpOpen={!!helpChapter} config={session.config} passwordConfigured={passwordConfigured} onPasswordSaved={() => rememberPasswordPresence(true)}
        points={points} clearPoints={resetPoints}
        close={() => { groupTiming.current?.('取消'); clearGroupRequest(); setPending(null); closeOnSave.current = null; setPanel(null); setIssue(''); }}
        apply={apply} externalError={issue} pending={preparingGroup || !!pending || !!closeOnSave.current} />}
      {panel === 'calculator' && <Modal open centered keyboard={!helpChapter} title="科学计算器" width="min(1040px, 96vw)" className="calculator-modal" footer={null}
        onCancel={() => { calculatorTiming.current?.('取消'); setCalcFrame(null); setPanel(null); }}><div className="calculator-help"><HelpButton compact open={() => openHelp('calculator')} /></div>{calculatorDocument ? <iframe title="离线科学计算器 Calc" srcDoc={calculatorDocument}
          onLoad={e => { setCalcFrame(e.currentTarget); if (e.currentTarget.contentDocument?.querySelector('input')) calculatorTiming.current?.('完成', '计算器输入框已就绪'); }} /> : <p role="status">正在打开计算器…</p>}</Modal>}
      <HintLayer frame={panel === 'calculator' ? calcFrame : null} />
      {helpChapter && <HelpDialog initial={helpChapter} close={() => setHelpChapter(undefined)} afterClose={resumeFromHelp} />}
    </div>
    </ConfigProvider>
  </HintDelayContext.Provider>;
}
function Practice() {
  const blocked = useSyncExternalStore(browserCache.subscribe, () => browserCache.practiceBlocked);
  const [session, setSession] = useState<Session>();
  const [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    if (!blocked) {
      const existing = !!browserCache.peek(practiceKey);
      const end = runtimeLog.begin(existing ? '练习恢复' : '首次出题');
      void loadSession(request.signal).then(async value => {
        if (request.signal.aborted) { end('取消'); return; }
        end('完成', '第 ' + value.group + ' 组，共 ' + value.questions.length + ' 题');
        let current = value;
        if (!existing) {
          const saved = runtimeLog.begin('首次保存');
          try { current = await saveSession(value, false, null); saved('完成', storageNames[browserCache.getMode()]); }
          catch (error) { saved('失败', '练习未保存'); throw error; }
        }
        if (!request.signal.aborted) setSession(current);
      }).catch(() => {
        if (request.signal.aborted) end('取消');
        else { end('失败', '练习未能载入'); setFailed(true); }
      });
    }
    return () => request.abort();
  }, [blocked]);
  async function restart() {
    setBusy(true);
    const end = runtimeLog.begin('重新开始练习');
    try {
      const next = await nextGroup(defaults, 1);
      await saveSession(next, true);
      end('完成', '已建立新组');
      setFailed(false); setSession(next);
    } catch (error) { end('失败', '新组未保存'); throw error; }
    finally { setBusy(false); }
  }
  if (blocked || failed) return <main className="recovery"><h1>四则运算</h1>
    <Alert type="error" showIcon title="练习记录未通过校验" description="未找到可恢复的练习副本。可保留现有记录并关闭页面，或开始新练习。" />
    <Hint topic="recovery"><Button type="primary" loading={busy} onClick={() => void restart().catch(() => setFailed(true))}>开始新练习</Button></Hint><HintLayer /></main>;
  return session ? <App initialSession={session} /> : <p role="status">正在恢复练习…</p>;
}
const root = createRoot(document.getElementById('root')!);
function showWorkspace(content: ReactNode) {
  root.render(shellWarnings[shellBaseline] ? <div className="preview-workspace">
    <Alert data-help="preview" className="shell-warning" role="alert" type="warning" showIcon title={shellWarnings[shellBaseline]} />
    {content}
  </div> : content);
}
void runtimeLog.start();
const cacheReady = runtimeLog.begin('存储初始化');
void browserCache.start((from, to, start, notice) => {
  if (from !== to) runtimeLog.reconsiderStorage();
  runtimeLog.record({ operation: from === to ? '存储校验' : '存储切换', start, end: performance.now(),
    status: notice || to !== 'local' ? '警告' : '完成', detail: notice || storageNames[from] + ' → ' + storageNames[to] });
}).then(() => {
  const mode = browserCache.getMode();
  cacheReady(mode === 'local' && !browserCache.practiceBlocked ? '完成' : '警告', storageNames[mode]);
  showWorkspace(<Practice />);
}).catch(() => {
  cacheReady('失败', '练习记录未通过验证');
  showWorkspace(<p role="alert">无法验证浏览器中的练习记录。请重新打开网页后重试。</p>);
});
