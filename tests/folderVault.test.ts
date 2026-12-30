import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activateFolderVault,
  clearFolderVault,
  encodeFolderFilePart,
  folderBlobPath,
  folderMetadataPath,
  getActiveFolderRoot,
  listFolderFiles,
  readFolderBlob,
  readFolderText,
  requestFolderDirectoryPicker,
  restoreFolderVault,
  subscribeFolderVault,
  writeFolderBlob,
  writeFolderJson,
  writeFolderText,
} from '../src/uninote/lib/folderVault';
import { mirrorCurrentVaultToFolder, restoreFolderVaultData } from '../src/uninote/lib/folderVaultSync';
import { flush, readLocalValue, removeLocalValue, writeLocalValue } from '../src/uninote/lib/localPersistence';
import { registerLocalBlob, getLocalMediaBlob } from '../src/uninote/utils/mediaStore';
import { computeVisualId, getLocalVisualRecord, registerLocalVisual, repairVisualAsset } from '../src/uninote/lib/visualsStore';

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
      close: async () => { this.content = pending; },
      abort: async () => { pending = null; },
    };
  }
}

class MockDirectory {
  kind = 'directory' as const;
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
    if ((this as any).failRemove) throw new DOMException('Forced remove failure', 'NotAllowedError');
    if (!this.children.delete(name)) throw new DOMException('Missing', 'NotFoundError');
  }
  async *entries(): AsyncIterableIterator<[string, MockDirectory | MockFileHandle]> {
    yield* this.children.entries();
  }
}

async function putText(directory: MockDirectory, path: string, value: string): Promise<void> {
  const parts = path.split('/');
  const name = parts.pop()!;
  let target = directory;
  for (const part of parts) target = await target.getDirectoryHandle(part, { create: true });
  const file = await target.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  await writable.write(value);
  await writable.close();
}

async function makeFolder(): Promise<{ parent: MockDirectory; root: MockDirectory }> {
  const parent = new MockDirectory('Documents');
  const root = await parent.getDirectoryHandle('pk-note-vault', { create: true });
  return { parent, root };
}

afterEach(async () => {
  await clearFolderVault();
  vi.restoreAllMocks();
  try {
    localStorage.removeItem('uninote_folder_vault_id');
    localStorage.removeItem('uninote_folder_vault_name');
  } catch { /* noop */ }
});

