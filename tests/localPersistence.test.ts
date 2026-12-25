import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  flush,
  getStorageWarning,
  hydrateLocalStore,
  readLocalValue,
  removeLocalValue,
  retryPendingWrites,
  writeLocalValue,
} from '../src/uninote/lib/localPersistence';

const key = 'uninote_test_retry_safety';

async function durableValue(): Promise<string | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('uninote_kv_db');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const request = db.transaction('kv', 'readonly').objectStore('kv').get(key);
      request.onsuccess = () => resolve(request.result as string | undefined);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

describe('local persistence retry safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    try { localStorage.removeItem(key); } catch { /* noop */ }
  });

  it('keeps newer edits and failed deletes durable across retry', async () => {
    await hydrateLocalStore();
    const proto = (globalThis as any).IDBDatabase?.prototype;
    expect(proto).toBeTruthy();
    const original = proto.transaction;
    let failWrites = true;
    vi.spyOn(proto, 'transaction').mockImplementation(function (this: IDBDatabase, ...args: any[]) {
      if (failWrites && args[1] === 'readwrite') throw new DOMException('Forced test failure', 'QuotaExceededError');
      return original.apply(this, args as any);
    });

    writeLocalValue(key, 'old');
    await flush();
    expect(getStorageWarning()).toBeTruthy();
    expect(await durableValue()).not.toBe('old');

    // A newer edit is already dirty. Retrying the old failure must not replace it.
    failWrites = false;
    writeLocalValue(key, 'new');
    retryPendingWrites();
    await flush();
    expect(await durableValue()).toBe('new');

    // A failed remove is also retained and can be replayed successfully.
    failWrites = true;
    removeLocalValue(key);
    await flush();
    expect(getStorageWarning()).toBeTruthy();
    failWrites = false;
    retryPendingWrites();
    await flush();
    expect(await durableValue()).toBeUndefined();
    expect(readLocalValue(key)).toBeNull();

    failWrites = false;
    removeLocalValue(key);
    await flush();
  });
});
