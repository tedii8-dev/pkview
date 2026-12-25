import {
  encodeFolderFilePart,
  folderBlobPath,
  folderMetadataPath,
  getActiveFolderRoot,
  listFolderFiles,
  readFolderBlob,
  readFolderJson,
  removeFolderFile,
  writeFolderBlob,
  writeFolderJson,
  writeFolderText,
  type FolderDirectory,
} from './folderVault';
import {
  flush,
  hydrateFolderVaultValues,
  listLocalKeys,
  readLocalValue,
} from './localPersistence';
import {
  getAllLocalMediaBlobs,
  restoreLocalMediaRecord,
} from '../utils/mediaStore';
import {
  getAllLocalVisualRecords,
  restoreLocalVisualRecord,
  type VisualRecord,
} from './visualsStore';
import { isVisualId } from './visualMarker';

const MAX_BLOB_BYTES = 100 * 1024 * 1024;

function isDurableKey(key: string): boolean {
  return (key.startsWith('uninote_') || key === 'aetheria_settings')
    && key !== 'uninote_media_cache'
    && !key.startsWith('uninote_folder_vault_');
}

function decodePart(value: string): string | null {
  try { return decodeURIComponent(value); } catch { return null; }
}

async function writeMedia(root: FolderDirectory, id: string, blob: Blob, filename?: string): Promise<void> {
  await writeFolderBlob(root, folderBlobPath('media', id), blob);
  await writeFolderJson(root, folderMetadataPath('media', id), { id, filename, createdAt: Date.now() });
}

async function writeVisual(root: FolderDirectory, record: VisualRecord): Promise<void> {
  await writeFolderBlob(root, folderBlobPath('visuals', record.id), record.blob);
  const { blob: _blob, ...metadata } = record;
  await writeFolderJson(root, folderMetadataPath('visuals', record.id), metadata);
}

async function removeStaleFolderValues(root: FolderDirectory, currentKeys: Set<string>): Promise<void> {
  let paths: string[];
  try { paths = await listFolderFiles(root, 'kv'); }
  catch { return; }
  for (const path of paths) {
    if (!path.startsWith('kv/') || path.slice(3).includes('/')) continue;
    let key: string;
    try { key = decodeURIComponent(path.slice(3)); }
    catch { continue; }
    // Only reconcile keys owned by the durable vault. Unrelated files in the
    // selected parent folder, and unknown files in its vault directory, are
    // never touched.
    if (!key || !isDurableKey(key) || currentKeys.has(key)) continue;
    await removeFolderFile(root, path);
  }
}

/** Copy the current durable state into the explicitly selected folder. */
export async function mirrorCurrentVaultToFolder(): Promise<void> {
  const root = getActiveFolderRoot();
  if (!root) throw new Error('No local folder vault is active.');
  // Flush editor/outbox writes before taking the snapshot. No picker is opened
  // here, so this async work cannot invalidate the original click activation.
  await flush();
  const keys = listLocalKeys().filter(isDurableKey);
  const currentKeys = new Set(keys);
  for (const key of keys) {
    const value = readLocalValue(key);
    if (value !== null) await writeFolderText(root, `kv/${encodeFolderFilePart(key)}`, value);
  }
  const media = await getAllLocalMediaBlobs();
  for (const record of media) {
    if (record.blob.size > MAX_BLOB_BYTES) throw new Error(`Image ${record.id} exceeds the folder vault size limit`);
    await writeMedia(root, record.id, record.blob, record.filename);
  }
  const visuals = await getAllLocalVisualRecords();
  for (const record of visuals) {
    if (record.blob.size > MAX_BLOB_BYTES) throw new Error(`Visual ${record.id} exceeds the folder vault size limit`);
    await writeVisual(root, record);
  }
  // A stale folder value must not be restored later as if it were a newer
  // browser deletion. Reconcile only after every current write has succeeded.
  await removeStaleFolderValues(root, currentKeys);
}

async function restoreMedia(root: FolderDirectory): Promise<void> {
  let paths: string[];
  try { paths = await listFolderFiles(root, 'media'); } catch { return; }
  for (const path of paths) {
    if (!path.startsWith('media/') || path.slice(6).includes('/')) continue;
    const id = decodePart(path.slice(6));
    if (!id || !/^media_[a-zA-Z0-9._-]+$/.test(id)) continue;
    try {
      const blob = await readFolderBlob(root, path);
      if (!blob || blob.size === 0 || blob.size > MAX_BLOB_BYTES) continue;
      const metadata = await readFolderJson<{ filename?: unknown }>(root, folderMetadataPath('media', id)).catch(() => null);
      const filename = typeof metadata?.filename === 'string' ? metadata.filename.slice(0, 260) : undefined;
      await restoreLocalMediaRecord(id, blob, filename);
    } catch { /* Skip a damaged entry; retain every other folder file. */ }
  }
}

async function restoreVisuals(root: FolderDirectory): Promise<void> {
  let paths: string[];
  try { paths = await listFolderFiles(root, 'visuals'); } catch { return; }
  for (const path of paths) {
    if (!path.startsWith('visuals/') || path.slice(8).includes('/')) continue;
    const id = decodePart(path.slice(8));
    if (!id || !isVisualId(id)) continue;
    try {
      const blob = await readFolderBlob(root, path);
      if (!blob || blob.size === 0 || blob.size > MAX_BLOB_BYTES) continue;
      const metadata = await readFolderJson<Omit<VisualRecord, 'blob'>>(root, folderMetadataPath('visuals', id));
      if (!metadata || !['simulation', 'diagram', 'graph'].includes(metadata.kind)
        || !['html', 'svg', 'js', 'css', 'json', 'image', 'code'].includes(metadata.sourceKind)
        || typeof metadata.mime !== 'string' || typeof metadata.title !== 'string') continue;
      const record: VisualRecord = {
        id, blob, kind: metadata.kind, mime: metadata.mime, sourceKind: metadata.sourceKind,
        title: metadata.title.slice(0, 200), filename: typeof metadata.filename === 'string' ? metadata.filename.slice(0, 260) : undefined,
        sourceText: typeof metadata.sourceText === 'string' ? metadata.sourceText.slice(0, 2_000_000) : undefined,
        createdAt: typeof metadata.createdAt === 'number' ? metadata.createdAt : Date.now(),
      };
      await restoreLocalVisualRecord(record);
    } catch { /* Skip only the malformed visual; do not invent replacement bytes. */ }
  }
}

/** Restore folder-only values and exact blobs after the handle permission is known. */
export async function restoreFolderVaultData(): Promise<void> {
  const root = getActiveFolderRoot();
  if (!root) return;
  await hydrateFolderVaultValues();
  await restoreMedia(root);
  await restoreVisuals(root);
}
