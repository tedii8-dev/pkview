/**
 * Durable device storage for Pk-Note.
 *
 * Notes, folders, trash and sync bookkeeping used to live in localStorage (about 5 MB total, synchronous,
 * and the cause of "quota exceeded" errors with many notes). They now live in IndexedDB, which is only
 * limited by free device storage and holds many gigabytes. A synchronous in-memory mirror keeps the
 * original read/write API intact, and writes are coalesced and flushed to IndexedDB transactionally.
 *
 * Small values are additionally mirrored to localStorage so legacy direct readers (settings etc.) keep working.
 */
const DB_NAME = 'uninote_kv_db';
const STORE = 'kv';
const MIRROR_LIMIT = 16 * 1024;

const mem = new Map<string, string>();
const dirty = new Map<string, string | null>(); // queued for IndexedDB (null = delete)
const failed = new Map<string, string>(); // IndexedDB write failed; kept in memory
let warning: string | null = null;
let hydrated = false;
let dbPromise: Promise<IDBDatabase> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

export const getStorageWarning = () => warning;
export const subscribeStorageWarnings = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function reportStorageFailure(message = 'Device storage is unavailable or full. Latest changes remain in this tab only. Export a backup before closing or reloading.') {
  warning = message;
  emit();
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable'));
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('Cannot open device storage'));
      request.onblocked = () => reject(new Error('Device storage is blocked by another tab'));
    }).catch(error => { dbPromise = null; throw error; });
  }
  return dbPromise;
}

function lsGet(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function lsSet(key: string, value: string) {
  try {
    if (value.length <= MIRROR_LIMIT) localStorage.setItem(key, value);
    else localStorage.removeItem(key); // never leave a stale small copy behind a large value
  } catch { /* localStorage is only a best-effort mirror now */ }
}

/** Load the whole durable store into memory. Must complete before the app renders. */
export async function hydrateLocalStore(): Promise<void> {
  if (hydrated) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const keysReq = store.getAllKeys();
      const valuesReq = store.getAll();
      tx.oncomplete = () => {
        const keys = keysReq.result as IDBValidKey[];
        const values = valuesReq.result as unknown[];
        keys.forEach((key, i) => { if (typeof values[i] === 'string') mem.set(String(key), values[i] as string); });
        resolve();
      };
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('Could not read device storage'));
    });
  } catch {
    reportStorageFailure('Device storage could not be opened. Notes will only be kept for this session. Export a backup.');
  }
  // One-time migration of everything the old localStorage-based build kept (nothing is deleted before commit).
  try {
    const legacyKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && /^(uninote_(guest_|notes_|folders_|trash_|conflicts_|legacy_|media_outbox|media_receipts)|aetheria_settings)/.test(key)) legacyKeys.push(key);
    }
    for (const key of legacyKeys) {
      const value = lsGet(key);
      if (value !== null && !mem.has(key)) { mem.set(key, value); dirty.set(key, value); }
    }
    if (dirty.size) await flush();
  } catch { /* Ignore – the memory copy is still valid. */ }
  hydrated = true;
  window.addEventListener('pagehide', () => { void flush(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flush(); });
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; void flush(); }, 120);
}

export function flush(): Promise<void> {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (flushing) return flushing.then(() => (dirty.size ? flush() : undefined));
  if (!dirty.size) return Promise.resolve();
  const batch = new Map(dirty);
  dirty.clear();
  flushing = (async () => {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        for (const [key, value] of batch) { if (value === null) store.delete(key); else store.put(value, key); }
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Device storage write failed'));
      });
      for (const key of batch.keys()) failed.delete(key);
      if (!failed.size && warning) { warning = null; emit(); }
    } catch {
      for (const [key, value] of batch) if (value !== null) failed.set(key, value);
      reportStorageFailure('Your device storage is full or blocked. Latest changes remain in this tab only. Free some space, then tap “Retry saving”.');
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

export function readLocalValue(key: string): string | null {
  if (mem.has(key)) return mem.get(key)!;
  // Not in the durable store yet: pick up a legacy localStorage value and migrate it.
  const legacy = lsGet(key);
  if (legacy !== null) { mem.set(key, legacy); dirty.set(key, legacy); scheduleFlush(); }
  return legacy;
}

export function writeLocalValue(key: string, value: string): boolean {
  mem.set(key, value);
  dirty.set(key, value);
  lsSet(key, value);
  scheduleFlush();
  return failed.size === 0;
}

export function removeLocalValue(key: string) {
  mem.delete(key);
  dirty.set(key, null);
  try { localStorage.removeItem(key); } catch { /* noop */ }
  scheduleFlush();
}

export function retryPendingWrites(): boolean {
  for (const [key, value] of failed) dirty.set(key, value);
  void flush();
  return failed.size === 0;
}

/** Include every durable key so account isolation never misses data. */
export function listLocalKeys(): string[] {
  const keys = new Set(mem.keys());
  try { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key) keys.add(key); } } catch { /* noop */ }
  return [...keys];
}

export const hasPendingLocalWrites = () => failed.size > 0;

/* ---------- Device storage permission & usage ---------- */

export interface StorageStatus {
  supported: boolean;
  persisted: boolean;
  usage: number;
  quota: number;
}

export async function getStorageStatus(): Promise<StorageStatus> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage) return { supported: false, persisted: false, usage: 0, quota: 0 };
  let persisted = false;
  let usage = 0;
  let quota = 0;
  try { persisted = (await storage.persisted?.()) ?? false; } catch { /* noop */ }
  try { const estimate = await storage.estimate?.(); usage = estimate?.usage ?? 0; quota = estimate?.quota ?? 0; } catch { /* noop */ }
  return { supported: true, persisted, usage, quota };
}

/** Ask the browser/OS to never evict Pk-Note's data (the "use my device storage" permission). */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch { return false; }
}
