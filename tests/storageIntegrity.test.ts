import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeVisualId,
  getLocalVisualRecord,
  hydrateVisuals,
  registerLocalVisual,
  repairVisualAsset,
  setCloudVisualFetcher,
} from '../src/uninote/lib/visualsStore';
import { buildVisualMarker } from '../src/uninote/lib/visualMarker';

const asBlob = (text: string, type: string) => new NodeBlob([text], { type }) as unknown as Blob;

async function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    const text = await blob.text();
    if (text !== '[object Object]') return text;
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

afterEach(() => setCloudVisualFetcher(null));

describe('content-addressed visual integrity', () => {
  it('serves a repaired legacy SVG without replacing the original bytes', async () => {
    const original = '<svg xmlns="http://w3.org" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    const id = await registerLocalVisual(asBlob(original, 'image/svg+xml'), {
      kind: 'diagram', mime: 'image/svg+xml', sourceKind: 'svg', title: 'Legacy SVG', ext: 'svg',
    });

    expect(await repairVisualAsset(id)).not.toBeNull();
    const stored = await getLocalVisualRecord(id);
    expect(stored).toBeTruthy();
    expect(await blobText(stored!.blob)).toBe(original);
    expect(await computeVisualId(stored!.blob, 'svg')).toBe(id);
  });

  it('hydrates cloud bytes under their original hash and repairs only the served copy', async () => {
    const original = '<svg xmlns="http://w3.org" viewBox="0 0 10 10"><circle r="5"/></svg>';
    const cloudBlob = asBlob(original, 'image/svg+xml');
    const id = await computeVisualId(cloudBlob, 'svg');
    setCloudVisualFetcher(async () => ({
      blob: cloudBlob, mime: 'image/svg+xml', kind: 'diagram', sourceKind: 'svg', title: 'Cloud legacy SVG',
    }));

    await hydrateVisuals(buildVisualMarker(id));
    const stored = await getLocalVisualRecord(id);
    expect(stored).toBeTruthy();
    expect(await blobText(stored!.blob)).toBe(original);
    expect(await computeVisualId(stored!.blob, 'svg')).toBe(id);
  });
});
