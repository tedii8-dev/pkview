import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from '../src/uninote/lib/vaultBackup';

afterEach(() => vi.restoreAllMocks());

describe('vault downloads', () => {
  it('clicks an attached anchor and removes it immediately afterward', () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pk-note-test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    let connectedAtClick = false;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      connectedAtClick = this.isConnected;
    });

    downloadFile('{"ok":true}', 'folder/backup.json', 'application/json');

    expect(click).toHaveBeenCalledTimes(1);
    expect(connectedAtClick).toBe(true);
    expect(document.querySelector('a[download]')).toBeNull();
  });
});