describe('explicit folder vault', () => {
  it('creates the picker synchronously and preserves unrelated parent files', async () => {
    const { parent, root } = await makeFolder();
    await putText(parent, 'keep.txt', 'do not touch');
    const picker = Promise.resolve(parent as any);
    const showPicker = vi.fn(() => picker);
    (window as any).showDirectoryPicker = showPicker;

    const selected = requestFolderDirectoryPicker();
    expect(showPicker).toHaveBeenCalledTimes(1);
    const selection = await activateFolderVault(await selected);
    expect(selection.root).toBe(root);
    expect(await readFolderText(parent, 'keep.txt')).toBe('do not touch');
    expect(await readFolderText(root, 'manifest.json')).toContain('pk-note-folder-vault');
    expect(getActiveFolderRoot()).toBe(root);
  });

  it('notifies reactive UI subscribers on activation and disconnect', async () => {
    const { parent } = await makeFolder();
    const listener = vi.fn();
    const unsubscribe = subscribeFolderVault(listener);
    await activateFolderVault(parent as any);
    expect(listener).toHaveBeenCalled();
    expect(getActiveFolderRoot()).not.toBeNull();
    await clearFolderVault();
    expect(getActiveFolderRoot()).toBeNull();
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(2);
    unsubscribe();
  });

  it('refuses to overwrite a different existing vault', async () => {
    const { parent, root } = await makeFolder();
    await writeFolderJson(root, 'manifest.json', { format: 'pk-note-folder-vault', version: 1, vaultId: 'other-vault', updatedAt: 1 });
    localStorage.setItem('uninote_folder_vault_id', 'my-vault');
    await expect(activateFolderVault(parent as any)).rejects.toThrow(/different Pk-Note vault/);
    expect(await readFolderText(root, 'manifest.json')).toContain('other-vault');
  });

  it('mirrors notes and exact media/visual bytes', async () => {
    const { parent } = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const key = `uninote_notes_folder_${Date.now()}`;
    const value = JSON.stringify([{ id: 'folder-note', title: 'Folder note' }]);
    writeLocalValue(key, value);
    const imageId = await registerLocalBlob(new Blob(['exact image bytes'], { type: 'image/png' }), 'folder.png');
    const visualId = await registerLocalVisual(new Blob(['<html><body>exact visual</body></html>'], { type: 'text/html' }), {
      kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'Folder visual',
    });

    await mirrorCurrentVaultToFolder();
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(key)}`)).toBe(value);
    expect(await (await readFolderBlob(root, folderBlobPath('media', imageId)))!.text()).toBe('exact image bytes');
    expect(await (await readFolderBlob(root, folderBlobPath('visuals', visualId)))!.text()).toBe('<html><body>exact visual</body></html>');
    const metadata = JSON.parse(await readFolderText(root, folderMetadataPath('visuals', visualId))!);
    expect(metadata.title).toBe('Folder visual');
    expect(await listFolderFiles(root, 'media')).toContain(`media/${encodeFolderFilePart(imageId)}`);
  });

  it('reconciles stale folder values while retaining folder-only data', async () => {
    const { parent, root } = await makeFolder();
    await activateFolderVault(parent as any);
    const suffix = `${Date.now().toString(16)}`;
    const currentKey = `uninote_current_mirror_${suffix}`;
    const staleKey = `uninote_stale_mirror_${suffix}`;
    const folderOnlyKey = `uninote_folder_only_mirror_${suffix}`;
    writeLocalValue(currentKey, 'current browser value');
    await flush();
    // Model a browser deletion that has not flushed yet. It must win over the
    // stale folder copy, unlike a genuinely folder-only value below.
    removeLocalValue(staleKey);
    await writeFolderText(root, `kv/${encodeFolderFilePart(staleKey)}`, 'stale folder value');
    await writeFolderText(root, `kv/${encodeFolderFilePart(folderOnlyKey)}`, 'folder-only value');

    await restoreFolderVaultData();
    await mirrorCurrentVaultToFolder();

    expect(await readFolderText(root, `kv/${encodeFolderFilePart(currentKey)}`)).toBe('current browser value');
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(staleKey)}`)).toBeNull();
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(folderOnlyKey)}`)).toBe('folder-only value');
    expect(readLocalValue(folderOnlyKey)).toBe('folder-only value');
  });

  it('keeps browser values during hydration and migrates only folder-only keys', async () => {
    const { parent, root } = await makeFolder();
    const suffix = `${Date.now().toString(16)}`;
    const browserKey = `uninote_browser_wins_${suffix}`;
    const localKey = `uninote_local_only_browser_${suffix}`;
    const folderKey = `uninote_folder_only_${suffix}`;
    writeLocalValue(browserKey, 'browser value');
    localStorage.setItem(localKey, 'localStorage browser value');
    await flush();
    const selection = await activateFolderVault(parent as any);
    await writeFolderText(root, `kv/${encodeFolderFilePart(browserKey)}`, 'folder value must not win');
    await writeFolderText(root, `kv/${encodeFolderFilePart(localKey)}`, 'folder must not replace localStorage');
    await writeFolderText(root, `kv/${encodeFolderFilePart(folderKey)}`, 'folder-only value');
    await putText(parent, 'unrelated.txt', 'leave this file alone');

    await restoreFolderVaultData();

    expect(readLocalValue(browserKey)).toBe('browser value');
    expect(readLocalValue(localKey)).toBe('localStorage browser value');
    expect(readLocalValue(folderKey)).toBe('folder-only value');
    // Hydration is read/merge only: it must not rewrite a conflicting folder
    // copy or delete it. A later explicit mirror can reconcile the values.
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(browserKey)}`)).toBe('folder value must not win');
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(localKey)}`)).toBe('folder must not replace localStorage');
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(folderKey)}`)).toBe('folder-only value');
    expect(await readFolderText(parent, 'unrelated.txt')).toBe('leave this file alone');
    expect(selection.root).toBe(root);
  });

  it('does not resurrect a browser deletion from a stale folder value', async () => {
    const { parent } = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const key = `uninote_deleted_browser_${Date.now().toString(16)}`;
    const path = `kv/${encodeFolderFilePart(key)}`;
    writeLocalValue(key, 'browser value');
    await flush();
    removeLocalValue(key);
    const kv = await root.getDirectoryHandle('kv', { create: false });
    (kv as any).failRemove = true;
    await writeFolderText(root, path, 'stale folder value');

    await restoreFolderVaultData();

    expect(readLocalValue(key)).toBeNull();
    expect(await readFolderText(root, path)).toBe('stale folder value');

    // Release the controlled failure and flush the pending deletion so this
    // test does not leak a retry queue into the other folder cases.
    (kv as any).failRemove = false;
    removeLocalValue(key);
    await flush();
  });

  it('restores folder-only blobs without changing their bytes or IDs', async () => {
    const { parent } = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const suffix = `${Date.now().toString(16)}`.padStart(64, '0').slice(-64);
    const mediaId = `media_folder_${suffix}.png`;
    const visualId = `visual_${suffix}.html`;
    await writeFolderBlob(root, folderBlobPath('media', mediaId), new Blob(['restored image'], { type: 'image/png' }));
    await writeFolderJson(root, folderMetadataPath('media', mediaId), { id: mediaId, filename: 'restored.png' });
    await writeFolderBlob(root, folderBlobPath('visuals', visualId), new Blob(['<html>restored visual</html>'], { type: 'text/html' }));
    await writeFolderJson(root, folderMetadataPath('visuals', visualId), {
      id: visualId, kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'Restored visual', createdAt: 1,
    });

    await restoreFolderVaultData();
    expect(await (await getLocalMediaBlob(mediaId))!.text()).toBe('restored image');
    const visual = await getLocalVisualRecord(visualId);
    expect(visual?.id).toBe(visualId);
    expect(await visual!.blob.text()).toBe('<html>restored visual</html>');
  });

  it('disconnects without deleting data and reconnects the same folder later', async () => {
    const { parent, root } = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const key = `uninote_disconnect_safe_${Date.now().toString(16)}`;
    writeLocalValue(key, 'browser copy stays safe');
    await flush();
    const vaultId = localStorage.getItem('uninote_folder_vault_id');
    const vaultName = localStorage.getItem('uninote_folder_vault_name');
    expect(vaultId).toBe(selection.vaultId);
    expect(vaultName).toBe('Documents');

    await clearFolderVault();

    expect(getActiveFolderRoot()).toBeNull();
    expect(await restoreFolderVault()).toBeNull();
    // Disconnect is not a delete: the browser value, folder files and identity
    // remain available for an explicit reconnect.
    expect(readLocalValue(key)).toBe('browser copy stays safe');
    expect(await readFolderText(root, `kv/${encodeFolderFilePart(key)}`)).toBe('browser copy stays safe');
    expect(localStorage.getItem('uninote_folder_vault_id')).toBe(vaultId);
    expect(localStorage.getItem('uninote_folder_vault_name')).toBe(vaultName);

    const reconnected = await activateFolderVault(parent as any);
    expect(reconnected.vaultId).toBe(vaultId);
    expect(getActiveFolderRoot()).toBe(root);
  });

  it('keeps repaired display bytes out of the restored folder vault', async () => {
    const { parent } = await makeFolder();
    const selection = await activateFolderVault(parent as any);
    const root = selection.root as MockDirectory;
    const original = '<svg xmlns="http://w3.org" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    const originalBlob = new Blob([original], { type: 'image/svg+xml' });
    const visualId = await computeVisualId(originalBlob, 'svg');
    await writeFolderBlob(root, folderBlobPath('visuals', visualId), originalBlob);
    await writeFolderJson(root, folderMetadataPath('visuals', visualId), {
      id: visualId, kind: 'diagram', mime: 'image/svg+xml', sourceKind: 'svg', title: 'Legacy SVG', createdAt: 1,
    });

    await restoreFolderVaultData();
    expect(await (await getLocalVisualRecord(visualId))!.blob.text()).toBe(original);
    expect(await repairVisualAsset(visualId)).not.toBeNull();
    await mirrorCurrentVaultToFolder();

    expect(await (await readFolderBlob(root, folderBlobPath('visuals', visualId)))!.text()).toBe(original);
    expect(await (await getLocalVisualRecord(visualId))!.blob.text()).toBe(original);
    expect(await computeVisualId(originalBlob, 'svg')).toBe(visualId);
  });
});
