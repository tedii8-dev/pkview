/**
 * Stress scenarios for the VS visuals feature (second-go hardening round).
 * Each `it` is one user-plausible scenario: code variety, large/complex code,
 * layout edges, interactivity plumbing, pack/backup abuse, and security.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  classifyByName, detectVisualFromText, prepareVisualBlob, fencedCodeBlock,
  MAX_VISUAL_BYTES,
} from '../src/uninote/lib/visualMarker';
import {
  registerPreparedVisual, getLocalVisualRecord, hydrateVisuals, resolveLocalVisual,
  computeVisualId,
} from '../src/uninote/lib/visualsStore';
import { renderContent } from '../src/uninote/lib/renderContent';
import { parseContentIntoSegments } from '../src/uninote/lib/sectionContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import { planPackImport } from '../src/uninote/lib/packImport';
import { createVaultBackup, planVaultImport } from '../src/uninote/lib/vaultBackup';
import type { Folder, Note } from '../src/uninote/supabase';

const FID = 'visual_' + 'a'.repeat(64) + '.html';
const textFile = (name: string, text: string) => new File([text], name, { type: '' });
let seq = 0;
const idGen = () => `id-${seq++}`;
beforeEach(() => { seq = 0; });

/** Logical-size blob without allocating the bytes (parts reference one buffer). */
const MB = new Uint8Array(1024 * 1024);
const logicalBlob = (megabytes: number) => new Blob(Array.from({ length: megabytes }, () => MB));

const packBase = { destinationParentId: null, destinationLevel: 0, makeId: idGen, now: 1700000000000, existingFolders: [] as Folder[] };
const F = (path: string, body: string | Blob) => ({
  path,
  blob: typeof body === 'string' ? new Blob([body], { type: 'text/plain' }) : body,
});

