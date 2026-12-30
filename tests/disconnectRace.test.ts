import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activateFolderVault,
  clearFolderVault,
  encodeFolderFilePart,
  folderBlobPath,
  folderMetadataPath,
  getActiveFolderRoot,
  readFolderBlob,
  readFolderText,
  restoreFolderVault,
  writeFolderText,
} from '../src/uninote/lib/folderVault';
import {
  flush,
  hasPendingLocalWrites,
  readLocalValue,
  removeLocalValue,
  writeLocalValue,
} from '../src/uninote/lib/localPersistence';
import { mirrorCurrentVaultToFolder, restoreFolderVaultData } from '../src/uninote/lib/folderVaultSync';
import * as mediaStore from '../src/uninote/utils/mediaStore';

class MockFileHandle {
  kind = 'file' as const;
  readGate: Promise<void> | null = null;
  readStarted: (() => void) | null = null;
  constructor(public name: string, private directory: MockDirectory, private content: string | Blob | null = null) {}
  async getFile(): Promise<File> {
    if (this.readGate) {
      this.readStarted?.();
      await this.readGate;
    }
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
  vi.restoreAllMocks();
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

  it('does not hydrate a stale read after disconnect and reconnect', async () => {
    const parent = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const kv = await root.getDirectoryHandle('kv', { create: true });
    const key = `uninote_stale_read_${Date.now()}`;
    const path = `kv/${encodeFolderFilePart(key)}`;
    await writeFolderText(root, path, 'stale folder value');
    const file = await kv.getFileHandle(encodeFolderFilePart(key), { create: false });
    let release!: () => void;
    let markStarted!: () => void;
    file.readGate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    file.readStarted = () => markStarted();

    const restoring = restoreFolderVaultData();
    await started;
    await clearFolderVault();
    await activateFolderVault(parent as any);
    release();
    await restoring;

    expect(getActiveFolderRoot()).toBe(root);
    expect(readLocalValue(key)).toBeNull();
    expect(hasPendingLocalWrites()).toBe(false);
  });

  it('does not restore a blob after switching folders during a read', async () => {
    const parent = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const mediaId = `media_stale_restore_${Date.now()}.png`;
    await writeFolderText(root, folderBlobPath('media', mediaId), 'stale image');
    await writeFolderText(root, folderMetadataPath('media', mediaId), JSON.stringify({ filename: 'stale.png' }));
    const media = await root.getDirectoryHandle('media', { create: false });
    const file = await media.getFileHandle(encodeFolderFilePart(mediaId), { create: false });
    let release!: () => void;
    let markStarted!: () => void;
    file.readGate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    file.readStarted = () => markStarted();

    const restoring = restoreFolderVaultData();
    await started;
    await clearFolderVault();
    const otherParent = await makeFolder();
    await activateFolderVault(otherParent as any);
    release();
    await restoring;

    expect(getActiveFolderRoot()).not.toBe(root);
    expect(await mediaStore.getLocalMediaBlob(mediaId)).toBeNull();
  });

  it('cancels a mirror snapshot when the same folder reconnects', async () => {
    const parent = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const key = `uninote_mirror_snapshot_${Date.now()}`;
    writeLocalValue(key, 'snapshot value');
    await flush();

    const mediaId = 'media_reconnect_snapshot.png';
    let releaseMedia!: () => void;
    let markMediaStarted!: () => void;
    const mediaGate = new Promise<void>(resolve => { releaseMedia = resolve; });
    const mediaStarted = new Promise<void>(resolve => { markMediaStarted = resolve; });
    vi.spyOn(mediaStore, 'getAllLocalMediaBlobs').mockImplementation(() => {
      markMediaStarted();
      return mediaGate.then(() => [{
        id: mediaId,
        blob: new Blob(['stale snapshot'], { type: 'image/png' }),
        filename: 'stale.png',
      }]);
    });

    const mirroring = mirrorCurrentVaultToFolder();
    const outcome = mirroring.catch(error => error);
    await mediaStarted;
    await clearFolderVault();
    await activateFolderVault(parent as any);
    releaseMedia();
    const error = await outcome;

    expect(await readFolderBlob(root, folderBlobPath('media', mediaId))).toBeNull();
    expect(error).toMatchObject({ name: 'FolderVaultDisconnectedError' });

    removeLocalValue(key);
    await flush();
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
