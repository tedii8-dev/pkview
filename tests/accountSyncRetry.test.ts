import { describe, expect, it } from 'vitest';
import { createAccountSync } from '../src/uninote/lib/accountSync';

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
