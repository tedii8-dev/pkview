/**
 * Durable device storage for Pk-Note.
 *
 * Notes, folders, trash and sync bookkeeping use IndexedDB with a synchronous
 * in-memory mirror. When the user explicitly selects a folder vault, the same
 * values are also written to that folder. Both destinations have independent
 * retry queues: a successful IndexedDB write must not hide a failed folder
 * write (and vice versa).
 */
import {
  encodeFolderFilePart,
  getActiveFolderRoot,
  listFolderFiles,
  readFolderText,
  removeFolderFile,
  writeFolderText,
  subscribeFolderVaultDisconnect,
  createFolderRootGuard,
  type FolderRootGuard,
} from './folderVault';

const DB_NAME = 'uninote_kv_db';
const STORE = 'kv';
const MIRROR_LIMIT = 16 * 1024;

const mem = new Map<string, string>();
const dirty = new Map<string, string | null>(); // queued for IndexedDB (null = delete)
const failed = new Map<string, string | null>(); // failed IndexedDB writes/deletes
const folderDirty = new Map<string, string | null>();
const folderFailed = new Map<string, string | null>();
let warning: string | null = null;
let hydrated = false;
let dbPromise: Promise<IDBDatabase> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
let folderVaultGeneration = 0;

// A disconnect retires the folder destination, not the browser's authoritative
// copy. Move any unsent folder values/deletes into the IndexedDB lane before
// dropping the folder queues; an in-flight flush uses the generation below so
// it cannot put those entries back afterwards.
subscribeFolderVaultDisconnect(() => {
  folderVaultGeneration++;
  for (const [key, value] of folderFailed) if (!dirty.has(key)) dirty.set(key, value);
  for (const [key, value] of folderDirty) if (!dirty.has(key)) dirty.set(key, value);
  folderFailed.clear();
  folderDirty.clear();
  scheduleFlush();
});

export const getStorageWarning = () => warning;
export const subscribeStorageWarnings = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function reportStorageFailure(message = 'Device storage is unavailable or full. Latest changes remain in this tab only. Export a backup before closing or reloading.') {
  warning = message;
  emit();
}

/** Dismiss only the visible warning. Durable retry queues and pending-write
 * guards remain intact, so closing a notice never acknowledges data loss. */
export function clearStorageWarning(): void {
  if (warning === null) return;
  warning = null;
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
    else localStorage.removeItem(key);
  } catch { /* localStorage is only a best-effort mirror now */ }
}

function isFolderDisconnect(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'FolderVaultDisconnectedError';
}

async function restoreFolderValues(guard?: FolderRootGuard): Promise<void> {
  const root = getActiveFolderRoot();
  if (!root) return;
  const assert = guard || createFolderRootGuard(root);
  let files: string[];
  try { files = await listFolderFiles(root, 'kv', 0, assert); }
  catch (error) {
    if (isFolderDisconnect(error)) throw error;
    return;
  }
  for (const path of files) {
    assert();
    if (!path.startsWith('kv/') || path.slice(3).includes('/')) continue;
    const encoded = path.slice(3);
    let key: string;
    try { key = decodeURIComponent(encoded); } catch { continue; }
    // An explicit browser edit or deletion is newer than the folder copy. In
    // particular, a tombstone in `dirty` must not resurrect a deleted note.
    if (!key || mem.has(key) || dirty.has(key) || folderDirty.has(key)) continue;
    // localStorage is a best-effort compatibility mirror, but it can still be
    // the only browser copy after an IndexedDB failure. Preserve it and migrate
    // only the IndexedDB lane; do not overwrite the conflicting folder file.
    const browserValue = lsGet(key);
    if (browserValue !== null) {
      assert();
      mem.set(key, browserValue);
      dirty.set(key, browserValue);
      continue;
    }
    try {
      const value = await readFolderText(root, `kv/${encoded}`, assert);
      assert();
      if (value !== null) {
        // Migrate a folder-only value into IndexedDB as well. The folder remains
        // the write-through copy; no existing browser value is overwritten here.
        mem.set(key, value);
        dirty.set(key, value);
      }
    } catch (error) {
      if (isFolderDisconnect(error)) throw error;
      // Keep the rest of the vault readable after a damaged entry.
    }
  }
}

