import { afterEach, describe, expect, it } from 'vitest';
import { activateFolderVault, clearFolderVault, getSavedFolderVaultName } from '../src/uninote/lib/folderVault';

class MockFile {
  kind = 'file' as const;
  constructor(public name: string, private content: string | Blob | null = null) {}
  async getFile(): Promise<File> {
    if (this.content === null) throw new DOMException('Missing', 'NotFoundError');
    const blob = this.content instanceof Blob ? this.content : new Blob([this.content]);
    return new File([blob], this.name, { type: blob.type });
  }
  async createWritable() {
    let pending: string | Blob | null = null;
    return {
      write: async (value: string | Blob) => { pending = value; },
      close: async () => { this.content = pending; },
      abort: async () => { pending = null; },
    };
  }
}

class MockDirectory {
  kind = 'directory' as const;
  private children = new Map<string, MockDirectory | MockFile>();
  constructor(public name: string) {}
  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MockDirectory> {
    const existing = this.children.get(name);
    if (existing instanceof MockDirectory) return existing;
    if (existing || !options?.create) throw new DOMException('Missing', 'NotFoundError');
    const created = new MockDirectory(name);
    this.children.set(name, created);
    return created;
  }
  async getFileHandle(name: string, options?: { create?: boolean }): Promise<MockFile> {
    const existing = this.children.get(name);
    if (existing instanceof MockFile) return existing;
    if (existing || !options?.create) throw new DOMException('Missing', 'NotFoundError');
    const created = new MockFile(name);
    this.children.set(name, created);
    return created;
  }
  async *entries(): AsyncIterableIterator<[string, MockDirectory | MockFile]> { yield* this.children.entries(); }
}

function createLegacyHandleDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('uninote_folder_vault_db', 1);
    request.onupgradeneeded = () => {
      // Simulate an older database that predates the handles object store.
      expect(request.result.objectStoreNames.contains('handles')).toBe(false);
    };
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  });
}

afterEach(async () => {
  await clearFolderVault();
  try { localStorage.clear(); } catch { /* noop */ }
});

describe('folder handle persistence recovery', () => {
  it('upgrades a legacy handle database instead of forgetting the selected folder', async () => {
    await createLegacyHandleDatabase();
    const parent = new MockDirectory('Documents');
    const selection = await activateFolderVault(parent as any);
    expect(selection.name).toBe('Documents');
    expect(getSavedFolderVaultName()).toBe('Documents');

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('uninote_folder_vault_db');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(db.objectStoreNames.contains('handles')).toBe(true);
    expect(db.version).toBeGreaterThanOrEqual(2);
    db.close();
  });
});
