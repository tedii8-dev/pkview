/**
 * Final round — reload freeze, "Invalid URL" simulation error, compile-time
 * UI freeze, universal project entries and the simulation preview polish.
 *
 * The centerpiece is the real simulation archive the user reconnected Google
 * Drive for: it must compile even without an index.html, and the compiled
 * document must never again trigger a minutes-long repair pass on reload.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { bundleVisualFolder, bundleVisualZip } from '../src/uninote/lib/visualBundle';
import { bundleVisualZipAsync } from '../src/uninote/lib/visualBundleClient';
import { checkJsSyntax, cleanVisualSource } from '../src/uninote/lib/codeHygiene';
import { injectVisualBridge, prepareVisualBlob, repairVisualBlob } from '../src/uninote/lib/visualMarker';
import { registerPreparedVisual, getLocalVisualMeta } from '../src/uninote/lib/visualsStore';
import { renderContent } from '../src/uninote/lib/renderContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import type { ProjectRuntime } from '../src/uninote/lib/projectRuntime';

const runtime: ProjectRuntime = {
  vendorCode: fs.readFileSync(path.join(__dirname, '../public/pk-project-vendor.js'), 'utf8'),
  manifest: JSON.parse(fs.readFileSync(path.join(__dirname, '../public/pk-project-vendor-manifest.json'), 'utf8')),
  tailwindCode: fs.readFileSync(path.join(__dirname, '../public/pk-tailwind-browser.js'), 'utf8'),
};

const USER_ZIP = path.join(__dirname, '../google_drive/replicate-uni-note-with-local-storage.zip');
const hasUserZip = fs.existsSync(USER_ZIP);
const blob = (text: string, type = 'text/plain') => new Blob([text], { type });

describe('reload freeze — repair pass must stay bounded', () => {
  it('compiles a project that references import.meta.url and repairs it without a parse storm', async () => {
    const files = [
      { path: 'index.html', blob: blob('<!doctype html><html><head><title>T</title></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>', 'text/html') },
      { path: 'main.tsx', blob: blob("import { createRoot } from 'react-dom/client';\nconst asset = new URL('./data.json', import.meta.url);\ncreateRoot(document.getElementById('root')!).render(<h1>ok</h1>);\n") },
      { path: 'package.json', blob: blob(JSON.stringify({ dependencies: { react: '^19' } })) },
    ];
    const prepared = await bundleVisualFolder(files, 'importmeta', { runtime });
    const html = await prepared.blob.text();
    const chunk = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map(m => m[1]).pop() || '';
    // The chunk embeds import.meta, which new Function can never parse.
    expect(/\bimport\.meta\b/.test(chunk)).toBe(true);
    expect(checkJsSyntax(chunk)).toBeNull();
    // Repairing the stored blob (what hydration does on every reload) must be
    // bounded: the old path ran dozens of megabyte-scale new Function parses.
    const started = Date.now();
    const first = await repairVisualBlob(prepared.blob, 'text/html');
    const second = await repairVisualBlob(prepared.blob, 'text/html');
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(5_000);
    expect(first).toBeNull();
    expect(second).toBeNull();
  }, 120_000);

  it('never runs megabyte-scale chat repair over a huge pasted script', () => {
    const huge = `<script>const x = 1;\n${'// padding line\n'.repeat(60_000)}import.meta.url;</script>`;
    const started = Date.now();
    const result = cleanVisualSource(`<!doctype html><html><body>${huge}</body></html>`);
    const elapsed = Date.now() - started;
    expect(result.text).toContain('padding line');
    expect(elapsed).toBeLessThan(3_000);
  }, 30_000);

  it('memoizes repeated repairs of the same document', async () => {
    const source = '<!doctype html><html><head><title>M</title></head><body><p>memo</p></body></html>';
    const prepared = await prepareVisualBlob({ text: source, title: 'Memo' });
    const first = await repairVisualBlob(prepared.blob, 'text/html');
    const second = await repairVisualBlob(prepared.blob, 'text/html');
    if (first === null) {
      expect(second).toBeNull();
    } else {
      expect(second === null || second.blob === first.blob).toBe(true);
    }
  });
});

describe('simulation URL rescue — blob: bases cannot be URL bases', () => {
  it('installs a URL wrapper that rescues relative refs against blob: bases', () => {
    const bridged = injectVisualBridge('<!doctype html><html><head></head><body></body></html>');
    const bridgeScript = [...bridged.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
      .map(m => m[1]).find(body => body.includes('__pkVisualBridgeMode:1'));
    expect(bridgeScript).toBeTruthy();
    // Evaluate the bridge inside the jsdom realm, exactly as the iframe would.
    new Function(String(bridgeScript))();
    const W = window as any;
    const rescued = new W.URL('./textures/box.png', 'blob:https://example.com/3f21-uuid');
    expect(rescued.href).toBe('https://example.com/textures/box.png');
    // Non-blob bases keep native semantics entirely.
    const normal = new W.URL('page.html', 'https://example.com/app/index.html');
    expect(normal.href).toBe('https://example.com/app/page.html');
    // Parsing a blob: URL alone still works.
    expect(new W.URL('blob:https://example.com/3f21-uuid').protocol).toBe('blob:');
    // Relative input without any base still throws (native behavior kept).
    expect(() => new W.URL('just-relative')).toThrow();
    // instanceof is preserved through the prototype bridge.
    expect(rescued instanceof URL).toBe(true);
    expect(typeof W.URL.createObjectURL).toBe('function');
  });

  it('announces error-report suppression so storms cannot flood the parent', () => {
    expect(injectVisualBridge('<!doctype html><html><head></head><body></body></html>'))
      .toContain('additional script errors suppressed');
  });

  it('serves embedded assets for absolute same-origin fetches', async () => {
    const files = [
      { path: 'index.html', blob: blob('<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="./main.js"></script></body></html>', 'text/html') },
      { path: 'main.js', blob: blob("fetch(new URL('./data.json', import.meta.url).href).then(r => r.json()).then(v => { window.__data = v; });") },
      { path: 'data.json', blob: blob('{"answer":42}', 'application/json') },
      { path: 'package.json', blob: blob('{}') },
    ];
    const prepared = await bundleVisualFolder(files, 'assets', { runtime });
    const html = await prepared.blob.text();
    // The fetch shim must inspect same-origin absolute URLs against the asset map.
    expect(html).toMatch(/pkBase[^]*assetResponse/);
    expect(html).toContain('"data.json"');
  }, 120_000);
});

describe('universal project entries — no index.html required', () => {
  it.skipIf(!hasUserZip)('compiles the real Google-Drive simulation archive end to end', async () => {
    const bytes = new Uint8Array(fs.readFileSync(USER_ZIP));
    const prepared = await bundleVisualZip(bytes, 'replicate', { runtime });
    expect(prepared.kind).toBe('simulation');
    const html = await prepared.blob.text();
    expect(html.length).toBeGreaterThan(1_000_000);
    expect(html).toContain('__pkVisualBridgeMode:1');
    expect(html).toContain('__PK_VISUAL_ASSETS__');
    expect(html).toContain('text/tailwindcss');
    // The app code is present and mounts; React/JSX compiled fine.
    expect(html).toMatch(/createRoot|hydrateRoot/);
    // Unsupported packages degrade to honest stubs instead of refusing.
    const messages = (prepared.diagnostics || []).map(d => d.message);
    expect(messages.some(m => m.includes('firebase'))).toBe(true);
    expect(html).toContain('offline simulation runtime does not include the package');
  }, 180_000);

  it.skipIf(!hasUserZip)('compiles the same archive through the worker client (main-thread fallback)', async () => {
    const bytes = new Uint8Array(fs.readFileSync(USER_ZIP));
    // `runtime` provided means the caller already holds the assets (as the
    // tests do); the client then compiles directly, exactly as environments
    // without Worker support always have.
    const prepared = await bundleVisualZipAsync(bytes, 'replicate', { runtime });
    expect(prepared.kind).toBe('simulation');
    const html = await prepared.blob.text();
    expect(html).toContain('__pkVisualBridgeMode:1');
  }, 180_000);

  it('synthesizes an HTML shell for src/main.tsx projects without index.html', async () => {
    const files = [
      { path: 'src/main.tsx', blob: blob("import { createRoot } from 'react-dom/client';\nimport './globals.css';\ncreateRoot(document.getElementById('root')!).render(<b>synth-ok</b>);") },
      { path: 'src/globals.css', blob: blob('body { color: #fff; }', 'text/css') },
      { path: 'package.json', blob: blob('{"dependencies":{"react":"^19"}}') },
    ];
    const prepared = await bundleVisualFolder(files, 'synth', { runtime });
    const html = await prepared.blob.text();
    expect(html).toContain('synth-ok');
    expect(html).toContain('body { color: #fff; }');
  }, 180_000);

  it('still refuses folders with neither an HTML nor a JS entry', async () => {
    const files = [
      { path: 'notes.txt', blob: blob('hello') },
      { path: 'assets/logo.png', blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) },
    ];
    await expect(bundleVisualFolder(files, 'empty', { runtime }))
      .rejects.toThrow(/index\.html|src\/main\.tsx|src\/app\/page\.tsx/);
  });
});

describe('inline simulation preview — lazy boot, no white side lines', () => {
  it('renders a poster with a Run button and defers the iframe source', async () => {
    const prepared = await prepareVisualBlob({ text: '<!doctype html><html><body><canvas></canvas></body></html>', title: 'Lazy sim' });
    const id = await registerPreparedVisual(prepared, 'lazy.html');
    const meta = getLocalVisualMeta(id);
    expect(meta).toBeTruthy();
    const html = renderContent(`[pk-visual](${id}) @@center:large@@`);
    expect(html).toContain('visual-run-btn');
    expect(html).toContain('data-src="');
    expect(html).not.toMatch(/<iframe[^>]*\ssrc="/);
    expect(html).not.toContain('visual-simulation-sliver');
    // The card itself no longer carries the white border/ring lines around the
    // black header; the header keeps its background without a separator line.
    const cardMatch = html.match(/<div class="visual-simulation-card([^"]*)"/);
    expect(cardMatch).toBeTruthy();
    expect(cardMatch![1]).not.toContain('border-white/2');
  });

  it('sanitizer keeps the lazy iframe with allow-scripts and strips foreign data-src', async () => {
    const prepared = await prepareVisualBlob({ text: '<!doctype html><html><body><canvas></canvas></body></html>', title: 'Lazy sim' });
    const id = await registerPreparedVisual(prepared, 'lazy2.html');
    const url = getLocalVisualMeta(id)!.url;
    const html = renderContent(`[pk-visual](${id})`);
    const sanitized = sanitizeNoteHtml(html);
    const frame = sanitized.match(/<iframe[^>]*>/)?.[0] || '';
    expect(frame).toContain('sandbox="allow-scripts"');
    expect(frame).toContain(`data-src="${url}"`);
    expect(frame).not.toMatch(/\ssrc="/);
    // A forged data-src pointing at someone else's blob is removed outright.
    const forged = html.replace(/data-src="[^"]*"/, `data-src="blob:http://evil.example/steal"`);
    const sanitizedForged = sanitizeNoteHtml(forged);
    expect(sanitizedForged).not.toContain('data-src="blob:http://evil.example/steal"');
    expect(sanitizedForged).not.toContain('<iframe');
  });
});
