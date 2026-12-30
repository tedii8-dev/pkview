/**
 * Pk-Note cloud backend — Supabase (Postgres + Auth + private Storage).
 *
 * Implements the same exported surface that the legacy cloud adapter provided so the
 * editor, preview and local vault need no changes. Row Level Security scopes
 * every table and every `vault-media` object to `auth.uid()`; the client only
 * holds the public publishable key.
 *
 * Both image (`media_*`) and visual (`visual_*`) blobs are backed up in the
 * private `vault-media` bucket under `<uid>/<id>` with a `public.media` index
 * row, and hydrated back into their respective local IndexedDB vaults.
 */
import type { User as SupabaseAuthUser } from '@supabase/supabase-js';
import { getSupabase, isSupabaseConfigured } from './lib/supabaseClient';
import { accountItemsConflict, createAccountSync, type AccountCommitOutcome } from './lib/accountSync';
import { createWriteQueue, mergeVersions, timestampMs, version } from './lib/cloudSync';
import { mapWithConcurrency } from './lib/concurrency';
import { readLocalValue, writeLocalValue } from './lib/localPersistence';
import { setCloudWarning, clearCloudWarning, getCloudWarningKind, type CloudWarningKind } from './lib/cloudStatus';
import { getMediaReferences, promoteMediaContent } from './lib/mediaPromotion';
import { getVisualReferences, isVisualId, type VisualKind, type VisualSourceKind } from './lib/visualMarker';
import { canMoveFolder, collectFolderIds } from './lib/folderGraph';
import {
  getLocalMediaBlob, registerLocalBlob, sanitizeContentImages, blobToDataUrl,
  dataUrlToBlob, setCloudMediaFetcher,
} from './utils/mediaStore';
import { getLocalVisualRecord, matchesVisualIdDigest, setCloudVisualFetcher } from './lib/visualsStore';
import { loadGuestFolders, saveGuestFolders, loadGuestNotes, saveGuestNotes } from './demoData';
import { addToTrash, clearNoteDeletionGuard, isNoteDeleted, isNotePermanentlyDeleted, listTrash, markNoteDeleted, removeFromTrash } from './lib/trash';

export interface AuthUser {
  uid: string;
  email?: string;
  displayName?: string | null;
  photoURL?: string | null;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  level: number;
  createdAt: any;
  updatedAt?: any;
  deletedAt?: number;
}

export interface NoteSection { id: string; title: string; content: string }
export interface Note {
  id: string; folderId: string; title: string; sections: NoteSection[];
  createdAt: any; updatedAt?: any; deletedAt?: number; isLocalOnly?: boolean; isImported?: boolean;
  /** Internal outbox marker: an explicit restore may clear a cloud tombstone. */
  restoreRequested?: boolean;
  /** Internal outbox marker: delete the cloud row instead of upserting a tombstone. */
  permanentDeleteRequested?: boolean;
}

export const getTimestampMs = timestampMs;

let currentUser: AuthUser | null = null;

// Only real upload failures belong in the sync warning. An outbox ID whose
// Blob is absent locally can be cloud-only and must not keep a generic warning
// alive after the note outbox has drained.
const failedMediaUploads = new Map<string, Set<string>>();
const mediaFailureMessage = 'Some images or visuals could not upload. They remain safe in this browser; they will retry automatically when connected.';
const markMediaUploadFailed = (uid: string, id: string) => {
  const failures = failedMediaUploads.get(uid) || new Set<string>();
  failures.add(id);
  failedMediaUploads.set(uid, failures);
};
const clearMediaUploadFailure = (uid: string, id: string) => {
  const failures = failedMediaUploads.get(uid);
  failures?.delete(id);
  if (failures?.size === 0) failedMediaUploads.delete(uid);
};
function hasMediaUploadFailures(uid: string): boolean {
  const failures = failedMediaUploads.get(uid);
  if (!failures?.size) return false;
  // A failure is actionable only while its durable outbox entry exists. This
  // also prevents an old account/test session from keeping a warning alive
  // after the entry has been acknowledged or deliberately cleared.
  let pending: string[];
  try {
    const parsed = JSON.parse(readLocalValue(`uninote_media_outbox_${uid}`) || '[]');
    pending = Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch { return true; }
  for (const id of [...failures]) if (!pending.includes(id)) failures.delete(id);
  if (failures.size === 0) failedMediaUploads.delete(uid);
  return failures.size > 0;
}
const reportMediaUploadFailure = (uid: string) => {
  if (currentUser?.uid !== uid || getCloudWarningKind() === 'conflict') return;
  setCloudWarning(mediaFailureMessage, 'sync');
};
const clearMediaSyncWarningIfSettled = (uid: string) => {
  if (currentUser?.uid !== uid || hasMediaUploadFailures(uid)) return;
  let accountPending = true;
  try {
    const parsed = JSON.parse(readLocalValue(`uninote_outbox_${uid}`) || '[]');
    accountPending = !Array.isArray(parsed) || parsed.length > 0;
  } catch { /* Keep the warning if the outbox cannot be validated. */ }
  if (!accountPending) clearCloudWarning('sync');
};

const toAuthUser = (user: SupabaseAuthUser | null | undefined): AuthUser | null => {
  if (!user?.id) return null;
  const meta = (user.user_metadata || {}) as Record<string, any>;
  return {
    uid: user.id,
    email: user.email || (user as any).email,
    displayName: meta.full_name || meta.display_name || meta.name || (user.email ? user.email.split('@')[0] : 'Pk-Note User'),
    photoURL: meta.avatar_url || meta.picture || null,
  };
};

export const getCurrentUser = (): AuthUser | null => currentUser;
export const getSupabaseAuth = () => ({ get currentUser() { return currentUser; } });

export const withTimeout = <T>(promise: Promise<T>, ms: number = 15000, label: string = 'Operation'): Promise<T> => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise
      .then(res => { clearTimeout(timer); resolve(res); })
      .catch(err => { clearTimeout(timer); reject(err); });
  });
};

function check(error: { message?: string } | null, label: string): void {
  if (error) throw new Error(`${label}: ${error.message || 'request failed'}`);
}