/** Import folder-only values after a folder is explicitly activated. */
export async function hydrateFolderVaultValues(guard?: FolderRootGuard): Promise<void> {
  const root = getActiveFolderRoot();
  const assert = guard || (root ? createFolderRootGuard(root) : undefined);
  try {
    await restoreFolderValues(assert);
    assert?.();
    if (dirty.size || folderDirty.size) await flush();
    assert?.();
  } catch (error) {
    // A folder switch is a normal cancellation, not a device-storage failure.
    if (!isFolderDisconnect(error)) throw error;
  }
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
  // One-time migration of everything the old localStorage-based build kept
  // (nothing is deleted before commit).
  try {
    const legacyKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && /^(uninote_(guest_|notes_|folders_|trash_|deleted_note_ids_|outbox_|conflicts_|legacy_|media_outbox|media_receipts)|aetheria_settings)/.test(key)) legacyKeys.push(key);
    }
    for (const key of legacyKeys) {
      const value = lsGet(key);
      if (value !== null && !mem.has(key)) { mem.set(key, value); dirty.set(key, value); }
    }
  } catch { /* Ignore – the memory copy is still valid. */ }
  await hydrateFolderVaultValues();
  hydrated = true;
  window.addEventListener('pagehide', () => { void flush(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flush(); });
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; void flush(); }, 120);
}

async function writeIndexedDbBatch(batch: Map<string, string | null>): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const [key, value] of batch) { if (value === null) store.delete(key); else store.put(value, key); }
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Device storage write failed'));
  });
  for (const key of batch.keys()) failed.delete(key);
}

async function writeFolderBatch(
  batch: Map<string, string | null>,
  root: any,
  guard: FolderRootGuard,
): Promise<void> {
  // File System Access writes are deliberately sequential. This avoids a large
  // burst of writable streams and preserves the order of note edits.
  for (const [key, value] of batch) {
    const path = `kv/${encodeFolderFilePart(key)}`;
    if (value === null) await removeFolderFile(root, path, guard);
    else await writeFolderText(root, path, value, guard);
  }
  for (const key of batch.keys()) folderFailed.delete(key);
}

function retainFailure(
  target: Map<string, string | null>,
  batch: Map<string, string | null>,
  pending: Map<string, string | null>,
) {
  for (const [key, value] of batch) {
    // A newer edit/delete in this destination supersedes an older failure.
    // The other destination has its own queue and must not suppress this one.
    if (!pending.has(key)) target.set(key, value);
  }
}

function moveFolderWritesToBrowser(batch?: Map<string, string | null>): void {
  const sources = batch ? [batch] : [folderFailed, folderDirty];
  for (const source of sources) {
    for (const [key, value] of source) if (!dirty.has(key)) dirty.set(key, value);
  }
  if (batch) {
    // This batch is now represented in the browser lane. Do not let an older
    // folder failure be retried after a newer edit or a destination change.
    for (const key of batch.keys()) folderFailed.delete(key);
  }
  if (!batch) {
    folderFailed.clear();
    folderDirty.clear();
  }
}

