import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Button, Input } from 'antd';
import { CloseOutlined, EnterOutlined } from '@ant-design/icons';
import { Hint } from './FeatureHint.tsx';
import { names } from '../../components/exercise/config.ts';
import type { Config } from '../../components/exercise/config.ts';
import { expressionText, expressionTokens } from '../../components/exercise/generate.ts';
import type { Literal, Question } from '../../components/exercise/generate.ts';
import { complete, fieldCount, modified } from '../../components/exercise/grade.ts';
import type { Entry } from '../../components/exercise/grade.ts';

export interface Position { index: number; field: number }
interface CardProps {
  q: Question; index: number; entry?: Entry; active?: boolean; mixed?: boolean;
  onInput?: (p: Position, text: string) => void;
  onFocus?: (p: Position) => void;
  onLeave?: (index: number) => void;
  onConfirm?: (p: Position) => void;
}
export function fieldName(q: Question, field: number, mixed = false) {
  if (q.kind === 'fraction') return (mixed ? ['整数部分', '分子', '分母'] : ['分子', '分母'])[field];
  if (q.kind === 'remainder') return field ? '余数' : '商';
  return '答案';
}
const marks = { correct: '✓ 正确', wrong: '× 错误', blank: '× 漏答', incomplete: '× 未填完整' };
function printedTerms(q: Question) {
  const terms: { op: string; open: string; number: Literal; close: string }[] = [];
  let op = '', open = '';
  for (const t of expressionTokens(q.tree)) {
    if (typeof t !== 'string') { terms.push({ op, open, number: t, close: '' }); op = ''; open = ''; }
    else if (t === '(') open += t;
    else if (t === ')') terms[terms.length - 1].close += t;
    else op = t;
  }
  return terms;
}
const Expression = memo(function Expression({ q }: { q: Question }) {
  return <span className="expression" aria-label={expressionText(q.tree)}>
    {printedTerms(q).map(({op, open, number, close}, i) => <span className="printed-term" key={i}>
      {op && <span className="operator">{op}</span>}{open && <span className="paren">{open}</span>}
      <span className={number.bottom ? 'fraction literal' : 'literal'}><span>{number.top.replace('-', '−')}</span>
        {number.bottom && <span>{number.bottom}</span>}</span>{close && <span className="paren">{close}</span>}
    </span>)}
  </span>;
});
export function QuestionCard({ q, index, entry, active, mixed = entry?.input.length === 3, onInput, onFocus, onLeave, onConfirm }: CardProps) {
  const dirty = entry && modified(entry);
  const mark = dirty ? undefined : entry?.latest;
  const feedback = entry?.waiting && !complete(q, entry.input) ? '待完成' : dirty ? '待复批' : mark ? marks[mark] : '';
  const state = mark ? (mark === 'correct' ? 'right' : 'wrong') : '';
  function field(i: number) {
    const label = fieldName(q, i, mixed);
    if (!entry) return <span className="math-input sample-input" />;
    const topic = q.kind === 'fraction' ? (mixed ? ['whole', 'numerator', 'denominator'] : ['numerator', 'denominator'])[i]
      : q.kind === 'remainder' ? (i ? 'remainder' : 'quotient') : q.kind;
    return <Hint topic={topic}><Input className="math-input" value={entry.input[i]} inputMode="none"
      autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={256}
      data-answer={index + '-' + i} aria-label={'第 ' + (index + 1) + ' 题' + label}
      onChange={e => onInput?.({ index, field: i }, e.target.value)}
      onFocus={() => onFocus?.({ index, field: i })}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault(); onConfirm?.({ index, field: i });
        }
        if (e.key === '/' && q.kind === 'fraction' && i + 1 < fieldCount(q, entry.input)) {
          e.preventDefault(); document.querySelector<HTMLInputElement>('[data-answer="' + index + '-' + (i + 1) + '"]')?.focus();
        }
      }} /></Hint>;
  }
  return <article className={'question-card ' + state + (active ? ' active' : '')}
    data-question={entry ? index : undefined} aria-label={entry ? '第 ' + (index + 1) + ' 题' : undefined}
    onBlur={e => {
      if (entry && !(e.relatedTarget as Element | null)?.closest?.('[data-help="help"]') && !e.currentTarget.contains(e.relatedTarget as Node | null)) onLeave?.(index);
    }}>
    <div className="question-meta"><span className="q-index">{String(index + 1).padStart(2, '0')}</span>
      <span data-help={entry ? (q.kind === 'remainder' ? 'quotient' : q.kind) : undefined}>{q.kind === 'remainder' ? '填商和余数' : '填' + names[q.kind]}</span>
      {feedback && <span data-help="feedback" className={'feedback ' + state}>{feedback}</span>}</div>
    <div className="math-line">
      <Expression q={q} />
      <span className={'answer-cluster kind-' + q.kind + (mixed ? ' mixed-answer' : '')}><span className="equals">=</span>
        {q.kind === 'remainder' ? <><span className="field-caption">商</span>{field(0)}<span className="field-caption">余</span>{field(1)}</>
          : q.kind === 'fraction' ? <>{mixed && <>{field(0)}<span className="field-caption">又</span></>}
            <span className="fraction answer-fraction">{field(mixed ? 1 : 0)}{field(mixed ? 2 : 1)}</span></> : field(0)}
      </span>
    </div>
  </article>;
}

