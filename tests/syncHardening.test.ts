import { describe, it, expect, beforeEach, vi } from 'vitest';

type Row = Record<string, any>;
const tables: Record<string, Row[]> = { folders: [], notes: [], media: [] };
const storage = new Map<string, Blob>();
let uploadGate: Promise<void> | null = null;
let uploadStarted: (() => void) | null = null;
let session: any = null;
let delayedGetSession = false;
const authListeners = new Set<(event: string, s: any) => void>();

class Builder {
  table: string;
  filters: [string, any][] = [];
  op: 'select' | 'upsert' | 'update' = 'select';
  payload: any = null;
  singleMode: 'array' | 'single' | 'maybeSingle' = 'array';
  constructor(table: string) { this.table = table; }
  eq(col: string, value: any) { this.filters.push([col, value]); return this; }
  select() { return this; }
  upsert(row: Row) { this.op = 'upsert'; this.payload = row; return this; }
  update(patch: Row) { this.op = 'update'; this.payload = patch; return this; }
  single() { this.singleMode = 'single'; return this.execute(); }
  maybeSingle() { this.singleMode = 'maybeSingle'; return this.execute(); }
  matched(): Row[] { return tables[this.table].filter(row => this.filters.every(([k, v]) => row[k] === v)); }
  async execute(): Promise<{ data: any; error: any }> {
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
import { prepareVisualBlob, buildVisualMarker } from '../src/uninote/lib/visualMarker';
import { registerPreparedVisual } from '../src/uninote/lib/visualsStore';
import { getCloudWarning } from '../src/uninote/lib/cloudStatus';

const uid = 'user-1';

beforeEach(() => {
  tables.folders = []; tables.notes = []; tables.media = []; storage.clear();
  localStorage.clear();
  uploadGate = null; uploadStarted = null; delayedGetSession = false;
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
});
