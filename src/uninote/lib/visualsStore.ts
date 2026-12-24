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
import {
  getVisualReferences, isVisualId, EXT_BY_MIME, isSvgDocument,
  injectVisualBridge, wrapHtmlFragment,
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
function cacheResolved(id: string, meta: VisualMeta) {
  resolved.set(id, meta);
  while (resolved.size > MAX_RESOLVED_URLS) {
    const oldest = resolved.keys().next().value as string;
    const stale = resolved.get(oldest);
    resolved.delete(oldest);
    if (stale) { try { URL.revokeObjectURL(stale.url); } catch { /* noop */ } }
  }
}

async function putRecord(record: VisualRecord): Promise<void> {
  const write = async () => {
    const db = await openVault();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('Visual transaction failed'));
    });
  };
  try { await write(); }
  catch (error) {
    if (!isMissingStore(error)) throw error;
    database = undefined;
    await write();
  }
  if (!resolved.has(record.id)) {
    cacheResolved(record.id, {
      url: URL.createObjectURL(record.blob),
      kind: record.kind, mime: record.mime, sourceKind: record.sourceKind, title: record.title,
    });
    notify();
  }
}

export async function getLocalVisualRecord(id: string): Promise<VisualRecord | null> {
  if (!isVisualId(id)) return null;
  try {
    const db = await openVault();
    return await new Promise<VisualRecord | null>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      request.onsuccess = () => resolve((request.result as VisualRecord | undefined) || null);
      request.onerror = () => reject(request.error || new Error('Cannot read visual'));
    });
  } catch { return null; }
}

export async function getAllLocalVisualRecords(): Promise<VisualRecord[]> {
  try {
    const db = await openVault();
    return await new Promise<VisualRecord[]>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      request.onsuccess = () => resolve((request.result as VisualRecord[]) || []);
      request.onerror = () => reject(request.error || new Error('Cannot read visuals'));
    });
  } catch { return []; }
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

/** Synchronous resolution for the renderers (empty string until hydrated). */
export function resolveLocalVisual(id: string): string {
  if (!isVisualId(id)) return '';
  return resolved.get(id.toLowerCase())?.url || '';
}

export function getLocalVisualMeta(id: string): VisualMeta | null {
  if (!isVisualId(id)) return null;
  return resolved.get(id.toLowerCase()) || null;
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
          let mime = source.mime || source.blob.type || 'text/html';
          let kind = source.kind || 'diagram';
          let sourceKind = source.sourceKind || 'html';
          let blob = source.blob;
          const title = source.title || 'Visual';
          const ext = extensionFromId(key);
          // Content-addressed IDs must match the bytes; never cache mismatched
          // cloud content under a requested visual ID.
          if (await computeVisualId(source.blob, ext) !== key) {
            console.warn('Cloud visual hash mismatch for', key);
            return null;
          }
          // Repair legacy cloud records whose HTML was mislabelled image/svg+xml.
          if (mime === 'image/svg+xml' && !(await isSvgDocument(await blob.text().catch(() => '')))) {
            const repaired = injectVisualBridge(wrapHtmlFragment(await blob.text().catch(() => '')));
            blob = new Blob([repaired], { type: 'text/html' });
            mime = 'text/html'; kind = 'simulation'; sourceKind = 'html';
          }
          await registerLocalVisual(blob, {
            kind, mime, sourceKind, title, filename: source.filename, ext,
          });
          record = await getLocalVisualRecord(key);
        }
      } catch (err) {
        console.warn('Cloud visual fetcher failed for', key, err);
      }
    }
    if (!record) return null;
    // registerLocalVisual already cached a URL while hydrating from cloud.
    if (resolved.has(key)) return resolved.get(key)!;
    const meta: VisualMeta = {
      url: URL.createObjectURL(record.blob),
      kind: record.kind, mime: record.mime, sourceKind: record.sourceKind, title: record.title,
    };
    cacheResolved(key, meta);
    notify();
    return meta;
  })().finally(() => { resolving.delete(key); }));
  return resolving.get(key)!;
}

const extensionFromId = (id: string): string | undefined => id.match(/\.([a-z0-9]+)$/i)?.[1];

/** Pull every visual referenced by content into the resolution cache. */
export async function hydrateVisuals(content: string): Promise<void> {
  await Promise.all(getVisualReferences(content).map(id => loadVisual(id).catch(() => null)));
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
