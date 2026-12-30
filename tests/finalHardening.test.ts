import { describe, expect, it, vi } from 'vitest';
import {
  prepareVisualBlob,
  repairVisualBlob,
  stripMarkdownFence,
} from '../src/uninote/lib/visualMarker';
import { extractPackEntries, planPackImport } from '../src/uninote/lib/packImport';
import { renderContent } from '../src/uninote/lib/renderContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import { computeVisualId, getLocalVisualRecord, registerImportedVisual, registerLocalVisual, registerLocalVisualAs, resolveLocalVisual } from '../src/uninote/lib/visualsStore';

const packOptions = {
  destinationParentId: null,
  destinationLevel: 0,
  existingFolders: [],
  makeId: (() => { let n = 0; return () => `id_${++n}`; })(),
  now: 1,
};

describe('final cleanup regressions', () => {
  it('preserves indentation when unwrapping a non-browser source fence', () => {
    const source = '```python\nif ready:\n    print("yes")\n```';
    expect(stripMarkdownFence(source).text).toBe('if ready:\n    print("yes")');
  });

  it('uses a Blob MIME when no filename is supplied and keeps image bytes', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const prepared = await prepareVisualBlob({ file: new Blob([bytes], { type: 'image/png' }) });
    expect(prepared.sourceKind).toBe('image');
    expect(prepared.mime).toBe('image/png');
    expect(new Uint8Array(await prepared.blob.arrayBuffer())).toEqual(bytes);
  });

  it('does not replace literal placeholder-looking note text', () => {
    const output = renderContent('MATHTOKENX0X MATHTOKENX1X\n\n$$x$$');
    expect(output).toContain('MATHTOKENX0X MATHTOKENX1X');
  });

  it('keeps live-looking YouTube, image and math syntax literal inside fences', () => {
    const output = renderContent('```md\n[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n![alt](media_example.png)\n$$x$$\n```');
    expect(output).not.toContain('youtube-nocookie');
    expect(output).not.toContain('image-embed-wrapper');
    expect(output).toContain('[youtube]');
    expect(output).toContain('![alt]');
    expect(output).toContain('$$x$$');
  });

  it('rejects a foreign blob URL on a visual iframe', () => {
    const id = `visual_${'a'.repeat(64)}.html`;
    const output = sanitizeNoteHtml(`<iframe data-visual-id="${id}" src="blob:https://foreign.example/1234"></iframe>`);
    expect(output).not.toContain('<iframe');
  });

  it('keeps non-browser visuals as readable source instead of skipping them', async () => {
    const plan = await planPackImport([
      { path: 'notes/a.md', blob: new Blob(['# A']) },
      { path: 'visuals/main.py', blob: new Blob(['if ready:\n    print("yes")']) },
    ], packOptions);
    const content = plan.note.sections.map(section => section.content).join('\n');
    expect(content).toContain('```python');
    expect(content).toContain('    print("yes")');
    expect(plan.skipped.some(entry => entry.path === 'visuals/main.py')).toBe(false);
  });

  it('refuses to persist mismatched bytes under an original visual hash', async () => {
    const id = `visual_${'b'.repeat(64)}.html`;
    await expect(registerLocalVisualAs(id, new Blob(['repaired'], { type: 'text/html' }), {
      kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'bad',
    })).rejects.toThrow(/hash|digest|match/i);
  });

  it('keeps an app-minted visual iframe sandboxed without same-origin access', async () => {
    const blob = new Blob(['<html><body>ok</body></html>'], { type: 'text/html' });
    const id = await registerLocalVisual(blob, {
      kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'Owned', ext: 'html',
    });
    const url = resolveLocalVisual(id);
    const output = sanitizeNoteHtml(`<iframe data-visual-id="${id}" src="${url}" sandbox="allow-scripts allow-same-origin"></iframe>`);
    expect(output).toContain('sandbox="allow-scripts"');
    expect(output).not.toContain('allow-same-origin');
  });

  it('preserves archived visual bytes while remapping a mismatched legacy ID', async () => {
    const original = new Blob(['<svg viewBox="0 0 10 10"><circle></svg>'], { type: 'image/svg+xml' });
    const legacyId = `visual_${'c'.repeat(64)}.svg`;
    const registeredId = await registerImportedVisual(legacyId, original, {
      kind: 'diagram', mime: 'image/svg+xml', sourceKind: 'svg', title: 'Legacy', ext: 'svg',
    });
    expect(registeredId).toBe(await computeVisualId(original, 'svg'));
    expect(registeredId).not.toBe(legacyId);
    const stored = await getLocalVisualRecord(registeredId);
    expect(stored).toBeTruthy();
    expect(await stored!.blob.text()).toBe(await original.text());
    const display = await repairVisualBlob(stored!.blob, stored!.mime, stored!.sourceKind);
    expect(display).not.toBeNull();
    expect(await display!.blob.text()).not.toBe(await original.text());
    // Repairing the display copy did not overwrite the content-addressed record.
    expect(await (await getLocalVisualRecord(registeredId))!.blob.text()).toBe(await original.text());
  });

  it('retains a matching archived visual ID and its exact bytes', async () => {
    const original = new Blob(['<html><body>archive</body></html>'], { type: 'text/html' });
    const id = await computeVisualId(original, 'html');
    const registeredId = await registerImportedVisual(id, original, {
      kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'Archive', ext: 'html',
    });
    expect(registeredId).toBe(id);
    expect(await (await getLocalVisualRecord(id))!.blob.text()).toBe(await original.text());
  });

  it('skips oversized ZIP entries without inflating them and extracts sequentially', async () => {
    const calls: string[] = [];
    const entry = (name: string, size: number, body = 'x') => ({
      name, dir: false, _data: { uncompressedSize: size },
      async: vi.fn(async () => { calls.push(name); return new Blob([body]); }),
    });
    const zip = { files: { 'a.txt': entry('a.txt', 1), 'huge.bin': entry('huge.bin', 25 * 1024 * 1024 + 1), 'b.txt': entry('b.txt', 1) } } as any;
    const result = await extractPackEntries(zip);
    expect(calls).toEqual(['a.txt', 'b.txt']);
    expect(result.entries.map(item => item.path)).toEqual(['a.txt', 'b.txt']);
    expect(result.skipped.some(item => item.path === 'huge.bin' && /25 MB/.test(item.reason))).toBe(true);
  });

  it('fails closed when ZIP size metadata is unavailable', async () => {
    const inflate = vi.fn(async () => new Blob(['x']));
    const zip = { files: { 'a.txt': { name: 'a.txt', dir: false, _data: {}, async: inflate } } } as any;
    await expect(extractPackEntries(zip)).rejects.toThrow(/sizes are unavailable/);
    expect(inflate).not.toHaveBeenCalled();
  });
});
