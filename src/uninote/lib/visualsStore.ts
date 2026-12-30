/**
 * Local vault for Pk-Note "VS" visuals (diagrams, graphs, code simulations).
 *
 * Deliberately parallel to utils/mediaStore.ts (same proven patterns:
 * content-addressed SHA-256 IDs, self-healing IndexedDB open, synchronous
 * resolution cache + async hydration, bounded blob-URL cache, revision
 * subscription) but in its OWN database. registerLocalBlob() in mediaStore
 * hard-rejects non-images, and media_ IDs are regex-matched by backup/cloud
 * code — a separate store means the new feature can never corrupt images.
 */
import { reportStorageFailure } from './localPersistence';
import { mapWithConcurrency } from './concurrency';
import {
  folderBlobPath, folderMetadataPath, getActiveFolderRoot,
  writeFolderBlob, writeFolderJson,
} from './folderVault';
import {
  getVisualReferences, isVisualId, EXT_BY_MIME, repairVisualBlob,
  type PreparedVisual, type VisualKind, type VisualSourceKind,
} from './visualMarker';

export const VISUALS_DATABASE = 'uninote_visuals_db';
const STORE = 'visuals';
const DB_VERSION = 1;

export interface VisualRecord {
  id: string;
  blob: Blob;
  kind: VisualKind;
  mime: string;
  sourceKind: VisualSourceKind;
  title: string;
  filename?: string;
  sourceText?: string;
  createdAt: number;
}

export interface VisualMeta {
  url: string;
  kind: VisualKind;
  mime: string;
  sourceKind: VisualSourceKind;
  title: string;
}

let database: Promise<IDBDatabase> | undefined;
const resolved = new Map<string, VisualMeta>();
// Keep hydrated Blobs in memory alongside their blob: URLs so an LRU-evicted
// URL can be recreated SYNCHRONOUSLY during render. Without this, evicting a
// URL while its note is open yields `<img src="">` → a permanent broken visual.
const blobCache = new Map<string, { blob: Blob; meta: VisualMeta }>();
// Some browser/test Blob realms cannot be structured-cloned by IndexedDB.
// Keep the complete record as a session fallback; never invent bytes when both
// IndexedDB and this cache are unreadable.
const recordCache = new Map<string, VisualRecord>();
const resolving = new Map<string, Promise<VisualMeta | null>>();
const listeners = new Set<() => void>();
let revision = 0;
let pendingWrites = 0;

export interface CloudVisualBlob {
  blob: Blob;
  mime?: string;
  kind?: VisualKind;
  sourceKind?: VisualSourceKind;
  title?: string;
  filename?: string;
}
type CloudVisualFetcher = (id: string) => Promise<CloudVisualBlob | Blob | null>;
let cloudVisualFetcher: CloudVisualFetcher | null = null;

/** Install the Supabase hydration fallback (mirrors mediaStore.setCloudMediaFetcher). */
export const setCloudVisualFetcher = (fetcher: CloudVisualFetcher | null) => {
  cloudVisualFetcher = fetcher;
};

export const isLocalVisualObjectUrl = (url: string): boolean =>
  [...resolved.values()].some(meta => meta.url === url);
export const subscribeVisuals = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const getVisualRevision = () => revision;
export const getPendingVisualWrites = () => pendingWrites;
const notify = () => { revision++; listeners.forEach(listener => listener()); };

function openOnce(version?: number): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable'));
    const request = version === undefined ? indexedDB.open(VISUALS_DATABASE) : indexedDB.open(VISUALS_DATABASE, version);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Cannot open visuals vault'));
    request.onblocked = () => reject(new Error('Visuals vault upgrade is blocked by another tab'));
  });
}

function openVault(): Promise<IDBDatabase> {
  if (!database) database = (async () => {
    let db = await openOnce(DB_VERSION).catch(error =>
      (error as any)?.name === 'VersionError' ? openOnce() : Promise.reject(error));
    if (!db.objectStoreNames.contains(STORE)) {
      const nextVersion = db.version + 1;
      db.close();
      db = await openOnce(nextVersion);
    }
    return db;
  })().catch(error => { database = undefined; throw error; });
  return database;
}

const isMissingStore = (error: unknown) =>
  (error as any)?.name === 'NotFoundError' || /object stores was not found/i.test((error as any)?.message || '');

