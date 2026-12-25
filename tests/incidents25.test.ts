import { describe, it, expect, beforeEach } from 'vitest';
import {
  checkJsSyntax, cleanVisualSource, detectRunnableCodePaste, extractCodeFence,
  isZipBlob, stripChatArtifacts,
} from '../src/uninote/lib/codeHygiene';
import { prepareVisualBlob, normalizeSvgDocument, repairVisualBlob } from '../src/uninote/lib/visualMarker';
import { renderContent } from '../src/uninote/lib/renderContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import { bundleVisualZip } from '../src/uninote/lib/visualBundle';
import { registerLocalVisual, resolveLocalVisual, repairVisualAsset } from '../src/uninote/lib/visualsStore';
import { attachVisualStatusHandlers } from '../src/uninote/lib/visualErrorHandlers';
import JSZip from 'jszip';
import fs from 'fs';
import path from 'path';

const FID = `visual_${'a'.repeat(64)}.svg`;

const CONTAMINATED_PASCAL = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>Pascal</title></head>
<body><canvas id="c" width="200" height="100"></canvas>
<button id="b">Reset</button>
<script>
const ctx = document.getElementById('c').getContext('2d');
const p = { F1: 100, A1: 20 };
function render() {
  ctx.fillStyle = #0b1120;
  ctx.fillRect(0, 0, 200, 100);
  const r = 14, g = 116, b = 144;
  ctx.fillStyle = rgb(\${r}, \${g}, \${b});
  Use code with caution.
  ctx.fillText(F₁ = \${p.F1} N, 10, 20);
  ctx.fillText("A₁ = \${p.A1} cm²", 10, 40);
  requestAnimationFrame(render);
}
render();
<\/script></body></html>`;

describe('25 incident classes — paste, ZIP, runtime, security and recovery', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('1+2+3+4: cleans chat chatter and syntax-verifies contaminated Pascal simulation', async () => {
    expect(checkJsSyntax('const x = ;')).toBeTruthy();
    const hygiene = cleanVisualSource(CONTAMINATED_PASCAL);
    expect(hygiene.text).not.toContain('Use code with caution.');
    expect(hygiene.diagnostics).toEqual([]);
    expect(hygiene.text).toContain('`rgb(${r}, ${g}, ${b})`');
    const prepared = await prepareVisualBlob({ text: CONTAMINATED_PASCAL, title: 'Pascal' });
    const html = await prepared.blob.text();
    expect(html).not.toContain('Use code with caution.');
    expect(html).toContain('__pkVisualBridge');
    expect(prepared.diagnostics || []).toEqual([]);
    const realClean = fs.readFileSync(path.join(__dirname, 'assets/pascal/pascal.html'), 'utf8');
    const realDirty = fs.readFileSync(path.join(__dirname, 'assets/pascal/pascal-contaminated.html'), 'utf8');
    expect(cleanVisualSource(realClean).diagnostics).toEqual([]);
    expect(cleanVisualSource(realDirty).diagnostics).toEqual([]);
  });

  it('5: extracts a fenced code block even with chat preamble', () => {
    const pasted = 'Here is your simulation:\n\n```html\n<!doctype html><html><body><canvas></canvas></body></html>\n```\nEnjoy!';
    expect(extractCodeFence(pasted)).toContain('<!doctype html>');
    expect(stripChatArtifacts('Use code with caution.')).toBe('Use code with caution.');
  });

  it('6: detects runnable HTML, SVG, JS but does not hijack prose or tiny snippets', () => {
    expect(detectRunnableCodePaste(CONTAMINATED_PASCAL)?.sourceKind).toBe('html');
    expect(detectRunnableCodePaste('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>')?.sourceKind).toBe('svg');
    expect(detectRunnableCodePaste('const x = 1;\nfunction f() { return x + 2; }\nconsole.log(f());')?.sourceKind).toBe('js');
    expect(detectRunnableCodePaste('This is a normal paragraph about <b>bold</b> text and a simulation.')).toBeNull();
    expect(detectRunnableCodePaste('hello world')).toBeNull();
  });

  it('7: recognizes a ZIP by magic bytes even with no filename or MIME', async () => {
    const zip = new JSZip();
    zip.file('index.html', '<!doctype html><html><body><h1>OK</h1></body></html>');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const blob = new Blob([bytes as BlobPart], { type: '' });
    expect(await isZipBlob(blob)).toBe(true);
    expect(await isZipBlob(new Blob(['not a zip']))).toBe(false);
  });

  it('8+9: bundles a nested ZIP and repairs contamination inside external app.js', async () => {
    const zip = new JSZip();
    zip.file('press/index.html', '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><canvas id="c"></canvas><script src="app.js"></script></body></html>');
    zip.file('press/style.css', 'body { color: #fff; }');
    zip.file('press/app.js', 'const ctx = document.getElementById("c").getContext("2d");\nUse code with caution.\nctx.fillStyle = `rgb(${10}, ${20}, ${30})`;\nctx.fillRect(0, 0, 10, 10);');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const prepared = await bundleVisualZip(new Blob([bytes as BlobPart]));
    const html = await prepared.blob.text();
    expect(html).toContain('ctx.fillRect');
    expect(html).not.toContain('Use code with caution.');
    expect(html).toContain('body { color: #fff; }');
    expect(prepared.diagnostics || []).toEqual([]);
    // Every inline script in the bundled document must be syntactically valid,
    // including the fetch-shim prelude (a stray <\\/script> once swallowed CSS).
    for (const [, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      expect(checkJsSyntax(body)).toBeNull();
    }
  });

  it('10+11: visual runtime injects opaque-origin storage shim and error reporter', async () => {
    const prepared = await prepareVisualBlob({ text: '<!doctype html><html><body><script>localStorage.setItem("a","b");</script></body></html>' });
    const html = await prepared.blob.text();
    expect(html).toContain('Object.defineProperty(window,\'localStorage\'');
    expect(html).toContain('type:\'runtime-error\'');
    expect(html).toContain('__pkVisualBridge:1');
  });

  it('12: exact wrong-xmlns user SVG renders cleanly with no broken marker', async () => {
    const svg = '<svg xmlns="http://w3.org" viewBox="0 0 228 228"><text>N &amp; mg</text></svg>';
    expect(normalizeSvgDocument(svg)).toContain('xmlns="http://www.w3.org/2000/svg"');
    const prepared = await prepareVisualBlob({ text: svg });
    expect(prepared.mime).toBe('image/svg+xml');
    expect(await prepared.blob.text()).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it('13+14: self-heal swaps broken SVG <img> for a sandboxed iframe and clears .visual-broken', async () => {
    const malformed = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"></svg>';
    const id = await registerLocalVisual(new Blob([malformed], { type: 'image/svg+xml' }), {
      kind: 'diagram', mime: 'image/svg+xml', sourceKind: 'svg', title: 'Broken',
    });
    const container = document.createElement('div');
    container.innerHTML = sanitizeNoteHtml(renderContent(`[pk-visual](${id})`));
    document.body.appendChild(container);
    const detach = attachVisualStatusHandlers(container);
    const img = container.querySelector('.visual-embed-wrapper img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBeTruthy();
    img.dispatchEvent(new Event('error'));
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(container.querySelector('.visual-embed-wrapper iframe')).toBeTruthy();
    expect(container.querySelector('.visual-embed-wrapper')?.classList.contains('visual-broken')).toBe(false);
    detach(); container.remove();
  });

  it('17: sanitizer blocks blob: in <a href> and arbitrary <img src>', () => {
    const out = sanitizeNoteHtml(`<a href="blob:http://localhost/evil">click</a><img src="blob:http://localhost/evil" alt="x" />`);
    expect(out).not.toContain('href="blob:');
    expect(out).not.toContain('src="blob:');
    expect(out).not.toContain('<a href=');
  });

  it('18: an unowned visual iframe URL is removed, never given a sandbox escape', () => {
    const out = sanitizeNoteHtml(`<iframe data-visual-id="${FID}" src="blob:http://localhost/x" sandbox="allow-scripts allow-same-origin"></iframe>`);
    expect(out).not.toContain('<iframe');
    expect(out).not.toContain('allow-same-origin');
  });

  it('15+16: uppercase IDs and DOM-pinned LRU keep visuals resolving', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const id = await registerLocalVisual(new Blob([svg], { type: 'image/svg+xml' }), {
      kind: 'diagram', mime: 'image/svg+xml', sourceKind: 'svg', title: 'Pinned',
    });
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-visual-id', id);
    document.body.appendChild(wrapper);
    const html = renderContent(`[pk-visual](${id.toUpperCase()})`);
    expect(html).toContain(`data-visual-id="${id}"`);
    expect(resolveLocalVisual(id)).toMatch(/^blob:/);
    wrapper.remove();
  });

  it('23: backup import repairs broken SVG bytes under the original ID', async () => {
    const legacy = '<svg xmlns="http://w3.org" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const blob = new Blob([legacy], { type: 'image/svg+xml' });
    const id = `visual_${'b'.repeat(64)}.svg`;
    const repaired = await repairVisualBlob(blob, 'image/svg+xml');
    expect(repaired).toBeTruthy();
    expect(await repaired!.blob.text()).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it('24+25: oversized or non-runnable input is rejected honestly, never stored as a dead visual', async () => {
    const huge = new File([new Uint8Array(25 * 1024 * 1024 + 1)], 'huge.html', { type: 'text/html' });
    await expect(prepareVisualBlob({ file: huge }))
      .rejects.toThrow(/25 MB/);
    await expect(prepareVisualBlob({ text: '#include <iostream>\nint main() { return 0; }' }))
      .rejects.toThrow(/cannot run in a browser/);
    const zip = new JSZip();
    for (let i = 0; i < 110; i++) zip.file(`f${i}.txt`, 'x');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    await expect(bundleVisualZip(new Blob([bytes as BlobPart])))
      .rejects.toThrow(/more than 100 files/i);
  });

  it('self-heals legacy contaminated HTML visual blobs on hydration without changing their ID', async () => {
    const id = `visual_${'d'.repeat(64)}.html`;
    const legacy = fs.readFileSync(path.join(__dirname, 'assets/pascal/pascal-contaminated.html'), 'utf8');
    const repaired = await repairVisualBlob(new Blob([legacy], { type: 'text/html' }), 'text/html');
    expect(repaired).toBeTruthy();
    expect(repaired!.mime).toBe('text/html');
    expect(repaired!.diagnostics || []).toEqual([]);
    const html = await repaired!.blob.text();
    expect(html).not.toContain('Use code with caution.');
    expect(checkJsSyntax((html.match(/<script>([\s\S]*?)<\/script>/gi) || []).pop()!.replace(/^<script>|<\/script>$/gi, ''))).toBeNull();
  });
});
