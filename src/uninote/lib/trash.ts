import type { Note } from '../supabase';
import { readLocalValue, writeLocalValue } from './localPersistence';

/** Local 30-day trash for deleted notes. Deletion itself is unchanged (local
 * removal + cloud tombstone); the trash only keeps a restorable copy. */
export interface TrashEntry { note: Note; deletedAt: number }
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const key = (uid?: string | null) => `uninote_trash_${uid || 'guest'}`;
const deletionGuardKey = (uid?: string | null) => `uninote_deleted_note_ids_${uid || 'guest'}`;

interface DeletionGuard { deletedAt: number; permanent: boolean }

function readGuard(uid?: string | null): Record<string, DeletionGuard> {
  try {
    const parsed = JSON.parse(readLocalValue(deletionGuardKey(uid)) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, DeletionGuard] => {
      const value = entry[1] as Partial<DeletionGuard> | null;
      return Boolean(value && typeof value.deletedAt === 'number' && typeof value.permanent === 'boolean');
    }));
  } catch { return {}; }
}

function writeGuard(uid: string | null | undefined, guards: Record<string, DeletionGuard>): boolean {
  return writeLocalValue(deletionGuardKey(uid), JSON.stringify(guards));
}

/** A small ID-only guard survives Trash expiry and permanent deletion. It
 * prevents a late editor flush from recreating a note without retaining its
 * contents. */
export function markNoteDeleted(uid: string | null | undefined, noteId: string, now = Date.now(), permanent = false): void {
  if (!noteId) return;
  const guards = readGuard(uid);
  const previous = guards[noteId];
  if (previous?.permanent && !permanent) return;
  guards[noteId] = {
    deletedAt: Math.max(previous?.deletedAt || 0, now),
    permanent: Boolean(previous?.permanent || permanent),
  };
  writeGuard(uid, guards);
}

export function isNoteDeleted(uid: string | null | undefined, noteId: string, now = Date.now()): boolean {
  if (listTrash(uid, now).some(entry => entry.note.id === noteId)) return true;
  return Boolean(readGuard(uid)[noteId]);
}

export function isNotePermanentlyDeleted(uid: string | null | undefined, noteId: string): boolean {
  return Boolean(readGuard(uid)[noteId]?.permanent);
}

/** Explicit restore clears only a soft-delete guard. A permanent purge is
 * intentionally irreversible through the restore path. */
export function clearNoteDeletionGuard(uid: string | null | undefined, noteId: string): void {
  const guards = readGuard(uid);
  if (!guards[noteId] || guards[noteId].permanent) return;
  delete guards[noteId];
  writeGuard(uid, guards);
}

export function listTrash(uid?: string | null, now = Date.now()): TrashEntry[] {
  try {
    const parsed = JSON.parse(readLocalValue(key(uid)) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e: any) => e && typeof e.deletedAt === 'number' && now - e.deletedAt < RETENTION_MS && e.note && typeof e.note.id === 'string');
  } catch { return []; }
}

function save(uid: string | null | undefined, entries: TrashEntry[]): boolean {
  return writeLocalValue(key(uid), JSON.stringify(entries));
}

export function addToTrash(uid: string | null | undefined, note: Note, now = Date.now()): boolean {
  markNoteDeleted(uid, note.id, now);
  const entries = listTrash(uid, now).filter(e => e.note.id !== note.id);
  return save(uid, [{ note: structuredClone(note), deletedAt: now }, ...entries]);
}

export function removeFromTrash(uid: string | null | undefined, noteId: string, now = Date.now()): TrashEntry[] {
  const entries = listTrash(uid, now).filter(e => e.note.id !== noteId);
  save(uid, entries);
  // Keep the ID-only deletion guard. In particular, permanent deletion must
  // not make a stale editor write eligible again.
  return entries;
}

/** Take an entry out of the trash for restoration (caller re-saves the note). */
export function takeFromTrash(uid: string | null | undefined, noteId: string, now = Date.now()): TrashEntry | null {
  const entries = listTrash(uid, now);
  const entry = entries.find(e => e.note.id === noteId) || null;
  if (entry) {
    save(uid, entries.filter(e => e.note.id !== noteId));
    clearNoteDeletionGuard(uid, noteId);
  }
  return entry;
}
