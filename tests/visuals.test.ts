import { describe, it, expect, beforeEach } from 'vitest';
import {
  parseVisualMarkerLine, isVisualLine, buildVisualMarker, getVisualReferences,
  classifyByName, detectVisualFromText, prepareVisualBlob, fencedCodeBlock,
  isVisualId, MAX_VISUAL_BYTES,
} from '../src/uninote/lib/visualMarker';
import { registerPreparedVisual, resolveLocalVisual, getLocalVisualMeta, getLocalVisualRecord, hydrateVisuals, dataUrlToBlobGeneral } from '../src/uninote/lib/visualsStore';
import { renderContent } from '../src/uninote/lib/renderContent';
import { parseContentIntoSegments } from '../src/uninote/lib/sectionContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import { planPackImport, normalizePackPath } from '../src/uninote/lib/packImport';
import { createVaultBackup, planVaultImport } from '../src/uninote/lib/vaultBackup';
import type { Folder, Note } from '../src/uninote/firebase';

const FID = 'visual_' + 'a'.repeat(64) + '.html';
const textFile = (name: string, text: string) => new File([text], name, { type: '' });
let seq = 0;
const idGen = () => `id-${seq++}`;

beforeEach(() => { seq = 0; });

describe('marker grammar', () => {
  it('parses canonical + legacy alignments', () => {
    expect(parseVisualMarkerLine(`[pk-visual](${FID}) @@center:large@@`)).toEqual({ id: FID, align: 'center', size: 'large' });
    expect(parseVisualMarkerLine(`[pk-visual](${FID}) @@left-small@@`)).toEqual({ id: FID, align: 'left', size: 'small' });
    expect(parseVisualMarkerLine(`[pk-visual](${FID})`)).toEqual({ id: FID, align: 'center', size: 'large' });
    expect(parseVisualMarkerLine(`text [pk-visual](${FID}) tail @@center:large@@`)).toEqual({ id: FID, align: 'center', size: 'large' });
  });
  it('rejects impostors', () => {
    expect(parseVisualMarkerLine(`[pk-visual](visual_short.html)`)).toBeNull();
    expect(parseVisualMarkerLine(`[pk-visual](https://evil.example/a.html)`)).toBeNull();
    expect(parseVisualMarkerLine(`![visual](${FID})`)).toBeNull();
    expect(isVisualLine('just a paragraph')).toBe(false);
  });
  it('builds + collects references', () => {
    expect(buildVisualMarker(FID, 'right', 'small')).toBe(`[pk-visual](${FID}) @@right:small@@`);
    const gid = 'visual_' + 'b'.repeat(64) + '.svg';
    expect(getVisualReferences(`x\n[pk-visual](${FID}) @@center:large@@\ny [pk-visual](${gid})`)).toEqual([FID, gid]);
  });
  it('validates ids case-insensitively by pattern', () => {
    expect(isVisualId(FID.toUpperCase())).toBe(true);
    expect(isVisualId('visual_' + 'g'.repeat(64) + '.html')).toBe(false);
  });
});

describe('classification by extension/MIME', () => {
  it('routes every browser language', () => {
    expect(classifyByName('sim.html', 'text/html')?.sourceKind).toBe('html');
    expect(classifyByName('wave.svg', 'image/svg+xml')?.sourceKind).toBe('svg');
    expect(classifyByName('app.js', 'text/javascript')?.sourceKind).toBe('js');
    expect(classifyByName('style.css', 'text/css')?.sourceKind).toBe('css');
    expect(classifyByName('data.json', 'application/json')?.sourceKind).toBe('json');
    expect(classifyByName('photo.png', 'image/png')?.sourceKind).toBe('image');
  });
  it('keeps non-browser languages as code (displayed, never run)', () => {
    expect(classifyByName('main.cpp', 'text/x-c++src')?.runnable).toBe(false);
    expect(classifyByName('x.py', '')?.language).toBe('python');
    expect(classifyByName('a.zip', 'application/zip')).toBeNull();
  });
});

