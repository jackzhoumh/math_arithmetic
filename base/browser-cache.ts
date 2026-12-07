import { databaseBackup, localStore, passwordKey, practiceKey, profileKey, recordKeys, tabBackup } from './backup-storage.ts';
import type { BackupStore, Copies, RecordKey } from './backup-storage.ts';
import { makeProfile, newKey, openCopy, replica, seal, validProfile } from './record-auth.ts';
import type { Profile, Verified } from './record-auth.ts';

export type CacheMode = BackupStore['mode'] | 'memory';
type Records = Partial<Record<RecordKey, Verified>>;
type Snapshot = { store?: BackupStore; data: Copies; checked?: Records };
type Change = { key: RecordKey; body: string | ((current: string | null) => string); reset?: boolean };
const namespace = 'four-operations.backup.v1';
const conflict = new Error('其他标签页已写入，重新读取并验证');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const protectedCopy = (data: Copies) => recordKeys.some(key => {
  const copy = data[key];
  if (copy?.tag !== undefined) return true;
  try { return !!copy && Object.hasOwn(JSON.parse(copy.value), 'integrity'); } catch { return false; }
});

// A newer committed mirror can repair a replayed primary. A fallback-only edit
// must still name the primary value on which it was based.
function compatible(original: Verified | undefined, candidate: Verified, primaryValue?: string) {
  return !original || candidate.raw === original.raw || candidate.base === primaryValue ||
    candidate.base === candidate.raw && candidate.revision > original.revision;
}

class BrowserCache {
  private stores: BackupStore[] = [];
  private memory: Copies = {};
  private records: Records = {};
  private selected?: BackupStore;
  private scope = namespace;
  private pending: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly credentialListeners = new Set<(present: boolean | null) => void>();
  private channel?: BroadcastChannel;
  private passwordBlocked = false;
  private initialized = false;
  private webLocked = false;
  private reportStorage?: (from: CacheMode, to: CacheMode, start: number, notice: string) => void;
  practiceBlocked = false;
  notice = '';

  getMode = (): CacheMode => this.selected?.mode ?? 'memory';
  subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
  peek(key: RecordKey) { return this.records[key]?.body ?? null; }
  private presence() { return this.passwordBlocked || !!this.records[passwordKey]; }
  observePassword(notify: (present: boolean | null) => void) {
    this.credentialListeners.add(notify);
    notify(this.presence());
    return () => { this.credentialListeners.delete(notify); };
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.pending.then(async () => {
      let acquired = false;
      try {
        if (navigator.locks) return await navigator.locks.request(this.scope, async () => {
          acquired = this.webLocked = true;
          try { return await fn(); } finally { this.webLocked = false; }
        });
      } catch (error) {
        if (acquired || !['SecurityError', 'NotAllowedError', 'NotSupportedError'].includes((error as Error).name)) throw error;
      }
      return fn(); // Transactions still compare snapshots when Web Locks are unavailable.
    });
    this.pending = result.catch(() => {});
    return result;
  }

  async start(reportStorage?: typeof this.reportStorage) {
    this.reportStorage = reportStorage;
    this.scope += location.protocol === 'file:' ? ':' + location.pathname : '';
    try { this.stores.push(localStore(window.localStorage)); } catch { /* Use an available backup. */ }
    try { this.stores.push(await databaseBackup(window.indexedDB, this.scope)); } catch { /* Database access is optional. */ }
    try { this.stores.push(tabBackup(window.sessionStorage, this.scope)); } catch { /* Memory is always available. */ }
    try { this.channel = new BroadcastChannel(this.scope); } catch { /* Storage and page lifecycle events remain available. */ }
    const refresh = () => {
      this.credentialListeners.forEach(notify => notify(null));
      void this.serial(() => this.sync()).catch(() => {
        this.passwordBlocked = true;
        this.credentialListeners.forEach(notify => notify(true));
      });
    };
    if (this.channel) this.channel.onmessage = event => { if (event.data === 'password' || event.data === 'backup') refresh(); };
    window.addEventListener('storage', event => {
      if (event.key === passwordKey || event.key === profileKey || event.key === null) refresh();
      else if (event.key === practiceKey) void this.serial(() => this.sync()).catch(() => {});
    });
    window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
    document.addEventListener('visibilitychange', () => { if (!this.channel && document.visibilityState === 'visible') refresh(); });
    await this.serial(() => this.sync());
  }

