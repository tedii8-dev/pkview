/**
 * Explicit File System Access folder vault for Pk-Note.
 *
 * Browser storage and an arbitrary folder are not interchangeable: the app
 * keeps its synchronous IndexedDB API, then mirrors durable values and exact
 * Blob bytes into a dedicated `pk-note-vault` directory. The directory picker
 * is always created directly by the click handler; no backup or other async
 * work is allowed to consume the user activation first.
 */

export const FOLDER_VAULT_DIRECTORY = 'pk-note-vault';
export const FOLDER_VAULT_MANIFEST = 'manifest.json';

export type FolderDirectory = any;
export type FolderRootGuard = () => void;
export interface FolderVaultSelection {
  parent: FolderDirectory;
  root: FolderDirectory;
  name: string;
  vaultId: string;
}
interface FolderManifest { format: 'pk-note-folder-vault'; version: 1; vaultId: string; updatedAt: number }

const HANDLE_DB = 'uninote_folder_vault_db';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'active';
const NAME_KEY = 'uninote_folder_vault_name';
const ID_KEY = 'uninote_folder_vault_id';
const DISCONNECTED_KEY = 'uninote_folder_vault_disconnected';
const MAX_LISTED_FILES = 10_000;
const MAX_LISTED_DEPTH = 12;

let activeSelection: FolderVaultSelection | null = null;
let operationQueue: Promise<void> = Promise.resolve();
let handleDatabase: Promise<IDBDatabase> | null = null;
let disconnectInFlight: Promise<void> | null = null;
let folderLifecycleGeneration = 0;
const disconnectListeners = new Set<() => void>();
const folderVaultListeners = new Set<() => void>();
const retiredRoots = new WeakSet<object>();
const pendingActivationRoots = new Set<object>();
const pendingActivations = new Set<Promise<unknown>>();
const rootGenerations = new WeakMap<object, number>();
const disconnectedVaultIds = new Set<string>();

/** Local persistence uses this to move unsent folder writes to browser storage. */
export function subscribeFolderVaultDisconnect(listener: () => void): () => void {
  disconnectListeners.add(listener);
  return () => { disconnectListeners.delete(listener); };
}

/** Subscribe to both activation and disconnection for reactive vault UI. */
export function subscribeFolderVault(listener: () => void): () => void {
  folderVaultListeners.add(listener);
  return () => { folderVaultListeners.delete(listener); };
}

function notifyFolderVaultChange(): void {
  for (const listener of folderVaultListeners) {
    try { listener(); } catch { /* A UI listener must not block storage lifecycle work. */ }
  }
}

function notifyDisconnectListeners(): void {
  for (const listener of disconnectListeners) {
    try { listener(); } catch { /* One storage listener must not block a lifecycle change. */ }
  }
}

function rootGeneration(root: FolderDirectory): number {
  return rootGenerations.get(root) || 0;
}

function retireRoot(root: FolderDirectory): void {
  retiredRoots.add(root);
  rootGenerations.set(root, rootGeneration(root) + 1);
}

function reviveRoot(root: FolderDirectory): void {
  retiredRoots.delete(root);
  // Invalidate operations captured before a reconnect as well as operations
  // captured while the folder was disconnected.
  rootGenerations.set(root, rootGeneration(root) + 1);
}

function disconnectedError(): Error {
  const error = new Error('The folder vault was disconnected. Browser storage is unchanged.');
  error.name = 'FolderVaultDisconnectedError';
  return error;
}

function assertRootOperation(root: FolderDirectory, generation: number): void {
  if (retiredRoots.has(root) || rootGeneration(root) !== generation) throw disconnectedError();
}

/** Capture one active root for a multi-await synchronization operation. */
export function createFolderRootGuard(root: FolderDirectory): FolderRootGuard {
  const generation = rootGeneration(root);
  return () => {
    if (getActiveFolderRoot() !== root) throw disconnectedError();
    assertRootOperation(root, generation);
  };
}

