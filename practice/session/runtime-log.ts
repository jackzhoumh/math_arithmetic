import { databaseHistory, isLogRow, recentRows, webHistory, week } from './log-history.ts';
import type { LogRow, LogStatus, LogStore } from './log-history.ts';
import type { CacheMode } from '../../base/browser-cache.ts';

export const storageNames: Record<CacheMode, string> = {
  local: '本地存储', indexeddb: 'IndexedDB', session: '标签页缓存', memory: '页面内存'
};
export interface StartupTiming { operation: string; start: number; end: number; detail?: string; status?: LogStatus }
export type EndTiming = (status?: LogStatus, detail?: string) => void;

class RuntimeLog {
  readonly opened = performance.timeOrigin;
  readonly run = Array.from(crypto.getRandomValues(new Uint32Array(3)), word => word.toString(36)).join('-');
  rows: LogRow[] = [];
  mode: CacheMode = 'memory';
  private counter = 0;
  private version = 0;
  private readonly listeners = new Set<() => void>();
  private readonly active = new Map<symbol, string>();
  private stores: LogStore[] = [];
  private selected?: LogStore;
  private ready = false;
  private writes = Promise.resolve();
  private channel?: BroadcastChannel;

  subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
  snapshot = () => this.version;
  get activity() { return [...this.active.values()].at(-1) ?? '就绪'; }
  private notify() { this.version++; this.listeners.forEach(fn => fn()); }

  begin(operation: string, start = performance.now()): EndTiming {
    const key = Symbol();
    this.active.set(key, operation);
    this.notify();
    return (status = '完成', detail = '') => {
      if (this.active.delete(key)) this.record({ operation, start, end: performance.now(), detail, status });
    };
  }
  record({ operation, start, end, detail = '', status = '完成' }: StartupTiming) {
    const at = this.opened + end, duration = Math.max(0, end - start);
    const last = this.rows[0];
    const combine = operation === '自动保存' && status === '完成' && last?.run === this.run &&
      last.operation === operation && last.status === status && at - last.at < 1500 && at >= last.at;
    const row: LogRow = { id: combine ? last.id : this.run + '.' + ++this.counter, run: this.run, at, operation,
      duration: duration + (combine ? last.duration : 0), status, detail, count: combine ? last.count + 1 : 1 };
    const removed = this.merge([row]);
    if (this.ready) this.persist([row], removed);
  }
  private merge(incoming: LogRow[]) {
    const all = [...this.rows, ...incoming];
    this.rows = recentRows(all);
    const keep = new Set(this.rows.map(row => row.id));
    this.notify();
    return [...new Set(all.filter(row => !keep.has(row.id)).map(row => row.id))];
  }
  prune() {
    if (this.rows.length && this.rows[this.rows.length - 1].at < Date.now() - week) {
      const removed = this.merge([]);
      if (this.ready) this.persist([], removed);
    }
  }
  private persist(rows: LogRow[], remove: string[], reselect = false, initial?: { store: LogStore; rows: LogRow[] }) {
    this.writes = this.writes.then(async () => {
      const preferred = initial?.store ?? (reselect ? undefined : this.selected);
      const first = preferred ? this.stores.indexOf(preferred) : 0;
      for (const store of this.stores.slice(first)) {
        try {
          if (store !== this.selected) {
            let existing: LogRow[], expired = remove;
            if (initial?.store === store) existing = initial.rows;
            else {
              await store.probe();
              existing = await store.read();
              const discarded = new Set([...remove, ...this.merge(existing)]);
              for (const row of this.rows) discarded.delete(row.id);
              expired = [...discarded];
            }
            const byId = new Map(existing.map(row => [row.id, row]));
            const missing = this.rows.filter(row => byId.get(row.id)?.at !== row.at || byId.get(row.id)?.count !== row.count);
            await store.write(missing, expired);
          } else await store.write(rows, remove);
          this.selected = store;
          if (this.mode !== store.mode) { this.mode = store.mode; this.notify(); }
          if (rows.length && store.mode !== 'session') this.channel?.postMessage(rows);
          return;
        } catch { /* Carry the in-memory history to the next writable store. */ }
      }
      this.selected = undefined;
      if (this.mode !== 'memory') { this.mode = 'memory'; this.notify(); }
    }).catch(() => {});
  }
  reconsiderStorage() { if (this.ready) this.persist([], [], true); }

  async start() {
    const name = 'four-operations.runtime-log.v1' + (location.protocol === 'file:' ? ':' + location.pathname : '');
    const prefix = name + '/';
    let buffered: LogRow[] | undefined = [];
    const receive = (incoming: LogRow[], catchUp = false) => {
      if (buffered) { for (const row of incoming) buffered.push(row); return; }
      if (!incoming.length || this.mode === 'session' || this.mode === 'memory') return;
      const removed = this.merge(incoming);
      // Only newer events received during startup can supersede the restored snapshot.
      const received = catchUp ? new Set(incoming) : undefined;
      const updates = received ? this.rows.filter(row => received.has(row)) : [];
      if (updates.length || removed.length) this.persist(updates, removed);
      return removed;
    };
    try {
      this.channel = new BroadcastChannel(name);
      this.channel.onmessage = e => { if (Array.isArray(e.data)) receive(e.data.filter(isLogRow)); };
    } catch { /* Web storage also sends events. */ }
    window.addEventListener('storage', e => {
      if (e.key?.startsWith(prefix) && e.newValue) {
        try { const row = JSON.parse(e.newValue); if (isLogRow(row)) receive([row]); } catch { /* Incomplete event. */ }
      }
    });
    try { this.stores.push(webHistory(window.localStorage, prefix, 'local')); } catch { /* Restricted. */ }
    try { this.stores.push(await databaseHistory(window.indexedDB, name)); } catch { /* Restricted. */ }
    try { this.stores.push(webHistory(window.sessionStorage, prefix, 'session')); } catch { /* Restricted. */ }
    let preferred: LogStore | undefined;
    for (const store of this.stores) {
      try { await store.probe(); preferred = store; break; } catch { /* Still read its history. */ }
    }
    const saved = await Promise.all(this.stores.map(async store => {
      if (store === preferred) return [];
      try { return await store.read(); } catch { return []; }
    }));
    let initial: { store: LogStore; rows: LogRow[] } | undefined;
    if (preferred) {
      try {
        const rows = await preferred.read();
        saved[this.stores.indexOf(preferred)] = rows;
        initial = { store: preferred, rows };
      } catch { /* Retry selection on write. */ }
    }
    const removed = this.merge(saved.flat());
    this.ready = true;
    this.persist([], removed, true, initial);
    await this.writes;
    const incoming = buffered;
    buffered = undefined;
    const lateEvictions = receive(incoming, true) ?? [];
    // Inactive stores may contain expired rows. Preserve any updated during recovery.
    const expired = new Set([...removed, ...lateEvictions]);
    for (const row of this.rows) expired.delete(row.id);
    if (expired.size) await Promise.allSettled(this.stores.filter(store => store !== this.selected)
      .map(async store => store.write([], [...expired])));
    return this.writes;
  }
}

export const runtimeLog = new RuntimeLog();