describe('code variety: detection', () => {
  it('01 full HTML doc → runnable + bridge injected', async () => {
    const html = '<!doctype html><html><head><title>t</title></head><body><canvas></canvas><script>1</script></body></html>';
    expect(detectVisualFromText(html).sourceKind).toBe('html');
    const prepared = await prepareVisualBlob({ text: html });
    expect(await prepared.blob.text()).toContain('__pkVisualBridge');
  });
  it('02 HTML fragment → wrapped into a full document', async () => {
    const prepared = await prepareVisualBlob({ text: '<button id="b">Go</button>' });
    const doc = await prepared.blob.text();
    expect(doc).toContain('<html'); expect(doc).toContain('id="b"'); expect(doc).toContain('__pkVisualBridge');
  });
  it('03 inline SVG paste → diagram, stored verbatim (no bridge)', async () => {
    const svg = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    expect(detectVisualFromText(svg).sourceKind).toBe('svg');
    const prepared = await prepareVisualBlob({ text: svg });
    expect(prepared.mime).toBe('image/svg+xml');
    expect(await prepared.blob.text()).toBe(svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '));
  });
  it('04 JS canvas code → harness with ctx/canvas aliases', async () => {
    const prepared = await prepareVisualBlob({ text: 'const ctx = window.__pkCtx;\nctx.fillRect(0,0,10,10);' });
    const doc = await prepared.blob.text();
    expect(doc).toContain('id="stage-canvas"');
    expect(doc).toContain('window.ctx=');
    expect(doc).toContain('window.canvas=');
    expect(doc).toContain('__pkVisualBridge');
  });
  it('05 JS DOM code → harness captures errors visibly', async () => {
    const prepared = await prepareVisualBlob({ text: "document.getElementById('missing').textContent='x';" });
    const doc = await prepared.blob.text();
    expect(doc).toContain("addEventListener('error'");
    expect(doc).toContain('pk-log');
  });
  it('06 JS module syntax → type="module" harness', async () => {
    const prepared = await prepareVisualBlob({ text: "import { x } from './x.js';\nexport const y = x;" });
    expect(await prepared.blob.text()).toContain('type="module"');
  });
  it('07 JS containing </script> in a string → escaped, cannot break out', async () => {
    const src = 'const s = "</scr' + 'ipt><script>alert(1)</scr' + 'ipt>";';
    const prepared = await prepareVisualBlob({ text: src });
    const doc = await prepared.blob.text();
    expect(doc).toContain('<\\/script>');
    // The harness has four closing tags: setup, user chunk, bridge, and the
    // document-writer runtime. The in-string closer remains escaped, so it
    // cannot break out of the user script block.
    expect((doc.match(/<\/script>/g) || []).length).toBe(4);
  });
  it('08 JS with localStorage use → in-memory shim present in harness', async () => {
    const prepared = await prepareVisualBlob({ text: "localStorage.setItem('k','v'); console.log(localStorage.getItem('k'));" });
    const doc = await prepared.blob.text();
    expect(doc).toContain('localStorage');
    expect(doc).toContain('defineProperty');
  });
  it('09 plain English prose → code/text (never fake-runs as JS)', () => {
    const prose = 'The mitochondria is the powerhouse of the cell. Photosynthesis converts light energy into chemical energy stored in glucose molecules.';
    const detected = detectVisualFromText(prose);
    expect(detected.runnable).toBe(false);
    expect(detected.sourceKind).toBe('code');
  });
  it('10 invalid JSON → fenced code path, not a broken JSON harness', async () => {
    expect(detectVisualFromText('{bad json').sourceKind).toBe('code');
    await expect(prepareVisualBlob({ text: '{bad json' })).rejects.toThrow(/code block/);
  });
  it('11 CSS @keyframes → preserved, demo elements generated', async () => {
    const css = '@keyframes spin { to { transform: rotate(360deg) } } .wheel { animation: spin 2s linear infinite; }';
    const prepared = await prepareVisualBlob({ text: css });
    const doc = await prepared.blob.text();
    expect(doc).toContain('@keyframes spin');
    expect(doc).toContain('class="wheel"');
  });
  it('12 CSS breakout attempt (as .css file) → escaped', async () => {
    const css = '.x{} </style><script>alert(1)<\/style>';
    const prepared = await prepareVisualBlob({ file: textFile('evil.css', css) });
    const doc = await prepared.blob.text();
    expect(doc).not.toContain('</style><script>alert(1)');
  });
  it('13 C++ file → displayed source, prepare refuses to "run" it', async () => {
    expect(classifyByName('main.cpp', 'text/x-c++src')?.runnable).toBe(false);
    await expect(prepareVisualBlob({ file: textFile('main.cpp', 'int main(){return 0;}') })).rejects.toThrow(/code block/);
    expect(fencedCodeBlock('int main(){}', 'cpp')).toContain('```cpp');
  });
  it('14 Python file → python fence language', () => {
    expect(classifyByName('sim.py', '')?.language).toBe('python');
  });
  it('15 TSX file → code (browsers cannot run TSX natively)', () => {
    const c = classifyByName('App.tsx', 'text/typescript');
    expect(c?.runnable).toBe(false);
    expect(c?.language).toBe('tsx');
  });
  it('16 JSON array → pretty harness with items', async () => {
    const prepared = await prepareVisualBlob({ text: '[1, 2, {"name":"wave"}]' });
    const doc = await prepared.blob.text();
    expect(doc).toContain('&quot;name&quot;: &quot;wave&quot;');
  });
});

describe('large & complex code', () => {
  it('17 file over 25 MB → rejected before storage', async () => {
    const big = new File([logicalBlob(26)], 'big.html', { type: 'text/html' });
    await expect(prepareVisualBlob({ file: big })).rejects.toThrow(/25 MB/);
    expect(big.size).toBeGreaterThan(MAX_VISUAL_BYTES);
  });
  it('18 pack with 301 entries → rejected', async () => {
    const entries = Array.from({ length: 301 }, (_, i) => F(`notes/n${i}.md`, '# x'));
    await expect(planPackImport(entries, packBase)).rejects.toThrow(/more than 300/);
  });
  it('19 pack entry over 25 MB → skipped with reason, rest imports', async () => {
    const plan = await planPackImport([
      F('notes/ok.md', '# Fine'),
      F('visuals/huge.html', logicalBlob(26)),
    ], packBase);
    expect(plan.skipped.some(s => s.path === 'visuals/huge.html' && /25 MB/.test(s.reason))).toBe(true);
    expect(plan.note.sections[0].title).toBe('Fine');
  });
  it('20 pack expanding past 100 MB total → rejected', async () => {
    const entries = [0, 1, 2, 3, 4].map(i => F(`visuals/v${i}.bin`, logicalBlob(21)));
    await expect(planPackImport(entries, packBase)).rejects.toThrow(/100 MB/);
  });
  it('21 large JSON (2000 keys) → harness renders the tail', async () => {
    const obj: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) obj[`k${i}`] = i;
    const prepared = await prepareVisualBlob({ text: JSON.stringify(obj) });
    const doc = await prepared.blob.text();
    expect(doc).toContain('&quot;k1999&quot;: 1999');
  });
  it('22 long JS (3000 lines) → harness builds intact', async () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `const v${i} = ${i};`).join('\n');
    const prepared = await prepareVisualBlob({ text: lines });
    const doc = await prepared.blob.text();
    expect(doc).toContain('const v0 = 0;');
    expect(doc).toContain('const v2999 = 2999;');
  });
});

