import { getMediaReferences } from '../lib/mediaPromotion';
import { mapWithConcurrency } from '../lib/concurrency';
import { extractYouTubeId } from '../lib/youtube';
import { reportStorageFailure, writeLocalValue, readLocalValue, listLocalKeys } from '../lib/localPersistence';
import {
  folderBlobPath, folderMetadataPath, getActiveFolderRoot,
  writeFolderBlob, writeFolderJson,
} from '../lib/folderVault';

export const MEDIA_DATABASE = 'uninote_media_db';
const STORE = 'media';
interface MediaRecord { id: string; blob: Blob; filename?: string; createdAt: number }
let database: Promise<IDBDatabase> | undefined;
const resolved = new Map<string, string>();
const blobCache = new Map<string, Blob>();
const recordCache = new Map<string, MediaRecord>();
const resolving = new Map<string, Promise<string>>();
const listeners = new Set<() => void>();
let revision = 0;
let pendingMediaWrites = 0;
export const getPendingMediaWrites = () => pendingMediaWrites;
export const getMediaRevision = () => revision;
export const subscribeMedia = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const isLocalMediaObjectUrl = (url: string) => [...resolved.values()].includes(url);
const notify = () => { revision++; listeners.forEach(listener => listener()); };

const DB_VERSION = 2;

function openOnce(version?: number): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable'));
    const request = version === undefined ? indexedDB.open(MEDIA_DATABASE) : indexedDB.open(MEDIA_DATABASE, version);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Cannot open media vault'));
    request.onblocked = () => reject(new Error('Media vault upgrade is blocked by another tab'));
  });
}

/**
 * Self-healing vault open. Databases created by older builds can exist at
 * version 1 WITHOUT the `media` object store; opening them plainly succeeds
 * and every transaction then throws "object stores was not found". Opening
 * at DB_VERSION runs the upgrade that creates the store, and if a database
 * still lacks the store we close it and reopen at the next version, which
 * forces the upgrade. No user should ever have to clear site data manually.
 */
function openVault(): Promise<IDBDatabase> {
  if (!database) database = (async () => {
    let db = await openOnce(DB_VERSION).catch(error =>
      error?.name === 'VersionError' ? openOnce() : Promise.reject(error));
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

export function dataUrlToBlob(dataUrl: string): Blob {
  const match = dataUrl.match(/^data:(image\/[a-z\d.+-]+)(;base64)?,([\s\S]*)$/i);
  if (!match) throw new Error('Invalid image data URL');
  const raw = match[2] ? atob(match[3]) : decodeURIComponent(match[3]);
  return new Blob([Uint8Array.from(raw, char => char.charCodeAt(0))], { type: match[1] });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

type CloudMediaFetcher = (id: string) => Promise<Blob | null>;
let cloudMediaFetcher: CloudMediaFetcher | null = null;
export const setCloudMediaFetcher = (fetcher: CloudMediaFetcher | null) => {
  cloudMediaFetcher = fetcher;
};

const isReadableBlob = (value: unknown): value is Blob => Boolean(value
  && typeof (value as Blob).size === 'number'
  && typeof (value as Blob).slice === 'function');

async function putBlob(id: string, blob: Blob, filename?: string): Promise<void> {
  const createdAt = Date.now();
  const record: MediaRecord = { id, blob, filename, createdAt };
  recordCache.set(id, record);
  const write = async () => {
    const db = await openVault();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).put(record);
      // Request success is not durability: wait for transaction completion.
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error || new Error('Media transaction failed'));
    });
  };
  const root = getActiveFolderRoot();
  let indexedError: unknown = null;
  let folderError: unknown = null;
  // Attach the rejection handler immediately: a folder permission failure can
  // settle before a slow IndexedDB transaction finishes.
  const folderWrite = root ? (async () => {
    await writeFolderBlob(root, folderBlobPath('media', id), blob);
    await writeFolderJson(root, folderMetadataPath('media', id), { id, filename, createdAt });
  })().catch(error => { folderError = error; }) : Promise.resolve();
  try {
    try { await write(); }
    catch (error) {
      if (!isMissingStore(error)) throw error;
      database = undefined; // Force the healing reopen, then retry exactly once.
      await write();
    }
  } catch (error) { indexedError = error; }
  // Start/await the folder write even when IndexedDB is unavailable. Both are
  // attempted, but either failure is reported instead of claiming durability.
  await folderWrite;
  if (indexedError) throw indexedError;
  if (folderError) throw folderError;
  if (!resolved.has(id)) { cacheResolved(id, URL.createObjectURL(blob)); }
  blobCache.set(id, blob);
  notify();
}