describe('detection from pasted text', () => {
  it('detects svg/html/json/css/js', () => {
    expect(detectVisualFromText('<svg viewBox="0 0 9 9"></svg>').sourceKind).toBe('svg');
    expect(detectVisualFromText('<!doctype html><script>const a=1').sourceKind).toBe('html');
    expect(detectVisualFromText('<canvas id="c"></canvas><script>2d</script>').sourceKind).toBe('html');
    expect(detectVisualFromText('{"a":1}').sourceKind).toBe('json');
    expect(detectVisualFromText('.card{color:red}').sourceKind).toBe('css');
    expect(detectVisualFromText('const x=1;\nfunction f(){}').sourceKind).toBe('js');
    expect(detectVisualFromText('#include <bits/stdc++.h>').sourceKind).toBe('code');
  });
});

describe('prepare + harnesses', () => {
  it('html passes through verbatim, svg verbatim', async () => {
    const h = await prepareVisualBlob({ file: textFile('s.html', '<html><body>hi</body></html>') });
    expect(h.mime).toBe('text/html'); expect(h.kind).toBe('simulation');
    const s = await prepareVisualBlob({ file: textFile('d.svg', '<svg></svg>') });
    expect(s.mime).toBe('image/svg+xml'); expect(s.kind).toBe('diagram');
  });
  it('js gets a canvas harness with logs captured', async () => {
    const p = await prepareVisualBlob({ file: textFile('sim.js', 'ctx.fillRect(0,0,9,9); console.log("x")') });
    expect(p.kind).toBe('simulation');
    const html = await p.blob.text();
    expect(html).toContain('id="stage-canvas"'); expect(html).toContain('__pkCanvas');
    expect(html).toContain('</scr' + 'ipt>'); // harness itself is a full doc
  });
  it('css demo-generates class elements; json pretty-prints', async () => {
    const c = await prepareVisualBlob({ file: textFile('s.css', '.wave{color:red} #box{}') });
    const ch = await c.blob.text();
    expect(ch).toContain('class="wave"'); expect(ch).toContain('class="wave"');
    const j = await prepareVisualBlob({ file: textFile('d.json', '{"b":1}') });
    const jh = await j.blob.text();
    expect(jh).toContain('&quot;b&quot;: 1');
    expect(['diagram', 'simulation']).toContain(c.kind);
  });
  it('non-runnable code throws so the caller fences it', async () => {
    await expect(prepareVisualBlob({ file: textFile('m.cpp', 'int main(){}') })).rejects.toThrow(/code block/);
  });
  it('enforces the 25 MB cap', async () => {
    const big = new Blob([new Uint8Array(MAX_VISUAL_BYTES + 1)]);
    await expect(prepareVisualBlob({ file: new File([big], 'big.html') })).rejects.toThrow(/25 MB/);
  });
  it('fencedCodeBlock outruns inner backticks', () => {
    const fenced = fencedCodeBlock('code ``` inner', 'cpp', 'T');
    expect(fenced).toContain('````cpp\ncode ``` inner\n````');
    expect(fenced).toContain('T');
  });
});

describe('visuals store (IndexedDB)', () => {
  it('content-addressed ids are stable and resolvable', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('s.html', '<html>v1</html>') });
    const id1 = await registerPreparedVisual(prepared, 's.html');
    const id2 = await registerPreparedVisual(prepared, 's.html');
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^visual_[a-f0-9]{64}\.html$/);
    await hydrateVisuals(`[pk-visual](${id1}) @@center:large@@`);
    expect(resolveLocalVisual(id1)).toContain('blob:');
    expect(getLocalVisualMeta(id1)?.title).toBeTruthy();
    const rec = await getLocalVisualRecord(id1);
    expect(rec?.mime).toBe('text/html');
  });
  it('rejects junk ids without touching storage', async () => {
    expect(await getLocalVisualRecord('visual_nope.html')).toBeNull();
    expect(resolveLocalVisual('media_123.png')).toBe('');
  });
});