export interface PageRange { from: number; to: number }
export interface Layout { pages: PageRange[]; columns: number; oversized: boolean; compact: boolean; unfit: number[] }
export const gap = 10;
export function splitRows(heights: number[], width: number, height: number, columns: number): Layout {
  const pages: PageRange[] = [];
  let from = 0, used = 0;
  const unfit: number[] = [];
  for (let i = 0; i < heights.length; i += columns) {
    const row = Math.max(...heights.slice(i, i + columns));
    if (row > height || width < 1) unfit.push(i);
    if (i > from && used + gap + row > height) {
      pages.push({ from, to: i }); from = i; used = 0;
    }
    used += (used ? gap : 0) + row;
  }
  pages.push({ from, to: heights.length });
  return { pages, columns, oversized: unfit.length > 0, compact: false, unfit };
}
export function Sizer({ width, height, questions, entries, config, area, mode, report }: {
  width: number; height: number; questions: Question[]; entries: Entry[]; config: Config; area: HTMLDivElement | null;
  mode: 'preflight' | 'keypad' | 'worksheet'; report: (layout: Layout) => void
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reportRef = useRef(report); reportRef.current = report;
  const [fonts, setFonts] = useState(0);
  const mixedFields = questions.map((q, i) =>
    q.kind === 'fraction' && (mode === 'preflight' || entries[i].input.length === 3) ? '1' : '0').join('');
  const samples = useMemo(() => questions.map((q, index) =>
    <QuestionCard key={index} q={q} index={index} mixed={mixedFields[index] === '1'} />), [questions, mixedFields]);
  useLayoutEffect(() => { let alive = true; document.fonts?.ready.then(() => { if (alive) setFonts(1); }); return () => { alive = false; }; }, []);
  useLayoutEffect(() => {
    if (!ref.current || width < 1 || height < 1) return;
    const root = ref.current;
    const rect = area?.getBoundingClientRect();
    const w = rect ? Math.floor(rect.width) : width, h = rect ? Math.floor(rect.height) : height;
    function measure(cols: number, compact = false) {
      root.classList.toggle('compact-math', compact);
      root.style.width = Math.floor((w - (cols - 1) * gap) / cols) + 'px';
      const children = Array.from(root.children) as HTMLElement[];
      const result = splitRows(children.map(el => Math.ceil(el.getBoundingClientRect().height)), w, h, cols);
      children.forEach((el, i) => { if (el.scrollWidth > el.clientWidth + 1 && !result.unfit.includes(i)) result.unfit.push(i); });
      result.oversized = result.unfit.length > 0;
      result.compact = compact;
      return result;
    }
    let layout = measure(w >= 615 ? 2 : 1);
    if (layout.oversized && layout.columns === 2) layout = measure(1);
    if (layout.oversized) layout = measure(1, true);
    reportRef.current(layout);
  }, [width, height, samples, config.mathSize, config.uiSize, fonts, area, mode]);
  return <div ref={ref} className="sizer" inert aria-hidden="true">{samples}</div>;
}
export function cssType(c: Config) {
  return { '--math-size': c.mathSize + 'px', '--ui-size': c.uiSize + 'px' } as CSSProperties;
}

const keyTopics: Record<string, string> = { '退格': 'erase', '±': 'sign', '.': 'dot', '切栏': 'field', '确认': 'confirm' };
export function Keypad({ q, position, mixed, close, press }: {
  q: Question; position: Position; mixed: boolean; close: () => void; press: (value: string) => void
}) {
  const keys = ['1', '2', '3', '退格', '4', '5', '6', '±', '7', '8', '9', '.', '切栏', '0', '确认'];
  return <section className="keypad" aria-label="虚拟数字键盘" onPointerDown={e => e.preventDefault()}>
    <div className={'keypad-heading' + (q.kind === 'fraction' ? ' fraction-heading' : '')}><strong>数字键盘</strong>
      <span>第 {position.index + 1} 题 · {fieldName(q, position.field, mixed)}</span>
      {q.kind === 'fraction' && <div className="fraction-modes" role="group" aria-label="分数写法">
        {['普通分数', '带分数'].map((label, i) => <Hint key={label} topic={i ? 'mixed' : 'fraction'}><Button size="small" aria-pressed={mixed === (i === 1)}
          type={mixed === (i === 1) ? 'primary' : 'default'} onClick={() => press(label)}>{label}</Button></Hint>)}
      </div>}
      <Hint topic="hideKeys"><Button type="text" size="small" icon={<CloseOutlined />} aria-label="收起键盘" onClick={close} /></Hint></div>
    <div className="keys">{keys.map(k =>
      <Hint key={k} topic={keyTopics[k] ?? 'digit'}><Button size="small" type={k === '确认' ? 'primary' : 'default'}
        className={k === '确认' ? 'key-confirm' : ''}
        disabled={k === '切栏' && fieldCount(q) === 1 || k === '.' && q.kind !== 'decimal'}
        aria-label={'键盘' + k} onClick={() => press(k)}>{k === '退格' ? '⌫' : k === '确认' ? <><EnterOutlined /> 确认</> : k}</Button></Hint>)}</div>
  </section>;
}