export const observeAuth = (
  callback: (user: AuthUser | null) => void,
  error: (error: Error) => void,
): (() => void) => {
  if (!isSupabaseConfigured) {
    const next = null;
    currentUser = next;
    callback(next);
    return () => undefined;
  }
  let disposed = false;
  let authEvents = 0;
  const apply = (user: AuthUser | null, fromEvent = false) => {
    if (disposed) return;
    if (fromEvent) authEvents++;
    currentUser = user;
    callback(user);
  };
  const { data } = getSupabase().auth.onAuthStateChange((_event, session) => {
    apply(toAuthUser(session?.user), true);
  });
  // getSession resolves from the persisted session and also completes URL
  // token detection (email confirmation / PKCE) on first load. Ignore a slow
  // initial resolution if a newer auth event already established the user:
  // otherwise a stale session can flash the previous account's avatar/data.
  const eventsBeforeSession = authEvents;
  void getSupabase().auth.getSession().then(({ data: result }) => {
    if (authEvents === eventsBeforeSession) apply(toAuthUser(result.session?.user));
  }).catch(err => { if (!disposed) error(err instanceof Error ? err : new Error(String(err))); });
  return () => { disposed = true; data.subscription.unsubscribe(); };
};

export const signInWithEmail = async (email: string, password: string): Promise<AuthUser | null> => {
  const { data, error: err } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password });
  check(err, 'Sign in');
  const user = toAuthUser(data.user);
  currentUser = user;
  return user;
};

export const signUpWithEmail = async (email: string, password: string): Promise<AuthUser | null> => {
  const cleanEmail = email.trim();
  const { data, error: err } = await getSupabase().auth.signUp({
    email: cleanEmail,
    password,
    options: { data: { full_name: cleanEmail.split('@')[0] } },
  });
  check(err, 'Create account');
  // With email confirmation enabled, signUp returns a user but no session.
  const user = toAuthUser(data.user);
  if (data.session) {
    currentUser = user;
    return user;
  }
  return null;
};

export const logout = async (): Promise<void> => {
  const { error: err } = await getSupabase().auth.signOut();
  check(err, 'Sign out');
  currentUser = null;
};

/** Finishes session recovery on redirect; the auth observer owns UI transitions. */
export const completeRedirectSignIn = async (): Promise<{ user: AuthUser | null; error: string | null }> => {
  try {
    if (!isSupabaseConfigured) return { user: null, error: null };
    const { data } = await getSupabase().auth.getSession();
    const user = toAuthUser(data.session?.user);
    currentUser = user;
    return { user, error: null };
  } catch (err: any) {
    return { user: null, error: err?.message ? `Sign-in could not be completed: ${err.message}` : null };
  }
};

/** No user profile table exists in Supabase; identity lives in auth.users. */
export const registerUserDoc = async (..._args: any[]): Promise<boolean> => true;

/* -------------------------- Row conversion -------------------------- */

type FolderRow = {
  id: string; user_id: string; name: string; parent_id: string | null; level: number;
  created_at: number | string; updated_at: number | string; deleted_at: number | string | null;
};
type NoteRow = {
  id: string; user_id: string; folder_id: string; title: string; sections: NoteSection[];
  created_at: number | string; updated_at: number | string; deleted_at: number | string | null;
};
type MediaRow = {
  user_id: string; id: string; filename: string | null; mime: string; size: number;
  storage_path: string; updated_at: number;
  kind?: string | null; source_kind?: string | null; title?: string | null;
};

/** Convert bigint milliseconds (including PostgREST string output), ISO dates,
 * and legacy Firestore values without inventing a fresh version on a read. */
const num = (value: any, fallback = 0): number => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (value instanceof Date) {
    const parsed = value.getTime();
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof value?.toMillis === 'function') return num(value.toMillis(), fallback);
  if (typeof value?.seconds === 'number') return value.seconds * 1000 + (value.nanoseconds || 0) / 1e6;
  return fallback;
};

// A malformed cloud version must never look older than a valid local edit and
// get overwritten. Fail before the upsert and leave the durable outbox intact.
const cloudNum = (value: any): number => {
  const parsed = num(value, Number.NaN);
  if (!Number.isFinite(parsed)) throw new Error('Cloud row has an invalid timestamp; local changes remain staged.');
  return parsed;
};

const folderFromRow = (row: FolderRow): Folder => ({
  id: row.id,
  name: row.name,
  parentId: row.parent_id || null,
  level: num(row.level, 1),
  createdAt: cloudNum(row.created_at),
  updatedAt: cloudNum(row.updated_at),
  ...(row.deleted_at != null ? { deletedAt: cloudNum(row.deleted_at) } : {}),
});

const folderToRow = (uid: string, folder: Folder) => ({
  id: folder.id,
  user_id: uid,
  name: (folder.name.trim() || 'Untitled Folder').slice(0, 200),
  parent_id: folder.parentId || null,
  level: folder.level || 1,
  created_at: num(folder.createdAt, num(folder.updatedAt)),
  updated_at: num(folder.updatedAt, num(folder.createdAt)),
  deleted_at: folder.deletedAt != null ? num(folder.deletedAt) : null,
});

const noteFromRow = (row: NoteRow): Note => ({
  id: row.id,
  folderId: row.folder_id || 'general',
  title: row.title || 'Untitled Note',
  sections: Array.isArray(row.sections) && row.sections.length ? row.sections : [{ id: 's1', title: 'Introduction', content: '' }],
  createdAt: cloudNum(row.created_at),
  updatedAt: cloudNum(row.updated_at),
  ...(row.deleted_at != null ? { deletedAt: cloudNum(row.deleted_at) } : {}),
});

const noteToRow = (uid: string, note: Note) => ({
  id: note.id,
  user_id: uid,
  folder_id: note.folderId || 'general',
  title: (note.title || 'Untitled Note').slice(0, 300),
  sections: note.sections || [],
  created_at: num(note.createdAt, num(note.updatedAt)),
  updated_at: num(note.updatedAt, num(note.createdAt)),
  deleted_at: note.deletedAt != null ? num(note.deletedAt) : null,
});

/* --------------------- Shared in-flight read dedupe --------------------- */

const inFlightReads = new Map<string, Promise<unknown>>();
function dedupeRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const existing = inFlightReads.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = read().finally(() => { if (inFlightReads.get(key) === promise) inFlightReads.delete(key); });
  inFlightReads.set(key, promise as Promise<unknown>);
  return promise;
}

