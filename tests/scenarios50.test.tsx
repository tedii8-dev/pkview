import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import JSZip from 'jszip';
import {
  detectVisualFromText, prepareVisualBlob, classifyByName, stripMarkdownFence,
  isSvgDocument, fencedCodeBlock, buildVisualMarker,
} from '../src/uninote/lib/visualMarker';
import {
  registerPreparedVisual, getLocalVisualRecord, hydrateVisuals, resolveLocalVisual,
  getLocalVisualMeta, setCloudVisualFetcher,
} from '../src/uninote/lib/visualsStore';
import {
  bundleVisualFolder, bundleVisualZip, normalizeBundlePath, looksLikeVisualFolder,
} from '../src/uninote/lib/visualBundle';
import { renderContent } from '../src/uninote/lib/renderContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import { planPackImport } from '../src/uninote/lib/packImport';
import { VisualModal } from '../src/uninote/components/modals';

const blobOf = (text: string, type = 'text/plain') => new Blob([text], { type });
const fileOf = (text: string, name: string, type = '') => new File([text], name, { type });
const HTML_WITH_SVG = '<!doctype html><html><head><title>Wave</title></head><body>'
  + '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'
  + '<canvas id="c" width="300" height="150"></canvas>'
  + '<script>const ctx=document.getElementById("c").getContext("2d");ctx.fillRect(0,0,10,10);</script>'
  + '</body></html>';

let seq = 0;
const folderOf = (currentParentId: string | null) => ({
  id: `folder_${seq++}`, name: 'Pack', parentId: currentParentId, level: 0, createdAt: 1, updatedAt: 1,
} as any);

beforeEach(() => { seq = 0; });
afterEach(() => { cleanup(); setCloudVisualFetcher(null); });