function rememberDisconnected(vaultId: string): void {
  disconnectedVaultIds.add(vaultId);
  try { localStorage.setItem(DISCONNECTED_KEY, vaultId); } catch { /* IndexedDB handle deletion is the fallback. */ }
}

function clearDisconnected(vaultId: string): void {
  disconnectedVaultIds.delete(vaultId);
  try {
    if (localStorage.getItem(DISCONNECTED_KEY) === vaultId) localStorage.removeItem(DISCONNECTED_KEY);
  } catch { /* noop */ }
}

function isDisconnected(vaultId: string): boolean {
  if (disconnectedVaultIds.has(vaultId)) return true;
  try { return localStorage.getItem(DISCONNECTED_KEY) === vaultId; } catch { return false; }
}

export function isFolderVaultSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as any).showDirectoryPicker === 'function';
}

/** Call this directly in the click handler, before any other await. */
export function requestFolderDirectoryPicker(): Promise<FolderDirectory> {
  if (!isFolderVaultSupported()) {
    return Promise.reject(new Error('This browser does not support folder picking. Use Download backup instead.'));
  }
  return (window as any).showDirectoryPicker({ mode: 'readwrite' }) as Promise<FolderDirectory>;
}

export function getActiveFolderVault(): FolderVaultSelection | null { return activeSelection; }
export function getActiveFolderRoot(): FolderDirectory | null { return activeSelection?.root || null; }
export function getSavedFolderVaultName(): string | null {
  try { return localStorage.getItem(NAME_KEY); } catch { return null; }
}
export function getSavedFolderVaultId(): string | null {
  try { return localStorage.getItem(ID_KEY); } catch { return null; }
}

function rememberIdentity(name: string, vaultId: string) {
  try {
    localStorage.setItem(NAME_KEY, name);
    localStorage.setItem(ID_KEY, vaultId);
  } catch { /* IndexedDB still retains the handle for this browser profile. */ }
}

function openHandleDbOnce(version?: number): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable'));
    const request = version === undefined ? indexedDB.open(HANDLE_DB) : indexedDB.open(HANDLE_DB, version);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(HANDLE_STORE)) request.result.createObjectStore(HANDLE_STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); handleDatabase = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open folder vault settings'));
    request.onblocked = () => reject(new Error('Folder vault settings are blocked by another tab'));
  });
}

function openHandleDb(): Promise<IDBDatabase> {
  if (!handleDatabase) {
    handleDatabase = (async () => {
      // Older builds could create this database before the handles store was
      // introduced. A plain open then succeeds but every transaction fails;
      // close and reopen at the next version so the upgrade creates it.
      let db = await openHandleDbOnce(1).catch(error =>
        (error as { name?: string } | null)?.name === 'VersionError'
          ? openHandleDbOnce()
          : Promise.reject(error));
      if (!db.objectStoreNames.contains(HANDLE_STORE)) {
        const nextVersion = db.version + 1;
        db.close();
        db = await openHandleDbOnce(nextVersion);
      }
      return db;
    })().catch(error => { handleDatabase = null; throw error; });
  }
  return handleDatabase;
}

async function saveHandle(handle: FolderDirectory): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      tx.objectStore(HANDLE_STORE).put(handle, HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('Could not save folder permission'));
    });
  } catch {
    // The in-memory handle still works for this tab. Failure to persist a
    // handle must never discard notes or make the current vault unusable.
  }
}

