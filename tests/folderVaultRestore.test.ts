import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activateFolderVault,
  clearFolderVault,
  restoreFolderVault,
} from '../src/uninote/lib/folderVault';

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

afterEach(() => {
  vi.restoreAllMocks();
  try { localStorage.clear(); } catch { /* noop */ }
});

describe('folder vault reload restoration', () => {
  it('restores the saved handle in a fresh module instance', async () => {
    // fake-indexeddb intentionally structured-clones values and drops methods.
    // Preserve only the handles store's values in this test so the browser API
    // contract (a cloneable FileSystemDirectoryHandle) can be exercised.
    const handles = new Map<IDBValidKey, unknown>();
    const originalPut = IDBObjectStore.prototype.put;
    const originalGet = IDBObjectStore.prototype.get;
    const originalDelete = IDBObjectStore.prototype.delete;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (value: unknown, key?: IDBValidKey) {
      if (this.name === 'handles' && key !== undefined) {
        handles.set(key, value);
        return originalPut.call(this, null, key);
      }
      return originalPut.call(this, value as any, key as any);
    });
    vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (key: IDBValidKey) {
      const request = originalGet.call(this, key);
      if (this.name === 'handles' && handles.has(key)) {
        const resultDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(request), 'result')!;
        Object.defineProperty(request, 'result', {
          configurable: true,
          get: () => handles.get(key),
          set: resultDescriptor.set,
        });
      }
      return request;
    });
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (key: IDBValidKey) {
      if (this.name === 'handles') handles.delete(key);
      return originalDelete.call(this, key);
    });

    const parent = new MockDirectory('Documents');
    const selected = await activateFolderVault(parent as any);
    expect(selected.root).toBeTruthy();

    // A fresh module instance models a new document/reload while IndexedDB and
    // localStorage remain intact.
    vi.resetModules();
    const reloaded = await import('../src/uninote/lib/folderVault');
    const restored = await reloaded.restoreFolderVault();
    expect(restored).toBeTruthy();
    expect(restored?.name).toBe('Documents');
    expect(restored?.root).toBe(selected.root);
    expect(reloaded.getActiveFolderVault()?.vaultId).toBe(selected.vaultId);

    await reloaded.clearFolderVault();
    await clearFolderVault();
  });
});