/** Restore exact folder bytes without changing their content-addressed ID. */
export async function restoreLocalMediaRecord(id: string, blob: Blob, filename?: string): Promise<boolean> {
  if (!id || !isReadableBlob(blob) || blob.size === 0) return false;
  if (recordCache.has(id) || await getLocalMediaBlob(id)) return true;
  const record: MediaRecord = { id, blob, filename, createdAt: Date.now() };
  recordCache.set(id, record);
  blobCache.set(id, blob);
  cacheResolved(id, URL.createObjectURL(blob), blob);
  notify();
  // IndexedDB is an optimization during folder restore. The exact folder Blob
  // remains in recordCache even if the browser database is blocked.
  try {
    const db = await openVault();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } catch { /* folder bytes are still available in this session */ }
  return true;
}

export async function getLocalMediaBlob(id: string): Promise<Blob | null> {
  const cached = recordCache.get(id)?.blob || null;
  // Prefer the latest session value over a stale durable copy after a failed
  // write; never manufacture bytes when neither destination has a record.
  if (cached) return cached;
  try {
    const db = await openVault();
    const fromIdb = await new Promise<Blob | null>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      request.onsuccess = () => {
        const stored = (request.result as MediaRecord | undefined)?.blob;
        if (isReadableBlob(stored)) { resolve(stored); return; }
        resolve(cached);
      };
      request.onerror = () => reject(request.error);
    });
    if (fromIdb) return fromIdb;
  } catch {
    // Keep the exact session Blob available if IndexedDB is blocked or an
    // older browser cannot structured-clone it. Never synthesize a fallback.
  }

  return cached;
}

export async function getAllLocalMediaBlobs(): Promise<{ id: string; blob: Blob; filename?: string }[]> {
  try {
    const db = await openVault();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readonly');
      const store = transaction.objectStore(STORE);
      const request = store.getAll();
      request.onsuccess = () => {
        const records = (request.result as MediaRecord[]) || [];
        const items: { id: string; blob: Blob; filename?: string }[] = [];
        const ids = new Set<string>();
        for (const record of records) {
          const cached = recordCache.get(record.id);
          const blob = cached?.blob || (isReadableBlob(record.blob) ? record.blob : null);
          if (blob) {
            items.push({ id: record.id, blob, filename: cached?.filename || record.filename });
            ids.add(record.id);
          }
        }
        for (const [id, record] of recordCache) {
          if (!ids.has(id)) items.push({ id, blob: record.blob, filename: record.filename });
        }
        resolve(items);
      };
      request.onerror = () => reject(request.error);
    });
  } catch {
    return [...recordCache].map(([id, record]) => ({ id, blob: record.blob, filename: record.filename }));
  }
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', heic: 'image/heic',
  heif: 'image/heif', svg: 'image/svg+xml',
};

