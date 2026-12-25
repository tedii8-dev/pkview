import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { bundleVisualFolder, bundleVisualZip } from '../src/uninote/lib/visualBundle';
import { planPackImport } from '../src/uninote/lib/packImport';
import { cleanVisualSource, detectRunnableCodePaste } from '../src/uninote/lib/codeHygiene';
import { prepareVisualBlob, injectVisualBridge } from '../src/uninote/lib/visualMarker';

const blobOf = (text: string, type = 'text/plain') => new Blob([text], { type });
const asZip = async (files: Record<string, string>) => {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
};

const HTML = `<!doctype html><html><head><link rel="stylesheet" href="css/style.css"></head>
<body><h1>Pascal's Principle</h1><canvas id="c" width="320" height="180"></canvas>
<script src="js/app.js"></script></body></html>`;
const CSS = 'body{background:#0f172a;color:#e2e8f0}canvas{background:#0b1120}';
const JS = `const ctx=document.getElementById('c').getContext('2d');ctx.fillStyle='#38bdf8';ctx.fillRect(10,10,100,60);`;

describe('ZIP simulation imports never produce a white blank canvas', () => {
  it('inlines nested css/ and js/ assets referenced from a nested index.html', async () => {
    const bundled = await bundleVisualFolder([
      { path: 'press/index.html', blob: blobOf(HTML) },
      { path: 'press/css/style.css', blob: blobOf(CSS) },
      { path: 'press/js/app.js', blob: blobOf(JS) },
    ]);
    const html = await bundled.blob.text();
    expect(html).toContain('body{background:#0f172a');
    expect(html).toContain("getElementById('c')");
    expect(html).not.toMatch(/<script[^>]*\bsrc=/i);
    expect(html).not.toMatch(/<link[^>]*stylesheet/i);
  });

  it('resolves out-of-order link attributes and self-closing script tags', async () => {
    const bundled = await bundleVisualFolder([
      { path: 'index.html', blob: blobOf('<html><head><link href="style.css" rel="stylesheet"></head><body><script src="app.js" /></body></html>') },
      { path: 'style.css', blob: blobOf(CSS) },
      { path: 'app.js', blob: blobOf(JS) },
    ]);
    const html = await bundled.blob.text();
    expect(html).toContain(CSS);
    expect(html).toContain(JS);
  });

  it('bundles a plain ZIP with no pack.json and no root index.html into one visual', async () => {
    const bytes = await asZip({
      'hydraulic/index.html': HTML,
      'hydraulic/css/style.css': CSS,
      'hydraulic/js/app.js': JS,
      'hydraulic/data.json': '{"g":9.81}',
    });
    const zip = await JSZip.loadAsync(bytes);
    const entries: { path: string; blob: Blob }[] = [];
    for (const [path, f] of Object.entries(zip.files)) {
      if (!f.dir) entries.push({ path, blob: await f.async('blob') });
    }
    const plan = await planPackImport(entries, {
      destinationParentId: null, destinationLevel: 0, existingFolders: [],
    });
    expect(plan.pendingVisuals).toHaveLength(1);
    const html = await plan.pendingVisuals[0].prepared.blob.text();
    expect(html).toContain(CSS);
    expect(html).toContain(JS);
    expect(plan.note.sections.map(s => s.content).join('\n')).toMatch(/\[pk-visual\]\(visual_[a-f0-9]{64}\.html\) @@center:large@@/);
    expect(plan.skipped).toHaveLength(0);
  });

  it('bundles clipboard/paste ZIP data through bundleVisualZip', async () => {
    const bytes = await asZip({
      '__MACOSX/._index.html': 'junk',
      'sim/index.html': HTML,
      'sim/style.css': CSS,
      'sim/app.js': JS,
    });
    const prepared = await bundleVisualZip(bytes, 'Hydraulic Press');
    const html = await prepared.blob.text();
    expect(html).toContain(CSS);
    expect(html).toContain(JS);
    expect(html).not.toContain('__MACOSX');
  });

  it('repairs chat-mangled template literals on multiple statements in one line', () => {
    const raw = 'ctx.fillText(F₁ = ${f.value} N,60,80);\nctx.fillStyle=#ff0000;';
    const cleaned = cleanVisualSource(raw);
    expect(cleaned.text).toContain('ctx.fillText(`F₁ = ${f.value} N`,60,80)');
    expect(cleaned.text).toContain("ctx.fillStyle='#ff0000'");
    expect(cleaned.diagnostics).toHaveLength(0);
  });

  it('cleans chat preamble around pasted HTML and detects it as runnable code', async () => {
    const pasted = 'Sure! Here is the complete HTML:\n\n<!doctype html><html><body><canvas id="c"></canvas><script>document.title=\'ok\';</script></body></html>\n\nNote: use code with caution.';
    expect(detectRunnableCodePaste(pasted)?.runnable).toBe(true);
    const prepared = await prepareVisualBlob({ text: pasted, title: 'Simulation' });
    expect(prepared.kind).toBe('simulation');
    expect(await prepared.blob.text()).toContain("document.title='ok'");
    expect(await prepared.blob.text()).not.toContain('use code with caution');
  });

  it('injects a dark fallback background so failed simulations never show white blank', () => {
    const html = injectVisualBridge('<html><head></head><body></body></html>');
    expect(html).toContain('background:#0c0c0e');
    expect(html.indexOf('background:#0c0c0e')).toBeLessThan(html.indexOf('</head>'));
    expect(html).not.toContain('allow-same-origin');
  });

  it('reports missing external assets instead of silently showing a blank frame', () => {
    const html = injectVisualBridge('<html><body></body></html>');
    expect(html).toContain('Could not load');
    expect(html).toContain('include that file in the same ZIP or folder');
  });
});