/** 64-hex content hash: real SHA-256 when available, deterministic FNV expansion otherwise. */
async function contentHashHex(bytes: Uint8Array): Promise<string> {
  try {
    const hash = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    let hex = '';
    let seed = 0x811c9dc5;
    for (let round = 0; hex.length < 64; round++) {
      for (let i = 0; i < bytes.length; i++) {
        seed ^= bytes[i] + round * 131;
        seed = Math.imul(seed, 0x01000193) >>> 0;
      }
      hex += seed.toString(16).padStart(8, '0');
    }
    return hex.slice(0, 64);
  }
}

const MAX_RESOLVED_URLS = 300;
const isReferencedInDom = (id: string): boolean => {
  if (typeof document === 'undefined') return false;
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
  try { return Boolean(document.querySelector(`[data-visual-id="${escaped}"]`)); } catch { return false; }
};
function cacheResolved(id: string, meta: VisualMeta, blob?: Blob) {
  resolved.delete(id); // refresh LRU position
  resolved.set(id, meta);
  if (blob) blobCache.set(id, { blob, meta });
  while (resolved.size > MAX_RESOLVED_URLS) {
    const oldest = resolved.keys().next().value as string;
    if (oldest === id || isReferencedInDom(oldest)) {
      // Never revoke a URL that an open note currently renders. Skipping the
      // oldest entry and continuing protects active visuals without leaking
      // unbounded URLs (active DOM count bounds the temporary excess).
      const entries = [...resolved.entries()].filter(([key]) => key === id || (!isReferencedInDom(key) && key !== oldest));
      if (!entries.length) break;
      resolved.clear();
      entries.forEach(([key, value]) => resolved.set(key, value));
      continue;
    }
    const stale = resolved.get(oldest);
    resolved.delete(oldest);
    blobCache.delete(oldest);
    if (stale) { try { URL.revokeObjectURL(stale.url); } catch { /* noop */ } }
  }
}

const isReadableBlob = (value: unknown): value is Blob => Boolean(value
  && typeof (value as Blob).size === 'number'
  && typeof (value as Blob).slice === 'function');

async function putRecord(record: VisualRecord): Promise<void> {
  recordCache.set(record.id, record);
  const write = async () => {
    const db = await openVault();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('Visual transaction failed'));
    });
  };
  const root = getActiveFolderRoot();
  let indexedError: unknown = null;
  let folderError: unknown = null;
  const folderWrite = root ? (async () => {
    await writeFolderBlob(root, folderBlobPath('visuals', record.id), record.blob);
    const { blob: _blob, ...metadata } = record;
    await writeFolderJson(root, folderMetadataPath('visuals', record.id), metadata);
  })().catch(error => { folderError = error; }) : Promise.resolve();
  try {
    try { await write(); }
    catch (error) {
      if (!isMissingStore(error)) throw error;
      database = undefined;
      await write();
    }
  } catch (error) { indexedError = error; }
  await folderWrite;
  if (indexedError) throw indexedError;
  if (folderError) throw folderError;
  if (!resolved.has(record.id)) {
    cacheResolved(record.id, {
      url: URL.createObjectURL(record.blob),
      kind: record.kind, mime: record.mime, sourceKind: record.sourceKind, title: record.title,
    }, record.blob);
    notify();
  } else {
    const meta = resolved.get(record.id);
    if (meta) blobCache.set(record.id, { blob: record.blob, meta });
  }
}

/** Restore the exact original visual bytes and metadata from a folder vault. */
export async function restoreLocalVisualRecord(record: VisualRecord): Promise<boolean> {
  if (!record || !isVisualId(record.id) || !isReadableBlob(record.blob) || record.blob.size === 0) return false;
  if (recordCache.has(record.id) || await getLocalVisualRecord(record.id)) return true;
  recordCache.set(record.id, record);
  const meta: VisualMeta = {
    url: URL.createObjectURL(record.blob), kind: record.kind, mime: record.mime,
    sourceKind: record.sourceKind, title: record.title,
  };
  cacheResolved(record.id, meta, record.blob);
  notify();
  try {
    const db = await openVault();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } catch { /* exact folder bytes remain in the session cache */ }
  return true;
}

