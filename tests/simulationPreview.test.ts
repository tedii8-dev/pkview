import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { checkJsSyntax, cleanVisualSource, detectRunnableCodePaste, normalizePastedCode } from '../src/uninote/lib/codeHygiene';
import { prepareVisualBlob } from '../src/uninote/lib/visualMarker';
import { registerPreparedVisual, hydrateVisuals } from '../src/uninote/lib/visualsStore';
import { renderContent } from '../src/uninote/lib/renderContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';

const PASCAL = fs.readFileSync(path.join(__dirname, 'assets/pascal/pascal.html'), 'utf8');

describe('simulation preview visibility + line-free holder', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('renders a titled thumbnail card without corner lines or accent slivers', async () => {
    const prepared = await prepareVisualBlob({ text: PASCAL, title: 'Dynamo Simulation' });
    const id = await registerPreparedVisual(prepared, 'dynamo.html');
    await hydrateVisuals(`[pk-visual](${id})`);
    const html = renderContent(`## DYNAMO SIMULATION:\n\n[pk-visual](${id}) @@center:large@@`);
    expect(html).toContain('visual-simulation-wrapper');
    expect(html).toContain('visual-simulation-card');
    expect(html).not.toContain('visual-simulation-sliver');
    expect(html).toContain('visual-open-btn');
    expect(html).toContain('data-visual-kind="simulation"');
    expect(html).toContain('Dynamo Simulation');
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain('allow-same-origin');
    // Root cause of the "sitting dot": DOMPurify URI-checking stripped <path d>
    // from the gear SVG, leaving only the inner <circle r="3">.
    expect(html).toContain('<path d="M12.22 2h-.44');
    const css = fs.readFileSync(path.join(__dirname, '../src/app/globals.css'), 'utf8');
    const holderRule = css.match(/\.visual-simulation-card,\s*\.visual-simulation-bar,\s*\.visual-simulation-stage,\s*\.visual-simulation-stage iframe\s*\{([^}]*)\}/)?.[1] || '';
    expect(holderRule).toContain('border: 0 !important');
    expect(holderRule).toContain('outline: none !important');
    expect(holderRule).toContain('box-shadow: none !important');
    expect(html).not.toContain('border-b border-white/15');
    const cardClass = html.match(/<div class="([^"]*visual-simulation-card[^"]*)"/)?.[1] || '';
    expect(cardClass).not.toMatch(/\b(shadow-2xl|ring|border)\b/);
    expect(css).toMatch(/\.visual-simulation-wrapper\s*\{\s*min-height:\s*220px/);
    expect(css).toMatch(/\.visual-simulation-stage\s*\{\s*min-height:\s*220px/);
    expect(css).not.toContain('visual-simulation-sliver');
    expect(css).not.toMatch(/\.visual-simulation-wrapper > \.media-adjust-trigger::after/);
    document.body.innerHTML = html;
    const card = document.querySelector('.visual-simulation-card');
    expect(card).toBeTruthy();
    expect((card as HTMLElement).querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts');
    expect((card as HTMLElement).querySelector('.visual-simulation-sliver')).toBeNull();
  });

  it('gives a mislabeled text/html record the line-free simulation card', async () => {
    // Simulate a legacy record whose stored kind was 'diagram' but MIME is HTML.
    const { registerLocalVisualAs, getLocalVisualMeta, computeVisualId } = await import('../src/uninote/lib/visualsStore');
    const blob = new Blob(['<!doctype html><html><body><canvas></canvas></body></html>'], { type: 'text/html' });
    const id = await computeVisualId(blob, 'html');
    await registerLocalVisualAs(id, blob, {
      kind: 'diagram', mime: 'text/html', sourceKind: 'html', title: 'Dynamo',
    });
    expect(getLocalVisualMeta(id)?.kind).toBe('diagram');
    const html = renderContent(`[pk-visual](${id})`);
    expect(html).toContain('data-visual-kind="simulation"');
    expect(html).toContain('visual-simulation-wrapper');
    expect(html).not.toContain('visual-simulation-sliver');
  });

  it('keeps ordinary images free of the simulation-specific chrome', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const html = sanitizeNoteHtml(renderContent(`![diagram](data:image/png;base64,iVBORw0KGgo=)`));
    expect(html).not.toContain('visual-simulation-wrapper');
    expect(html).toContain('image-embed-wrapper');
    expect(svg).toContain('<svg');
  });
});

describe('tolerant code receiving / input', () => {
  it('accepts trailing spaces, CRLF, BOM and zero-width characters in HTML/JS without breaking', async () => {
    const dirty = '\uFEFF' + PASCAL.replace(/\n/g, ' \r\n').replace('function render()', 'function render()  ');
    expect(normalizePastedCode(dirty)).not.toContain('\uFEFF');
    const hygiene = cleanVisualSource(dirty);
    expect(hygiene.diagnostics).toEqual([]);
    const cleanedBody = hygiene.text.match(/<script>([\s\S]*?)<\/script>/i)![1];
    expect(checkJsSyntax(cleanedBody)).toBeNull();
    expect(detectRunnableCodePaste(dirty)?.sourceKind).toBe('html');
    const prepared = await prepareVisualBlob({ text: dirty, title: 'Dynamo' });
    expect(prepared.diagnostics).toEqual([]);
    const html = await prepared.blob.text();
    expect(html).toContain('__pkVisualBridge');
    for (const [, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      expect(checkJsSyntax(body)).toBeNull();
    }
  });

  it('repairs chat prompt prefixes, trailing spaces and trailing commas in JS without executing it', () => {
    const js = '> const settings = { width: 800, height: 450,  \n>   color: "blue",\n> };\n> console.log(settings.width);   \n';
    expect(checkJsSyntax(js)).toBeTruthy();
    const hygiene = cleanVisualSource(js);
    expect(hygiene.diagnostics).toEqual([]);
    expect(checkJsSyntax(hygiene.text)).toBeNull();
    expect(hygiene.text).not.toContain('> ');
    expect(normalizePastedCode(hygiene.text)).not.toContain('  \n');
  });

  it('does not report false script errors for valid JSON or CSS', () => {
    const json = cleanVisualSource('{\n  "a": 1,\n  "b": [2, 3],\n}\n');
    expect(json.diagnostics).toEqual([]);
    expect(json.text).not.toContain('3],\n}');
    const css = cleanVisualSource('.box { color: #fff; }\n@media (min-width: 600px) { .box { color: #000; } }  \n');
    expect(css.diagnostics).toEqual([]);
    expect(css.text).toContain('@media');
  });

  it('never "repairs" genuinely broken syntax into something that parses', () => {
    expect(checkJsSyntax(cleanVisualSource('const x = ;').text)).toBeTruthy();
    expect(cleanVisualSource('{ "broken": [1, 2 }').diagnostics.length).toBeGreaterThan(0);
  });
});