describe('A — reported paste bug and classification (1–15)', () => {
  it('01 REGRESSION: HTML doc with inline <svg> → runnable simulation, bridge, iframe (not broken img alt)', async () => {
    const c = detectVisualFromText(HTML_WITH_SVG);
    expect(c.sourceKind).toBe('html');
    expect(c.runnable).toBe(true);
    const p = await prepareVisualBlob({ text: HTML_WITH_SVG, title: 'Pasted visual' });
    expect(p.mime).toBe('text/html');
    expect(p.kind).toBe('simulation');
    const doc = await p.blob.text();
    expect(doc).toContain('__pkVisualBridge');
    expect(doc).toContain('<svg viewBox="0 0 10 10">');
    expect(doc).not.toContain('```');
    const id = await registerPreparedVisual(p, 'pasted-visual');
    const rec = await getLocalVisualRecord(id);
    expect(rec?.mime).toBe('text/html');
    const html = renderContent(`[pk-visual](${id}) @@center:large@@`);
    expect(html).toContain(`<iframe data-visual-id="${id}"`);
    expect(html).not.toContain('alt="Pasted visual"');
    expect(html).not.toContain('<img');
    expect(sanitizeNoteHtml(html)).toContain('sandbox="allow-scripts"');
  });

  it('02 HTML fragment containing inline <svg> → html simulation', () => {
    expect(detectVisualFromText('<div><svg viewBox="0 0 1 1"></svg><p>hi</p></div>').sourceKind).toBe('html');
  });

  it('03 BOM + whitespace before <!doctype html> → html', () => {
    expect(detectVisualFromText('\uFEFF  \n<!doctype html><svg></svg>').sourceKind).toBe('html');
  });

  it('04 XML prolog + <html> → html, not svg', () => {
    expect(detectVisualFromText('<?xml version="1.0"?><html><body><svg/></body></html>').sourceKind).toBe('html');
  });

  it('05 <?xml?> + <!DOCTYPE svg> + <svg> root → svg diagram', () => {
    const svg = '<?xml version="1.0"?><!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>';
    expect(detectVisualFromText(svg).sourceKind).toBe('svg');
    expect(isSvgDocument(svg)).toBe(true);
  });

  it('06 leading HTML comment before <svg> root → svg', () => {
    expect(isSvgDocument('<!-- chart -->\n<svg viewBox="0 0 1 1"></svg>')).toBe(true);
  });

  it('07 <!doctype html> with <script> but no <html> tag → html', () => {
    expect(detectVisualFromText('<!doctype html><script>const a=1</script>').sourceKind).toBe('html');
  });

  it('08 fenced ```html around HTML with inline <svg> → fence stripped, html', async () => {
    const pasted = '```html\n' + HTML_WITH_SVG + '\n```';
    const c = detectVisualFromText(pasted);
    expect(c.sourceKind).toBe('html');
    const p = await prepareVisualBlob({ text: pasted });
    expect(await p.blob.text()).not.toContain('```');
    expect(await p.blob.text()).toContain('<canvas');
  });

  it('09 fenced ```svg around HTML document → html (never image/svg+xml)', async () => {
    const pasted = '```svg\n' + HTML_WITH_SVG + '\n```';
    expect(detectVisualFromText(pasted).sourceKind).toBe('html');
    const p = await prepareVisualBlob({ text: pasted });
    expect(p.mime).toBe('text/html');
  });

  it('10 fenced ```svg around real SVG → svg verbatim, no fences', async () => {
    const svg = '<svg viewBox="0 0 4 4"><circle cx="2" cy="2" r="2"/></svg>';
    const p = await prepareVisualBlob({ text: '```svg\n' + svg + '\n```' });
    expect(p.mime).toBe('image/svg+xml');
    expect(await p.blob.text()).toBe(svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '));
  });

  it('11 fenced ```python → non-runnable code with python language, fence unwrapped', () => {
    const c = detectVisualFromText('```python\nimport numpy as np\nprint(np.pi)\n```');
    expect(c.runnable).toBe(false);
    expect(c.language).toBe('python');
    expect(stripMarkdownFence('```python\nprint(1)\n```').text).toBe('print(1)');
  });

  it('12 fenced ```cpp → never treated as runnable', () => {
    const c = detectVisualFromText('```cpp\nint main(){return 0;}\n```');
    expect(c.runnable).toBe(false);
    expect(c.language).toBe('cpp');
  });

  it('13 fenced ```js around canvas code → js harness, no fences in doc', async () => {
    const p = await prepareVisualBlob({ text: '```js\nconst ctx=window.__pkCtx;ctx.fillRect(0,0,5,5);\n```' });
    expect(p.mime).toBe('text/html');
    const doc = await p.blob.text();
    expect(doc).toContain('window.__pkCtx');
    expect(doc).not.toContain('```');
  });

  it('14 HTML fragment <table> → html wrapped with bridge', async () => {
    const p = await prepareVisualBlob({ text: '<table><tr><td>Cell</td></tr></table>' });
    expect(p.sourceKind).toBe('html');
    expect(await p.blob.text()).toContain('__pkVisualBridge');
  });

  it('15 HTML fragment <h1>+<p> → html wrapped', () => {
    expect(detectVisualFromText('<h1>Hello</h1><p>World</p>').sourceKind).toBe('html');
  });
});

describe('B — JS / CSS / JSON / prose edge cases (16–25)', () => {
  it('16 JS with template backticks survives preview fence parking', async () => {
    const src = 'const s = `a\n```\nb`; document.title = s;';
    const p = await prepareVisualBlob({ text: src });
    const id = await registerPreparedVisual(p);
    expect(resolveLocalVisual(id)).toBeTruthy();
    expect(getLocalVisualMeta(id)?.kind).toBe('simulation');
    expect(await p.blob.text()).toContain('document.title = s');
  });

  it('17 JS containing </script> in a string is escaped', async () => {
    const p = await prepareVisualBlob({ text: 'const s = "</scr' + 'ipt><script>alert(1)</scr' + 'ipt>";' });
    const doc = await p.blob.text();
    expect(doc).toContain('<\\/script');
    // Setup, user chunk, bridge, and document-writer runtime are the four
    // legitimate closing tags; the user string remains escaped.
    expect((doc.match(/<\/script>/g) || []).length).toBe(4);
  });

  it('18 CSS breakout </style> is escaped', async () => {
    const p = await prepareVisualBlob({ file: fileOf('.x{} </style><script>alert(1)</style>', 'evil.css') });
    expect(await p.blob.text()).not.toContain('</style><script>alert(1)');
  });

  it('19 JS module syntax → type="module" harness', async () => {
    const p = await prepareVisualBlob({ text: "import { x } from './x.js'; export const y = x;" });
    expect(await p.blob.text()).toContain('type="module"');
  });

  it('20 JS localStorage → in-memory shim present', async () => {
    const p = await prepareVisualBlob({ text: "localStorage.setItem('k','v');" });
    expect(await p.blob.text()).toContain('defineProperty');
  });

  it('21 long JS (3000 lines) → intact harness', async () => {
    const src = Array.from({ length: 3000 }, (_, i) => `const v${i} = ${i};`).join('\n');
    const p = await prepareVisualBlob({ text: src });
    expect(await p.blob.text()).toContain('const v2999 = 2999;');
  });

  it('22 prose containing the word "const" is not fake-run as JS', () => {
    const c = detectVisualFromText('The const of motion is constant; return to the lab afterwards.');
    expect(c.runnable).toBe(false);
    expect(c.sourceKind).toBe('code');
  });

  it('23 JSON array → pretty harness with escaped quotes', async () => {
    const p = await prepareVisualBlob({ text: '[1, 2, {"name":"wave"}]' });
    expect(await p.blob.text()).toContain('&quot;name&quot;');
  });

  it('24 @keyframes-led CSS → css harness with demo element', async () => {
    const p = await prepareVisualBlob({ text: '@keyframes spin { to { transform: rotate(360deg) } } .wheel { animation: spin 2s linear infinite; }' });
    expect(await p.blob.text()).toContain('class="wheel"');
  });

  it('25 whitespace-only paste → code, no crash', () => {
    expect(detectVisualFromText('   \n\t  ').runnable).toBe(false);
  });
});

describe('C — malformed / hostile uploads (26–33)', () => {
  it('26 uploaded .svg containing HTML → rejected loudly, never a broken <img>', async () => {
    await expect(prepareVisualBlob({ file: fileOf(HTML_WITH_SVG, 'fake.svg') }))
      .rejects.toThrow(/<svg> root element/);
  });

  it('27 uploaded valid .svg → stored verbatim as image/svg+xml', async () => {
    const svg = '<svg viewBox="0 0 5 5"><circle cx="2" cy="2" r="2"/></svg>';
    const p = await prepareVisualBlob({ file: fileOf(svg, 'ok.svg') });
    expect(p.mime).toBe('image/svg+xml');
    expect(await p.blob.text()).toBe(svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '));
  });

  it('28 .html file with BOM + markdown fence → stripped and wrapped', async () => {
    const p = await prepareVisualBlob({ file: fileOf('\uFEFF```html\n' + HTML_WITH_SVG + '\n```', 'wave.htm') });
    expect(await p.blob.text()).not.toContain('```');
    expect(await p.blob.text()).toContain('__pkVisualBridge');
  });

  it('29 oversized file >25 MB → rejected before reading text', async () => {
    const big = new Blob([new Uint8Array(26 * 1024 * 1024)], { type: 'text/html' });
    await expect(prepareVisualBlob({ file: big, filename: 'big.html' })).rejects.toThrow(/25 MB/);
  });

  it('30 bundle path traversal ../evil.js → rejected', async () => {
    await expect(bundleVisualFolder([{ path: 'index.html', blob: blobOf('<html></html>') }, { path: '../evil.js', blob: blobOf('x') }]))
      .rejects.toThrow(/Unsafe path/);
  });

  it('31 bundle skips __MACOSX and dotfiles', async () => {
    const p = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><body>ok</body></html>') },
      { path: '__MACOSX/index.html', blob: blobOf('junk') },
      { path: '.DS_Store', blob: blobOf('junk') },
    ]);
    expect(await p.blob.text()).not.toContain('junk');
  });

  it('32 bundle with >100 files → rejected', async () => {
    const files = Array.from({ length: 102 }, (_, i) => ({ path: `f${i}.txt`, blob: blobOf('x') }));
    files[0] = { path: 'index.html', blob: blobOf('<html></html>') };
    await expect(bundleVisualFolder(files)).rejects.toThrow(/100 files/);
  });

  it('33 SVG with onload handler → inert diagram in <img> (no script in note HTML)', async () => {
    const svg = '<svg onload="alert(1)"><circle cx="1" cy="1" r="1"/></svg>';
    const p = await prepareVisualBlob({ text: svg });
    const id = await registerPreparedVisual(p);
    const rendered = sanitizeNoteHtml(renderContent(`[pk-visual](${id}) @@center:large@@`));
    expect(rendered).toContain('<img');
    expect(rendered).not.toContain('onload');
  });
});