function assertOwner(uid: string) {
  if (!currentUser || currentUser.uid !== uid) throw new Error('Account changed. Cloud operation paused; local data retained.');
}

type Kind = 'notes' | 'folders';
type Item = Note | Folder;

/* ---------------------- Account sync + outbox ---------------------- */

const commitAccount = async (uid: string, kind: Kind, data: Item): Promise<AccountCommitOutcome> => {
  assertOwner(uid);
  const table = kind;
  const sb = getSupabase();
  // A permanent delete is a distinct durable outbox operation. Do not turn
  // it into an upsert (which would leave a restorable cloud tombstone).
  if (kind === 'notes' && (data as Note).permanentDeleteRequested) {
    const { error: deleteErr } = await sb.from('notes').delete().eq('id', data.id).eq('user_id', uid);
    check(deleteErr, 'Permanently delete note');
    return { data: { ...data, deletedAt: (data as Note).deletedAt || Date.now() } as Note, conflict: false };
  }
  const { data: remoteRow, error: readErr } = await sb
    .from(table).select('*').eq('id', data.id).eq('user_id', uid).maybeSingle();
  check(readErr, `Read ${kind}`);
  const remote = remoteRow ? (kind === 'notes' ? noteFromRow(remoteRow as NoteRow) : folderFromRow(remoteRow as FolderRow)) : null;
  const row = kind === 'notes' ? noteToRow(uid, data as Note) : folderToRow(uid, data as Folder);
  const intended = kind === 'notes'
    ? noteFromRow({ ...row } as NoteRow)
    : folderFromRow({ ...row } as FolderRow);
  // Conflict rule matches the former Firestore transaction: tombstones and
  // newer cloud versions are never overwritten by stale local edits. The
  // explicit restore marker is the only exception for clearing a tombstone.
  const restoring = kind === 'notes' && Boolean((data as Note).restoreRequested) && data.deletedAt == null;
  if (remote && ((remote.deletedAt != null && !restoring)
    || (version(remote) > version(data) && !(restoring && remote.deletedAt != null)))) {
    // The guard, rather than a JSON timestamp comparison, knows that cloud
    // won. Compare normalized rows so timestamp-only responses, client flags,
    // and default section handling are not false conflicts.
    return { data: remote, conflict: accountItemsConflict(remote, intended) };
  }
  if (kind === 'notes') {
    const { data: savedRow, error: writeErr } = await sb.from('notes').upsert(row as ReturnType<typeof noteToRow>, { onConflict: 'id' }).select('*').single();
    check(writeErr, 'Save notes');
    const saved = noteFromRow(savedRow as NoteRow);
    // Also guard a concurrent write after the read. Compare against the same
    // normalized representation so empty-section/default handling is not a
    // false conflict.
    return { data: saved, conflict: accountItemsConflict(saved, intended) };
  }
  const { data: savedRow, error: writeErr } = await sb.from('folders').upsert(row as ReturnType<typeof folderToRow>, { onConflict: 'id' }).select('*').single();
  check(writeErr, 'Save folders');
  const saved = folderFromRow(savedRow as FolderRow);
  return { data: saved, conflict: accountItemsConflict(saved, intended) };
};

const isBackupObject = (value: any): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Reconciliation is allowed to ignore timestamp *differences*, but not to
// guess what a malformed timestamp means. Validate every supplied timestamp
// before using the row converters' legacy fallbacks; otherwise a bad cloud
// timestamp could normalize to the same content and incorrectly clear a
// recovery warning. A missing createdAt/updatedAt pair is valid when the other
// one supplies the fallback used by noteToRow/folderToRow.
const validBackupTimestamp = (value: any) => Number.isFinite(num(value, Number.NaN));
const validBackupVersion = (value: Record<string, any>) => {
  const hasCreated = value.createdAt != null && value.createdAt !== '';
  const hasUpdated = value.updatedAt != null && value.updatedAt !== '';
  return (hasCreated || hasUpdated)
    && (!hasCreated || validBackupTimestamp(value.createdAt))
    && (!hasUpdated || validBackupTimestamp(value.updatedAt))
    && (value.deletedAt == null || validBackupTimestamp(value.deletedAt));
};
const validBackupSections = (sections: any) => Array.isArray(sections)
  && sections.every((section: any) => isBackupObject(section) && typeof section.content === 'string');

const isConflictBackupResolved = (uid: string, record: any): boolean => {
  if (!record || (record.kind !== 'notes' && record.kind !== 'folders')) return false;
  const original = record.original;
  const cloud = record.cloud;
  if (!isBackupObject(original) || !isBackupObject(cloud)
    || typeof original.id !== 'string' || original.id !== cloud.id
    || !validBackupVersion(original) || !validBackupVersion(cloud)) return false;
  if (record.kind === 'notes') {
    if (typeof original.title !== 'string' || typeof cloud.title !== 'string'
      || original.folderId != null && typeof original.folderId !== 'string'
      || cloud.folderId != null && typeof cloud.folderId !== 'string'
      || !validBackupSections(original.sections) || !validBackupSections(cloud.sections)) return false;
    const originalRow = noteToRow(uid, original as Note);
    const cloudRow = noteToRow(uid, cloud as Note);
    return !accountItemsConflict(noteFromRow(cloudRow as NoteRow), noteFromRow(originalRow as NoteRow));
  }
  if (typeof original.name !== 'string' || typeof cloud.name !== 'string'
    || original.parentId != null && typeof original.parentId !== 'string'
    || cloud.parentId != null && typeof cloud.parentId !== 'string'
    || original.level != null && !Number.isFinite(num(original.level, Number.NaN))
    || cloud.level != null && !Number.isFinite(num(cloud.level, Number.NaN))) return false;
  const originalRow = folderToRow(uid, original as Folder);
  const cloudRow = folderToRow(uid, cloud as Folder);
  return !accountItemsConflict(folderFromRow(cloudRow as FolderRow), folderFromRow(originalRow as FolderRow));
};

