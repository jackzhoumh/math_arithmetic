import type { Profile } from './record-auth.ts';
export const practiceKey = 'four-operations.practice.v1';
export const passwordKey = 'four-operations.settings-password.v1';
export const recordKeys = [passwordKey, practiceKey] as const;
export type RecordKey = typeof recordKeys[number];
export const profileKey = 'four-operations.integrity.v1';
export interface Copy { value: string; base?: string | null; time: number; tag?: string }
export type Copies = Partial<Record<RecordKey, Copy>> & { profile?: Profile; damaged?: unknown; rejected?: unknown; unreadablePractice?: boolean };
type Edit = (current: Copies) => Copies;

export interface BackupStore {
  mode: 'local' | 'indexeddb' | 'session';
  read(): Promise<Copies>;
  probe(): Promise<void>;
  pending?(): Copies | undefined;
  update(edit: Edit, journal?: Copies): Promise<Copies>;
  localTurn?<T>(commit: () => Promise<T>): Promise<T>;
}

export function probeWebStorage(storage: Storage, readBack = false) {
  const key = 'four-operations.probe.' + Math.random().toString(36).slice(2);
  storage.setItem(key, '1');
  try {
    if (readBack && storage.getItem(key) !== '1') throw new Error('浏览器未保存测试值');
  } finally { storage.removeItem(key); }
}

function copies(input: unknown): Copies {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { damaged: input ?? true };
  return input as Copies; // Individual records are authenticated independently before use.
}

// Plain HTTP and restricted tabs may not share Web Locks or a writable IndexedDB.
// Give each localStorage writer a bakery ticket before its synchronous compare-and-write.
// An abandoned ticket expires. A suspended waiter takes a new ticket on resuming.
async function localWriteTurn<T>(storage: Storage, commit: () => Promise<T>): Promise<T> {
  const prefix = practiceKey + '.writer.';
  function tickets() {
    const active: { key: string; order: number }[] = [], expired: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const value = storage.getItem(key);
      if (!value) continue;
      const [order, deadline] = value.split('/').map(Number);
      const now = Date.now();
      if (Number.isSafeInteger(order) && order >= 0 && deadline > now && deadline <= now + 3000) active.push({ key, order });
      else expired.push(key);
    }
    for (const key of expired) storage.removeItem(key);
    return active;
  }
  for (;;) {
    const key = prefix + crypto.getRandomValues(new Uint32Array(4)).join('-');
    const deadline = Date.now() + 3000;
    try {
      storage.setItem(key, '0/' + deadline);
      const order = 1 + Math.max(0, ...tickets().map(t => t.order));
      storage.setItem(key, order + '/' + deadline);
      do {
        // Let other renderers publish their choices before inspecting ticket priority.
        await new Promise(done => setTimeout(done, 12));
        if (Date.now() >= deadline) break;
        const active = tickets();
        if (!active.some(t => t.key === key)) break;
        const ahead = active.some(t => t.key !== key && (t.order < order || t.order === order && t.key < key));
        if (!ahead) return await commit();
      } while (Date.now() < deadline);
    } finally { storage.removeItem(key); }
  }
}

export function localStore(storage: Storage): BackupStore {
  const read = (): Copies => {
    const data: Copies = {};
    const control = storage.getItem(profileKey);
    if (control !== null) {
      try { data.profile = JSON.parse(control); if (!data.profile) data.damaged = control; }
      catch { data.damaged = control; }
    }
    for (const key of recordKeys) {
      try {
        const value = storage.getItem(key);
        if (value !== null) data[key] = { value, time: 0 };
      } catch (error) {
        if (key === passwordKey) throw error;
        data.unreadablePractice = true;
      }
    }
    return data;
  };
  const pendingKey = profileKey + '.pending';
  return {
    pending() {
      const raw = storage.getItem(pendingKey);
      if (raw === null) return;
      try { return copies(JSON.parse(raw)); } catch { return { damaged: raw }; }
    },
    mode: 'local', async read() { return read(); }, async probe() { probeWebStorage(storage); },
    localTurn: commit => localWriteTurn(storage, commit),
    async update(edit, journal) {
      const previous = read(), next = edit(previous);
      if (previous.unreadablePractice) throw new Error('练习存储不可用');
      // A profile/credential transition spans multiple localStorage slots. A complete
      // authenticated journal remains independently recoverable if any later write fails.
      if (journal) storage.setItem(pendingKey, JSON.stringify(journal));
      if (next.rejected !== undefined) storage.setItem('four-operations.rejected-practice.v1', JSON.stringify(next.rejected));
      for (const key of recordKeys) {
        const value = next[key]?.value;
        if (value !== undefined && value !== previous[key]?.value) storage.setItem(key, value);
      }
      if (next.profile && JSON.stringify(next.profile) !== JSON.stringify(previous.profile)) storage.setItem(profileKey, JSON.stringify(next.profile));
      if (journal || storage.getItem(pendingKey) !== null) storage.removeItem(pendingKey);
      return next;
    }
  };
}

export function tabBackup(storage: Storage, namespace: string): BackupStore {
  const read = () => {
    const raw = storage.getItem(namespace);
    if (raw === null) return {};
    try { return copies(JSON.parse(raw)); } catch { return { damaged: raw }; }
  };
  return {
    mode: 'session',
    async read() { return read(); },
    async probe() { probeWebStorage(storage); },
    async update(edit) {
      const next = edit(read());
      const value = JSON.stringify(next);
      storage.setItem(namespace, value);
      if (storage.getItem(namespace) !== value) throw new Error('标签页缓存写入失败');
      return next;
    }
  };
}

// Only application-owned records are accessed. A blocked or stalled database must not prevent startup.
export function openCacheDatabase(factory: IDBFactory, namespace: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(namespace, 1);
    let abandoned = false;
    const fail = () => { abandoned = true; clearTimeout(timer); reject(new Error('备用数据库不可用')); };
    const timer = setTimeout(fail, 1500);
    request.onblocked = fail;
    request.onerror = fail;
    request.onupgradeneeded = () => {
      if (abandoned) request.transaction?.abort();
      else request.result.createObjectStore('cache');
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      if (abandoned) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

export async function databaseBackup(factory: IDBFactory, namespace: string): Promise<BackupStore> {
  const db = await openCacheDatabase(factory, namespace);
  function transaction(edit?: Edit, probing = false): Promise<Copies> {
    return new Promise((done, failed) => {
      const tx = db.transaction('cache', edit || probing ? 'readwrite' : 'readonly');
      const store = tx.objectStore('cache');
      let next: Copies = {}, editError: unknown;
      const timeout = setTimeout(() => {
        try { tx.abort(); } catch { /* Already completed. */ }
        failed(new Error('备用数据库操作超时'));
      }, 2500);
      tx.oncomplete = () => { clearTimeout(timeout); done(next); };
      tx.onabort = () => { clearTimeout(timeout); failed(editError ?? tx.error ?? new Error('备用数据库事务失败')); };
      if (probing) {
        store.put(1, 'probe'); store.delete('probe');
      } else {
        const get = store.get('profile');
        get.onsuccess = () => {
          try {
            next = copies(get.result);
            if (edit) { next = edit(next); store.put(next, 'profile'); }
          } catch (error) { editError = error; tx.abort(); }
        };
      }
    });
  }
  return { mode: 'indexeddb', read: () => transaction(), probe: async () => { await transaction(undefined, true); }, update: edit => transaction(edit) };
}