describe('D — preview, viewer and hydration integrity (34–40)', () => {
  it('34 visual render for reported bug has data-visual-id iframe and zero alt text', async () => {
    const p = await prepareVisualBlob({ text: HTML_WITH_SVG, title: 'Pasted visual' });
    const id = await registerPreparedVisual(p);
    const html = renderContent(`note\n\n${buildVisualMarker(id, 'left', 'small')}\n`);
    expect(html).toContain('data-visual-id');
    expect(html).toContain('data-align="left"');
    expect(html).toContain('data-size="small"');
    expect(html).not.toMatch(/<img[^>]*alt="Pasted visual"/);
  });

  it('35 sanitizer forces allow-scripts only on visual iframe', async () => {
    const p = await prepareVisualBlob({ text: HTML_WITH_SVG });
    const id = await registerPreparedVisual(p);
    const html = sanitizeNoteHtml(renderContent(`[pk-visual](${id}) @@center:large@@`));
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain('allow-same-origin');
  });

  it('36 crafted allow-same-origin on visual iframe is stripped', () => {
    const id = `visual_${'a'.repeat(64)}.html`;
    const crafted = `<iframe src="blob:http://localhost/x" data-visual-id="${id}" sandbox="allow-scripts allow-same-origin"></iframe>`;
    const clean = sanitizeNoteHtml(crafted);
    expect(clean).toContain('sandbox="allow-scripts"');
    expect(clean).not.toContain('allow-same-origin');
  });

  it('37 cloud-only visual hydrates for viewer via hydrateVisuals', async () => {
    const html = '<!doctype html><html><body>Cloud sim</body></html>';
    const prepared = await prepareVisualBlob({ text: html, title: 'Cloud sim' });
    const id = await registerPreparedVisual(prepared);
    // Simulate a fresh browser with the record stored in cloud only.
    setCloudVisualFetcher(async () => ({ blob: prepared.blob, mime: prepared.mime, kind: prepared.kind, sourceKind: prepared.sourceKind, title: prepared.title }));
    await hydrateVisuals(id);
    expect(resolveLocalVisual(id)).toBeTruthy();
    expect((await getLocalVisualRecord(id))?.title).toBe('Cloud sim');
  });

  it('38 visual marker inside intentional fenced code block stays literal', () => {
    const id = `visual_${'b'.repeat(64)}.html`;
    const note = '```markdown\n[pk-visual](' + id + ') @@center:large@@\n```';
    expect(renderContent(note)).not.toContain('data-visual-id');
  });

  it('39 two visuals + image + youtube keep order and layout attrs', async () => {
    const p1 = await prepareVisualBlob({ text: HTML_WITH_SVG });
    const p2 = await prepareVisualBlob({ text: '<svg viewBox="0 0 2 2"></svg>' });
    const id1 = await registerPreparedVisual(p1);
    const id2 = await registerPreparedVisual(p2);
    const note = `[pk-visual](${id1}) @@left:small@@\n\n![pic](media_abc123.jpg) @@center:medium@@\n\n[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@right:full@@\n\n[pk-visual](${id2}) @@center:large@@`;
    const html = renderContent(note);
    expect(html.indexOf(id1)).toBeLessThan(html.indexOf('data-video-id'));
    expect(html.indexOf('data-video-id')).toBeLessThan(html.indexOf(id2));
    expect(html).toContain('data-size="small"');
    expect(html).toContain('data-size="large"');
  });

  it('40 quotes/HTML in visual title are escaped or stripped in attributes', async () => {
    const p = await prepareVisualBlob({ text: '<button>Go</button>', title: 'Wave "Live" & Notes' });
    const id = await registerPreparedVisual(p);
    const html = renderContent(`[pk-visual](${id}) @@center:large@@`);
    expect(html).toContain('&quot;Live&quot;');
    expect(html).toContain('&amp; Notes');
    expect(sanitizeNoteHtml(html)).toContain('<iframe');
    const hostile = await prepareVisualBlob({ text: '<button>Go</button>', title: 'Wave <script>x</script>' });
    const hostileId = await registerPreparedVisual(hostile);
    expect(renderContent(`[pk-visual](${hostileId}) @@center:large@@`)).not.toContain('<script>x</script>');
  });
});