describe('render layout', () => {
  const readCss = () => { const fs = require('fs'); return fs.readFileSync(process.cwd() + '/src/app/globals.css', 'utf8'); };
  it('23 small + left visual → CSS-driven 35% width, left data attrs', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('s.html', '<html>x</html>') });
    const id = await registerPreparedVisual(prepared, 's.html');
    await hydrateVisuals(`[pk-visual](${id})`);
    const html = renderContent(`[pk-visual](${id}) @@left:small@@`);
    expect(html).toContain('data-align="left"');
    expect(html).toContain('data-size="small"');
    // Sizing is CSS-driven via the shared .media-embed-wrapper rules (the
    // sanitizer strips inline styles — same as upstream images).
    const css = readCss();
    expect(css).toMatch(/\.media-embed-wrapper\[data-size="small"\][^}]*width:\s*35%/);
    expect(css).toMatch(/\.media-embed-wrapper\[data-align="left"\][^}]*margin-right:\s*auto/);
  });
  it('24 full + center visual → 100% width', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('s.html', '<html>y</html>') });
    const id = await registerPreparedVisual(prepared, 's.html');
    await hydrateVisuals(`[pk-visual](${id})`);
    const html = renderContent(`[pk-visual](${id}) @@center:full@@`);
    expect(html).toContain('data-size="full"');
    expect(readCss()).toMatch(/\.media-embed-wrapper\[data-size="full"\][^}]*width:\s*100%/);
  });
  it('25 two visuals + image + youtube → all embeds, no leaked tokens', async () => {
    const p1 = await prepareVisualBlob({ file: textFile('a.html', '<html>1</html>') });
    const p2 = await prepareVisualBlob({ file: textFile('b.html', '<html>2</html>') });
    const id1 = await registerPreparedVisual(p1, 'a.html');
    const id2 = await registerPreparedVisual(p2, 'b.html');
    await hydrateVisuals(`[pk-visual](${id1}) [pk-visual](${id2})`);
    const html = renderContent([
      `[pk-visual](${id1}) @@center:large@@`, '',
      '![photo](https://example.com/a.png) @@center:medium@@', '',
      `[pk-visual](${id2}) @@center:large@@`, '',
      '[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@center:large@@',
    ].join('\n'));
    expect(html).not.toContain('TOKENX');
    expect((html.match(/visual-embed-wrapper/g) || []).length).toBe(2);
    expect(html).toContain('youtube-nocookie');
  });
  it('26 visual marker inside a fenced code block → literal text, no embed', () => {
    const html = renderContent('Example:\n\n```md\n[pk-visual](' + FID + ') @@center:large@@\n```\n\nDone');
    expect(html).not.toContain('visual-embed-wrapper');
    expect(html).toContain('pk-visual');
  });
  it('27 visuals at document start and end both render', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('s.html', '<html>z</html>') });
    const id = await registerPreparedVisual(prepared, 's.html');
    await hydrateVisuals(`[pk-visual](${id})`);
    const html = renderContent(`[pk-visual](${id}) @@center:large@@\n\nMiddle text\n\n[pk-visual](${id}) @@center:large@@`);
    expect((html.match(/visual-embed-wrapper/g) || []).length).toBe(2);
  });
  it('28 consecutive visual lines (no blank line) → two embeds', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('s.html', '<html>w</html>') });
    const id = await registerPreparedVisual(prepared, 's.html');
    await hydrateVisuals(`[pk-visual](${id})`);
    const html = renderContent(`[pk-visual](${id}) @@center:large@@\n[pk-visual](${id}) @@center:large@@`);
    expect((html.match(/visual-embed-wrapper/g) || []).length).toBe(2);
  });
  it('29 four-backtick fence containing a marker → still literal', () => {
    const html = renderContent('````md\n```\n[pk-visual](' + FID + ') @@center:large@@\n```\n````');
    expect(html).not.toContain('visual-embed-wrapper');
  });
});