export function flush(): Promise<void> {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  const root = getActiveFolderRoot();
  // A disconnected folder is not a retry destination. Preserve its queued
  // values in IndexedDB instead of leaving folderDirty/folderFailed forever.
  if (!root && (folderDirty.size || folderFailed.size)) moveFolderWritesToBrowser();
  if (flushing) return flushing.then(() => (dirty.size || folderDirty.size ? flush() : undefined));
  if (!dirty.size && !folderDirty.size) return Promise.resolve();
  const generation = folderVaultGeneration;
  const idbBatch = new Map(dirty);
  const folderBatch = root ? new Map(folderDirty) : new Map<string, string | null>();
  const folderGuard = root ? createFolderRootGuard(root) : undefined;
  dirty.clear();
  folderDirty.clear();
  const current = (async () => {
    if (idbBatch.size) {
      try { await writeIndexedDbBatch(idbBatch); }
      catch {
        retainFailure(failed, idbBatch, dirty);
        reportStorageFailure('Your device storage is full or blocked. Latest changes remain in this tab only. Free some space, then tap “Retry saving”.');
      }
    }
    if (folderBatch.size && root) {
      const destinationChanged = () => generation !== folderVaultGeneration || getActiveFolderRoot() !== root;
      if (destinationChanged()) {
        // The browser half may have taken long enough for disconnect/switch.
        // Do not start even the first old-folder operation in that case.
        moveFolderWritesToBrowser(folderBatch);
      } else {
        try {
          await writeFolderBatch(folderBatch, root, folderGuard!);
        } catch (error: any) {
          if (destinationChanged() || error?.name === 'FolderVaultDisconnectedError') {
            // Intentional disconnect/cancellation is not a folder failure. Keep
            // the exact browser value/delete in the durable browser lane.
            moveFolderWritesToBrowser(folderBatch);
          } else {
            retainFailure(folderFailed, folderBatch, folderDirty);
            reportStorageFailure('The selected folder could not be updated. Your browser copy is safe; reconnect the folder or download a backup before closing.');
          }
        }
        // If disconnect won the race even though the old write completed, make
        // sure the browser copy is durable before the old queue is forgotten.
        if (destinationChanged()) moveFolderWritesToBrowser(folderBatch);
      }
    } else if (folderBatch.size) {
      moveFolderWritesToBrowser(folderBatch);
    }
    if (!failed.size && !folderFailed.size && !dirty.size && !folderDirty.size && warning) {
      warning = null;
      emit();
    }
  })().finally(() => { flushing = null; });
  flushing = current;
  // Include edits and disconnect handoffs that arrived during this flush.
  return current.then(() => (dirty.size || folderDirty.size ? flush() : undefined));
}

export function readLocalValue(key: string): string | null {
  if (mem.has(key)) return mem.get(key)!;
  const legacy = lsGet(key);
  if (legacy !== null) { mem.set(key, legacy); dirty.set(key, legacy); scheduleFlush(); }
  return legacy;
}

export function writeLocalValue(key: string, value: string): boolean {
  mem.set(key, value);
  dirty.set(key, value);
  if (getActiveFolderRoot()) folderDirty.set(key, value);
  lsSet(key, value);
  scheduleFlush();
  return failed.size === 0 && folderFailed.size === 0;
}

export function removeLocalValue(key: string) {
  mem.delete(key);
  dirty.set(key, null);
  if (getActiveFolderRoot()) folderDirty.set(key, null);
  try { localStorage.removeItem(key); } catch { /* noop */ }
  scheduleFlush();
}

export function retryPendingWrites(): boolean {
  for (const [key, value] of failed) if (!dirty.has(key)) dirty.set(key, value);
  if (getActiveFolderRoot()) {
    for (const [key, value] of folderFailed) if (!folderDirty.has(key)) folderDirty.set(key, value);
  } else if (folderFailed.size) {
    // Never requeue a retired folder destination from the online handler.
    moveFolderWritesToBrowser();
  }
  void flush();
  return failed.size === 0 && folderFailed.size === 0;
}

/** Include every durable key so account isolation never misses data. */
export function listLocalKeys(): string[] {
  const keys = new Set(mem.keys());
  try { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key) keys.add(key); } } catch { /* noop */ }
  return [...keys];
}

export const hasPendingLocalWrites = () => failed.size > 0 || folderFailed.size > 0 || dirty.size > 0 || folderDirty.size > 0;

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

/** Ask the browser/OS to never evict Pk-Note's data. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch { return false; }
}
