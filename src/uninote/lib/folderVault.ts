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
const MAX_LISTED_FILES = 10_000;
const MAX_LISTED_DEPTH = 12;

let activeSelection: FolderVaultSelection | null = null;
let operationQueue: Promise<void> = Promise.resolve();
let handleDatabase: Promise<IDBDatabase> | null = null;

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

function openHandleDb(): Promise<IDBDatabase> {
  if (!handleDatabase) {
    handleDatabase = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable'));
      const request = indexedDB.open(HANDLE_DB, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(HANDLE_STORE)) request.result.createObjectStore(HANDLE_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open folder vault settings'));
      request.onblocked = () => reject(new Error('Folder vault settings are blocked by another tab'));
    }).catch(error => { handleDatabase = null; throw error; });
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

function enqueueFolderOperation<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationQueue.then(operation, operation);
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

async function getDirectory(root: FolderDirectory, parts: string[], create: boolean): Promise<FolderDirectory> {
  let directory = root;
  for (const part of parts) directory = await directory.getDirectoryHandle(part, { create });
  return directory;
}

async function writeFileUnqueued(root: FolderDirectory, path: string, value: string | Blob): Promise<void> {
  const parts = assertSafePath(path);
  const name = parts.pop()!;
  const directory = await getDirectory(root, parts, true);
  const file = await directory.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(value);
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch { /* noop */ }
    throw error;
  }
}

async function removeFileUnqueued(root: FolderDirectory, path: string): Promise<void> {
  const parts = assertSafePath(path);
  const name = parts.pop()!;
  try {
    const directory = await getDirectory(root, parts, false);
    await directory.removeEntry(name);
  } catch (error: any) {
    if (error?.name !== 'NotFoundError') throw error;
  }
}

async function readFileUnqueued(root: FolderDirectory, path: string): Promise<Blob | null> {
  const parts = assertSafePath(path);
  const name = parts.pop()!;
  try {
    const directory = await getDirectory(root, parts, false);
    const file = await directory.getFileHandle(name, { create: false });
    return await file.getFile();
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

export async function writeFolderJson(root: FolderDirectory, path: string, value: unknown): Promise<void> {
  return enqueueFolderOperation(() => writeFileUnqueued(root, path, JSON.stringify(value)));
}

export async function readFolderJson<T>(root: FolderDirectory, path: string): Promise<T | null> {
  await operationQueue;
  const blob = await readFileUnqueued(root, path);
  if (!blob) return null;
  return JSON.parse(await blob.text()) as T;
}

/** Serialize read-modify-write index updates so concurrent writes cannot lose entries. */
export async function updateFolderJson<T>(
  root: FolderDirectory,
  path: string,
  updater: (current: T | null) => T,
): Promise<T> {
  return enqueueFolderOperation(async () => {
    const blob = await readFileUnqueued(root, path);
    const current = blob ? JSON.parse(await blob.text()) as T : null;
    const next = updater(current);
    await writeFileUnqueued(root, path, JSON.stringify(next));
    return next;
  });
}

export async function writeFolderText(root: FolderDirectory, path: string, value: string): Promise<void> {
  return enqueueFolderOperation(() => writeFileUnqueued(root, path, value));
}

export async function writeFolderBlob(root: FolderDirectory, path: string, blob: Blob): Promise<void> {
  return enqueueFolderOperation(() => writeFileUnqueued(root, path, blob));
}

export async function removeFolderFile(root: FolderDirectory, path: string): Promise<void> {
  return enqueueFolderOperation(() => removeFileUnqueued(root, path));
}

export async function readFolderBlob(root: FolderDirectory, path: string, mime?: string): Promise<Blob | null> {
  await operationQueue;
  const blob = await readFileUnqueued(root, path);
  if (!blob) return null;
  return mime && blob.type !== mime ? blob.slice(0, blob.size, mime) : blob;
}

export async function readFolderText(root: FolderDirectory, path: string): Promise<string | null> {
  const blob = await readFolderBlob(root, path, 'text/plain');
  return blob ? blob.text() : null;
}

/** List only files below a vault-owned directory; unrelated parent files are never touched. */
export async function listFolderFiles(root: FolderDirectory, directory = '', depth = 0): Promise<string[]> {
  if (depth > MAX_LISTED_DEPTH) throw new Error('Folder vault directory is nested too deeply');
  const parts = directory ? assertSafePath(directory) : [];
  const target = await getDirectory(root, parts, false);
  const files: string[] = [];
  const entries = target.entries?.();
  if (!entries || typeof entries[Symbol.asyncIterator] !== 'function') {
    throw new Error('This browser cannot enumerate folder vault files');
  }
  for await (const [name, handle] of entries as AsyncIterable<[string, FolderDirectory]>) {
    if (files.length >= MAX_LISTED_FILES) throw new Error('Folder vault contains too many files to restore safely');
    const path = directory ? `${directory}/${name}` : name;
    if (handle.kind === 'file') files.push(path);
    else if (handle.kind === 'directory') files.push(...await listFolderFiles(root, path, depth + 1));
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
export async function activateFolderVault(selected: FolderDirectory): Promise<FolderVaultSelection> {
  if (!selected) throw new Error('No folder was selected.');
  await ensureReadWritePermission(selected);
  const root = await selected.getDirectoryHandle(FOLDER_VAULT_DIRECTORY, { create: true });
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
  const selection: FolderVaultSelection = { parent: selected, root, name: selected.name || 'Local folder', vaultId };
  activeSelection = selection;
  rememberIdentity(selection.name, vaultId);
  await saveHandle(selected);
  try {
    const manifest: FolderManifest = { format: 'pk-note-folder-vault', version: 1, vaultId, updatedAt: Date.now() };
    await writeFolderJson(root, FOLDER_VAULT_MANIFEST, manifest);
    return selection;
  } catch (error) {
    activeSelection = previous;
    throw error;
  }
}

/** Pick and activate a folder. Pass an already-created picker promise when possible. */
export async function pickFolderVault(picker?: Promise<FolderDirectory>): Promise<FolderVaultSelection> {
  const selected = await (picker || requestFolderDirectoryPicker());
  return activateFolderVault(selected);
}

/** Restore only when permission is already granted; never prompt during startup. */
export async function restoreFolderVault(): Promise<FolderVaultSelection | null> {
  if (activeSelection) return activeSelection;
  const saved = await getSavedHandle();
  if (!saved) return null;
  try {
    if (typeof saved.queryPermission === 'function') {
      const permission = await saved.queryPermission({ mode: 'readwrite' });
      if (permission !== 'granted') return null;
    }
    const root = await saved.getDirectoryHandle(FOLDER_VAULT_DIRECTORY, { create: false });
    const manifest = await readFolderJson<unknown>(root, FOLDER_VAULT_MANIFEST);
    if (!validManifest(manifest)) return null;
    activeSelection = { parent: saved, root, name: saved.name || getSavedFolderVaultName() || 'Local folder', vaultId: manifest.vaultId };
    rememberIdentity(activeSelection.name, manifest.vaultId);
    return activeSelection;
  } catch { return null; }
}

/** Forget the saved handle without deleting the user's folder or files. */
export async function clearFolderVault(): Promise<void> {
  activeSelection = null;
  try { localStorage.removeItem(NAME_KEY); localStorage.removeItem(ID_KEY); } catch { /* noop */ }
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      tx.objectStore(HANDLE_STORE).delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } catch { /* noop */ }
}