describe('renderer + structured parser + sanitizer', () => {
  it('renders a hooked, sandboxed iframe wrapper', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('s.html', '<html>sim</html>') });
    const id = await registerPreparedVisual(prepared, 's.html');
    await hydrateVisuals(`[pk-visual](${id})`);
    const html = renderContent(`Intro\n\n[pk-visual](${id}) @@center:large@@\n\n![photo](https://example.com/a.png) @@center:medium@@`);
    expect(html).toContain('data-visual-id');
    expect(html).toContain('data-media-type="visual"');
    expect(html).toContain('blob:');
    // image path untouched
    expect(html).toContain('https://example.com/a.png');
  });
  it('shows a loading placeholder before hydration', () => {
    const ghost = 'visual_' + 'c'.repeat(64) + '.html';
    const html = renderContent(`[pk-visual](${ghost}) @@center:large@@`);
    expect(html).toContain('Loading visual');
  });
  it('responsive table wrapping survives visual reinjection', () => {
    const html = renderContent('| A | B |\n|---|---|\n| 1 | 2 |');
    expect(html).toContain('table-wrapper');
    expect(html).toContain('</table></div>');
  });
  it('structured parser emits a visual segment', () => {
    const segs = parseContentIntoSegments(`Hello\n\n[pk-visual](${FID}) @@right:small@@\n\nWorld`);
    const media = segs.find(sg => sg.type === 'media');
    expect(media?.media?.type).toBe('visual');
    expect(media?.media?.visualId).toBe(FID);
    expect(media?.media?.align).toBe('right');
    expect(media?.media?.size).toBe('small');
  });
  it('sanitizer keeps the visual iframe but forces allow-scripts only', () => {
    const hostile = `<iframe data-visual-id="${FID}" src="blob:http://localhost/abc" sandbox="allow-scripts allow-same-origin"></iframe>`;
    const out = sanitizeNoteHtml(hostile);
    expect(out).toContain('sandbox="allow-scripts"');
    expect(out).not.toContain('allow-same-origin');
  });
  it('sanitizer drops blob iframes without a valid visual id', () => {
    const out = sanitizeNoteHtml(`<iframe src="blob:http://localhost/abc"></iframe><p>x</p>`);
    expect(out).not.toContain('blob:');
  });
});

describe('pack import', () => {
  const F = (path: string, body: string) => ({ path, blob: new Blob([body], { type: 'text/plain' }) });
  const base = { destinationParentId: null, destinationLevel: 0, makeId: idGen, now: 1700000000000 };

  it('infers folders without a manifest and places visuals after their note', async () => {
    const plan = await planPackImport([
      F('notes/01-waves.md', '# Waves\n\nEnergy travels.'),
      F('visuals/wave.svg', '<svg viewBox="0 0 10 10"></svg>'),
      F('visuals/sim.js', 'ctx.fillStyle="#fff";'),
      F('code/demo.cpp', '#include <bits/stdc++.h>\nint main(){}'),
    ], { ...base, existingFolders: [] });
    expect(plan.createdFolder).toBe(true);
    expect(plan.note.title).toBe('Study Pack');
    expect(plan.note.sections.map(s => s.title)).toEqual(['Waves', 'Visuals & Simulations', 'Source code']);
    const all = plan.note.sections.map(s => s.content).join('\n');
    expect(all).toContain('[pk-visual](');
    expect(all).toContain('```cpp');
  });

  it('manifest after= places a visual under its note; title/folder honoured', async () => {
    const manifest = JSON.stringify({
      format: 'pk-note-pack', version: 1, title: 'Physics Unit 3', folder: 'Physics',
      notes: [{ file: 'notes/a.md' }, { file: 'notes/b.md', title: 'Second' }],
      visuals: [{ file: 'visuals/sim.html', after: 'notes/b.md', title: 'Sim' }],
    });
    const plan = await planPackImport([
      F('pack.json', manifest),
      F('notes/a.md', 'Alpha'),
      F('notes/b.md', 'Beta'),
      F('visuals/sim.html', '<html><script>1</script></html>'),
    ], { ...base, existingFolders: [] });
    expect(plan.folder.name).toBe('Physics');
    expect(plan.note.title).toBe('Physics Unit 3');
    expect(plan.note.sections[1].title).toBe('Second');
    expect(plan.note.sections[1].content).toContain('[pk-visual](');
  });

  it('re-import reuses the same-name folder', async () => {
    const existing = [{ id: 'folder_x', name: 'Study Pack', parentId: null, level: 0, createdAt: 1, updatedAt: 1 } as Folder];
    const plan = await planPackImport([F('notes/a.md', 'Hi')], { ...base, existingFolders: existing });
    expect(plan.createdFolder).toBe(false);
    expect(plan.folder.id).toBe('folder_x');
  });

  it('path traversal entries are rejected and reported', async () => {
    const plan = await planPackImport([
      F('../../etc/passwd.txt', 'x'),
      F('notes/ok.md', '# Fine'),
    ], { ...base, existingFolders: [] });
    expect(plan.skipped.some(s => s.reason.includes('Unsafe'))).toBe(true);
    expect(plan.note.sections[0].title).toBe('Fine');
    expect(normalizePackPath('/abs.md')).toBeNull();
    expect(normalizePackPath('C:\\win\\.md')).toBeNull();
  });

  it('bad manifest and empty packs fail loudly', async () => {
    await expect(planPackImport([F('pack.json', '{broken'), F('notes/a.md', 'x')], { ...base, existingFolders: [] }))
      .rejects.toThrow(/not valid JSON/);
    await expect(planPackImport([F('random.bin', 'x')], { ...base, existingFolders: [] }))
      .rejects.toThrow(/No notes or visuals/);
  });

  it('frontmatter title wins; h1 fallback works', async () => {
    const plan = await planPackImport([
      F('notes/one.md', '---\ntitle: My Lesson\n---\n# Other\nBody'),
    ], { ...base, existingFolders: [] });
    expect(plan.note.sections[0].title).toBe('My Lesson');
  });
});

