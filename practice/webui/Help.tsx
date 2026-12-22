import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Input, Modal, Select } from 'antd';
import { QuestionCircleOutlined, SearchOutlined } from '@ant-design/icons';
import { chapters, helpEntries } from './help-content.ts';
import { Hint } from './FeatureHint.tsx';

const options = chapters.map(({ key, title }) => ({ value: key, label: title, title: '' }));
const keywords: Record<string, string> = {
  remainder: '商余 除不尽', quotient: '商余 除不尽', fraction: '假分数 真分数',
  batch: '漏答 空白', erase: '删除 backspace', keypad: '键盘输入 手机',
  points: '余额 积分结算', storage: '丢失 刷新 进度 缓存'
};
const makeSearchIndex = () => [...helpEntries.values()].map(entry => ({
  entry, text: [entry.title, entry.tip, entry.detail, keywords[entry.key], entry.key.startsWith('calc/') ? entry.key.slice(5) : '',
    chapters.find(c => c.key === entry.chapter)?.title].join(' ').normalize('NFKC').toLowerCase()
}));

export function HelpButton({ open, compact = false }: { open: () => void; compact?: boolean }) {
  return <Hint topic="help"><Button aria-label="帮助" className={compact ? undefined : 'help-tool'} size={compact ? 'small' : 'middle'} icon={<QuestionCircleOutlined />}
    onMouseDown={event => event.preventDefault()} onClick={event => {
      if (document.activeElement === document.body) event.currentTarget.focus({ preventScroll: true });
      open();
    }}><span className={compact ? 'help-label' : 'nav-label'}>帮助</span></Button></Hint>;
}

export function HelpDialog({ initial, close, afterClose }: { initial: string; close: () => void; afterClose: () => void }) {
  const searchable = useMemo(makeSearchIndex, []);
  const [open, setOpen] = useState(true), [section, setSection] = useState(initial);
  const [query, setQuery] = useState(''), [destination, setDestination] = useState<string>();
  const pane = useRef<HTMLDivElement>(null);
  const chapter = chapters.find(c => c.key === section) ?? chapters[0];
  const terms = query.normalize('NFKC').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results = terms.length ? searchable.filter(row => terms.every(term => row.text.includes(term))) : [];
  function go(key: string, entry?: string) { setSection(key); setQuery(''); setDestination(entry); }
  useLayoutEffect(() => {
    const root = pane.current;
    if (!root) return;
    const target = [...root.querySelectorAll<HTMLElement>('[data-guide-entry]')].find(el => el.getAttribute('data-guide-entry') === destination);
    if (target) { target.focus({ preventScroll: true }); target.scrollIntoView({ block: 'nearest' }); }
    else root.scrollTop = 0;
  }, [section, destination, query]);
  return <Modal open={open} title="使用帮助" width="min(890px, 96vw)" centered footer={null} zIndex={1400} className="help-dialog"
    onCancel={() => setOpen(false)} afterClose={() => { close(); afterClose(); }}>
    <div data-help="searchHelp"><Input.Search aria-label="搜索帮助" placeholder="搜索功能、按键或用法" allowClear value={query}
      enterButton={<Button aria-label="查找帮助条目" icon={<SearchOutlined />} />}
      onChange={event => { setQuery(event.target.value); setDestination(undefined); }}
      onSearch={(value, _, info) => {
        const first = results[0]?.entry;
        if (info?.source !== 'clear' && value.trim() && first) go(first.chapter, first.key);
      }} /></div>
    <div className="help-layout">
      <nav className="help-contents" aria-label="帮助目录">{options.map(item =>
        <Button data-help="contents" type="text" key={item.value} aria-current={section === item.value && !terms.length ? 'page' : undefined}
          onClick={() => go(item.value)}>{item.label}</Button>)}</nav>
      <div data-help="contents" className="help-mobile-contents"><Select aria-label="帮助章节" value={section} options={options}
        optionRender={option => <span data-help="contents">{option.label}</span>} onSelect={key => go(key)} /></div>
      <div className="help-reading" ref={pane} role="region" aria-label="帮助正文" tabIndex={0}>
        {terms.length ? <><h3>搜索结果 <small>{results.length} 条</small></h3>
          {results.length ? results.map(({entry}) => <button type="button" key={entry.key} data-help="searchHelp" className="help-result"
            onClick={() => go(entry.chapter, entry.key)}><strong>{entry.title}</strong><span>{entry.tip}</span></button>)
            : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未找到相关说明"><Button data-help="searchHelp" onClick={() => setQuery('')}>清除搜索</Button></Empty>}</>
          : <><h3>{chapter.title}</h3>{chapter.rows.map(([key, title, tip, detail]) => <section key={key}>
            <h4 tabIndex={-1} data-guide-entry={key}>{title}</h4><p>{tip}</p>{detail && <p>{detail}</p>}
          </section>)}</>}
      </div>
    </div>
  </Modal>;
}