async function getSavedHandle(): Promise<FolderDirectory | null> {
  try {
    const db = await openHandleDb();
    return await new Promise<FolderDirectory | null>((resolve, reject) => {
      const request = db.transaction(HANDLE_STORE, 'readonly').objectStore(HANDLE_STORE).get(HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } catch { return null; }
}

function enqueueFolderOperation<T>(
  operation: () => Promise<T>,
  root?: FolderDirectory,
  guard?: FolderRootGuard,
): Promise<T> {
  const generation = root ? rootGeneration(root) : null;
  const assert = guard || (root && generation !== null
    ? () => assertRootOperation(root, generation)
    : undefined);
  // Once disconnect starts, no new operation may be added to the old root's
  // drain barrier. Already queued operations are invalidated by the generation
  // check when they reach the front of the queue.
  if (root && retiredRoots.has(root)) return Promise.reject(disconnectedError());
  const run = async () => {
    assert?.();
    const value = await operation();
    // A disconnect may have won while the filesystem operation was awaiting.
    // Do not report the old destination as successfully updated afterwards.
    assert?.();
    return value;
  };
  const result = operationQueue.then(run, run);
  operationQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function ensureReadWritePermission(handle: FolderDirectory): Promise<void> {
  if (typeof handle?.requestPermission !== 'function') return;
  let permission = 'granted';
  if (typeof handle.queryPermission === 'function') {
    try { permission = await handle.queryPermission({ mode: 'readwrite' }); } catch { /* request below */ }
  }
  if (permission !== 'granted') permission = await handle.requestPermission({ mode: 'readwrite' });
  if (permission !== 'granted') throw new Error('Folder write permission was not granted. Your browser vault is unchanged.');
}

function assertSafePath(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length || parts.some(part => part === '.' || part === '..' || part.includes('\0'))) {
    throw new Error('Unsafe folder vault path');
  }
  return parts;
}

async function getDirectory(
  root: FolderDirectory,
  parts: string[],
  create: boolean,
  guard?: FolderRootGuard,
): Promise<FolderDirectory> {
  let directory = root;
  for (const part of parts) {
    guard?.();
    directory = await directory.getDirectoryHandle(part, { create });
    guard?.();
  }
  return directory;
}

async function writeFileUnqueued(
  root: FolderDirectory,
  path: string,
  value: string | Blob,
  guard?: FolderRootGuard,
): Promise<void> {
  const parts = assertSafePath(path);
  const name = parts.pop()!;
  const directory = await getDirectory(root, parts, true, guard);
  guard?.();
  const file = await directory.getFileHandle(name, { create: true });
  guard?.();
  const writable = await file.createWritable();
  guard?.();
  try {
    await writable.write(value);
    guard?.();
    await writable.close();
    guard?.();
  } catch (error) {
    try { await writable.abort(); } catch { /* noop */ }
    throw error;
  }
}

async function removeFileUnqueued(
  root: FolderDirectory,
  path: string,
  guard?: FolderRootGuard,
): Promise<void> {
  const parts = assertSafePath(path);
  const name = parts.pop()!;
  try {
    const directory = await getDirectory(root, parts, false, guard);
    guard?.();
    await directory.removeEntry(name);
    guard?.();
  } catch (error: any) {
    if (error?.name !== 'NotFoundError') throw error;
  }
}

async function readFileUnqueued(
  root: FolderDirectory,
  path: string,
  guard?: FolderRootGuard,
): Promise<Blob | null> {
  const parts = assertSafePath(path);
  const name = parts.pop()!;
  try {
    const directory = await getDirectory(root, parts, false, guard);
    guard?.();
    const file = await directory.getFileHandle(name, { create: false });
    guard?.();
    const blob = await file.getFile();
    guard?.();
    return blob;
  } catch (error: any) {
    if (error?.name === 'NotFoundError' || error?.name === 'NotAllowedError') return null;
    throw error;
  }
}

export function encodeFolderFilePart(value: string): string {
  const encoded = encodeURIComponent(value);
  return !encoded || encoded === '.' || encoded === '..' ? `_${encoded}` : encoded;
}

export function folderBlobPath(kind: 'media' | 'visuals', id: string): string {
  return `${kind}/${encodeFolderFilePart(id)}`;
}
export function folderMetadataPath(kind: 'media' | 'visuals', id: string): string {
  return `${kind}-meta/${encodeFolderFilePart(id)}.json`;
}

export async function writeFolderJson(
  root: FolderDirectory,
  path: string,
  value: unknown,
  guard?: FolderRootGuard,
): Promise<void> {
  return enqueueFolderOperation(() => writeFileUnqueued(root, path, JSON.stringify(value), guard), root, guard);
}

export async function readFolderJson<T>(
  root: FolderDirectory,
  path: string,
  guard?: FolderRootGuard,
): Promise<T | null> {
  await operationQueue;
  guard?.();
  const blob = await readFileUnqueued(root, path, guard);
  guard?.();
  if (!blob) return null;
  const text = await blob.text();
  guard?.();
  return JSON.parse(text) as T;
}

/** Serialize read-modify-write index updates so concurrent writes cannot lose entries. */
export async function updateFolderJson<T>(
  root: FolderDirectory,
  path: string,
  updater: (current: T | null) => T,
  guard?: FolderRootGuard,
): Promise<T> {
  return enqueueFolderOperation(async () => {
    const blob = await readFileUnqueued(root, path, guard);
    guard?.();
    const current = blob ? JSON.parse(await blob.text()) as T : null;
    guard?.();
    const next = updater(current);
    await writeFileUnqueued(root, path, JSON.stringify(next), guard);
    return next;
  }, root, guard);
}

export async function writeFolderText(
  root: FolderDirectory,
  path: string,
  value: string,
  guard?: FolderRootGuard,
): Promise<void> {
  return enqueueFolderOperation(() => writeFileUnqueued(root, path, value, guard), root, guard);
}

export async function writeFolderBlob(
  root: FolderDirectory,
  path: string,
  blob: Blob,
  guard?: FolderRootGuard,
): Promise<void> {
  return enqueueFolderOperation(() => writeFileUnqueued(root, path, blob, guard), root, guard);
}

export async function removeFolderFile(
  root: FolderDirectory,
  path: string,
  guard?: FolderRootGuard,
): Promise<void> {
  return enqueueFolderOperation(() => removeFileUnqueued(root, path, guard), root, guard);
}

export async function readFolderBlob(
  root: FolderDirectory,
  path: string,
  mime?: string,
  guard?: FolderRootGuard,
): Promise<Blob | null> {
  await operationQueue;
  guard?.();
  const blob = await readFileUnqueued(root, path, guard);
  guard?.();
  if (!blob) return null;
  return mime && blob.type !== mime ? blob.slice(0, blob.size, mime) : blob;
}

export async function readFolderText(
  root: FolderDirectory,
  path: string,
  guard?: FolderRootGuard,
): Promise<string | null> {
  const blob = await readFolderBlob(root, path, 'text/plain', guard);
  const text = blob ? await blob.text() : null;
  guard?.();
  return text;
}

/** List only files below a vault-owned directory; unrelated parent files are never touched. */
export async function listFolderFiles(
  root: FolderDirectory,
  directory = '',
  depth = 0,
  guard?: FolderRootGuard,
): Promise<string[]> {
  if (depth > MAX_LISTED_DEPTH) throw new Error('Folder vault directory is nested too deeply');
  guard?.();
  const parts = directory ? assertSafePath(directory) : [];
  const target = await getDirectory(root, parts, false, guard);
  guard?.();
  const files: string[] = [];
  const entries = target.entries?.();
  if (!entries || typeof entries[Symbol.asyncIterator] !== 'function') {
    throw new Error('This browser cannot enumerate folder vault files');
  }
  for await (const [name, handle] of entries as AsyncIterable<[string, FolderDirectory]>) {
    guard?.();
    if (files.length >= MAX_LISTED_FILES) throw new Error('Folder vault contains too many files to restore safely');
    const path = directory ? `${directory}/${name}` : name;
    if (handle.kind === 'file') files.push(path);
    else if (handle.kind === 'directory') files.push(...await listFolderFiles(root, path, depth + 1, guard));
    guard?.();
  }
  return files;
}

function newVaultId(): string {
  try { return crypto.randomUUID(); } catch {
    return `folder_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  }
}

function validManifest(value: unknown): value is FolderManifest {
  const item = value as Partial<FolderManifest> | null;
  return Boolean(item && item.format === 'pk-note-folder-vault' && item.version === 1
    && typeof item.vaultId === 'string' && item.vaultId.length > 0);
}

/**
 * Activate an already-picked directory. The picker itself is created separately.
 * A different existing vault is refused rather than overwritten. A new folder
 * may contain unrelated files; only its dedicated subfolder is used.
 */
async function activateFolderVaultInternal(selected: FolderDirectory): Promise<FolderVaultSelection> {
  if (!selected) throw new Error('No folder was selected.');
  if (disconnectInFlight) await disconnectInFlight;
  const activationGeneration = folderLifecycleGeneration;
  await ensureReadWritePermission(selected);
  const root = await selected.getDirectoryHandle(FOLDER_VAULT_DIRECTORY, { create: true });
  pendingActivationRoots.add(root);
  try {
  await ensureReadWritePermission(root);
  const existingRaw = await readFolderText(root, FOLDER_VAULT_MANIFEST);
  let existing: unknown = null;
  if (existingRaw !== null) {
    try { existing = JSON.parse(existingRaw); }
    catch { throw new Error('This folder contains an unreadable Pk-Note vault. Choose another folder; nothing was changed.'); }
  }
  const previous = activeSelection;
  let vaultId: string;
  if (existing !== null) {
    if (!validManifest(existing)) throw new Error('This folder contains an unreadable Pk-Note vault. Choose another folder; nothing was changed.');
    const savedId = getSavedFolderVaultId();
    if (savedId !== existing.vaultId) {
      throw new Error('This folder already contains a different Pk-Note vault. Choose a new folder or use Download backup; nothing was changed.');
    }
    vaultId = existing.vaultId;
  } else {
    vaultId = newVaultId();
  }
  // A disconnect or newer activation may have won while permission/manifest
  // reads were pending. Do not revive a retired root after that newer state.
  if (activationGeneration !== folderLifecycleGeneration) throw disconnectedError();
  // A reconnect gets a fresh operation generation. Re-selecting an already
  // active root must not invalidate its own in-flight writes.
  if (retiredRoots.has(root) || previous?.root !== root) reviveRoot(root);
  const selection: FolderVaultSelection = { parent: selected, root, name: selected.name || 'Local folder', vaultId };
  try {
    if (activationGeneration !== folderLifecycleGeneration) throw disconnectedError();
    const manifest: FolderManifest = { format: 'pk-note-folder-vault', version: 1, vaultId, updatedAt: Date.now() };
    await writeFolderJson(root, FOLDER_VAULT_MANIFEST, manifest);
    // Do not replace the saved handle/identity until the manifest is safely
    // written; a failed activation leaves the previous vault untouched.
    rememberIdentity(selection.name, vaultId);
    await saveHandle(selected);
    if (activationGeneration !== folderLifecycleGeneration || retiredRoots.has(root)) throw disconnectedError();
    folderLifecycleGeneration++;
    if (previous && previous.root !== root) {
      retireRoot(previous.root);
      notifyDisconnectListeners();
    }
    activeSelection = selection;
    clearDisconnected(vaultId);
    notifyFolderVaultChange();
    return selection;
  } catch (error) {
    // A newer disconnect/activation owns the current selection. Never restore
    // an older selection over that newer lifecycle state.
    if (activationGeneration === folderLifecycleGeneration) {
      activeSelection = previous;
      if (!previous) retireRoot(root);
    }
    throw error;
  }
  } finally {
    pendingActivationRoots.delete(root);
  }
}

export function activateFolderVault(selected: FolderDirectory): Promise<FolderVaultSelection> {
  const run = activateFolderVaultInternal(selected);
  pendingActivations.add(run);
  void run.finally(() => { pendingActivations.delete(run); }).catch(() => undefined);
  return run;
}

/** Pick and activate a folder. Pass an already-created picker promise when possible. */
export async function pickFolderVault(picker?: Promise<FolderDirectory>): Promise<FolderVaultSelection> {
  const selected = await (picker || requestFolderDirectoryPicker());
  return activateFolderVault(selected);
}

/** Restore only when permission is already granted; never prompt during startup. */
export async function restoreFolderVault(): Promise<FolderVaultSelection | null> {
  if (activeSelection) return activeSelection;
  if (disconnectInFlight) await disconnectInFlight;
  const restorationGeneration = folderLifecycleGeneration;
  const saved = await getSavedHandle();
  if (!saved) return null;
  try {
    if (typeof saved.queryPermission === 'function') {
      const permission = await saved.queryPermission({ mode: 'readwrite' });
      if (permission !== 'granted') return null;
    }
    const root = await saved.getDirectoryHandle(FOLDER_VAULT_DIRECTORY, { create: false });
    const manifest = await readFolderJson<unknown>(root, FOLDER_VAULT_MANIFEST);
    if (restorationGeneration !== folderLifecycleGeneration || !validManifest(manifest) || isDisconnected(manifest.vaultId)) return null;
    if (retiredRoots.has(root)) reviveRoot(root);
    activeSelection = { parent: saved, root, name: saved.name || getSavedFolderVaultName() || 'Local folder', vaultId: manifest.vaultId };
    rememberIdentity(activeSelection.name, manifest.vaultId);
    notifyFolderVaultChange();
    return activeSelection;
  } catch { return null; }
}

/**
 * Disconnect the folder vault: forget the saved handle (permission) without
 * deleting the user's folder or files. The vault name/ID are deliberately
 * kept so the same folder can be reconnected later (the "different vault"
 * guard in activateFolderVault still refuses a genuinely different vault)
 * and so the UI can explain the disconnected state. Browser storage is
 * unaffected and keeps every value.
 */
export function clearFolderVault(): Promise<void> {
  if (disconnectInFlight) return disconnectInFlight;
  folderLifecycleGeneration++;
  const selection = activeSelection;
  const vaultId = selection?.vaultId || getSavedFolderVaultId();
  if (vaultId) rememberDisconnected(vaultId);
  if (selection) retireRoot(selection.root);
  for (const root of pendingActivationRoots) {
    if (root !== selection?.root) retireRoot(root);
  }
  // Stop new folder writes immediately. The old root remains referenced only
  // by operations that were already queued, which are drained below.
  activeSelection = null;
  notifyFolderVaultChange();
  notifyDisconnectListeners();
  const activationsToDrain = [...pendingActivations];
  const run = (async () => {
    // Activations that started before disconnect may save a handle while they
    // settle. Wait for them before deleting it; later activations await this
    // disconnect instead of joining this drain set.
    await Promise.allSettled(activationsToDrain);
    // operationQueue always resolves after settling, even when an invalidated
    // operation rejects. No folder file is deleted by this disconnect path.
    await operationQueue;
    if (activeSelection) {
      retireRoot(activeSelection.root);
      activeSelection = null;
      notifyFolderVaultChange();
      notifyDisconnectListeners();
    }
    const settledVaultId = getSavedFolderVaultId();
    if (settledVaultId) rememberDisconnected(settledVaultId);
    try {
      const db = await openHandleDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(HANDLE_STORE, 'readwrite');
        tx.objectStore(HANDLE_STORE).delete(HANDLE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } catch { /* The persistent disconnected marker prevents automatic restore. */ }
  })();
  disconnectInFlight = run;
  void run.finally(() => {
    if (disconnectInFlight === run) disconnectInFlight = null;
  }).catch(() => undefined);
  return run;
}