/** Phones and directory pickers often hand over Blobs with an empty or generic MIME. */
export function inferImageMime(blob: Blob, filename?: string): string {
  const declared = (blob.type || '').toLowerCase().split(';')[0].trim();
  if (declared.startsWith('image/')) return declared;
  const ext = (filename || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return (ext && EXT_MIME[ext]) || declared || '';
}

export async function registerLocalBlob(blob: Blob, filename?: string): Promise<string> {
  const mime = inferImageMime(blob, filename);
  if (!mime.startsWith('image/')) throw new Error('Please choose an image file');
  if (blob.size > 100 * 1024 * 1024) throw new Error('Image exceeds the 100 MB limit');
  // Normalise the Blob's MIME so <img> decoding and Storage contentType agree,
  // including for files picked from phone folders with no declared type.
  const normalised = blob.type.toLowerCase() === mime ? blob : new Blob([blob], { type: mime });
  pendingMediaWrites++;
  listeners.forEach(listener => listener());
  try {
    // Content-addressed ID when WebCrypto is available (secure contexts).
    // Some mobile web views lack crypto.subtle; a unique ID is far better
    // than failing the whole insert on a phone.
    let digest: string;
    try {
      const hash = await crypto.subtle.digest('SHA-256', await normalised.arrayBuffer());
      digest = [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      digest = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`.padEnd(64, '0');
    }
    const extension = mime.split('/')[1].replace(/[^a-z0-9]/gi, '') || 'png';
    const id = `media_${digest}.${extension}`;
    await putBlob(id, normalised, filename);
    return id;
  } catch (error) {
    reportStorageFailure('The image could not be saved to the local media vault. No notes or existing images were deleted. Free storage and try again.');
    throw error;
  } finally {
    pendingMediaWrites--;
    listeners.forEach(listener => listener());
  }
}

export async function registerLocalImage(url: string, filename?: string): Promise<string> {
  return url.startsWith('data:image/') ? registerLocalBlob(dataUrlToBlob(url), filename) : url;
}

const MAX_RESOLVED_URLS = 300;
const isReferencedInDom = (id: string): boolean => {
  if (typeof document === 'undefined') return false;
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
  try { return Boolean(document.querySelector(`[data-raw-url="${escaped}"]`)); } catch { return false; }
};
function cacheResolved(id: string, url: string, blob?: Blob) {
  resolved.delete(id);
  resolved.set(id, url);
  if (blob) blobCache.set(id, blob);
  // Bound Blob-URL memory, but NEVER revoke a URL referenced by an open note:
  // an evicted URL could otherwise resolve to '' and show broken images.
  while (resolved.size > MAX_RESOLVED_URLS) {
    // Evict only an unreferenced, older entry. Clearing the whole map when the
    // oldest entry is pinned both loses live URLs and can leave their object
    // URLs untracked (and therefore impossible to revoke later).
    const oldest = [...resolved.keys()].find(key => key !== id && !isReferencedInDom(key));
    if (!oldest) break; // Active DOM references may temporarily exceed the soft cap.
    const stale = resolved.get(oldest);
    resolved.delete(oldest);
    blobCache.delete(oldest);
    if (stale) { try { URL.revokeObjectURL(stale); } catch { /* noop */ } }
  }
}
async function loadObjectUrl(id: string): Promise<string> {
  if (resolved.has(id)) return resolved.get(id)!;
  if (!resolving.has(id)) resolving.set(id, (async () => {
    let blob = await getLocalMediaBlob(id);
    if (!blob && cloudMediaFetcher) {
      try {
        blob = await cloudMediaFetcher(id);
        if (blob) {
          await putBlob(id, blob);
        }
      } catch (err) {
        console.warn('Cloud media fetcher failed for', id, err);
      }
    }
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    cacheResolved(id, url, blob);
    notify();
    return url;
  })().finally(() => resolving.delete(id)));
  return resolving.get(id)!;
}

export function resolveLocalImage(url: string): string {
  if (!url) return '';
  // Remote and already-materialised URLs are authoritative as-is. Extracting a
  // media_ filename out of a Storage/HTTPS URL and blanking `src` while a
  // local copy loads was the cause of permanent placeholders after re-login.
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  if (resolved.has(url)) return resolved.get(url)!;

  // Extract media ID if url is or contains a media_* reference
  const mediaIdMatch = url.match(/(media_[a-zA-Z0-9._-]+)/);
  const mediaId = mediaIdMatch ? mediaIdMatch[1] : (url.startsWith('media_') ? url : null);

  if (!mediaId) {
    return url;
  }

  if (resolved.has(mediaId)) {
    const res = resolved.get(mediaId)!;
    resolved.set(url, res);
    return res;
  }
  const cachedBlob = blobCache.get(mediaId);
  if (cachedBlob) {
    const fresh = URL.createObjectURL(cachedBlob);
    cacheResolved(mediaId, fresh, cachedBlob);
    resolved.set(url, fresh);
    return fresh;
  }

  // Rendering remains synchronous; subscribers refresh once the Blob is hydrated.
  void loadObjectUrl(mediaId).then(objUrl => {
    if (objUrl) {
      resolved.set(url, objUrl);
    }
  }).catch(() => {
    reportStorageFailure('The local image vault could not be read. Existing notes and images have not been deleted.');
  });
  return '';
}

const CLOUD_IMAGE_BUDGET = 40 * 1024 * 1024;

/** Compress large camera/scan images to a fast, cloud-friendly size. */
export async function compressImageFile(file: File | Blob, maxWidth = 1920, maxHeight = 1920, quality = 0.85): Promise<Blob> {
  const mime = inferImageMime(file, file instanceof File ? file.name : undefined);
  const normalised = file.type.toLowerCase() === mime ? file : new Blob([file], { type: mime });
  if (!mime.startsWith('image/') || mime === 'image/svg+xml' || mime === 'image/gif') {
    return normalised;
  }
  if (normalised.size <= 300 * 1024) {
    return normalised;
  }
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return normalised;
  }
  const decoded = await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(normalised);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
  if (!decoded) return normalised;
  let width = decoded.naturalWidth || decoded.width;
  let height = decoded.naturalHeight || decoded.height;
  if (width <= 0 || height <= 0) return normalised;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return normalised;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Progressive passes: preserve full quality for moderate files, step down
  // dimensions/quality only when the file is large or exceeds the cloud cap.
  const passes = normalised.size <= CLOUD_IMAGE_BUDGET
    ? [{ w: maxWidth, h: maxHeight, q: quality }]
    : [
      { w: maxWidth, h: maxHeight, q: quality },
      { w: 1600, h: 1600, q: 0.75 },
      { w: 1280, h: 1280, q: 0.6 },
    ];
  let best: Blob = normalised;
  for (const pass of passes) {
    let tw = width, th = height;
    if (tw > pass.w || th > pass.h) {
      if (tw / pass.w > th / pass.h) { th = Math.round((th * pass.w) / tw); tw = pass.w; }
      else { tw = Math.round((tw * pass.h) / th); th = pass.h; }
    }
    // Hard pixel budget: phone canvases/GPU memory can kill the tab when
    // decoding or drawing very large camera photos.
    const MAX_PIXELS = 8_000_000;
    if (tw * th > MAX_PIXELS) {
      const scale = Math.sqrt(MAX_PIXELS / (tw * th));
      tw = Math.max(1, Math.floor(tw * scale));
      th = Math.max(1, Math.floor(th * scale));
    }
    canvas.width = tw;
    canvas.height = th;
    ctx.drawImage(decoded, 0, 0, tw, th);
    const outputType = mime === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, outputType, pass.q));
    if (blob && blob.size < best.size) best = blob;
    if (best.size <= CLOUD_IMAGE_BUDGET && best.size <= normalised.size * 0.9) break;
  }
  return best;
}

export async function hydrateMedia(content: string): Promise<void> {
  // Real-time refreshes and the editor can submit the same large note many
  // times. Avoid creating promises for assets whose object URLs are already
  // resolved; missing assets are deliberately not cached so a later online
  // retry can still heal them.
  const pending = getMediaReferences(content).filter(id => !resolved.has(id));
  await mapWithConcurrency(pending, id => loadObjectUrl(id).then(() => undefined), 4);
}

/** Which media references can actually be shown right now (local vault only). */
export async function localMediaStatus(content: string): Promise<{ ready: string[]; missing: string[] }> {
  const ready: string[] = []; const missing: string[] = [];
  for (const id of getMediaReferences(content)) {
    (await getLocalMediaBlob(id) ? ready : missing).push(id);
  }
  return { ready, missing };
}

/** Replace embedded base64 only after its Blob transaction has committed. */
export async function sanitizeContentImages(content: string): Promise<string> {
  const dataUrlPattern = /data:image\/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+/g;
  const dataUrls = [...new Set(content.match(dataUrlPattern) || [])];
  if (!dataUrls.length) return content;
  // Register each unique image once, then replace all occurrences in one
  // pass. The old split/join loop copied the complete note once per image,
  // which became quadratic for large notes with several embedded photos.
  const replacements = new Map<string, string>();
  for (const dataUrl of dataUrls) replacements.set(dataUrl, await registerLocalImage(dataUrl));
  return content.replace(dataUrlPattern, match => replacements.get(match) || match);
}

/** One-time, idempotent migration of the legacy localStorage image cache into the IndexedDB vault. */
export async function initializeMediaVault(): Promise<void> {
  let legacyRaw: string | null = null;
  try { legacyRaw = localStorage.getItem('uninote_media_cache'); } catch { /* Continue with IndexedDB. */ }
  if (legacyRaw) {
    try {
      const legacy = JSON.parse(legacyRaw) as Record<string, string>;
      for (const [id, dataUrl] of Object.entries(legacy)) {
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) await putBlob(id, dataUrlToBlob(dataUrl));
      }
      if (localStorage.getItem('uninote_media_cache') === legacyRaw) localStorage.removeItem('uninote_media_cache');
    } catch { /* Keep the legacy copy if anything failed. */ }
  }
  // Migrate inline base64 images in local notes into Blobs without overwriting concurrent edits.
  const keys = listLocalKeys().filter(key => key === 'uninote_guest_notes' || key.startsWith('uninote_notes_'));
  for (const key of keys) {
    const raw = readLocalValue(key);
    if (!raw?.includes('data:image/')) continue;
    try {
      const notes = JSON.parse(raw);
      if (!Array.isArray(notes)) continue;
      for (const note of notes) for (const section of note.sections || []) {
        if (typeof section.content === 'string') section.content = await sanitizeContentImages(section.content);
      }
      if (readLocalValue(key) === raw) writeLocalValue(key, JSON.stringify(notes));
    } catch { /* Leave malformed data untouched. */ }
  }
}

export const getMediaCandidates = (cleanId: string): string[] => {
  if (!cleanId) return [];
  const trimmed = cleanId.trim();
  const candidates = new Set<string>([trimmed]);
  try { candidates.add(decodeURIComponent(trimmed)); } catch {}
  const yt = extractYouTubeId(trimmed);
  if (yt?.videoId) {
    candidates.add(yt.videoId); candidates.add(`v=${yt.videoId}`); candidates.add(`youtu.be/${yt.videoId}`);
  } else {
    const withoutQuery = trimmed.split('?')[0];
    if (/\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(withoutQuery)) candidates.add(withoutQuery);
  }
  return [...candidates].filter(candidate => candidate.length > 2);
};

// Local-first media vault; cloud backup lives in Supabase Storage (see supabase.ts).
export const ensurePermanentImageUrl = registerLocalImage;
export const migrateLocalMediaToPermanent = sanitizeContentImages;