describe('E — Phase A2 multi-file folder bundling (41–48)', () => {
  it('41 folder with index.html + app.js + style.css → single runnable HTML', async () => {
    const p = await bundleVisualFolder([
      { path: 'sim/index.html', blob: blobOf('<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><script src="app.js"></script></body></html>', 'text/html') },
      { path: 'sim/app.js', blob: blobOf('document.body.textContent="READY";', 'text/javascript') },
      { path: 'sim/style.css', blob: blobOf('body{color:lime}', 'text/css') },
    ]);
    expect(p.mime).toBe('text/html');
    expect(p.kind).toBe('simulation');
    const doc = await p.blob.text();
    expect(doc).toContain('document.body.textContent="READY"');
    expect(doc).toContain('body{color:lime}');
    expect(doc).toContain('__pkVisualBridge');
    expect(doc).not.toContain('<script src=');
    expect(p.sourceText).toContain('file: sim/app.js');
  });

  it('42 nested js/app.js is inlined', async () => {
    const p = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><body><script src="js/app.js"></script></body></html>') },
      { path: 'js/app.js', blob: blobOf('const n = 42;') },
    ]);
    expect(await p.blob.text()).toContain('const n = 42;');
  });

  it('43 image asset is inlined as a data URL', async () => {
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const p = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><body><img src="img/a.png"></body></html>') },
      { path: 'img/a.png', blob: png },
    ]);
    expect(await p.blob.text()).toContain('src="data:image/png;base64,');
  });

  it('43b nested asset aliases share one serialized payload', async () => {
    const png = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
    const p = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><body><img src="img/a.png"><script>fetch("./data.json")</script></body></html>') },
      { path: 'nested/img/a.png', blob: png },
      { path: 'nested/data.json', blob: blobOf('{"x":1}') },
    ]);
    const doc = await p.blob.text();
    const serialized = doc.match(/var A=(.*?);\nvar aliases=/)?.[1] || '';
    expect(serialized).toBeTruthy();
    expect(serialized.match(/data:image\/png/g)).toHaveLength(1);
    expect(doc).toContain('var aliases=');
    expect(doc).toContain('nested/img/a.png');
    expect(doc).toContain('img/a.png');
  });

  it('44 relative fetch("./data.json") works via asset map + fetch shim', async () => {
    const p = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><body><script>fetch("./data.json")</script></body></html>') },
      { path: 'data.json', blob: blobOf('{"x":1}') },
    ]);
    const doc = await p.blob.text();
    expect(doc).toContain('window.__PK_VISUAL_ASSETS__');
    expect(doc).toContain('window.fetch=');
    expect(doc).toContain('data.json');
  });

  it('45 CSS url(img/bg.png) inside <style> becomes a data URL', async () => {
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    const p = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><head><style>body{background:url(img/bg.png)}</style></head></html>') },
      { path: 'img/bg.png', blob: png },
    ]);
    expect(await p.blob.text()).toContain('url("data:image/png;base64,');
  });

  it('46 ZIP of a simulation folder bundles into one visual', async () => {
    const zip = new JSZip();
    zip.file('demo/index.html', '<html><body><script src="main.js"></script></body></html>');
    zip.file('demo/main.js', 'console.log("bundled");');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const p = await bundleVisualZip(bytes);
    expect(await p.blob.text()).toContain('console.log("bundled")');
  });

  it('47 pack import with visuals/demo/index.html + siblings → ONE bundled visual', async () => {
    const plan = await planPackImport([
      { path: 'notes/01.md', blob: blobOf('# Lesson 1\n\nNotes here.') },
      { path: 'visuals/demo/index.html', blob: blobOf('<html><body><script src="app.js"></script></body></html>') },
      { path: 'visuals/demo/app.js', blob: blobOf('document.title="ok";') },
      { path: 'visuals/demo/data.json', blob: blobOf('{"a":1}') },
    ], { destinationParentId: null, destinationLevel: 0, existingFolders: [] });
    expect(plan.pendingVisuals).toHaveLength(1);
    expect(await plan.pendingVisuals[0].prepared.blob.text()).toContain('document.title="ok"');
    const content = plan.note.sections.map(s => s.content).join('\n');
    expect(content).toMatch(/\[pk-visual\]\(visual_[a-f0-9]{64}\.html\)/);
    expect(content).not.toContain('```javascript');
    expect(content.match(/\[pk-visual\]/g)?.length).toBe(1);
    expect(plan.skipped).toHaveLength(0);
  });

  it('48 relative ES module import in bundled folder → inlined as a data: module, no unresolved relative path', async () => {
    const bundled = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><body><script type="module">import {x} from "./lib.js";</script></body></html>') },
      { path: 'lib.js', blob: blobOf('export const x=1;') },
    ]);
    const html = await bundled.blob.text();
    expect(html).toContain('data:text/javascript;base64,');
    expect(html).not.toMatch(/from\s*["']\.\/lib\.js["']/);
  });

  it('48b normalizeBundlePath + looksLikeVisualFolder guard', () => {
    expect(normalizeBundlePath('a/b.js')).toBe('a/b.js');
    expect(normalizeBundlePath('../evil.js')).toBeNull();
    expect(normalizeBundlePath('/etc/passwd')).toBeNull();
    expect(looksLikeVisualFolder([{ path: 'app/index.html', blob: blobOf('x') }, { path: 'app/a.js', blob: blobOf('y') }])).toBe(true);
    expect(looksLikeVisualFolder([{ path: 'index.html', blob: blobOf('x') }])).toBe(false);
  });
});