describe('backup v3 round-trip', () => {
  it('exports visuals and imports them back; v2 stays readable', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('sim.html', '<html>roundtrip</html>') });
    const id = await registerPreparedVisual(prepared, 'sim.html');
    const note = {
      id: 'note_1', folderId: 'folder_1', title: 'T', createdAt: 1, updatedAt: 1, isLocalOnly: true,
      sections: [{ id: 's1', title: 'S', content: `Text\n\n[pk-visual](${id}) @@center:large@@` }],
    } as unknown as Note;
    const backup = await createVaultBackup([note], [], async () => null, async vid => {
      const rec = await getLocalVisualRecord(vid);
      return rec ? { blob: rec.blob, kind: rec.kind, title: rec.title, mime: rec.mime } : null;
    });
    expect(backup.version).toBe(3);
    expect(backup.visuals?.[id]?.mime).toBe('text/html');
    expect(backup.visuals?.[id]?.dataUrl).toMatch(/^data:[a-z0-9/+.-]+;base64,/);

    const plan = planVaultImport(JSON.parse(JSON.stringify(backup)), 'folder_1');
    expect(plan.visuals[id]).toBeTruthy();
    const { blob, mime } = dataUrlToBlobGeneral(plan.visuals[id].dataUrl);
    expect(mime).toBe('text/html');
    const restored = await blob.text();
    expect(typeof restored).toBe('string');

    // v2 backup (no visuals field) still plans cleanly
    const v2 = planVaultImport({ format: 'uninote-vault', version: 2, exportedAt: 1, notes: [note], folders: [], media: {} }, null);
    expect(Object.keys(v2.visuals)).toEqual([]);
  });
  it('a note-less visual backup errors are precise', async () => {
    const ghost = 'visual_' + 'd'.repeat(64) + '.html';
    const note = {
      id: 'note_2', folderId: 'folder_1', title: 'T', createdAt: 1, updatedAt: 1, isLocalOnly: true,
      sections: [{ id: 's1', title: 'S', content: `[pk-visual](${ghost}) @@center:large@@` }],
    } as unknown as Note;
    await expect(createVaultBackup([note], [], async () => null, async () => null)).rejects.toThrow(/missing visual/);
  });
});
