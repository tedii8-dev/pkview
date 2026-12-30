import { describe, expect, it } from 'vitest';
import { accountItemsConflict, CONFLICT_WARNING, createAccountSync } from '../src/uninote/lib/accountSync';
import { hasConflictBackups } from '../src/uninote/lib/cloudSync';

describe('account sync retry ordering', () => {
  it('waits for every queued commit before reporting a batch failure', async () => {
    const values = new Map<string, string>();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let secondFinished = false;
    const sync = createAccountSync({
      read: key => values.get(key) || null,
      write: (key, value) => { values.set(key, value); },
      assertOwner: () => undefined,
      prepare: async (_uid, _kind, data) => data,
      commit: async (_uid, _kind, data) => {
        if (data.id === 'bad') throw new Error('controlled commit failure');
        await gate;
        secondFinished = true;
        return data;
      },
      cache: () => undefined,
      warn: () => undefined,
    });
    sync.stage('user', 'notes', { id: 'bad', updatedAt: 1 } as any);
    sync.stage('user', 'notes', { id: 'slow', updatedAt: 2 } as any);

    let settled = false;
    const observed = sync.retry('user').then(
      () => { settled = true; return null; },
      error => { settled = true; return error as Error; },
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(secondFinished).toBe(false);
    expect(settled).toBe(false);

    release();
    const error = await observed;
    expect(error?.message).toBe('controlled commit failure');
    expect(secondFinished).toBe(true);
  });

  it('shares overlapping retries and drains entries staged during the batch', async () => {
    const values = new Map<string, string>();
    const committed: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const sync = createAccountSync({
      read: key => values.get(key) || null,
      write: (key, value) => { values.set(key, value); },
      assertOwner: () => undefined,
      prepare: async (_uid, _kind, data) => data,
      commit: async (_uid, _kind, data) => {
        committed.push(data.id);
        if (data.id === 'first') await gate;
        return data;
      },
      cache: () => undefined,
      warn: () => undefined,
    });
    sync.stage('user', 'notes', { id: 'first', updatedAt: 1 } as any);

    const first = sync.retry('user');
    const overlapping = sync.retry('user');
    expect(overlapping).toBe(first);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(committed).toEqual(['first']);

    sync.stage('user', 'notes', { id: 'staged-during-retry', updatedAt: 2 } as any);
    release();
    await first;
    expect(committed).toEqual(['first', 'staged-during-retry']);
    expect(JSON.parse(values.get('uninote_outbox_user') || '[]')).toEqual([]);
  });
});

describe('account sync conflict recovery', () => {
  const note = (overrides: Record<string, any> = {}) => ({
    id: 'note-1', createdAt: 100, updatedAt: 200, title: 'Attempted edit',
    sections: [{ id: 's1', title: 'Intro', content: 'local' }], ...overrides,
  }) as any;

  const harness = (commit: (data: any) => Promise<any>, failConflictWrite = false, reconciler?: (uid: string, record: any) => boolean) => {
    const values = new Map<string, string>();
    const warnings: { message: string | null; kind?: string }[] = [];
    const cached: any[] = [];
    const sync = createAccountSync({
      read: key => values.get(key) || null,
      write: (key, value) => {
        if (failConflictWrite && key === 'uninote_conflicts_user') throw new Error('controlled storage failure');
        values.set(key, value);
      },
      assertOwner: () => undefined,
      prepare: async (_uid, _kind, data) => data,
      commit: async (_uid, _kind, data) => commit(data),
      isConflictBackupResolved: reconciler,
      cache: (_uid, _kind, data) => { cached.push(data); },
      warn: (message, kind) => { warnings.push({ message, kind }); },
    });
    return { sync, values, warnings, cached };
  };

  it('does not flag a timestamp-only acknowledgement as a conflict', async () => {
    const { sync, values, warnings } = harness(async data => ({ ...data, updatedAt: data.updatedAt + 1 }));
    const original = note();
    sync.stage('user', 'notes', original);
    await sync.commit('user', 'notes', original);

    expect(values.has('uninote_conflicts_user')).toBe(false);
    expect(JSON.parse(values.get('uninote_outbox_user') || '[]')).toEqual([]);
    expect(warnings.some(item => item.message === CONFLICT_WARNING)).toBe(false);
  });

  it('treats duplicate soft deletes as idempotent', async () => {
    const { sync, values, warnings } = harness(async data => ({
      ...data, updatedAt: data.updatedAt + 1, deletedAt: data.deletedAt + 1,
    }));
    const original = note({ updatedAt: 200, deletedAt: 200, title: 'Deleted' });
    sync.stage('user', 'notes', original);
    await sync.commit('user', 'notes', original);

    expect(values.has('uninote_conflicts_user')).toBe(false);
    expect(warnings.some(item => item.message === CONFLICT_WARNING)).toBe(false);
  });

  it('preserves differing content when both sides deleted', async () => {
    const { sync, values } = harness(async data => ({
      ...data, title: 'Cloud deleted version', updatedAt: data.updatedAt + 1, deletedAt: data.deletedAt + 1,
    }));
    const original = note({ updatedAt: 200, deletedAt: 200, title: 'Local deleted version' });
    sync.stage('user', 'notes', original);
    await sync.commit('user', 'notes', original);

    const backups = JSON.parse(values.get('uninote_conflicts_user') || '[]');
    expect(backups).toHaveLength(1);
    expect(backups[0].original.title).toBe('Local deleted version');
    expect(backups[0].cloud.title).toBe('Cloud deleted version');
  });

  it('keeps both versions, drains only the matching outbox entry, and stops after acknowledgement', async () => {
    const { sync, values, warnings, cached } = harness(async data => ({
      ...data, updatedAt: data.updatedAt + 10, title: 'Cloud version',
    }));
    const original = note();
    sync.stage('user', 'notes', original);
    await sync.retry('user');

    const conflictKey = 'uninote_conflicts_user';
    const backups = JSON.parse(values.get(conflictKey) || '[]');
    expect(backups).toHaveLength(1);
    expect(backups[0].original.title).toBe('Attempted edit');
    expect(backups[0].cloud.title).toBe('Cloud version');
    expect(cached[0].title).toBe('Cloud version');
    expect(JSON.parse(values.get('uninote_outbox_user') || '[]')).toEqual([]);
    expect(warnings.at(-1)?.message).toBe(CONFLICT_WARNING);

    // An empty-outbox retry must not append another backup or turn the warning
    // into a different generic pending message.
    await sync.retry('user');
    expect(JSON.parse(values.get(conflictKey) || '[]')).toHaveLength(1);
    expect(warnings.at(-1)?.message).toBe(CONFLICT_WARNING);

    expect(sync.acknowledgeConflicts('user')).toBe(true);
    expect(hasConflictBackups(values.get(conflictKey) || null)).toBe(false);
    expect(JSON.parse(values.get(conflictKey) || '[]')[0].acknowledgedAt).toEqual(expect.any(Number));
    await sync.retry('user');
    expect(JSON.parse(values.get(conflictKey) || '[]')).toHaveLength(1);
    expect(warnings.at(-1)?.message).toBeNull();
  });

  it('leaves the attempted edit staged when the conflict backup cannot be saved', async () => {
    const { sync, values, cached } = harness(async data => ({
      ...data, updatedAt: data.updatedAt + 10, title: 'Cloud version',
    }), true);
    const original = note();
    sync.stage('user', 'notes', original);

    await expect(sync.retry('user')).rejects.toThrow(/Could not save conflict backup/);
    expect(JSON.parse(values.get('uninote_outbox_user') || '[]')).toHaveLength(1);
    expect(cached).toHaveLength(0);
    expect(values.has('uninote_conflicts_user')).toBe(false);
  });

  it('reconciles a legacy timestamp-only backup without deleting it', async () => {
    const { sync, values, warnings } = harness(async data => data, false,
      (_uid, record) => !accountItemsConflict(record.cloud, record.original));
    const original = note();
    const cloud = { ...original, createdAt: original.createdAt + 1, updatedAt: original.updatedAt + 1 };
    values.set('uninote_conflicts_user', JSON.stringify([{ kind: 'notes', original, cloud, recordedAt: 1 }]));
    values.set('uninote_outbox_user', '[]');

    await sync.retry('user');

    const records = JSON.parse(values.get('uninote_conflicts_user') || '[]');
    expect(records).toHaveLength(1);
    expect(records[0].resolvedAt).toEqual(expect.any(Number));
    expect(records[0].original).toEqual(original);
    expect(records[0].cloud).toEqual(cloud);
    expect(hasConflictBackups(values.get('uninote_conflicts_user') || null)).toBe(false);
    expect(warnings.at(-1)?.message).toBeNull();
  });
});