describe('F — modal end-to-end paste scenarios (49–50)', () => {
  it('49 VisualModal paste tab inserts reported HTML-with-SVG as a runnable visual', async () => {
    const onInsert = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    render(<VisualModal isOpen onClose={onClose} onInsert={onInsert} />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste Code/ }));
    fireEvent.change(screen.getByLabelText(/Code \(HTML/), { target: { value: HTML_WITH_SVG } });
    expect(screen.getByText(/Detected: Simulation/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Insert Visual/ }));
    await waitFor(() => expect(onInsert).toHaveBeenCalledTimes(1));
    const result = onInsert.mock.calls[0][0];
    expect(result.type).toBe('visual');
    expect(result.kind).toBe('simulation');
    expect(result.title).toBe('Interactive simulation');
    const rec = await getLocalVisualRecord(result.id);
    expect(rec?.mime).toBe('text/html');
    expect(rec?.title).not.toBe('Pasted visual');
    expect(onClose).toHaveBeenCalled();
  });

  it('50 VisualModal paste tab inserts fenced Python as a highlighted code block', async () => {
    const onInsert = vi.fn().mockResolvedValue(true);
    render(<VisualModal isOpen onClose={() => undefined} onInsert={onInsert} />);
    fireEvent.click(screen.getByRole('tab', { name: /Paste Code/ }));
    fireEvent.change(screen.getByLabelText(/Code \(HTML/), { target: { value: '```python\nprint("hello")\n```' } });
    fireEvent.click(screen.getByRole('button', { name: /Insert Visual/ }));
    await waitFor(() => expect(onInsert).toHaveBeenCalledTimes(1));
    const result = onInsert.mock.calls[0][0];
    expect(result.type).toBe('code');
    expect(result.language).toBe('python');
    expect(result.code).toBe('print("hello")');
    expect(fencedCodeBlock(result.code, result.language)).toContain('```python');
  });
});