  // Read outside IndexedDB transactions so native asynchronous crypto can finish. Compare
  // the original snapshot in the write transaction before installing authenticated bytes.
  private async write(view: Snapshot, next: Copies, journal?: Copies) {
    const store = view.store;
    if (!store) return false;
    try {
      // An IndexedDB update always puts the compared snapshot and awaits transaction completion.
      if (store.mode !== 'indexeddb') await store.probe();
      const commit = () => store.update(current => {
        if (!same(current, view.data)) throw conflict;
        return next;
      }, journal);
      if (store.localTurn && !this.webLocked && !same(view.data, next)) await store.localTurn(commit);
      else await commit();
      view.data = next;
      return true;
    } catch (error) {
      if (error === conflict) throw error;
      return false;
    }
  }

  private async sync(change?: Change) {
    for (let i = 0; ; i++) {
      try { await this.reconcile(change); return; }
      catch (error) { if (error !== conflict || i >= 5) throw error; }
    }
  }

  private async reconcile(change?: Change) {
    const start = performance.now(), previousMode = this.getMode(), previousNotice = this.notice;
    const snapshots: Snapshot[] = [];
    for (const store of this.stores) {
      try {
        snapshots.push({ store, data: await store.read() });
        const journal = store.pending?.();
        if (journal) snapshots.push({ data: journal });
      } catch { /* Keep readable stores and the in-memory copy. */ }
    }
    snapshots.push({ data: this.memory });
    const controls = (await Promise.all(snapshots.map(async ({ data }) => await validProfile(data.profile) ? data.profile : undefined)))
      .filter((p): p is Profile => !!p);
    const key = this.memory.profile?.key ?? controls[0]?.key ?? newKey();
    const profiles = controls.filter(p => p.key === key);
    const legacy = !profiles.length && !snapshots.some(({ data }) => data.profile !== undefined || data.damaged !== undefined || protectedCopy(data));
    const views = snapshots.filter(({ data }) => !controls.some(p => p === data.profile && p.key !== key));
    let passwordFloor = Math.max(0, ...profiles.map(p => p.passwordRevision));
    const expectedPractice = profiles.some(p => p.practice);
    const primary = views.find(v => v.store?.mode === 'local');
    const invalid = new Set<RecordKey>();
    let badProfile = false;
    for (const view of views) {
      const checked: Records = {};
      for (const id of recordKeys) {
        const copy = view.data[id];
        if (copy !== undefined) {
          checked[id] = await openCopy(key, id, copy, view === primary, legacy);
          if (!checked[id]) invalid.add(id);
        }
      }
      if (view.data.damaged !== undefined || (view.data.profile !== undefined && !controls.includes(view.data.profile))) {
        badProfile = true;
      }
      view.checked = checked;
    }
    const records: Records = {};
    for (const id of recordKeys) {
      const original = primary?.checked?.[id], rawPrimary = primary?.data[id]?.value;
      let best = original;
      for (const view of views) {
        const candidate = view.checked?.[id], guard = view.checked?.[passwordKey];
        if (!candidate || candidate === original) continue;
        const primaryGuard = primary?.checked?.[passwordKey];
        // A fallback edit based on an independently superseded primary cannot replace it.
        if (guard && !compatible(primaryGuard, guard, primary?.data[passwordKey]?.value)) continue;
        if (!compatible(original, candidate, rawPrimary)) continue;
        if (!best || candidate.revision > best.revision) best = candidate;
      }
      if (id === passwordKey && best && best.revision < passwordFloor) best = undefined;
      if (best) records[id] = best;
      if (original && best && best.revision > original.revision && best.base === best.raw) invalid.add(id);
      if (best && primary && !original && (primary.data[id] !== undefined || (id === passwordKey ? passwordFloor > 0 : expectedPractice))) invalid.add(id);
    }
    let lostPractice = !records[practiceKey] && (expectedPractice || invalid.has(practiceKey) || (!profiles.length && !legacy));
    const locked = !records[passwordKey] && (passwordFloor > 0 || invalid.has(passwordKey) || (!profiles.length && !legacy));
    if (change) {
      if (change.key === passwordKey && locked) throw new Error('设置密码记录校验失败，已锁定设置。');
      if (change.key === practiceKey && lostPractice && !change.reset) throw new Error('练习记录校验失败，请先确认是否开始新练习。');
      const old = records[change.key];
      const body = typeof change.body === 'function' ? change.body(old?.body ?? null) : change.body;
      if (old?.body !== body) {
        const revision = Math.max(Date.now(), (old?.revision ?? 0) + 1, change.key === passwordKey ? passwordFloor + 1 : 1);
        records[change.key] = { ...await seal(key, change.key, body, revision), base: old?.base };
      }
      if (change.reset) lostPractice = false;
    }
    passwordFloor = Math.max(passwordFloor, records[passwordKey]?.revision ?? (locked ? 1 : 0));
    const profile = await makeProfile(key, expectedPractice || !!records[practiceKey] || lostPractice, passwordFloor);
    const archived = (data: Copies) => change?.reset && data[practiceKey]
      ? { rejected: data[practiceKey] } : {};
    const makeReplica = async (localCommitted: boolean) => {
      const data: Copies = { profile };
      for (const id of recordKeys) {
        const record = records[id];
        if (!record) continue;
        const base = localCommitted ? record.raw : primary?.data[id]?.value ?? record.base ?? null;
        data[id] = await replica(key, id, record, base);
      }
      return data;
    };
    const backups = views.filter(v => v.store && v !== primary);
    // Claim the shared IndexedDB revision before exposing a graded sheet in localStorage.
    // Concurrent graders must rebase on this authenticated first mark before either can finish.
    // Legacy upgrades also stage both records before writing the separate localStorage slots.
    const stage = !profiles.length ? backups : change?.key === practiceKey ? backups.filter(v => v.store?.mode === 'indexeddb') : [];
    if (stage.length) {
      const initial = await makeReplica(false);
      for (const view of stage) {
        if (await this.write(view, { ...view.data, ...archived(view.data), ...initial })) break;
      }
    }
    let localCommitted = false;
    if (primary && !primary.data.unreadablePractice) {
      const next: Copies = { ...primary.data, ...archived(primary.data), profile };
      for (const id of recordKeys) if (records[id]) next[id] = { value: records[id]!.raw, time: 0 };
      const journal = same(primary.data.profile, profile) ? undefined : await makeReplica(false);
      localCommitted = await this.write(primary, next, journal);
    }
    const snapshot = await makeReplica(localCommitted);
    let selected = localCommitted ? primary?.store : undefined;
    for (const view of backups) {
      const next = { ...view.data, ...archived(view.data), ...snapshot };
      if (await this.write(view, next)) selected ??= view.store;
    }
    if (locked) this.notice = '设置密码记录未通过校验，设置已锁定。';
    else if (!lostPractice && !change?.reset && (invalid.size || badProfile)) this.notice = '本地记录未通过校验，已从通过校验的副本恢复。';
    this.selected = selected;
    this.records = records;
    this.memory = snapshot;
    this.practiceBlocked = lostPractice;
    this.passwordBlocked = locked;
    const newNotice = this.notice !== previousNotice ? this.notice : '';
    if (newNotice || this.initialized && previousMode !== this.getMode()) {
      this.reportStorage?.(previousMode, this.getMode(), start, newNotice);
    }
    this.initialized = true;
    this.credentialListeners.forEach(notify => notify(this.presence()));
    this.listeners.forEach(notify => notify());
  }

  dismissNotice() {
    this.notice = '';
    this.listeners.forEach(notify => notify());
  }

  beforeSettings() {
    return this.serial(async () => {
      // A known passwordless profile only probes writability on this entry path.
      try { await this.selected?.probe(); } catch { await this.sync(); }
    });
  }
  getItem(key: RecordKey) {
    return this.serial(async () => {
      await this.sync();
      if (key === passwordKey && this.passwordBlocked) throw new Error('本地设置密码记录无效。');
      return this.peek(key);
    });
  }
  setItem(key: RecordKey, body: Change['body'], reset = false) {
    return this.serial(async () => {
      await this.sync({ key, body, reset });
      try {
        if (key === passwordKey) this.channel?.postMessage('password');
        else if (this.selected?.mode === 'indexeddb') this.channel?.postMessage('backup');
      } catch { /* Storage events and reload can still synchronize. */ }
    });
  }
}

export const browserCache = new BrowserCache();
