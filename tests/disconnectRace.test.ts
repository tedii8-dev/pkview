import { afterEach, describe, expect, it } from 'vitest';
import {
  activateFolderVault,
  clearFolderVault,
  encodeFolderFilePart,
  getActiveFolderRoot,
  readFolderText,
  restoreFolderVault,
} from '../src/uninote/lib/folderVault';
import {
  flush,
  hasPendingLocalWrites,
  readLocalValue,
  writeLocalValue,
} from '../src/uninote/lib/localPersistence';
import { mirrorCurrentVaultToFolder } from '../src/uninote/lib/folderVaultSync';

class MockFileHandle {
  kind = 'file' as const;
  constructor(public name: string, private directory: MockDirectory, private content: string | Blob | null = null) {}
  async getFile(): Promise<File> {
    if (this.content === null) throw new DOMException('Missing', 'NotFoundError');
    const blob = this.content instanceof Blob ? this.content : new Blob([this.content], { type: 'text/plain' });
    return new File([blob], this.name, { type: blob.type });
  }
  async createWritable() {
    let pending: string | Blob | null = null;
    return {
      write: async (value: string | Blob) => { pending = value; },
      close: async () => {
        this.directory.closeStarted?.();
        if (this.directory.closeGate) await this.directory.closeGate;
        if (this.directory.closeError) throw this.directory.closeError;
        this.content = pending;
      },
      abort: async () => { pending = null; },
    };
  }
}

class MockDirectory {
  kind = 'directory' as const;
  closeGate: Promise<void> | null = null;
  closeStarted: (() => void) | null = null;
  closeError: Error | null = null;
  private children = new Map<string, MockDirectory | MockFileHandle>();
  constructor(public name: string) {}
  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MockDirectory> {
    const existing = this.children.get(name);
    if (existing instanceof MockDirectory) return existing;
    if (existing || !options?.create) throw new DOMException('Missing', 'NotFoundError');
    const created = new MockDirectory(name);
    this.children.set(name, created);
    return created;
  }
  async getFileHandle(name: string, options?: { create?: boolean }): Promise<MockFileHandle> {
    const existing = this.children.get(name);
    if (existing instanceof MockFileHandle) return existing;
    if (existing || !options?.create) throw new DOMException('Missing', 'NotFoundError');
    const created = new MockFileHandle(name, this);
    this.children.set(name, created);
    return created;
  }
  async removeEntry(name: string): Promise<void> {
    if (!this.children.delete(name)) throw new DOMException('Missing', 'NotFoundError');
  }
  async *entries(): AsyncIterableIterator<[string, MockDirectory | MockFileHandle]> {
    yield* this.children.entries();
  }
}

async function makeFolder(): Promise<MockDirectory> {
  const parent = new MockDirectory('Documents');
  await parent.getDirectoryHandle('pk-note-vault', { create: true });
  return parent;
}

afterEach(async () => {
  await clearFolderVault();
  try { localStorage.clear(); } catch { /* noop */ }
});

describe('folder disconnect races', () => {
  it('hands an in-flight folder write to browser storage and reconnects cleanly', async () => {
    const parent = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const kv = await root.getDirectoryHandle('kv', { create: true });
    const key = `uninote_disconnect_race_${Date.now()}`;
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    kv.closeGate = gate;
    kv.closeStarted = markStarted;

    writeLocalValue(key, 'first browser value');
    const flushing = flush();
    await started;
    const disconnecting = clearFolderVault();
    release();
    await Promise.all([flushing, disconnecting]);
    kv.closeGate = null;
    kv.closeStarted = null;

    expect(getActiveFolderRoot()).toBeNull();
    expect(readLocalValue(key)).toBe('first browser value');
    expect(hasPendingLocalWrites()).toBe(false);

    // A write made while disconnected must never be replayed to the old root.
    writeLocalValue(key, 'offline browser value');
    await flush();
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(key)}`)).toBe('first browser value');
    expect(hasPendingLocalWrites()).toBe(false);

    const reconnected = await activateFolderVault(parent as any);
    expect(reconnected.vaultId).toBe(selection.vaultId);
    await mirrorCurrentVaultToFolder();
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(key)}`)).toBe('offline browser value');
    expect(readLocalValue(key)).toBe('offline browser value');
  });

  it('does not let an older activation undo a newer disconnect', async () => {
    const parent = await makeFolder();
    const root = await parent.getDirectoryHandle('pk-note-vault', { create: false });
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    root.closeGate = gate;
    root.closeStarted = markStarted;

    const activating = activateFolderVault(parent as any);
    const activationOutcome = activating.then(() => null, error => error);
    await started;
    const disconnecting = clearFolderVault();
    release();

    const activationError = await activationOutcome;
    await disconnecting;
    expect(activationError).toMatchObject({ name: 'FolderVaultDisconnectedError' });
    expect(getActiveFolderRoot()).toBeNull();
    expect(await restoreFolderVault()).toBeNull();
  });

  it('does not retain folderFailed when an in-flight write fails during disconnect', async () => {
    const parent = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const kv = await root.getDirectoryHandle('kv', { create: true });
    const key = `uninote_disconnect_failure_${Date.now()}`;
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    kv.closeGate = gate;
    kv.closeStarted = markStarted;
    kv.closeError = new DOMException('forced close failure', 'NotAllowedError');

    writeLocalValue(key, 'safe browser copy');
    const flushing = flush();
    await started;
    const disconnecting = clearFolderVault();
    release();
    await Promise.all([flushing, disconnecting]);

    expect(readLocalValue(key)).toBe('safe browser copy');
    expect(hasPendingLocalWrites()).toBe(false);
    expect(getActiveFolderRoot()).toBeNull();
    kv.closeGate = null;
    kv.closeStarted = null;
    kv.closeError = null;
    // The browser value is still available after reconnecting the same folder.
    await activateFolderVault(parent as any);
    await mirrorCurrentVaultToFolder();
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(key)}`)).toBe('safe browser copy');
  });
});
