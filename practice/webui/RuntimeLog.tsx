import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pagination } from 'antd';
import { browserCache } from '../../base/browser-cache.ts';
import { runtimeLog, storageNames } from '../session/runtime-log.ts';

const stamp = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const retention = { local: '重新打开可恢复', indexeddb: '重新打开可恢复', session: '当前标签页刷新可恢复', memory: '仅本次打开有效' };
const pageSize = 20;

export function RuntimeLog() {
  useSyncExternalStore(runtimeLog.subscribe, runtimeLog.snapshot);
  const practiceMode = useSyncExternalStore(browserCache.subscribe, browserCache.getMode);
  const [seconds, setSeconds] = useState(() => Math.floor(performance.now() / 1000));
  const [page, setPage] = useState(1);
  useEffect(() => {
    const tick = () => { setSeconds(Math.floor(performance.now() / 1000)); runtimeLog.prune(); };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
  const rows = runtimeLog.rows, current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  return <section aria-label="运行日志">
    <dl data-help="logs" className="runtime-summary">
      <div><dt>网页状态</dt><dd>{runtimeLog.activity}</dd></div>
      <div><dt>已运行</dt><dd>{clock}</dd></div>
      <div><dt>本次打开</dt><dd>{stamp.format(runtimeLog.opened)}</dd></div>
      <div><dt>练习存储</dt><dd>{storageNames[practiceMode]}</dd></div>
      <div><dt>日志存储</dt><dd>{storageNames[runtimeLog.mode]} · {retention[runtimeLog.mode]}</dd></div>
    </dl>
    <h3>最近运行记录</h3><p className="setting-note">保留近 7 天的最近 1,000 条，耗时单位为毫秒。</p>
    <ol data-help="events" className="runtime-events" aria-label="最近运行记录">{rows.slice((current - 1) * pageSize, current * pageSize).map(row =>
      <li key={row.id}><div><strong>{row.operation}</strong><span className={'log-' + row.status}>{row.status}</span></div>
        <div><small>{row.run === runtimeLog.run ? '本次' : '历史'} · {stamp.format(row.at)}</small>
          <b>{row.count > 1 ? row.count + ' 次合计 ' : ''}{row.duration.toFixed(1)} ms</b></div>
        {row.detail && <small>{row.detail}</small>}
      </li>)}</ol>
    {rows.length > pageSize && <Pagination showTitle={false} simple={{ readOnly: true }} size="small" align="center" showSizeChanger={false}
      current={current} pageSize={pageSize} total={rows.length} onChange={setPage} />}
  </section>;
}
