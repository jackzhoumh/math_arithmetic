import { openCacheDatabase, probeWebStorage } from '../../base/backup-storage.ts';
import type { CacheMode } from '../../base/browser-cache.ts';

export type LogStatus = '完成' | '警告' | '失败' | '取消';
export interface LogRow {
  id: string; run: string; at: number; operation: string; status: LogStatus; duration: number; detail: string; count: number;
}
export const week = 7 * 24 * 60 * 60 * 1000;
export const historyLimit = 1000;
export function isLogRow(row: unknown): row is LogRow {
  if (!row || typeof row !== 'object') return false;
  const r = row as LogRow;
  return typeof r.id === 'string' && r.id.length <= 100 && typeof r.run === 'string' && r.run.length <= 64 &&
    typeof r.operation === 'string' && r.operation.length <= 64 && typeof r.detail === 'string' && r.detail.length <= 256 &&
    ['完成', '警告', '失败', '取消'].includes(r.status) && typeof r.at === 'number' && Math.abs(r.at) <= 8.64e15 && Number.isFinite(r.duration) &&
    r.duration >= 0 && Number.isSafeInteger(r.count) && r.count > 0;
}
export function recentRows(rows: Iterable<LogRow>, now = Date.now()): LogRow[] {
  const unique = new Map<string, LogRow>();
  for (const row of rows) {
    if (!isLogRow(row) || row.at < now - week) continue;
    const old = unique.get(row.id);
    if (!old || row.at > old.at || row.at === old.at && row.count > old.count) unique.set(row.id, row);
  }
  return [...unique.values()].sort((a, b) => b.at - a.at || b.id.localeCompare(a.id)).slice(0, historyLimit);
}

export interface LogStore {
  mode: Exclude<CacheMode, 'memory'>;
  read(): LogRow[] | Promise<LogRow[]>;
  write(rows: LogRow[], remove: string[]): void | Promise<unknown>;
  probe(): void | Promise<unknown>;
}
// Each event owns a key. Two tabs can append concurrently without replacing each other's history.
export function webHistory(storage: Storage, prefix: string, mode: 'local' | 'session'): LogStore {
  return {
    mode, probe: () => probeWebStorage(storage, true),
    read() {
      const rows: LogRow[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
          const row = JSON.parse(storage.getItem(key) ?? 'null');
          if (isLogRow(row) && key === prefix + row.id) rows.push(row);
        } catch { /* Read the other events even if one was damaged. */ }
      }
      return rows;
    },
    write(rows, remove) {
      for (const id of remove) storage.removeItem(prefix + id);
      for (const row of rows) storage.setItem(prefix + row.id, JSON.stringify(row));
    }
  };
}
export async function databaseHistory(factory: IDBFactory, name: string): Promise<LogStore> {
  const db = await openCacheDatabase(factory, name);
  function transaction(changes?: { rows: LogRow[]; remove: string[] }): Promise<LogRow[]> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('cache', changes ? 'readwrite' : 'readonly');
      const store = tx.objectStore('cache');
      let rows: LogRow[] = [];
      const timer = setTimeout(() => { try { tx.abort(); } catch { /* Completed. */ } reject(Error('日志存储超时')); }, 2500);
      tx.oncomplete = () => { clearTimeout(timer); resolve(rows); };
      tx.onabort = () => { clearTimeout(timer); reject(tx.error ?? Error('日志存储不可用')); };
      if (changes) {
        for (const id of changes.remove) store.delete(id);
        for (const row of changes.rows) store.put(row, row.id);
      } else {
        const get = store.getAll();
        get.onsuccess = () => { rows = get.result.filter(isLogRow); };
      }
    });
  }
  return { mode: 'indexeddb', read: () => transaction(), probe: () => transaction({ rows: [], remove: ['probe'] }),
    write: (rows, remove) => transaction({ rows, remove }) };
}