describe('structured parser interplay', () => {
  it('30 image → visual → youtube sequence keeps order + lineIndexes', () => {
    const content = [
      '![a](https://e.com/a.png) @@center:large@@', '',
      `[pk-visual](${FID}) @@right:medium@@`, '',
      '[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@center:large@@',
    ].join('\n');
    const media = parseContentIntoSegments(content).filter(sg => sg.type === 'media');
    expect(media.map(m => m.media!.type)).toEqual(['image', 'visual', 'video']);
    expect(media[1].media!.visualId).toBe(FID);
    expect(media[1].media!.align).toBe('right');
    expect(media[1].media!.size).toBe('medium');
    const idxs = media.map(m => m.media!.lineIndex);
    expect(idxs[0]).toBeLessThan(idxs[1]);
    expect(idxs[1]).toBeLessThan(idxs[2]);
  });
  it('31 legacy @@left-medium@@ suffix parses on visuals', () => {
    const segs = parseContentIntoSegments(`[pk-visual](${FID}) @@left-medium@@`);
    const media = segs.find(sg => sg.type === 'media');
    expect(media?.media?.align).toBe('left');
    expect(media?.media?.size).toBe('medium');
  });
});

describe('pack import abuse & edges', () => {
  it('32 manifest visual missing from zip → skipped with reason', async () => {
    const manifest = JSON.stringify({ format: 'pk-note-pack', version: 1, title: 'T', visuals: [{ file: 'visuals/gone.html' }] });
    const plan = await planPackImport([F('pack.json', manifest), F('notes/a.md', '# A')], packBase);
    expect(plan.skipped.some(s => s.reason.includes('missing from the ZIP'))).toBe(true);
  });
  it('33 duplicate zip paths → second occurrence skipped', async () => {
    const plan = await planPackImport([F('notes/a.md', '# One'), F('notes/a.md', '# Two')], packBase);
    expect(plan.skipped.some(s => s.reason.includes('Duplicate'))).toBe(true);
    expect(plan.note.sections[0].content).toContain('One');
  });
  it('34 backslash-separated entry paths are normalised', async () => {
    const plan = await planPackImport([F('notes\\win.md', '# Windows')], packBase);
    expect(plan.note.sections[0].title).toBe('Windows');
  });
  it('35 nested traversal notes/../../evil.md → rejected as unsafe', async () => {
    const plan = await planPackImport([F('notes/../../evil.md', 'x'), F('notes/ok.md', '# Ok')], packBase);
    expect(plan.skipped.some(s => s.reason.includes('Unsafe'))).toBe(true);
    expect(plan.imported).toEqual(['notes/ok.md']);
  });
  it('36 root-level markdown (no notes/ prefix) becomes a section', async () => {
    const plan = await planPackImport([F('chapter1.md', '# Chapter 1\nBody')], packBase);
    expect(plan.note.sections[0].title).toBe('Chapter 1');
  });
  it('37 code/ python file → Source code section with python fence', async () => {
    const plan = await planPackImport([F('notes/a.md', '# A'), F('code/sim.py', 'print("hi")')], packBase);
    const all = plan.note.sections.map(s => s.content).join('\n');
    expect(all).toContain('```python');
    expect(all).toContain('print("hi")');
  });
  it('38 two-phase: planning stores nothing; registration after save resolves', async () => {
    const plan = await planPackImport([
      F('notes/a.md', '# A'),
      F('visuals/sim.html', '<html><script>1</script></html>'),
    ], packBase);
    expect(plan.pendingVisuals).toHaveLength(1);
    const pending = plan.pendingVisuals[0];
    expect(await getLocalVisualRecord(pending.id)).toBeNull();
    const registeredId = await registerPreparedVisual(pending.prepared, pending.filename);
    expect(registeredId).toBe(pending.id);
    expect(await getLocalVisualRecord(pending.id)).not.toBeNull();
    await hydrateVisuals(`[pk-visual](${pending.id})`);
    expect(resolveLocalVisual(pending.id)).toContain('blob:');
  });
  it('39 pack html visual carries the viewer bridge', async () => {
    const plan = await planPackImport([
      F('notes/a.md', '# A'),
      F('visuals/sim.html', '<html><body>hi</body></html>'),
    ], packBase);
    const doc = await plan.pendingVisuals[0].prepared.blob.text();
    expect(doc).toContain('__pkVisualBridge');
  });
});