const accountSync = createAccountSync({
  read: readLocalValue,
  write: writeLocalValue,
  assertOwner,
  warn: (message: string | null, kind: CloudWarningKind = 'other') => {
    if (message) setCloudWarning(message, kind);
    else if (kind === 'sync' && currentUser && hasMediaUploadFailures(currentUser.uid)) {
      // A note acknowledgement must not hide a failed blob upload.
      reportMediaUploadFailure(currentUser.uid);
    } else clearCloudWarning(kind);
  },
  async prepare(uid, kind, data) {
    if (kind === 'notes' && data.deletedAt == null) {
      // Sanitize inline data URLs into durable local blobs BEFORE committing
      // the note, but never await large cloud blob uploads inside the note
      // write lane: a 40 MB photo would time out the 15 s note commit even
      // though the upload queue eventually succeeds. Blobs are staged in the
      // media outbox and drained concurrently by retryAccountSync.
      data.sections = await Promise.all((data as Note).sections.map(async section => ({
        ...section,
        content: await sanitizeContentImages(section.content),
      })));
      const ids = [...new Set((data as Note).sections.flatMap(section =>
        [...getMediaReferences(section.content), ...getVisualReferences(section.content)]))];
      for (const id of ids) {
        try {
          const task = isVisualId(id) ? uploadVaultVisual(uid, id) : uploadVaultImage(uid, id);
          void task.catch(() => reportMediaUploadFailure(uid));
        } catch { /* stays staged for retry */ }
      }
    }
    return data;
  },
  commit: async (uid, kind, data) => (await commitAccount(uid, kind, data as Item)).data,
  commitWithOutcome: commitAccount,
  isConflictBackupResolved,
  cache(uid, kind, data) {
    if (kind === 'notes') saveGuestNotes(mergeVersions(loadGuestNotes(uid), [data as Note]), uid);
    else saveGuestFolders(mergeVersions(loadGuestFolders(uid), [data as Folder]), uid);
  },
});
const stageWrite = accountSync.stage;
const commitStaged = accountSync.commit;
const mergeWithOutbox = accountSync.merge;

/** Acknowledge conflict warnings only after the UI has initiated a download.
 * The archived original/cloud records are retained for recovery. */
export const acknowledgeConflictBackups = (uid: string): boolean => accountSync.acknowledgeConflicts(uid);

/** Read the local account snapshot even when the cloud is offline. Pending
 * writes are part of that snapshot; returning only the cache can hide them. */
function localWithOutbox(uid: string, kind: 'notes'): Note[];
function localWithOutbox(uid: string, kind: 'folders'): Folder[];
function localWithOutbox(uid: string, kind: Kind): Item[] {
  const local: Item[] = kind === 'notes' ? loadGuestNotes(uid) : loadGuestFolders(uid);
  try {
    const merged = mergeWithOutbox(uid, kind, local, []);
    if (kind === 'notes') saveGuestNotes(merged as Note[], uid);
    else saveGuestFolders(merged as Folder[], uid);
    return merged;
  } catch {
    // A malformed outbox must not make the local notes unreadable.
    return local;
  }
}

/** Promote both image and visual ID references without rewriting note content. */
export async function promoteVaultContent(content: string, upload: (id: string) => Promise<string>): Promise<string> {
  const ids = [...new Set([...getMediaReferences(content), ...getVisualReferences(content)])];
  for (const id of ids) await upload(id);
  return content;
}

/* -------------------------- Folder operations -------------------------- */

export const getAllFolders = (userId: string): Promise<Folder[]> => dedupeRead(`folders:${userId}`, async (): Promise<Folder[]> => {
  try {
    assertOwner(userId);
    const { data: rows, error } = await withTimeout(
      Promise.resolve(getSupabase().from('folders').select('*').eq('user_id', userId)), 15000, 'getAllFolders');
    check(error, 'Load folders');
    const cloud = (rows || []).map(row => folderFromRow(row as FolderRow));
    const merged = mergeWithOutbox(userId, 'folders', loadGuestFolders(userId), cloud);
    saveGuestFolders(merged, userId);
    // A successful read proves the connection is back: clear only a stale
    // refresh warning, never a separate media-health or sync warning.
    clearCloudWarning('refresh');
    return merged;
  } catch {
    // Only the active account may read its local cache. Never leak a previous
    // user's cached folders after sign-out or an account switch.
    if (currentUser?.uid !== userId) return [];
    setCloudWarning('Connection is weak — showing your saved folders. Everything is safe on this device and will sync automatically when the connection returns.', 'refresh');
    return localWithOutbox(userId, 'folders');
  }
});

export const createFolder = async (userId: string, name: string, parentId: string | null, level: number): Promise<Folder> =>
  saveFolderDirect(userId, { id: `folder_${crypto.randomUUID()}`, name, parentId, level, createdAt: Date.now() });

export const renameFolder = async (userId: string, folderId: string, newName: string): Promise<void> => {
  const folder = loadGuestFolders(userId).find(item => item.id === folderId);
  if (!folder) throw new Error('Folder not found');
  await saveFolderDirect(userId, { ...folder, name: newName });
};

export const moveFolder = async (userId: string, folderId: string, newParentId: string | null, newLevel: number): Promise<void> => {
  const folders = loadGuestFolders(userId);
  if (!canMoveFolder(folders, folderId, newParentId)) throw new Error('Invalid folder move: cycle or missing parent');
  await saveFolderDirect(userId, { ...folders.find(item => item.id === folderId)!, parentId: newParentId, level: newLevel });
};

