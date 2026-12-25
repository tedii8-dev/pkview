import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearFolderVault } from '../src/uninote/lib/folderVault';
import {
  computeVisualId,
  getAllLocalVisualRecords,
  getLocalVisualRecord,
  registerLocalVisualAs,
  VISUALS_DATABASE,
} from '../src/uninote/lib/visualsStore';
import {
  getAllLocalMediaBlobs,
  getLocalMediaBlob,
  MEDIA_DATABASE,
  registerLocalBlob,
} from '../src/uninote/utils/mediaStore';

function failDurableWrites(databaseName: string) {
  const proto = (globalThis as any).IDBDatabase?.prototype;
  expect(proto).toBeTruthy();
  const original = proto.transaction;
  return vi.spyOn(proto, 'transaction').mockImplementation(function (this: IDBDatabase, ...args: any[]) {
    if (this.name === databaseName && args[1] === 'readwrite') {
      throw new DOMException('Forced cache precedence failure', 'QuotaExceededError');
    }
    return original.apply(this, args as any);
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await clearFolderVault();
});

describe('session cache precedence', () => {
  it('keeps the newest visual record when a later durable write fails', async () => {
    await clearFolderVault();
    const original = new Blob([`<html><body>cache-${Date.now()}</body></html>`], { type: 'text/html' });
    const id = await computeVisualId(original, 'html');
    const metadata = { kind: 'simulation' as const, mime: 'text/html', sourceKind: 'html' as const, title: 'durable title' };
    await registerLocalVisualAs(id, original, metadata);
    failDurableWrites(VISUALS_DATABASE);

    await expect(registerLocalVisualAs(id, original, { ...metadata, title: 'session title' }))
      .rejects.toThrow(/Forced cache precedence failure/);

    expect((await getLocalVisualRecord(id))?.title).toBe('session title');
    const listed = await getAllLocalVisualRecords();
    expect(listed.find(record => record.id === id)?.title).toBe('session title');
  });

  it('keeps the newest media metadata when a later durable write fails', async () => {
    await clearFolderVault();
    const original = new Blob([`image-${Date.now()}`], { type: 'image/png' });
    const id = await registerLocalBlob(original, 'durable.png');
    failDurableWrites(MEDIA_DATABASE);

    await expect(registerLocalBlob(original, 'session.png'))
      .rejects.toThrow(/Forced cache precedence failure/);

    expect(await (await getLocalMediaBlob(id))!.text()).toBe(await original.text());
    const listed = await getAllLocalMediaBlobs();
    expect(listed.find(record => record.id === id)?.filename).toBe('session.png');
  });
});