describe('backup interplay', () => {
  const noteWith = (content: string): Note => ({
    id: 'note_1', folderId: 'folder_1', title: 'T', createdAt: 1, updatedAt: 1, isLocalOnly: true,
    sections: [{ id: 's1', title: 'S', content }],
  } as unknown as Note);
  const readVisual = async (vid: string) => {
    const rec = await getLocalVisualRecord(vid);
    return rec ? { blob: rec.blob, kind: rec.kind, title: rec.title, mime: rec.mime } : null;
  };

  it('40 SVG visual backup round-trip preserves mime', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('d.svg', '<svg viewBox="0 0 5 5"></svg>') });
    const id = await registerPreparedVisual(prepared, 'd.svg');
    const backup = await createVaultBackup([noteWith(`[pk-visual](${id}) @@center:large@@`)], [], async () => null, readVisual);
    expect(backup.version).toBe(3);
    expect(backup.visuals?.[id]?.mime).toBe('image/svg+xml');
    const plan = planVaultImport(JSON.parse(JSON.stringify(backup)), 'folder_1');
    expect(plan.visuals[id].mime).toBe('image/svg+xml');
  });
  it('41 forged backup visual mime (text/javascript) → rejected', () => {
    const forged = {
      format: 'uninote-vault', version: 3, exportedAt: 1,
      notes: [{ id: 'note_1', folderId: 'folder_1', title: 'T', sections: [{ id: 's1', title: 'S', content: 'x' }], createdAt: 1, updatedAt: 1 }],
      folders: [], media: {},
      visuals: { [FID]: { mime: 'text/javascript', kind: 'simulation', title: 'x', dataUrl: 'data:text/javascript;base64,QQ==' } },
    };
    expect(() => planVaultImport(forged, 'folder_1')).toThrow(/Invalid visuals archive/);
  });
  it('42 two visuals in one note → both exported at v3', async () => {
    const p1 = await prepareVisualBlob({ file: textFile('a.html', '<html>1</html>') });
    const p2 = await prepareVisualBlob({ file: textFile('b.svg', '<svg></svg>') });
    const id1 = await registerPreparedVisual(p1, 'a.html');
    const id2 = await registerPreparedVisual(p2, 'b.svg');
    const backup = await createVaultBackup(
      [noteWith(`[pk-visual](${id1}) @@center:large@@\n\n[pk-visual](${id2}) @@center:large@@`)],
      [], async () => null, readVisual,
    );
    expect(Object.keys(backup.visuals || {}).sort()).toEqual([id1, id2].sort());
  });
});

describe('store semantics', () => {
  it('43 computeVisualId is deterministic and extension-sensitive', async () => {
    const blob = new Blob(['hello'], { type: 'text/html' });
    const a = await computeVisualId(blob, 'html');
    const b = await computeVisualId(blob, 'html');
    const c = await computeVisualId(blob, 'svg');
    expect(a).toBe(b);
    expect(a).toMatch(/^visual_[a-f0-9]{64}\.html$/);
    expect(c.endsWith('.svg')).toBe(true);
    expect(c).not.toBe(a);
  });
  it('44 CSS sourceText survives storage (viewer Source view)', async () => {
    const css = '.hero { color: red; }';
    const prepared = await prepareVisualBlob({ text: css });
    const id = await registerPreparedVisual(prepared, 'x.css');
    const rec = await getLocalVisualRecord(id);
    expect(rec?.sourceText).toBe(css);
    expect(rec?.sourceKind).toBe('css');
  });
  it('45 kindHint graph is preserved for an html visual', async () => {
    const prepared = await prepareVisualBlob({ file: textFile('g.html', '<html>g</html>'), kindHint: 'graph' });
    expect(prepared.kind).toBe('graph');
    const id = await registerPreparedVisual(prepared, 'g.html');
    const rec = await getLocalVisualRecord(id);
    expect(rec?.kind).toBe('graph');
  });
});

describe('sanitizer security', () => {
  it('46 hostile external iframe in note HTML → dropped', () => {
    const out = sanitizeNoteHtml('<p>a</p><iframe src="https://evil.example/x"></iframe>');
    expect(out).not.toContain('evil.example');
  });
  it('47 visual iframe with javascript: src → dropped despite valid id', () => {
    const out = sanitizeNoteHtml(`<iframe data-visual-id="${FID}" src="javascript:alert(1)"></iframe><p>x</p>`);
    expect(out).not.toContain('javascript:');
  });
  it('48 img onerror handler → stripped', () => {
    const out = sanitizeNoteHtml('<img src="x.png" onerror="alert(1)">');
    expect(out).not.toContain('onerror');
  });
  it('49 visual iframe sandbox can never gain allow-same-origin', () => {
    const out = sanitizeNoteHtml(`<iframe data-visual-id="${FID}" src="blob:http://localhost/abc" sandbox="allow-scripts allow-same-origin allow-modals"></iframe>`);
    expect(out).toContain('sandbox="allow-scripts"');
    expect(out).not.toContain('allow-same-origin');
    expect(out).not.toContain('allow-modals');
    expect(out).toContain('pointer-lock');
  });
});