export const deleteFolderRecursive = async (userId: string, folderId: string): Promise<void> => {
  assertOwner(userId);
  const sb = getSupabase();
  let cloudFolders: Folder[] = [];
  let cloudNotes: Note[] = [];
  try {
    const [folderRes, noteRes] = await withTimeout((async () => Promise.all([
      await sb.from('folders').select('*').eq('user_id', userId),
      await sb.from('notes').select('*').eq('user_id', userId),
    ] as const))(), 15000, 'Read folder subtree');
    check(folderRes.error, 'Read folders'); check(noteRes.error, 'Read notes');
    cloudFolders = (folderRes.data || []).map(row => folderFromRow(row as FolderRow));
    cloudNotes = (noteRes.data || []).map(row => noteFromRow(row as NoteRow));
  } catch (error) {
    if (currentUser?.uid !== userId) throw error;
    setCloudWarning('Cloud folder data is unavailable. The known local subtree was deleted; it will retry automatically when connected.', 'sync');
  }
  const localFolders = loadGuestFolders(userId);
  const localNotes = loadGuestNotes(userId);
  const folders = mergeWithOutbox(userId, 'folders', localFolders, cloudFolders);
  const notes = mergeWithOutbox(userId, 'notes', localNotes, cloudNotes);
  const tree = new Map<string, Folder>();
  [...cloudFolders, ...folders, ...localFolders].forEach(folder => tree.set(folder.id, folder));
  const ids = collectFolderIds([...tree.values()], folderId);
  const now = Date.now();
  const deletions: { kind: Kind; data: Item }[] = [
    ...notes.filter(note => ids.has(note.folderId)).map(note => ({ kind: 'notes' as const, data: { ...note, updatedAt: Math.max(now, version(note) + 1), deletedAt: now } })),
    ...folders.filter(folder => ids.has(folder.id)).map(folder => ({ kind: 'folders' as const, data: { ...folder, updatedAt: Math.max(now, version(folder) + 1), deletedAt: now } })),
  ];
  // Keep trash copies for direct API callers as well as the App caller. This
  // makes late editor flushes safe after both note and recursive deletes.
  for (const note of notes.filter(note => ids.has(note.folderId))) addToTrash(userId, note, now);
  // Stage every known tombstone before attempting any network write.
  for (const entry of deletions) stageWrite(userId, entry.kind, entry.data);
  saveGuestNotes(localNotes.filter(note => !ids.has(note.folderId)), userId);
  saveGuestFolders(localFolders.filter(folder => !ids.has(folder.id)), userId);
  try {
    await withTimeout(Promise.all(deletions.map(entry => commitStaged(userId, entry.kind, entry.data))), 15000, 'Delete folder subtree');
  } catch (error) {
    if (currentUser?.uid !== userId) throw error;
    setCloudWarning('Cloud folder deletion is pending. Known local items were removed; it will retry automatically when connected.', 'sync');
  }
};

/* --------------------------- Note operations --------------------------- */

export const getAllNotes = (userId: string): Promise<Note[]> => dedupeRead(`notes:${userId}`, async (): Promise<Note[]> => {
  try {
    assertOwner(userId);
    const { data: rows, error } = await withTimeout(
      Promise.resolve(getSupabase().from('notes').select('*').eq('user_id', userId)), 15000, 'getAllNotes');
    check(error, 'Load notes');
    const cloud = (rows || []).map(row => noteFromRow(row as NoteRow));
    const merged = mergeWithOutbox(userId, 'notes', loadGuestNotes(userId), cloud);
    saveGuestNotes(merged, userId);
    // A successful read proves the connection is back: clear only a stale
    // refresh warning, never a separate media-health or sync warning.
    clearCloudWarning('refresh');
    return merged;
  } catch {
    // Only the active account may read its local cache. Never leak a previous
    // user's cached notes after sign-out or an account switch.
    if (currentUser?.uid !== userId) return [];
    setCloudWarning('Connection is weak — showing your saved notes. Everything is safe on this device and will sync automatically when the connection returns.', 'refresh');
    return localWithOutbox(userId, 'notes');
  }
});

export const getNotes = async (userId: string, folderId: string): Promise<Note[]> =>
  (await getAllNotes(userId))
    .filter(note => note.folderId === folderId)
    .sort((a, b) => getTimestampMs(a.createdAt) - getTimestampMs(b.createdAt));

export const createNote = async (userId: string, folderId: string, title: string, sections?: NoteSection[]): Promise<Note> =>
  saveNoteDirect(userId, { id: `note_${crypto.randomUUID()}`, folderId: folderId || 'general', title, sections: sections?.length ? sections : [{ id: 's1', title: 'Introduction', content: '' }], createdAt: Date.now() });

const stageNote = (userId: string, note: Note, restore = false): Note => {
  assertOwner(userId);
  const current = loadGuestNotes(userId);
  const existing = current.find(n => n.id === note.id);
  const { restoreRequested: _previousRestore, ...base } = note;
  const explicitRestore = restore || Boolean(note.restoreRequested || existing?.restoreRequested);
  // A late editor flush must not resurrect a deleted note. The ID-only guard
  // outlives Trash expiry and permanent deletion; only an explicit soft
  // restore can clear it.
  const permanentlyDeleted = isNotePermanentlyDeleted(userId, note.id);
  if (permanentlyDeleted && !note.permanentDeleteRequested) {
    throw new Error('Note was permanently deleted and cannot be restored.');
  }
  if (explicitRestore && !permanentlyDeleted) clearNoteDeletionGuard(userId, note.id);
  if (note.deletedAt == null && !explicitRestore && isNoteDeleted(userId, note.id)) {
    throw new Error('Note is deleted. Restore it from Trash before editing.');
  }
  const targetVersion = Math.max(Date.now(), version(note) + 1, (version(existing || note)) + 1);
  // Keep an outstanding offline restore alive across subsequent edits. A new
  // tombstone supersedes it; an explicit restore opts back in.
  const keepRestore = note.deletedAt == null && explicitRestore;
  const data: Note = {
    ...base, title: (note.title || 'Untitled Note').slice(0, 300), updatedAt: targetVersion,
    isLocalOnly: false, isImported: false, ...(keepRestore ? { restoreRequested: true } : {}),
  };
  stageWrite(userId, 'notes', data);
  saveGuestNotes([data, ...current.filter(n => n.id !== note.id)], userId);
  return data;
};

/** Stage without waiting for a network; useful for bulk guest migration. */
export const stageNoteForSync = (userId: string, note: Note): Note => stageNote(userId, note);

export const saveNoteDirect = async (userId: string, note: Note, options: { restore?: boolean } = {}): Promise<Note> => {
  const data = stageNote(userId, note, options.restore);
  // Large notes (images + code + Markdown) can take longer than 15 s on slow
  // mobile uplinks. The local mirror + outbox are already durable, so a cloud
  // failure is reported as pending rather than discarding the local result.
  try {
    return await withTimeout(commitStaged(userId, 'notes', data) as Promise<Note>, 30000, 'saveNoteDirect');
  } catch (error) {
    if (currentUser?.uid !== userId) throw error;
    setCloudWarning('Cloud sync is pending. The note is saved in this browser; it will retry automatically when connected.', 'sync');
    return data;
  }
};

const stageFolder = (userId: string, folder: Folder): Folder => {
  assertOwner(userId);
  const current = loadGuestFolders(userId);
  const data: Folder = { ...folder, name: (folder.name.trim() || 'Untitled Folder').slice(0, 200), parentId: folder.parentId || null, updatedAt: Math.max(Date.now(), version(folder), version(current.find(f => f.id === folder.id) || folder) + 1) };
  stageWrite(userId, 'folders', data);
  saveGuestFolders([...current.filter(f => f.id !== folder.id), data], userId);
  return data;
};

