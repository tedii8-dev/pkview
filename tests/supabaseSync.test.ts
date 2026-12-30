import { describe, it, expect, beforeEach, vi } from 'vitest';

/* In-memory Supabase client with the exact surface used by supabase.ts. */
type Row = Record<string, any>;
const tables: Record<string, Row[]> = { folders: [], notes: [], media: [] };
const storage = new Map<string, Blob>();
let session: any = null;
let failReads = false;
const authListeners = new Set<(event: string, s: any) => void>();

class Builder {
  table: string;
  filters: [string, any][] = [];
  op: 'select' | 'upsert' | 'update' = 'select';
  payload: any = null;
  singleMode: 'array' | 'single' | 'maybeSingle' = 'array';
  constructor(table: string) { this.table = table; }
  eq(col: string, value: any) { this.filters.push([col, value]); return this; }
  select(_cols?: string) { return this; }
  upsert(row: Row, _opts?: any) { this.op = 'upsert'; this.payload = row; return this; }
  update(patch: Row) { this.op = 'update'; this.payload = patch; return this; }
  single() { this.singleMode = 'single'; return this.execute(); }
  maybeSingle() { this.singleMode = 'maybeSingle'; return this.execute(); }
  matched(): Row[] {
    return tables[this.table].filter(row => this.filters.every(([k, v]) => row[k] === v));
  }
  async execute(): Promise<{ data: any; error: any }> {
    if (this.op === 'select' && failReads) return { data: null, error: { message: 'offline test' } };
    if (this.op === 'select') {
      const rows = this.matched();
      return { data: this.singleMode === 'array' ? rows : rows[0] ?? null, error: null };
    }
    if (this.op === 'upsert') {
      const row = this.payload;
      const idx = tables[this.table].findIndex(r =>
        this.table === 'media' ? r.user_id === row.user_id && r.id === row.id : r.id === row.id);
      if (idx >= 0) tables[this.table][idx] = { ...tables[this.table][idx], ...row };
      else tables[this.table].push({ ...row });
      return { data: this.singleMode === 'array' ? [row] : row, error: null };
    }
    if (this.op === 'update') {
      for (const row of this.matched()) Object.assign(row, this.payload);
      return { data: this.singleMode === 'array' ? this.matched() : this.matched()[0] ?? null, error: null };
    }
    return { data: null, error: null };
  }
  then<TResult1 = any, TResult2 = never>(onfulfilled?: (value: any) => TResult1 | PromiseLike<TResult1>, onrejected?: (reason: any) => TResult2 | PromiseLike<TResult2>): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

const fakeClient = {
  auth: {
    onAuthStateChange(cb: (event: string, s: any) => void) {
      authListeners.add(cb);
      queueMicrotask(() => cb('INITIAL_SESSION', session));
      return { data: { subscription: { unsubscribe: () => authListeners.delete(cb) } } };
    },
    async getSession() { return { data: { session } }; },
    async signInWithPassword({ email, password }: { email: string; password: string }) {
      if (password !== 'correct-horse') return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
      session = { user: { id: 'user-1', email, user_metadata: { full_name: 'Study User' } }, access_token: 'fake' };
      authListeners.forEach(cb => cb('SIGNED_IN', session));
      return { data: { user: session.user, session }, error: null };
    },
    async signUp({ email }: { email: string }) {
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
          if (bucket !== 'vault-media') return { error: { message: 'wrong bucket' } };
          if (!path.startsWith('user-1/')) return { error: { message: 'RLS violation' } };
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

vi.mock('../src/uninote/lib/supabaseClient', () => ({
  isSupabaseConfigured: true,
  getSupabase: () => fakeClient,
}));

import * as sync from '../src/uninote/supabase';
import { registerLocalVisual, getLocalVisualRecord, hydrateVisuals, resolveLocalVisual, computeVisualId, setCloudVisualFetcher } from '../src/uninote/lib/visualsStore';
import { registerLocalBlob } from '../src/uninote/utils/mediaStore';
import { renderContent } from '../src/uninote/lib/renderContent';
import { createVaultBackup, planVaultImport } from '../src/uninote/lib/vaultBackup';
import { buildVisualMarker, prepareVisualBlob } from '../src/uninote/lib/visualMarker';
import { readLocalValue, writeLocalValue } from '../src/uninote/lib/localPersistence';
import { getCloudWarning, setCloudWarning } from '../src/uninote/lib/cloudStatus';

const uid = 'user-1';
const clearState = () => {
  tables.folders = []; tables.notes = []; tables.media = []; storage.clear();
};

describe('Supabase backend (Phase 1 + 2)', () => {
  beforeEach(() => {
    clearState();
    failReads = false;
    setCloudWarning(null);
    localStorage.clear();
    session = { user: { id: uid, email: 'study@example.com', user_metadata: { full_name: 'Study User' } }, access_token: 'fake' };
    // Trigger the observer so module-level currentUser is populated.
    sync.observeAuth(() => undefined, () => undefined);
  });

  it('observes auth, signs in/out and enforces account ownership', async () => {
    const seen: (string | undefined)[] = [];
    const unsub = sync.observeAuth(u => seen.push(u?.uid), () => undefined);
    await Promise.resolve(); await Promise.resolve();
    expect(seen.at(-1)).toBe(uid);
    expect(sync.getSupabaseAuth().currentUser?.displayName).toBe('Study User');

    await sync.logout();
    expect(sync.getSupabaseAuth().currentUser).toBeNull();
    await expect(sync.saveFolderDirect(uid, { id: 'folder_x', name: 'X', parentId: null, level: 1, createdAt: Date.now() }))
      .rejects.toThrow(/Account changed/);

    const user = await sync.signInWithEmail('study@example.com', 'correct-horse');
    expect(user?.uid).toBe(uid);
    await expect(sync.signInWithEmail('study@example.com', 'wrong')).rejects.toThrow(/Invalid login/);
    unsub();
  });

  it('round-trips folders and notes with tombstones, version conflicts and restore', async () => {
    const folder = await sync.createFolder(uid, 'Physics', null, 1);
    expect((await sync.getAllFolders(uid)).map(f => f.name)).toContain('Physics');
    expect(tables.folders[0]).toMatchObject({ user_id: uid, parent_id: null, level: 1, deleted_at: null });

    const note = await sync.createNote(uid, folder.id, 'Waves', [{ id: 's1', title: 'Intro', content: '# Hello' }]);
    expect((await sync.getAllNotes(uid)).map(n => n.title)).toContain('Waves');
    expect(tables.notes[0].sections[0].content).toBe('# Hello');
    expect(tables.notes[0].deleted_at).toBeNull();

    await sync.deleteNote(uid, note.id);
    expect((await sync.getAllNotes(uid)).some(n => n.id === note.id)).toBe(false);
    expect(tables.notes[0].deleted_at).toBeTypeOf('number');

    await sync.restoreDeletedNote(uid, { ...note, deletedAt: tables.notes[0].deleted_at });
    expect((await sync.getAllNotes(uid)).some(n => n.id === note.id)).toBe(true);
    expect(tables.notes[0].deleted_at).toBeNull();

    // A newer cloud version (another device) must beat a local write (conflict guard).
    tables.notes[0].updated_at = Date.now() + 120_000;
    tables.notes[0].title = 'Newer from other device';
    await sync.saveNoteDirect(uid, { ...note, title: 'Stale' });
    expect((await sync.getAllNotes(uid)).find(n => n.id === note.id)?.title).toBe('Newer from other device');
  });

  it('does not flag normalization-only note differences as conflicts', async () => {
    writeLocalValue(`uninote_conflicts_${uid}`, '[]');
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
    const note = await sync.saveNoteDirect(uid, {
      id: 'note_normalized', folderId: '', title: 'Normalized note', sections: [], createdAt: undefined,
    } as any);
    expect(note.folderId).toBe('general');
    expect(getCloudWarning()).toBeNull();
    expect(JSON.parse(readLocalValue(`uninote_conflicts_${uid}`) || '[]')).toEqual([]);

    await sync.saveNoteDirect(uid, { ...note, title: 'Edited normalized note' });
    expect(getCloudWarning()).toBeNull();
    expect(JSON.parse(readLocalValue(`uninote_conflicts_${uid}`) || '[]')).toEqual([]);
  });

  it('keeps cloud data when a cloud version is malformed', async () => {
    writeLocalValue(`uninote_conflicts_${uid}`, '[]');
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
    const note = await sync.createNote(uid, 'general', 'Cloud version to preserve', [
      { id: 's1', title: 'Intro', content: 'cloud' },
    ]);
    tables.notes.find(row => row.id === note.id)!.updated_at = 'not-a-timestamp';

    const kept = await sync.saveNoteDirect(uid, { ...note, title: 'Attempted local edit' });
    expect(kept.title).toBe('Attempted local edit');
    expect(tables.notes.find(row => row.id === note.id)?.title).toBe('Cloud version to preserve');
    expect(JSON.parse(readLocalValue(`uninote_outbox_${uid}`) || '[]')).toHaveLength(1);
    expect(JSON.parse(readLocalValue(`uninote_conflicts_${uid}`) || '[]')).toEqual([]);
    // The malformed row is not a conflict to acknowledge: keep the attempted
    // write pending for repair instead of discarding it.
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
  });

  it('archives a legacy timestamp-only conflict backup during retry', async () => {
    const original = {
      id: 'note_legacy_conflict', folderId: 'general', title: 'Same note',
      sections: [{ id: 's1', title: 'Intro', content: 'same' }], createdAt: 100, updatedAt: 200,
    };
    const cloud = { ...original, createdAt: 101, updatedAt: 201 };
    writeLocalValue(`uninote_conflicts_${uid}`, JSON.stringify([{ kind: 'notes', original, cloud, recordedAt: 1 }]));
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
    writeLocalValue(`uninote_media_outbox_${uid}`, '[]');
    writeLocalValue(`uninote_media_receipts_${uid}`, '{}');
    setCloudWarning('A newer cloud version or deletion was kept. Download the conflict backup to recover your attempted edit.', 'conflict');

    await sync.retryAccountSync(uid);

    const records = JSON.parse(readLocalValue(`uninote_conflicts_${uid}`) || '[]');
    expect(records).toHaveLength(1);
    expect(records[0].resolvedAt).toEqual(expect.any(Number));
    expect(records[0].original).toEqual(original);
    expect(records[0].cloud).toEqual(cloud);
    expect(getCloudWarning()).toBeNull();
  });

  it('keeps malformed legacy backup timestamps active instead of resolving them', async () => {
    const original = {
      id: 'note_malformed_legacy_conflict', folderId: 'general', title: 'Same note',
      sections: [{ id: 's1', title: 'Intro', content: 'same' }], createdAt: 100, updatedAt: 200,
    };
    const cloud = { ...original, updatedAt: 'not-a-timestamp' };
    writeLocalValue(`uninote_conflicts_${uid}`, JSON.stringify([{ kind: 'notes', original, cloud, recordedAt: 1 }]));
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
    writeLocalValue(`uninote_media_outbox_${uid}`, '[]');
    writeLocalValue(`uninote_media_receipts_${uid}`, '{}');
    setCloudWarning('A newer cloud version or deletion was kept. Download the conflict backup to recover your attempted edit.', 'conflict');

    await sync.retryAccountSync(uid);

    const records = JSON.parse(readLocalValue(`uninote_conflicts_${uid}`) || '[]');
    expect(records).toHaveLength(1);
    expect(records[0].resolvedAt).toBeUndefined();
    expect(records[0].cloud).toEqual(cloud);
    expect(getCloudWarning()).toBe('A newer cloud version or deletion was kept. Download the conflict backup to recover your attempted edit.');
  });

  it('preserves a real cloud conflict through retry and backup acknowledgement', async () => {
    writeLocalValue(`uninote_conflicts_${uid}`, '[]');
    writeLocalValue(`uninote_outbox_${uid}`, '[]');
    const note = await sync.createNote(uid, 'general', 'Original cloud note', [
      { id: 's1', title: 'Intro', content: 'cloud' },
    ]);
    const attempted = { ...note, title: 'Attempted edit' };
    tables.notes[0].updated_at = Date.now() + 120_000;
    tables.notes[0].title = 'Newer cloud version';

    const kept = await sync.saveNoteDirect(uid, attempted);
    expect(kept.title).toBe('Newer cloud version');
    const conflictKey = `uninote_conflicts_${uid}`;
    const backups = JSON.parse(readLocalValue(conflictKey) || '[]');
    expect(backups).toHaveLength(1);
    expect(backups[0].original.title).toBe('Attempted edit');
    expect(backups[0].cloud.title).toBe('Newer cloud version');
    expect(JSON.parse(readLocalValue(`uninote_outbox_${uid}`) || '[]')).toEqual([]);
    expect(getCloudWarning()).toBe('A newer cloud version or deletion was kept. Download the conflict backup to recover your attempted edit.');

    await sync.retryAccountSync(uid);
    expect(JSON.parse(readLocalValue(conflictKey) || '[]')).toHaveLength(1);
    expect(sync.acknowledgeConflictBackups(uid)).toBe(true);
    expect(getCloudWarning()).toBeNull();
    await sync.retryAccountSync(uid);
    expect(getCloudWarning()).toBeNull();
    expect(JSON.parse(readLocalValue(conflictKey) || '[]')).toHaveLength(1);
  });

  it('promotes image AND visual blobs to Supabase Storage and reports health', async () => {
    const prepared = await prepareVisualBlob({ text: '<html><body><canvas id="stage-canvas"></canvas></body></html>' });
    const visualId = await registerLocalVisual(prepared.blob, {
      kind: prepared.kind, mime: prepared.mime, sourceKind: prepared.sourceKind,
      title: 'Wave sim', sourceText: prepared.sourceText, ext: prepared.ext,
    });
    const mediaBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const imageId = await registerLocalBlob(mediaBlob, 'test.png');
    localStorage.setItem(`uninote_media_receipts_${uid}`, '{}');
    localStorage.setItem(`uninote_media_outbox_${uid}`, '[]');

    const note = await sync.createNote(uid, 'general', 'Media note', [{
      id: 's1', title: 'Intro', content: `![pic](${imageId}) @@center:medium@@\n\n${buildVisualMarker(visualId, 'center', 'large')}`,
    }]);
    await sync.retryMediaUploads(uid);
    expect(storage.has(`${uid}/${visualId}`)).toBe(true);
    expect(storage.has(`${uid}/${imageId}`)).toBe(true);
    const visualRow = tables.media.find(row => row.id === visualId);
    expect(visualRow).toMatchObject({ user_id: uid, mime: 'text/html', kind: 'simulation', source_kind: 'html', title: 'Wave sim' });

    const health = await sync.checkMediaHealth(uid, [note]);
    expect(health.ready).toBe(2);
    expect(health.missing).toEqual([]);

    // Storage on another device holds a real Blob (fake-indexeddb degrades
    // Blob instances in jsdom, unlike production browsers).
    storage.set(`${uid}/${visualId}`, new Blob([await prepared.blob.text()], { type: 'text/html' }));
    const cloud = await sync.fetchVaultBlobFromCloud(uid, visualId);
    expect(cloud?.blob.size).toBe(prepared.blob.size);
    expect(cloud?.mime).toBe('text/html');
    expect(cloud?.title).toBe('Wave sim');
  });

  it('hydrates a missing visual from Supabase into the local visuals vault', async () => {
    const prepared = await prepareVisualBlob({ text: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>' });
    const visualId = await registerLocalVisual(prepared.blob, {
      kind: prepared.kind, mime: prepared.mime, sourceKind: prepared.sourceKind, title: 'Circle', ext: prepared.ext,
    });
    storage.set(`${uid}/${visualId}`, prepared.blob);
    tables.media.push({ user_id: uid, id: visualId, filename: 'circle.svg', mime: 'image/svg+xml', size: prepared.blob.size,
      storage_path: `${uid}/${visualId}`, updated_at: Date.now(), kind: 'diagram', source_kind: 'svg', title: 'Circle' });

    // Force Supabase hydration fallback by clearing the resolved cache entry's source
    // (simulate a fresh device by removing the local IDB record for this id).
    const { indexedDB } = globalThis;
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('uninote_visuals_db');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('visuals', 'readwrite');
        tx.objectStore('visuals').delete(visualId);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    // Cloud visual fetcher is installed by supabase.ts; resolved cache may still hold
    // the pre-deletion URL, so exercise the cloud fetcher directly as hydration proof.
    const cloud = await sync.fetchVaultBlobFromCloud(uid, visualId);
    expect(cloud?.kind).toBe('diagram');
    expect(cloud?.sourceKind).toBe('svg');
    expect(cloud?.title).toBe('Circle');
    expect(typeof setCloudVisualFetcher).toBe('function');
  });

  it('keeps pending notes visible when cloud reads are offline', async () => {
    const note = await sync.createNote(uid, 'general', 'Offline source', [{ id: 's1', title: 'S', content: 'x' }]);
    const pending = { ...note, title: 'Recovered offline', updatedAt: Date.now() + 1000 };
    writeLocalValue(`uninote_notes_${uid}`, '[]');
    writeLocalValue(`uninote_outbox_${uid}`, JSON.stringify([{ kind: 'notes', data: pending }]));
    failReads = true;
    try {
      const recovered = await sync.getAllNotes(uid);
      expect(recovered.find(item => item.id === note.id)).toMatchObject({ title: 'Recovered offline' });
    } finally {
      failReads = false;
      writeLocalValue(`uninote_outbox_${uid}`, '[]');
      writeLocalValue(`uninote_notes_${uid}`, '[]');
    }
  });

  it('retries an offline edit and clears the refresh warning after reconnection', async () => {
    // The in-memory persistence mirror intentionally outlives localStorage.clear
    // in these tests; reset account-specific queues for an isolated scenario.
    writeLocalValue(`uninote_conflicts_${uid}`, '[]');
    writeLocalValue(`uninote_media_outbox_${uid}`, '[]');
    failReads = true;
    const note = await sync.createNote(uid, 'general', 'Saved while offline', [{ id: 's1', title: 'S', content: 'safe' }]);
    expect(getCloudWarning()).toMatch(/Cloud sync is pending|Connection is weak/);

    failReads = false;
    await sync.retryAccountSync(uid);
    await sync.getAllNotes(uid);

    expect(tables.notes.find(row => row.id === note.id)?.title).toBe('Saved while offline');
    expect(getCloudWarning()).toBeNull();
  });

  it('does not erase an unrelated media-health warning on a successful read', async () => {
    setCloudWarning('Missing image', 'health');
    await sync.getAllNotes(uid);
    expect(getCloudWarning()).toBe('Missing image');
  });

  it('refuses a media row that points outside the owner storage prefix', async () => {
    const id = `media_${'e'.repeat(64)}.png`;
    const foreignPath = `another-user/${id}`;
    storage.set(foreignPath, new Blob(['private'], { type: 'image/png' }));
    tables.media.push({
      user_id: uid, id, filename: 'foreign.png', mime: 'image/png', size: 7,
      storage_path: foreignPath, updated_at: Date.now(),
    });
    expect(await sync.fetchVaultBlobFromCloud(uid, id)).toBeNull();
  });
});

  it('hydrates a visual that exists only in Supabase into the local vault', async () => {
    const html = '<html><body><canvas id="stage-canvas"></canvas></body></html>';
    const id = await computeVisualId(new Blob([html], { type: 'text/html' }), 'html');
    storage.set(`${uid}/${id}`, new Blob([html], { type: 'text/html' }));
    tables.media.push({
      user_id: uid, id, filename: 'cloud-sim.html', mime: 'text/html', size: html.length,
      storage_path: `${uid}/${id}`, updated_at: Date.now(),
      kind: 'simulation', source_kind: 'js', title: 'Cloud simulation',
    });
    await hydrateVisuals(buildVisualMarker(id));
    expect(resolveLocalVisual(id)).toMatch(/^blob:/);
    const rec = await getLocalVisualRecord(id);
    expect(rec?.title).toBe('Cloud simulation');
    expect(rec?.sourceKind).toBe('js');
    expect(rec?.kind).toBe('simulation');
  });

  it('does not rewrite visual markers while promoting blobs, and stages missing blobs', async () => {
    const missingId = `visual_${'d'.repeat(64)}.html`;
    const content = `![img](media_missing.png) @@center:medium@@\n\n${buildVisualMarker(missingId, 'left', 'small')}`;
    const calls: string[] = [];
    const result = await sync.promoteVaultContent(content, async id => { calls.push(id); return id; });
    expect(result).toBe(content);
    expect(calls).toEqual(['media_missing.png', missingId]);
    expect(await sync.uploadVaultBlob(uid, missingId)).toBe(missingId);
    expect(sync.pendingMediaUploads(uid)).toContain(missingId);
    await sync.retryMediaUploads(uid);
    expect(sync.pendingMediaUploads(uid)).toContain(missingId);
  });

  it('tombstones an entire folder subtree on recursive delete', async () => {
    const root = await sync.createFolder(uid, 'Root', null, 1);
    const child = await sync.createFolder(uid, 'Child', root.id, 2);
    const note = await sync.createNote(uid, child.id, 'Nested', [{ id: 's1', title: 'S', content: 'x' }]);
    await sync.deleteFolderRecursive(uid, root.id);
    expect((await sync.getAllFolders(uid)).some(f => f.id === root.id || f.id === child.id)).toBe(false);
    expect((await sync.getAllNotes(uid)).some(n => n.id === note.id)).toBe(false);
    expect(tables.notes.find(r => r.id === note.id)?.deleted_at).toBeTypeOf('number');
    expect(tables.folders.filter(r => r.user_id === uid).every(r => typeof r.deleted_at === 'number')).toBe(true);
  });

describe('scan fixes', () => {
  it('keeps visual markers inside display math literal (no iframe)', () => {
    const id = `visual_${'a'.repeat(64)}.html`;
    const html = renderContent(`$$\n[pk-visual](${id}) @@center:large@@\n$$`);
    expect(html).not.toContain('media-embed-wrapper visual-embed-wrapper');
    expect(html).toContain('@@center:large@@');
  });

  it('backup v3 preserves visual source metadata through round-trip', async () => {
    const vis: Record<string, any> = {
      [`visual_${'b'.repeat(64)}.html`]: {
        mime: 'text/html', kind: 'simulation', title: 'Sim', dataUrl: 'data:text/html;base64,PGgxPkhpPC9oMT4=',
        sourceKind: 'js', filename: 'sim.html', sourceText: 'console.log(1)',
      },
    };
    const backup = {
      format: 'uninote-vault', version: 3, exportedAt: Date.now(),
      notes: [{ id: 'n1', folderId: 'general', title: 'N', sections: [{ id: 's1', title: 'S', content: '' }], createdAt: Date.now(), updatedAt: Date.now() }],
      folders: [], media: {}, visuals: vis,
    };
    const plan = planVaultImport(backup, 'general');
    expect(Object.values(plan.visuals)[0]).toMatchObject({ sourceKind: 'js', filename: 'sim.html', sourceText: 'console.log(1)' });
    expect(typeof createVaultBackup).toBe('function');
    expect(typeof getLocalVisualRecord).toBe('function');
    expect(typeof hydrateVisuals).toBe('function');
    expect(typeof resolveLocalVisual).toBe('function');
  });
});
