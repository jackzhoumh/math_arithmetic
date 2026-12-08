import { useSyncExternalStore } from 'react';
import { Alert } from 'antd';
import { browserCache } from '../../base/browser-cache.ts';

const warnings = {
  indexeddb: ['常规本地存储不可用，已切换到 IndexedDB。', '设置、密码和练习进度可在此浏览器重新打开网页后恢复。'],
  session: ['持久存储不可用，已切换到标签页缓存。', '本次设置、密码和作答在此标签页刷新后仍有效，关闭标签页后失效。'],
  memory: ['浏览器存储不可用，正在使用页面内存。', '本次设置、密码和作答仅在当前页面有效，刷新或关闭后会丢失。']
};

export function StorageWarning({ onClose }: { onClose?: () => void }) {
  const mode = useSyncExternalStore(browserCache.subscribe, browserCache.getMode);
  if (mode === 'local') return null;
  const [title, description] = warnings[mode];
  return <Alert data-help="storage" className="storage-warning" role="alert" type="warning" showIcon title={title} description={description}
    closable={!!onClose} onClose={onClose} />;
}