/** Stage a folder without waiting for a network; useful for bulk migration. */
export const stageFolderForSync = (userId: string, folder: Folder): Folder => stageFolder(userId, folder);

export const saveFolderDirect = async (userId: string, folder: Folder): Promise<Folder> => {
  const data = stageFolder(userId, folder);
  try {
    return await withTimeout(commitStaged(userId, 'folders', data) as Promise<Folder>, 15000, 'saveFolderDirect');
  } catch (error) {
    if (currentUser?.uid !== userId) throw error;
    setCloudWarning('Cloud sync is pending. The folder is saved in this browser; it will retry automatically when connected.', 'sync');
    return data;
  }
};

/** Restore locally first; the outbox marker lets a later retry clear a tombstone. */
export const restoreDeletedNote = async (userId: string, note: Note): Promise<Note> => {
  const clean: Note = { ...note, updatedAt: Math.max(Date.now(), version(note) + 1), isLocalOnly: false, isImported: false };
  delete (clean as any).deletedAt;
  const restored = await saveNoteDirect(userId, clean, { restore: true });
  clearNoteDeletionGuard(userId, note.id);
  removeFromTrash(userId, note.id);
  return restored;
};

export const updateNote = async (userId: string, noteId: string, data: Partial<Note>): Promise<void> => {
  const note = loadGuestNotes(userId).find(n => n.id === noteId);
  if (!note) throw new Error('Note not found in account cache');
  await saveNoteDirect(userId, { ...note, ...data });
};

export const deleteNote = async (userId: string, noteId: string): Promise<void> => {
  const current = loadGuestNotes(userId);
  const note = current.find(n => n.id === noteId);
  const tombstone = stageNote(userId, {
    ...(note || { id: noteId, title: 'Deleted note', folderId: 'general', sections: [], createdAt: Date.now() }),
    updatedAt: Math.max(Date.now(), version(note || { id: noteId }) + 1), deletedAt: Date.now(),
  } as Note);
  // Keep a durable local tombstone even after the cloud acknowledgement clears
  // the outbox. This also blocks late editor flushes from resurrecting it.
  addToTrash(userId, note || tombstone, tombstone.deletedAt);
  saveGuestNotes(current.filter(n => n.id !== noteId), userId);
  try {
    await withTimeout(commitStaged(userId, 'notes', tombstone), 15000, 'deleteNote');
  } catch (error) {
    if (currentUser?.uid !== userId) throw error;
    setCloudWarning('Cloud delete is pending. The note is removed in this browser; it will retry automatically when connected.', 'sync');
  }
};

/** Permanently remove a note locally and from its owner's cloud row. If the
 * network is unavailable, the durable purge stays in the outbox and is retried
 * by retryAccountSync; the ID-only guard prevents stale editor writes. */
export const permanentlyDeleteNote = async (userId: string, noteId: string): Promise<'deleted' | 'pending'> => {
  assertOwner(userId);
  const current = loadGuestNotes(userId);
  const base = current.find(note => note.id === noteId)
    || listTrash(userId).find(entry => entry.note.id === noteId)?.note
    || { id: noteId, folderId: 'general', title: 'Deleted note', sections: [], createdAt: Date.now() } as Note;
  const now = Date.now();
  markNoteDeleted(userId, noteId, now, true);
  const purge = stageNote(userId, {
    ...base,
    sections: [],
    updatedAt: Math.max(now, version(base) + 1),
    deletedAt: now,
    permanentDeleteRequested: true,
  } as Note);
  // Stage first, then remove the visible local copy. A failed network request
  // therefore cannot leave a note looking permanently deleted in the UI while
  // losing the durable operation needed to finish it later.
  saveGuestNotes(current.filter(note => note.id !== noteId), userId);
  removeFromTrash(userId, noteId);
  try {
    await withTimeout(commitStaged(userId, 'notes', purge) as Promise<unknown>, 15000, 'permanentlyDeleteNote');
    return 'deleted';
  } catch (error) {
    if (currentUser?.uid !== userId) throw error;
    setCloudWarning('Permanent deletion is pending. The note was removed from this browser; it will finish automatically when connected.', 'sync');
    return 'pending';
  }
};

export const getNote = async (userId: string, noteId: string): Promise<Note | null> =>
  (await getAllNotes(userId)).find(note => note.id === noteId) || null;

/** Supabase Realtime with an automatic polling fallback for restricted networks. */
function subscribeTable(
  uid: string, table: 'folders' | 'notes', load: () => Promise<void>, callback: () => void,
): () => void {
  let alive = true;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const refresh = () => {
    if (!alive || busy || typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    busy = true;
    void load().then(() => { if (alive) callback(); }).catch(() => undefined)
      .finally(() => { busy = false; });
  };
  const startPolling = () => { if (alive && !timer) timer = setInterval(refresh, 20000); };
  const stopPolling = () => { if (timer) { clearInterval(timer); timer = null; } };
  let channel: any = null;
  try {
    channel = getSupabase().channel(`pk-${uid}-${table}`)
      .on('postgres_changes', { event: '*', schema: 'public', table, filter: `user_id=eq.${uid}` }, refresh)
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') stopPolling();
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') startPolling();
      });
  } catch { /* Realtime unavailable: polling below covers updates. */ }
  startPolling();
  if (typeof window !== 'undefined') window.addEventListener('focus', refresh);
  return () => {
    alive = false;
    stopPolling();
    if (channel) { try { void getSupabase().removeChannel(channel); } catch { /* noop */ } }
    if (typeof window !== 'undefined') window.removeEventListener('focus', refresh);
  };
}

export const subscribeFolders = (userId: string, callback: (folders: Folder[]) => void): (() => void) =>
  subscribeTable(userId, 'folders', async () => { await getAllFolders(userId); }, () => callback(localWithOutbox(userId, 'folders')));

export const subscribeNotes = (userId: string, callback: (notes: Note[]) => void): (() => void) =>
  subscribeTable(userId, 'notes', async () => { await getAllNotes(userId); }, () => callback(localWithOutbox(userId, 'notes')));

/* ------------------- Private Storage + media index ------------------- */

