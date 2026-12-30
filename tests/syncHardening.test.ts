import { describe, it, expect, beforeEach, vi } from 'vitest';

type Row = Record<string, any>;
const tables: Record<string, Row[]> = { folders: [], notes: [], media: [] };
const storage = new Map<string, Blob>();
let uploadGate: Promise<void> | null = null;
let uploadStarted: (() => void) | null = null;
let failUploads = false;
let session: any = null;
let delayedGetSession = false;
let failReads = false;
let failDeletes = false;
const authListeners = new Set<(event: string, s: any) => void>();

class Builder {
  table: string;
  filters: [string, any][] = [];
  op: 'select' | 'upsert' | 'update' | 'delete' = 'select';
  payload: any = null;
  singleMode: 'array' | 'single' | 'maybeSingle' = 'array';
  constructor(table: string) { this.table = table; }
  eq(col: string, value: any) { this.filters.push([col, value]); return this; }
  select() { return this; }
  upsert(row: Row) { this.op = 'upsert'; this.payload = row; return this; }
  update(patch: Row) { this.op = 'update'; this.payload = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  single() { this.singleMode = 'single'; return this.execute(); }
  maybeSingle() { this.singleMode = 'maybeSingle'; return this.execute(); }
  matched(): Row[] { return tables[this.table].filter(row => this.filters.every(([k, v]) => row[k] === v)); }
  async execute(): Promise<{ data: any; error: any }> {
    if (this.op === 'select' && failReads) return { data: null, error: { message: 'offline test' } };
    if (this.op === 'delete' && failDeletes) return { data: null, error: { message: 'offline delete test' } };
    if (this.op === 'delete') {
      tables[this.table] = tables[this.table].filter(row => !this.filters.every(([key, value]) => row[key] === value));
      return { data: null, error: null };
    }
    if (this.op === 'select') return { data: this.singleMode === 'array' ? this.matched() : this.matched()[0] ?? null, error: null };
    if (this.op === 'upsert') {
      const row = this.payload;
      const idx = tables[this.table].findIndex(r => this.table === 'media' ? r.user_id === row.user_id && r.id === row.id : r.id === row.id);
      if (idx >= 0) tables[this.table][idx] = { ...tables[this.table][idx], ...row };
      else tables[this.table].push({ ...row });
      return { data: this.singleMode === 'array' ? [row] : row, error: null };
    }
    if (this.op === 'update') {
      for (const row of this.matched()) Object.assign(row, this.payload);
      return { data: this.matched(), error: null };
    }
    return { data: null, error: null };
  }
  then<T1 = any, T2 = never>(ok?: (v: any) => T1, err?: (e: any) => T2): Promise<T1 | T2> {
    return this.execute().then(ok, err);
  }
}

const fakeClient = {
  auth: {
    onAuthStateChange(cb: (event: string, s: any) => void) {
      authListeners.add(cb);
      queueMicrotask(() => cb('INITIAL_SESSION', session));
      return { data: { subscription: { unsubscribe: () => authListeners.delete(cb) } } };
    },
    async getSession() {
      if (delayedGetSession) await new Promise(resolve => setTimeout(resolve, 20));
      return { data: { session } };
    },
    async signInWithPassword({ email }: { email: string }) {
      session = { user: { id: 'user-1', email, user_metadata: { full_name: 'Study User' } }, access_token: 'fake' };
      authListeners.forEach(cb => cb('SIGNED_IN', session));
      return { data: { user: session.user, session }, error: null };
    },
    async signOut() {
      session = null;
      authListeners.forEach(cb => cb('SIGNED_OUT', null));
      return { error: null };
    },
  },
  from(table: string) { return new Builder(table); },
  storage: {
    from(bucket: string) {
      return {
        async upload(path: string, blob: Blob) {
          if (bucket !== 'vault-media' || !path.startsWith('user-1/')) return { error: { message: 'RLS violation' } };
          if (failUploads) return { error: { message: 'forced upload failure' } };
          if (uploadGate) { uploadStarted?.(); await uploadGate; }
          storage.set(path, blob);
          return { error: null };
        },
        async download(path: string) {
          const blob = storage.get(path);
          return blob ? { data: blob, error: null } : { data: null, error: { message: 'not found' } };
        },
      };
    },
  },
};

vi.mock('../src/uninote/lib/supabaseClient', () => ({ isSupabaseConfigured: true, getSupabase: () => fakeClient }));

import * as sync from '../src/uninote/supabase';
import { registerLocalBlob } from '../src/uninote/utils/mediaStore';
import { writeLocalValue } from '../src/uninote/lib/localPersistence';
import { prepareVisualBlob, buildVisualMarker } from '../src/uninote/lib/visualMarker';
import { registerPreparedVisual } from '../src/uninote/lib/visualsStore';
import { getCloudWarning, setCloudWarning } from '../src/uninote/lib/cloudStatus';
import { mergeVersions } from '../src/uninote/lib/cloudSync';
import type { Note } from '../src/uninote/supabase';
import { isNoteDeleted, listTrash } from '../src/uninote/lib/trash';
import { moveFolderTree } from '../src/uninote/lib/folderGraph';

const uid = 'user-1';

beforeEach(() => {
  tables.folders = []; tables.notes = []; tables.media = []; storage.clear();
  localStorage.clear();
  uploadGate = null; uploadStarted = null; delayedGetSession = false; failReads = false; failDeletes = false; failUploads = false;
  session = { user: { id: uid, email: 'study@example.com', user_metadata: { full_name: 'Study User' } }, access_token: 'fake' };
  sync.observeAuth(() => undefined, () => undefined);
});

describe('Sync & auth hardening', () => {
  it('note commit does not wait for a slow large-blob upload', async () => {
    let release!: () => void;
    uploadGate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    uploadStarted = started;

    const mediaBlob = new Blob([new Uint8Array(1024 * 64)], { type: 'image/png' });
    const imageId = await registerLocalBlob(mediaBlob, 'big.png');
    const prepared = await prepareVisualBlob({ text: '<html><body>sim</body></html>' });
    const visualId = await registerPreparedVisual(prepared, 'sim.html');

    const startedAt = Date.now();
    const note = await sync.createNote(uid, 'general', 'Large asset note', [{
      id: 's1', title: 'Intro', content: `![big](${imageId})\n\n${buildVisualMarker(visualId)}`,
    }]);
    expect(Date.now() - startedAt).toBeLessThan(4000);
    expect(tables.notes.find(row => row.id === note.id)?.title).toBe('Large asset note');
    await startedPromise;
    release();
    await sync.retryMediaUploads(uid);
    expect(storage.has(`${uid}/${imageId}`)).toBe(true);
    expect(storage.has(`${uid}/${visualId}`)).toBe(true);
    expect(sync.pendingMediaUploads(uid)).toEqual([]);
  });

  it('ignores a slow initial getSession result when a newer auth event already fired', async () => {
    delayedGetSession = true;
    const seen: (string | null | undefined)[] = [];
    const unsub = sync.observeAuth(u => seen.push(u?.uid ?? null), () => undefined);
    // Simulate a newer auth event arriving while getSession is still pending.
    session = { user: { id: 'new-account', email: 'new@example.com' }, access_token: 'fake' };
    authListeners.forEach(cb => cb('SIGNED_IN', session));
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(seen.at(-1)).toBe('new-account');
    expect(sync.getSupabaseAuth().currentUser?.uid).toBe('new-account');
    unsub();
  });

  it('does not flag a normal note save as a cloud conflict', async () => {
    const note = await sync.createNote(uid, 'general', 'Fresh cloud note', [
      { id: 's1', title: 'Intro', content: 'Hello cloud' },
    ]);
    expect(tables.notes.find(row => row.id === note.id)?.title).toBe('Fresh cloud note');
    expect(getCloudWarning()).toBeNull();
    expect(localStorage.getItem(`uninote_conflicts_${uid}`)).toBeNull();
    await sync.saveNoteDirect(uid, { ...note, title: 'Edited cloud note' });
    expect(getCloudWarning()).toBeNull();
    expect(tables.notes.find(row => row.id === note.id)?.title).toBe('Edited cloud note');
  });

  it('preserves owner isolation across rapid account switching', async () => {
    await sync.createNote(uid, 'general', 'Only account 1', [{ id: 's1', title: 'A', content: 'secret' }]);
    await sync.logout();
    await expect(sync.getAllNotes(uid)).resolves.toEqual([]);
    await expect(sync.retryAccountSync(uid)).rejects.toThrow(/Account changed/);
    const user = await sync.signInWithEmail('other@example.com', 'correct-horse');
    expect(user?.uid).toBe(uid);
    expect((await sync.getAllNotes(uid)).some(n => n.title === 'Only account 1')).toBe(true);
  });

  it('restores locally offline and clears the cloud tombstone on retry', async () => {
    const note = await sync.createNote(uid, 'general', 'Restore offline', [{ id: 's1', title: 'S', content: 'x' }]);
    await sync.deleteNote(uid, note.id);
    failReads = true;
    const restored = await sync.restoreDeletedNote(uid, { ...note, deletedAt: Date.now() });
    expect(restored.deletedAt).toBeUndefined();
    expect((await sync.getAllNotes(uid)).some(item => item.id === note.id)).toBe(true);
    failReads = false;
    await sync.retryAccountSync(uid);
    expect(tables.notes.find(row => row.id === note.id)?.deleted_at).toBeNull();
  });

  it('keeps an offline restore intent across a later offline edit', async () => {
    const note = await sync.createNote(uid, 'general', 'Restore then edit', [{ id: 's1', title: 'S', content: 'x' }]);
    await sync.deleteNote(uid, note.id);
    failReads = true;
    const restored = await sync.restoreDeletedNote(uid, { ...note, deletedAt: Date.now() });
    const { restoreRequested: _restoreMarker, ...withoutMarker } = restored;
    const edited = await sync.saveNoteDirect(uid, { ...withoutMarker, title: 'Edited while offline' });
    expect(edited.restoreRequested).toBe(true);
    failReads = false;
    await sync.retryAccountSync(uid);
    expect(tables.notes.find(row => row.id === note.id)).toMatchObject({ deleted_at: null, title: 'Edited while offline' });
  });

  it('blocks stale editor saves after delete until an explicit restore', async () => {
    const note = await sync.createNote(uid, 'general', 'Delete race', [{ id: 's1', title: 'S', content: 'x' }]);
    await sync.deleteNote(uid, note.id);
    await expect(sync.saveNoteDirect(uid, { ...note, title: 'Stale editor flush' })).rejects.toThrow(/Restore.*Trash/i);
    expect((await sync.getAllNotes(uid)).some(item => item.id === note.id)).toBe(false);
    const restored = await sync.restoreDeletedNote(uid, { ...note, deletedAt: Date.now() });
    await sync.saveNoteDirect(uid, { ...restored, title: 'Edit after restore' });
    expect(tables.notes.find(row => row.id === note.id)?.title).toBe('Edit after restore');
  });

  it('does not let an older cloud tombstone hide a newer pending restore', () => {
    const old = 1_700_000_000_000;
    const tombstone = { id: 'note_restore', folderId: 'general', title: 'Deleted', sections: [], createdAt: old, updatedAt: old, deletedAt: old } as Note;
    const restored = { ...tombstone, title: 'Restored', updatedAt: old + 1_000, deletedAt: undefined, restoreRequested: true } as Note;
    expect(mergeVersions([restored], [tombstone]).map(note => note.id)).toEqual(['note_restore']);
    const newerDelete = { ...tombstone, updatedAt: old + 2_000, deletedAt: old + 2_000 } as Note;
    expect(mergeVersions([restored], [newerDelete])).toEqual([]);
    const ordinaryEdit = { ...restored, restoreRequested: undefined } as Note;
    expect(mergeVersions([ordinaryEdit], [tombstone])).toEqual([]);
    const epochDelete = { ...tombstone, updatedAt: 0, deletedAt: 0 } as Note;
    expect(mergeVersions([{ ...tombstone, deletedAt: undefined }], [epochDelete])).toEqual([]);
  });

  it('deletes a known folder subtree locally offline and replays tombstones', async () => {
    const root = await sync.createFolder(uid, 'Root offline', null, 1);
    const child = await sync.createFolder(uid, 'Child offline', root.id, 2);
    const note = await sync.createNote(uid, child.id, 'Nested offline', [{ id: 's1', title: 'S', content: 'x' }]);
    failReads = true;
    await sync.deleteFolderRecursive(uid, root.id);
    expect((await sync.getAllFolders(uid)).some(item => item.id === root.id || item.id === child.id)).toBe(false);
    expect((await sync.getAllNotes(uid)).some(item => item.id === note.id)).toBe(false);
    failReads = false;
    await sync.retryAccountSync(uid);
    expect(tables.notes.find(row => row.id === note.id)?.deleted_at).toBeTypeOf('number');
    expect(tables.folders.filter(row => row.id === root.id || row.id === child.id).every(row => typeof row.deleted_at === 'number')).toBe(true);
  });

  it('permanently deletes a note from Trash, cloud, and stale editor writes', async () => {
    const note = await sync.createNote(uid, 'general', 'Purge me', [{ id: 's1', title: 'S', content: 'x' }]);
    await sync.deleteNote(uid, note.id);
    expect(listTrash(uid).some(entry => entry.note.id === note.id)).toBe(true);
    await expect(sync.permanentlyDeleteNote(uid, note.id)).resolves.toBe('deleted');
    expect(tables.notes.some(row => row.id === note.id)).toBe(false);
    expect(listTrash(uid).some(entry => entry.note.id === note.id)).toBe(false);
    expect(isNoteDeleted(uid, note.id)).toBe(true);
    await expect(sync.saveNoteDirect(uid, { ...note, title: 'Late stale write' })).rejects.toThrow(/permanently deleted/i);
  });

  it('keeps a permanent purge durable offline and finishes it on retry', async () => {
    const note = await sync.createNote(uid, 'general', 'Purge offline', [{ id: 's1', title: 'S', content: 'x' }]);
    await sync.deleteNote(uid, note.id);
    failDeletes = true;
    await expect(sync.permanentlyDeleteNote(uid, note.id)).resolves.toBe('pending');
    expect(listTrash(uid).some(entry => entry.note.id === note.id)).toBe(false);
    expect(tables.notes.some(row => row.id === note.id)).toBe(true);
    failDeletes = false;
    await sync.retryAccountSync(uid);
    expect(tables.notes.some(row => row.id === note.id)).toBe(false);
    await expect(sync.saveNoteDirect(uid, { ...note, title: 'Must not resurrect' })).rejects.toThrow(/permanently deleted/i);
  });

  it('does not turn a cloud-only staged media ID into a perpetual sync warning', async () => {
    const missingId = `media_${'f'.repeat(64)}.png`;
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
    writeLocalValue(`uninote_media_outbox_${uid}`, JSON.stringify([missingId]));
    writeLocalValue(`uninote_media_receipts_${uid}`, '{}');
    setCloudWarning('Some images or visuals are still uploading. Local copies are safe; they will retry automatically when connected.', 'sync');

    await sync.retryAccountSync(uid);

    expect(sync.pendingMediaUploads(uid)).toContain(missingId);
    const health = await sync.checkMediaHealth(uid, [{
      id: 'missing-media-note', folderId: 'general', title: 'Missing media', createdAt: 1,
      sections: [{ id: 's1', title: 'S', content: `![missing](${missingId})` }],
    }]);
    expect(health.pending).not.toContain(missingId);
    expect(getCloudWarning()).toBeNull();
  });

  it('keeps a real upload failure visible until a later retry succeeds', async () => {
    const imageId = await registerLocalBlob(new Blob(['retry me'], { type: 'image/png' }), 'retry.png');
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
    writeLocalValue(`uninote_media_outbox_${uid}`, '[]');
    writeLocalValue(`uninote_media_receipts_${uid}`, '{}');
    failUploads = true;
    try {
      await expect(sync.uploadVaultImage(uid, imageId)).rejects.toThrow(/forced upload failure/);
      expect(getCloudWarning()).toMatch(/could not upload/);
    } finally {
      failUploads = false;
    }

    await sync.retryAccountSync(uid);
    expect(sync.pendingMediaUploads(uid)).not.toContain(imageId);
    expect(getCloudWarning()).toBeNull();
  });
});

describe('Folder tree hardening', () => {
  const folders = [
    { id: 'root', parentId: null, level: 1 },
    { id: 'child', parentId: 'root', level: 2 },
    { id: 'grandchild', parentId: 'child', level: 3 },
    { id: 'other', parentId: null, level: 1 },
  ];

  it('updates every moved descendant level without mutating the source', () => {
    const moved = moveFolderTree(folders, 'child', 'other');
    expect(moved.map(({ id, parentId, level }) => ({ id, parentId, level }))).toEqual([
      { id: 'root', parentId: null, level: 1 },
      { id: 'child', parentId: 'other', level: 2 },
      { id: 'grandchild', parentId: 'child', level: 3 },
      { id: 'other', parentId: null, level: 1 },
    ]);
    expect(folders[1]).toMatchObject({ parentId: 'root', level: 2 });
    expect(moved.map(folder => folder.level)).toEqual([1, 2, 3, 1]);
  });

  it('repairs stale descendant levels and rejects cyclic moves', () => {
    const stale = folders.map(folder => folder.id === 'grandchild' ? { ...folder, level: 99 } : folder);
    expect(moveFolderTree(stale, 'root', 'other').find(folder => folder.id === 'grandchild')?.level).toBe(4);
    expect(moveFolderTree(folders, 'root', 'grandchild')).toBe(folders);
    expect(moveFolderTree(folders, 'missing', null)).toBe(folders);
  });

  it('preserves the existing level convention for legacy zero-level folders', () => {
    const legacy = [
      { id: 'legacy-root', parentId: null, level: 0 },
      { id: 'legacy-child', parentId: 'legacy-root', level: 1 },
      { id: 'legacy-moved', parentId: null, level: 1 },
      { id: 'legacy-grandchild', parentId: 'legacy-moved', level: 2 },
    ];
    const moved = moveFolderTree(legacy, 'legacy-moved', 'legacy-root');
    expect(moved.find(folder => folder.id === 'legacy-moved')?.level).toBe(2);
    expect(moved.find(folder => folder.id === 'legacy-grandchild')?.level).toBe(3);
    expect(moved.find(folder => folder.id === 'legacy-child')?.level).toBe(1);
  });
});