export async function getLocalVisualRecord(id: string): Promise<VisualRecord | null> {
  const key = String(id || '').toLowerCase();
  if (!isVisualId(key)) return null;
  const cached = recordCache.get(key);
  // This tab's latest write is authoritative. In particular, do not resurrect
  // an older IndexedDB record when a newer write could not be committed.
  if (cached) return cached;
  try {
    const db = await openVault();
    return await new Promise<VisualRecord | null>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      request.onsuccess = () => {
        const stored = request.result as VisualRecord | undefined;
        if (stored && isReadableBlob(stored.blob)) { resolve(stored); return; }
        // Some browser/test Blob realms cannot be structured-cloned by
        // IndexedDB. Use the exact session record rather than inventing bytes.
        resolve(cached || null);
      };
      request.onerror = () => reject(request.error || new Error('Cannot read visual'));
    });
  } catch {
    // An unavailable/blocked database must not hide a record already held in
    // this session. This is a fallback only; no replacement bytes are made.
    return cached || null;
  }
}

export async function getAllLocalVisualRecords(): Promise<VisualRecord[]> {
  try {
    const db = await openVault();
    return await new Promise<VisualRecord[]>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      request.onsuccess = () => {
        const records = (request.result as VisualRecord[]) || [];
        const items = records.map(record => recordCache.get(record.id) || recordCache.get(record.id.toLowerCase())
          || (isReadableBlob(record.blob) ? record : null)).filter((record): record is VisualRecord => Boolean(record));
        const ids = new Set(items.map(record => record.id));
        for (const cached of recordCache.values()) if (!ids.has(cached.id)) items.push(cached);
        resolve(items);
      };
      request.onerror = () => reject(request.error || new Error('Cannot read visuals'));
    });
  } catch { return [...recordCache.values()]; }
}

/**
 * Store a prepared visual blob and return its content-addressed ID.
 * Re-registering identical bytes returns the identical ID (pack re-imports
 * and backup restores deduplicate instead of multiplying storage).
 */
/** Content-addressed ID for a blob without storing anything (pack two-phase import). */
export async function computeVisualId(blob: Blob, ext?: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const digest = await contentHashHex(bytes);
  const cleanExt = (ext || EXT_BY_MIME[blob.type] || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  return `visual_${digest}.${cleanExt}`;
}

/** Same content digest as the ID (extension/MIME classification may be repaired). */
export async function matchesVisualIdDigest(blob: Blob, id: string): Promise<boolean> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const digest = await contentHashHex(bytes);
  return `visual_${digest}` === id.split('.')[0];
}