export const VAULT_BUCKET = 'vault-media';
// The private bucket allows 50 MB per object; leave headroom for request
// overhead while keeping one consistent client-side ceiling.
const MAX_UPLOAD_BYTES = 45 * 1024 * 1024;
const enqueueBlobUpload = createWriteQueue();
const mediaReceiptsKey = (uid: string) => `uninote_media_receipts_${uid}`;
const mediaOutboxKey = (uid: string) => `uninote_media_outbox_${uid}`;
const readMediaMap = (key: string): Record<string, string> => { try { return JSON.parse(readLocalValue(key) || '{}'); } catch { return {}; } };
const readMediaOutbox = (uid: string): string[] => { try { const v = JSON.parse(readLocalValue(mediaOutboxKey(uid)) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };
const stageMedia = (uid: string, id: string) => { const box = readMediaOutbox(uid); if (!box.includes(id)) writeLocalValue(mediaOutboxKey(uid), JSON.stringify([...box, id])); };
const settleMedia = (uid: string, id: string) => writeLocalValue(mediaOutboxKey(uid), JSON.stringify(readMediaOutbox(uid).filter(x => x !== id)));
export const pendingMediaUploads = (uid: string): string[] => readMediaOutbox(uid);

export interface CloudBlobMeta {
  blob: Blob;
  mime: string;
  filename?: string;
  kind?: VisualKind | null;
  sourceKind?: VisualSourceKind | null;
  title?: string | null;
}

const readLocalVaultBlob = async (id: string): Promise<CloudBlobMeta | null> => {
  if (isVisualId(id)) {
    const rec = await getLocalVisualRecord(id);
    return rec ? { blob: rec.blob, mime: rec.mime, filename: rec.filename, kind: rec.kind, sourceKind: rec.sourceKind, title: rec.title } : null;
  }
  const blob = await getLocalMediaBlob(id);
  return blob ? { blob, mime: blob.type || 'image/png' } : null;
};

/** Upload one local image/visual blob to Supabase Storage + media index (idempotent). */
export async function uploadVaultBlob(uid: string, id: string, meta?: Partial<CloudBlobMeta>): Promise<string> {
  if (isVisualId(id)) id = id.toLowerCase();
  if (!isVisualId(id) && !/^media_[a-zA-Z0-9._-]+$/.test(id)) throw new Error('Invalid vault blob ID');
  const settled = () => {
    clearMediaUploadFailure(uid, id);
    clearMediaSyncWarningIfSettled(uid);
  };
  const receipt = readMediaMap(mediaReceiptsKey(uid))[id];
  if (receipt) {
    // Heal a crash between writing the receipt and removing the outbox ID.
    settleMedia(uid, id);
    settled();
    return id;
  }
  try {
    const result = await enqueueBlobUpload(`${uid}/${id}`, async () => {
      assertOwner(uid);
      if (readMediaMap(mediaReceiptsKey(uid))[id]) {
        settleMedia(uid, id);
        return id;
      }
      stageMedia(uid, id);
      const local = await readLocalVaultBlob(id);
      if (!local && !meta?.blob) {
        // Blob lives on another device only; keep staged for retry, never block
        // the note or mislabel this unavailable local copy as an upload error.
        console.warn('Vault blob not present in this browser; cloud backup stays staged:', id);
        return id;
      }
      const blob = meta?.blob || local!.blob;
      if (blob.size > MAX_UPLOAD_BYTES) throw new Error('Blob exceeds the 45 MB cloud upload limit');
      if (isVisualId(id) && !(await matchesVisualIdDigest(blob, id))) {
        // A legacy/repaired local record may have different bytes under an old
        // ID. Never overwrite the cloud's original object with those bytes.
        stageMedia(uid, id);
        throw new Error('Visual bytes do not match the original content hash; refusing to re-upload repaired bytes under that ID.');
      }
      const mime = (meta?.mime || local?.mime || blob.type || 'application/octet-stream').toLowerCase();
      const storagePath = `${uid}/${id}`;
      const sb = getSupabase();
      const { error: uploadErr } = await sb.storage.from(VAULT_BUCKET).upload(storagePath, blob, {
        upsert: true,
        contentType: mime,
        cacheControl: '3600',
      });
      check(uploadErr, 'Upload vault blob');
      const row: MediaRow = {
        user_id: uid,
        id,
        filename: meta?.filename || local?.filename || '',
        mime,
        size: blob.size,
        storage_path: storagePath,
        updated_at: Date.now(),
        kind: meta?.kind ?? local?.kind ?? (isVisualId(id) ? 'diagram' : null),
        source_kind: meta?.sourceKind ?? local?.sourceKind ?? (isVisualId(id) ? 'html' : null),
        title: meta?.title ?? local?.title ?? null,
      };
      const { error: indexErr } = await sb.from('media').upsert(row, { onConflict: 'user_id,id' });
      check(indexErr, 'Index vault blob');
      writeLocalValue(mediaReceiptsKey(uid), JSON.stringify({ ...readMediaMap(mediaReceiptsKey(uid)), [id]: 'supabase' }));
      settleMedia(uid, id);
      return id;
    });
    settled();
    return result;
  } catch (error) {
    markMediaUploadFailed(uid, id);
    reportMediaUploadFailure(uid);
    throw error;
  }
}

export const uploadVaultImage = (uid: string, id: string): Promise<string> => uploadVaultBlob(uid, id);
export const uploadVaultVisual = (uid: string, id: string, meta?: Partial<CloudBlobMeta>): Promise<string> => uploadVaultBlob(uid, id, meta);

export const uploadImageFile = async (userId: string, file: File | Blob, filename?: string): Promise<string> => {
  const id = await registerLocalBlob(file, filename);
  if (!userId || userId === 'guest' || userId === 'guest_user') return id;
  try { return await uploadVaultImage(userId, id); }
  catch { reportMediaUploadFailure(userId); return id; }
};

/** Fetch a cloud blob by id and hydrate it into the appropriate local vault. */
export async function fetchVaultBlobFromCloud(uid: string, id: string): Promise<CloudBlobMeta | null> {
  try {
    if (isVisualId(id)) id = id.toLowerCase();
    if (!isVisualId(id) && !/^media_[a-zA-Z0-9._-]+$/.test(id)) return null;
    if (!currentUser || currentUser.uid !== uid || !isSupabaseConfigured) return null;
    const sb = getSupabase();
    const { data: row, error } = await sb.from('media').select('*')
      .eq('user_id', uid).eq('id', id).maybeSingle();
    check(error, 'Read media index');
    if (!row) return null;
    const typed = row as MediaRow;
    // The index row is owner-scoped by PostgREST, but its path is data too.
    // Never follow a crafted row to another account's Storage prefix.
    if (typed.storage_path !== `${uid}/${id}`) {
      console.warn('Vault media path does not match its owner and ID; download refused for', id);
      return null;
    }
    const { data, error: dlErr } = await sb.storage.from(VAULT_BUCKET).download(typed.storage_path);
    check(dlErr, 'Download vault blob');
    if (!data) return null;
    // slice() preserves bytes across Blob realms and sets the indexed MIME
    // without stringifying a foreign Blob (jsdom/Node interop).
    const blob = data.type === typed.mime ? data : data.slice(0, data.size, typed.mime);
    if (isVisualId(id) && !(await matchesVisualIdDigest(blob, id))) {
      // Do not acknowledge a corrupt/mismatched object as a receipt. Keeping
      // it staged allows a later retry instead of permanently hiding it.
      console.warn('Cloud visual hash mismatch; receipt not recorded for', id);
      return null;
    }
    // Cloud already has these exact bytes. Writing the receipt prevents a
    // later note save from re-uploading a locally repaired visual (whose bytes
    // differ from the content-addressed ID) and breaking other devices.
    writeLocalValue(mediaReceiptsKey(uid), JSON.stringify({ ...readMediaMap(mediaReceiptsKey(uid)), [id]: 'supabase' }));
    settleMedia(uid, id);
    return {
      blob, mime: typed.mime, filename: typed.filename || undefined,
      kind: (typed.kind as VisualKind) || null,
      sourceKind: (typed.source_kind as VisualSourceKind) || null,
      title: typed.title || undefined,
    };
  } catch (err) {
    console.warn('Failed to fetch blob from Supabase Vault:', id, err);
    return null;
  }
}

// Keep local image/visual hydration identical to the proven mediaStore path:
// cloud blobs are written into the local IndexedDB vault and served as blob: URLs.
setCloudMediaFetcher(async (id: string): Promise<Blob | null> => {
  const uid = currentUser?.uid;
  if (!uid) return null;
  return (await fetchVaultBlobFromCloud(uid, id))?.blob || null;
});

setCloudVisualFetcher(async (id: string): Promise<CloudBlobMeta | null> => {
  const uid = currentUser?.uid;
  if (!uid) return null;
  return fetchVaultBlobFromCloud(uid, id);
});

const mediaRetryInFlight = new Map<string, Promise<void>>();

/** Drain staged blobs with bounded parallelism so many large files never stall. */
export const retryMediaUploads = (uid: string): Promise<void> => {
  const existing = mediaRetryInFlight.get(uid);
  if (existing) return existing;
  const run = (async () => {
    const ids = readMediaOutbox(uid);
    const concurrency = 3;
    let cursor = 0;
    await Promise.allSettled(Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
      while (cursor < ids.length && currentUser?.uid === uid) {
        const id = ids[cursor++];
        try { await uploadVaultBlob(uid, id); } catch { /* stays staged for a later retry */ }
      }
    }));
  })();
  mediaRetryInFlight.set(uid, run);
  void run.finally(() => {
    if (mediaRetryInFlight.get(uid) === run) mediaRetryInFlight.delete(uid);
  }).catch(() => undefined);
  return run;
};