export async function registerLocalVisual(
  blob: Blob,
  meta: { kind: VisualKind; mime: string; sourceKind: VisualSourceKind; title: string; filename?: string; sourceText?: string; ext?: string },
): Promise<string> {
  pendingWrites++;
  listeners.forEach(listener => listener());
  try {
    const ext = (meta.ext || EXT_BY_MIME[meta.mime] || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    const id = await computeVisualId(blob, ext);
    const record: VisualRecord = {
      id, blob, kind: meta.kind, mime: meta.mime, sourceKind: meta.sourceKind,
      title: meta.title || 'Visual', filename: meta.filename, sourceText: meta.sourceText,
      createdAt: Date.now(),
    };
    await putRecord(record);
    return id;
  } catch (error) {
    reportStorageFailure('The visual could not be saved to the local visuals vault. No notes or existing images were deleted. Free storage and try again.');
    throw error;
  } finally {
    pendingWrites--;
    listeners.forEach(listener => listener());
  }
}

export async function registerPreparedVisual(prepared: PreparedVisual, filename?: string): Promise<string> {
  return registerLocalVisual(prepared.blob, {
    kind: prepared.kind, mime: prepared.mime || prepared.blob.type || 'application/octet-stream',
    sourceKind: prepared.sourceKind, title: prepared.title, filename, sourceText: prepared.sourceText,
    ext: prepared.ext,
  });
}

/**
 * Store the original cloud-hydrated bytes under their content-addressed ID.
 * The digest is verified before every write. Browser repairs are deliberately
 * served from memory instead of being saved under this key:
 * changing the bytes would break hash verification on the next device.
 */
export async function registerLocalVisualAs(
  id: string,
  blob: Blob,
  meta: { kind: VisualKind; mime: string; sourceKind: VisualSourceKind; title: string; filename?: string; sourceText?: string },
): Promise<string> {
  const key = String(id || '').toLowerCase();
  if (!isVisualId(key)) throw new Error('Invalid visual id');
  pendingWrites++;
  listeners.forEach(listener => listener());
  try {
    // This function is also used for cloud hydration. Never let a caller (or
    // an old repaired record) put different bytes under an original hash.
    if (!(await matchesVisualIdDigest(blob, key))) {
      throw new Error('Visual bytes do not match the original content hash; refusing to store or upload them under that ID.');
    }
    await putRecord({
      id: key, blob, kind: meta.kind, mime: meta.mime, sourceKind: meta.sourceKind,
      title: meta.title || 'Visual', filename: meta.filename, sourceText: meta.sourceText,
      createdAt: Date.now(),
    });
    return key;
  } catch (error) {
    reportStorageFailure('The visual could not be saved to the local visuals vault. No notes or existing images were deleted. Free storage and try again.');
    throw error;
  } finally {
    pendingWrites--;
    listeners.forEach(listener => listener());
  }
}

/**
 * Restore an archived visual without changing its original bytes. A valid
 * content-addressed ID is retained; a legacy ID that does not match the bytes
 * is remapped to a new ID made from those same original bytes. Callers use the
 * returned ID to update note markers. Display repair happens later, in memory.
 */
export async function registerImportedVisual(
  id: string,
  blob: Blob,
  meta: { kind: VisualKind; mime: string; sourceKind: VisualSourceKind; title: string; filename?: string; sourceText?: string; ext?: string },
): Promise<string> {
  const key = String(id || '').toLowerCase();
  if (!isVisualId(key)) throw new Error('Invalid visual id');
  const matchesOriginalId = await matchesVisualIdDigest(blob, key).catch(() => false);
  if (matchesOriginalId) return registerLocalVisualAs(key, blob, meta);
  return registerLocalVisual(blob, {
    ...meta,
    // Prefer the MIME's canonical extension when a legacy ID used another
    // extension. The bytes themselves are never rewritten for this decision.
    ext: EXT_BY_MIME[meta.mime] || meta.ext,
  });
}

/** Synchronous resolution for the renderers (empty string until hydrated). */
export function resolveLocalVisual(id: string): string {
  const key = String(id || '').toLowerCase();
  if (!isVisualId(key)) return '';
  if (resolved.has(key)) return resolved.get(key)!.url;
  // Recreate an evicted URL from the cached Blob instead of returning '' (which
  // produced `<img src="">` and a permanent broken-visual error message).
  const cached = blobCache.get(key);
  if (cached) {
    // Safe to mint here: cacheResolved keeps URLs alive while their DOM nodes
    // reference them, so no effect cleanup can revoke a URL still on screen.
    const meta = { ...cached.meta, url: URL.createObjectURL(cached.blob) };
    cacheResolved(key, meta, cached.blob);
    return meta.url;
  }
  void loadVisual(key).catch(() => null);
  return '';
}

export function getLocalVisualMeta(id: string): VisualMeta | null {
  const key = String(id || '').toLowerCase();
  if (!isVisualId(key)) return null;
  return resolved.get(key) || null;
}

async function loadVisual(id: string): Promise<VisualMeta | null> {
  const key = id.toLowerCase();
  if (resolved.has(key)) return resolved.get(key)!;
  if (!resolving.has(key)) resolving.set(key, (async () => {
    let record = await getLocalVisualRecord(key);
    if (!record && cloudVisualFetcher) {
      try {
        const cloud = await cloudVisualFetcher(key);
        if (cloud) {
          const isBlob = cloud instanceof Blob;
          const source: CloudVisualBlob = isBlob
            ? { blob: cloud }
            : cloud;
          const mime = source.mime || source.blob.type || 'text/html';
          const kind = source.kind || 'diagram';
          const sourceKind = source.sourceKind || 'html';
          const blob = source.blob;
          const title = source.title || 'Visual';
          // registerLocalVisualAs verifies the digest before writing. Keep the
          // exact cloud bytes under their content-addressed ID; a repaired
          // representation is for serving only.
          await registerLocalVisualAs(key, blob, {
            kind, mime, sourceKind, title, filename: source.filename,
          });
          record = await getLocalVisualRecord(key);
        }
      } catch (err) {
        console.warn('Cloud visual fetcher failed for', key, err);
      }
    }
    if (!record) return null;
    // Repair a stored SVG that is not valid standalone XML (e.g. from an older
    // backup). Keep the original bytes in IndexedDB so content-addressed cloud
    // uploads/hydration keep matching the ID; serve the repaired blob in memory.
    const repaired = await repairVisualBlob(record.blob, record.mime, record.sourceKind);
    if (repaired) {
      record = {
        ...record, blob: repaired.blob, mime: repaired.mime,
        kind: repaired.kind, sourceKind: repaired.sourceKind,
      };
    }
    const existing = resolved.get(key);
    if (existing && blobCache.get(key)?.blob === record.blob) {
      // putRecord/registerLocalVisual already minted the URL.
      return existing;
    }
    const meta: VisualMeta = {
      url: URL.createObjectURL(record.blob),
      kind: record.kind, mime: record.mime, sourceKind: record.sourceKind, title: record.title,
    };
    // Cloud registration may have minted a URL for the untouched source bytes
    // before this repair pass. It was never rendered, so revoke it when the
    // repaired representation replaces it rather than leaking an object URL.
    if (existing && existing.url !== meta.url) {
      try { URL.revokeObjectURL(existing.url); } catch { /* noop */ }
    }
    cacheResolved(key, meta, record.blob);
    notify();
    return meta;
  })().finally(() => { resolving.delete(key); }));
  return resolving.get(key)!;
}

/**
 * Self-heal a stored visual whose <img> failed to decode (for example a legacy
 * SVG with a wrong `xmlns` such as `http://w3.org`). Keep the original bytes in
 * IndexedDB, serve a repaired in-memory representation, mint a fresh URL and
 * notify the UI so already-rendered wrappers recover without changing the ID.
 */
export async function repairVisualAsset(id: string): Promise<{ url: string; html: boolean } | null> {
  const key = String(id || '').toLowerCase();
  if (!isVisualId(key)) return null;
  let record = await getLocalVisualRecord(key);
  if (!record) {
    await loadVisual(key).catch(() => null);
    record = await getLocalVisualRecord(key);
  }
  if (!record) return null;
  const repaired = await repairVisualBlob(record.blob, record.mime, record.sourceKind).catch(() => null);
  const isHtml = repaired ? repaired.mime === 'text/html' : record.mime === 'text/html';
  if (!repaired || repaired.blob === record.blob && repaired.mime === record.mime) {
    const existing = resolved.get(key);
    return existing ? { url: existing.url, html: isHtml } : null;
  }
  // Do not write repaired bytes under the original content hash. The original
  // record remains available for backups and for a later cloud upload.
  const previous = resolved.get(key);
  const meta: VisualMeta = {
    url: URL.createObjectURL(repaired.blob),
    kind: repaired.kind, mime: repaired.mime, sourceKind: repaired.sourceKind, title: record.title,
  };
  cacheResolved(key, meta, repaired.blob);
  resolving.delete(key);
  if (previous && previous.url !== meta.url) {
    try { URL.revokeObjectURL(previous.url); } catch { /* noop */ }
  }
  notify();
  return { url: meta.url, html: isHtml };
}

/** Pull every visual referenced by content into the resolution cache. */
export async function hydrateVisuals(content: string): Promise<void> {
  // As with media, avoid rebuilding promises for already-resolved visuals on
  // every realtime/editor render. Failed lookups remain retryable online.
  const pending = getVisualReferences(content).filter(id => !resolved.has(id));
  await mapWithConcurrency(pending, async id => { await loadVisual(id).catch(() => null); }, 4);
}

export async function localVisualStatus(content: string): Promise<{ ready: string[]; missing: string[] }> {
  const ready: string[] = []; const missing: string[] = [];
  for (const id of getVisualReferences(content)) {
    (await getLocalVisualRecord(id) ? ready : missing).push(id);
  }
  return { ready, missing };
}

/** Decode a data: URL (any MIME) back into a Blob — for backup restore. */
export function dataUrlToBlobGeneral(dataUrl: string): { blob: Blob; mime: string } {
  const match = dataUrl.match(/^data:([^;,]+)(;base64)?,([\s\S]*)$/i);
  if (!match) throw new Error('Invalid data URL in backup');
  const mime = match[1].toLowerCase();
  if (!match[2]) return { blob: new Blob([decodeURIComponent(match[3])], { type: mime }), mime };
  const binary = atob(match[3]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { blob: new Blob([bytes], { type: mime }), mime };
}