export const retryAccountSync = async (uid: string): Promise<void> => {
  assertOwner(uid);
  // Wait for both lanes to settle before callers refresh or report success.
  // Promise.all would reject early while the other lane was still committing.
  const results = await Promise.allSettled([retryMediaUploads(uid), accountSync.retry(uid)]);
  const failure = results.find(result => result.status === 'rejected') as PromiseRejectedResult | undefined;
  if (failure) throw failure.reason;
  // An ID can remain staged when this browser does not have its bytes (for
  // example, a cloud-only reference). That is unavailable media, not a failed
  // upload: never turn it into a generic warning or a permanent poll loop.
  if (hasMediaUploadFailures(uid)) reportMediaUploadFailure(uid);
  else clearMediaSyncWarningIfSettled(uid);
};

/** Health of both image and visual references for a set of notes. */
export async function checkMediaHealth(uid: string, notes: Note[]): Promise<{ ready: number; missing: string[]; pending: string[] }> {
  const ids = [...new Set(notes.flatMap(note => note.sections.flatMap(section => [
    ...getMediaReferences(section.content), ...getVisualReferences(section.content),
  ])))];
  const receipts = readMediaMap(mediaReceiptsKey(uid));
  const missingFlags = new Array<boolean>(ids.length).fill(false);
  // A large note must not perform one network round-trip per asset. Keep the
  // original ID order for stable UI messages while bounding active work to 4.
  await mapWithConcurrency(ids, async (id, index) => {
    try {
      if (await readLocalVaultBlob(id) || receipts[id]) return;
      const cloud = await fetchVaultBlobFromCloud(uid, id);
      if (!cloud) missingFlags[index] = true;
    } catch {
      missingFlags[index] = true;
    }
  }, 4);
  const missing = ids.filter((_, index) => missingFlags[index]);
  // Only an ID with local bytes is a retryable upload. A staged cloud-only ID
  // remains in pendingMediaUploads for future hydration, but must not create a
  // perpetual health warning or polling loop on this device.
  const outbox = readMediaOutbox(uid);
  const pendingFlags = new Array<boolean>(outbox.length).fill(false);
  const settledReceipts = readMediaMap(mediaReceiptsKey(uid));
  await mapWithConcurrency(outbox, async (id, index) => {
    if (!settledReceipts[id] && await readLocalVaultBlob(id)) pendingFlags[index] = true;
  }, 4);
  const pending = outbox.filter((_, index) => pendingFlags[index]);
  return { ready: ids.length - missing.length, missing, pending };
}

/** Local-first helper kept for callers that need a data URL of a cloud image. */
export const cloudBlobToDataUrl = async (uid: string, id: string): Promise<string | null> => {
  const cloud = await fetchVaultBlobFromCloud(uid, id);
  return cloud ? blobToDataUrl(cloud.blob) : null;
};

export { dataUrlToBlob };
