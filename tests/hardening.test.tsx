import { describe, it, expect, vi } from 'vitest';
import { Blob as NodeBlob } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import {
  prepareVisualBlob, normalizeSvgDocument, repairVisualBlob,
  buildVisualMarker, detectVisualFromText, fencedCodeBlock, injectVisualBridge, wrapJsAsHtml,
} from '../src/uninote/lib/visualMarker';
import {
  registerPreparedVisual, registerLocalVisual, resolveLocalVisual,
  getLocalVisualMeta, getLocalVisualRecord, hydrateVisuals, computeVisualId, setCloudVisualFetcher,
} from '../src/uninote/lib/visualsStore';
import { attachVisualStatusHandlers } from '../src/uninote/lib/visualErrorHandlers';
import { renderContent } from '../src/uninote/lib/renderContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import { getAvatarUrl, GUEST_AVATAR } from '../src/uninote/lib/userIdentity';
import { inferImageMime, registerLocalBlob, resolveLocalImage, hydrateMedia } from '../src/uninote/utils/mediaStore';
import { createVaultBackup, planVaultImport } from '../src/uninote/lib/vaultBackup';
import type { Note, Folder } from '../src/uninote/supabase';

const svgId = (tag: string, body = '<circle cx="5" cy="5" r="4"/>') =>
  `<svg ${tag} viewBox="0 0 10 10">${body}</svg>`;
const htmlDoc = (text: string) => `<!doctype html><html><body>${text}</body></html>`;
const WRITE_DIAGRAM = fs.readFileSync(path.join(__dirname, 'assets/write.js'), 'utf8');

describe('1 — Root causes of "Visual file could not be displayed"', () => {
  it('repairs SVG missing xmlns, bare ampersands and HTML entities into valid XML', async () => {
    const raw = '<svg viewBox="0 0 10 10"><text x="1" y="5">A & B &nbsp; C</text></svg>';
    expect(normalizeSvgDocument(raw)).toContain('xmlns="http://www.w3.org/2000/svg"');
    const p = await prepareVisualBlob({ text: raw });
    expect(p.mime).toBe('image/svg+xml');
    const doc = new DOMParser().parseFromString(await p.blob.text(), 'image/svg+xml');
    expect(doc.getElementsByTagName('parsererror').length).toBe(0);
    expect(doc.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    expect(await p.blob.text()).toContain('A &amp; B &#160; C');
  });

  it('repairs a wrong SVG xmlns (e.g. http://w3.org) that browsers refuse to decode', async () => {
    const raw = '<svg xmlns="http://w3.org" viewBox="0 0 850 560">'
      + '<text x="10" y="20" font-weight=\n"600">Normal Force (N)</text></svg>';
    expect(normalizeSvgDocument(raw)).toContain('xmlns="http://www.w3.org/2000/svg"');
    const p = await prepareVisualBlob({ text: raw });
    expect(p.mime).toBe('image/svg+xml');
    const text = await p.blob.text();
    expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(text).not.toContain('http://w3.org');
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    expect(doc.documentElement.namespaceURI).toBe('http://www.w3.org/2000/svg');
    // Legacy storage already holds the bad bytes: the repair path must fix it on hydration.
    const repaired = await repairVisualBlob(new Blob([raw], { type: 'image/svg+xml' }), 'image/svg+xml');
    expect(repaired?.mime).toBe('image/svg+xml');
    expect(await repaired!.blob.text()).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it('self-heals a stored wrong-xmlns SVG when its <img> fails to decode', async () => {
    const legacy = '<svg xmlns="http://w3.org" viewBox="0 0 10 10"><text x="1" y="5">N &amp; mg</text></svg>';
    const badBlob = new Blob([legacy], { type: 'image/svg+xml' });
    const id = await registerLocalVisual(badBlob, {
      kind: 'diagram', mime: 'image/svg+xml', sourceKind: 'svg', title: 'Legacy NS',
    });
    const html = renderContent(`[pk-visual](${id}) @@center:large@@`);
    const container = document.createElement('div');
    container.innerHTML = sanitizeNoteHtml(html);
    document.body.appendChild(container);
    const detach = attachVisualStatusHandlers(container);
    const img = container.querySelector('.visual-embed-wrapper img') as HTMLImageElement;
    const oldSrc = resolveLocalVisual(id);
    expect(img).toBeTruthy();
    expect(img.getAttribute('src')).toBe(oldSrc);
    img.dispatchEvent(new Event('error', { bubbles: false }));
    await new Promise(resolve => setTimeout(resolve, 80));
    // jsdom/fake-indexeddb degrades stored Blob bytes, so byte-level repair is
    // asserted in the real Chromium harness; here we assert the self-heal path
    // refreshes the blob URL and clears the broken marker on load.
    const wrapper = container.querySelector('.visual-embed-wrapper');
    // Either the repaired SVG gets a fresh blob URL in the <img>, or (when
    // jsdom degrades stored bytes into an HTML fallback) the <img> is swapped
    // for a sandboxed <iframe> inside the same wrapper.
    const healedFrame = container.querySelector('.visual-embed-wrapper iframe') as HTMLIFrameElement | null;
    if (healedFrame) {
      expect(healedFrame.getAttribute('sandbox')).toBe('allow-scripts');
      expect(healedFrame.getAttribute('src')).toMatch(/^blob:/);
    } else {
      expect(img.getAttribute('src')).not.toBe(oldSrc);
      img.dispatchEvent(new Event('load', { bubbles: false }));
    }
    expect(wrapper?.classList.contains('visual-broken')).toBe(false);
    detach();
    container.remove();
  });

  it('never stores an XML-broken SVG as an <img>: falls back to inline HTML simulation', async () => {
    const malformed = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"></svg>';
    expect(normalizeSvgDocument(malformed)).toBeNull();
    const p = await prepareVisualBlob({ text: malformed });
    expect(p.mime).toBe('text/html');
    expect(p.kind).toBe('simulation');
    expect(await p.blob.text()).toContain('<circle');
  });

  it('still rejects an explicit .svg upload that actually contains an HTML document', async () => {
    const file = new File([htmlDoc('<svg></svg>')], 'fake.svg', { type: 'image/svg+xml' });
    await expect(prepareVisualBlob({ file })).rejects.toThrow(/<svg> root element/);
  });

  it('repairs a legacy blob mislabelled image/svg+xml without a broken image', async () => {
    const html = htmlDoc('<svg><circle r="3"/></svg>');
    const repaired = await repairVisualBlob(new Blob([html], { type: 'image/svg+xml' }), 'image/svg+xml');
    expect(repaired?.mime).toBe('text/html');
    expect(repaired?.kind).toBe('simulation');
    expect(await repaired!.blob.text()).toContain('__pkVisualBridge');
  });

  it('keeps native document.write semantics and upgrades only the bridge once', async () => {
    const prepared = await prepareVisualBlob({ text: WRITE_DIAGRAM });
    const html = await prepared.blob.text();
    expect(html).not.toContain('__pkSafeDocumentWriter');
    expect(html).toContain('document.write(');
    expect(html).toContain('__pkVisualBridge');
    expect(injectVisualBridge(html)).toBe(html);

    const legacy = wrapJsAsHtml('document.write(\'<p>Legacy</p>\');');
    const repaired = await repairVisualBlob(new Blob([legacy], { type: 'text/html' }), 'text/html', 'js');
    expect(repaired).not.toBeNull();
    expect(repaired!.sourceKind).toBe('js');
    const upgraded = await repaired!.blob.text();
    expect(upgraded).not.toContain('__pkSafeDocumentWriter');
    expect(upgraded).toContain('__pkVisualBridge');
    expect(await repairVisualBlob(new Blob([upgraded], { type: 'text/html' }), 'text/html')).toBeNull();

    // A legacy display-only bridge is upgraded for inline previews too, while
    // the original content-addressed blob remains the source of truth.
    const legacyBridge = '<!doctype html><html><head><script>window.addEventListener("wheel",function(e){parent.postMessage({__pkVisualBridge:1,type:"wheel",deltaY:e.deltaY},"*")});<\/script></head><body>legacy</body></html>';
    const upgradedLegacy = await repairVisualBlob(new Blob([legacyBridge], { type: 'text/html' }), 'text/html');
    expect(upgradedLegacy).not.toBeNull();
    expect(await upgradedLegacy!.blob.text()).toContain('__pkVisualBridgeMode:1');
    expect(await legacyBridge).toContain('type:"wheel"');

    // Ordinary HTML and generated JavaScript both retain native document.write.
    const ordinary = htmlDoc('<script>document.write(\'<p>HTML</p>\');</script>');
    expect(injectVisualBridge(ordinary)).not.toContain('__pkSafeDocumentWriter');
  });

  it('leaves write.js output under native browser document semantics', async () => {
    const virtualConsole = new VirtualConsole();
    const dom = new JSDOM(injectVisualBridge(wrapJsAsHtml(WRITE_DIAGRAM)), {
      runScripts: 'dangerously',
      url: 'http://localhost/',
      virtualConsole,
      beforeParse(window) {
        // The fixture writes HTML and does not draw; avoid jsdom's optional
        // canvas package while allowing the rest of the harness to execute.
        Object.defineProperty(window.HTMLCanvasElement.prototype, 'getContext', {
          configurable: true, value: () => ({}),
        });
      },
    });
    try {
      await new Promise<void>(resolve => {
        if (dom.window.document.readyState === 'complete') resolve();
        else dom.window.addEventListener('load', () => resolve(), { once: true });
      });
      expect(dom.window.document.body.textContent).toContain('Write diagram');
      expect(dom.window.document.getElementById('__pk_document_output')).toBeNull();
    } finally {
      dom.window.close();
    }
  });

  it('upgrades a cloud-only legacy harness during hydration', async () => {
    // Use Node's Blob here: jsdom's Blob is not recognized by Node's Response,
    // which would make the test read "[object Object]" instead of the fixture.
    const original = new NodeBlob([wrapJsAsHtml('document.write(\'<p>Cloud legacy</p>\');')], { type: 'text/html' }) as unknown as Blob;
    const id = await computeVisualId(original, 'html');
    setCloudVisualFetcher(async () => ({
      blob: original, mime: 'text/html', kind: 'simulation', sourceKind: 'js', title: 'Legacy cloud',
    }));
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    try {
      await hydrateVisuals(id);
      const record = await getLocalVisualRecord(id);
      expect(record).toBeTruthy();
      expect(record!.sourceKind).toBe('js');
      // The last URL is the repaired serving representation; the first may be
      // the untouched source blob used to preserve the content-addressed ID.
      const served = createUrl.mock.calls.at(-1)?.[0] as Blob;
      expect(served).toBeTruthy();
      let servedText = '';
      if (typeof served.text === 'function') {
        servedText = await served.text();
        if (servedText === '[object Object]') servedText = '';
      }
      if (!servedText) {
        servedText = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(reader.error);
          reader.readAsText(served);
        });
      }
      expect(servedText).toContain('__pkVisualBridge');
      expect(servedText).not.toContain('__pkSafeDocumentWriter');
      expect(resolveLocalVisual(id)).toMatch(/^blob:/);
    } finally {
      createUrl.mockRestore();
      setCloudVisualFetcher(null);
    }
  });

  it('preview emits no empty-src visual <img> before hydration', () => {
    const id = 'visual_' + 'e'.repeat(64) + '.svg';
    const html = renderContent(`[pk-visual](${id}) @@center:large@@`);
    expect(sanitizeNoteHtml(html)).not.toMatch(/<img[^>]+src=""/);
    expect(html).toContain('Loading visual…');
  });

  it('clears the sticky .visual-broken class when the visual loads', () => {
    const host = document.createElement('div');
    host.innerHTML = `<div class="visual-embed-wrapper visual-broken"><img src="blob:http://localhost/ok"></div>`;
    document.body.appendChild(host);
    const detach = attachVisualStatusHandlers(host);
    const img = host.querySelector('img')!;
    img.dispatchEvent(new Event('error', { bubbles: true }));
    expect(host.querySelector('.visual-broken')).toBeTruthy();
    img.dispatchEvent(new Event('load', { bubbles: true }));
    expect(host.querySelector('.visual-broken')).toBeNull();
    detach();
    host.remove();
  });

  it('does not mark a wrapper broken for an empty src during hydration', () => {
    const host = document.createElement('div');
    host.innerHTML = `<div class="visual-embed-wrapper"><img src=""></div>`;
    document.body.appendChild(host);
    const detach = attachVisualStatusHandlers(host);
    host.querySelector('img')!.dispatchEvent(new Event('error', { bubbles: true }));
    expect(host.querySelector('.visual-broken')).toBeNull();
    detach();
    host.remove();
  });

  it('resolves uppercase visual IDs case-insensitively', async () => {
    const p = await prepareVisualBlob({ text: htmlDoc('<p>uppercase</p>') });
    const id = await registerPreparedVisual(p, 'upper.html');
    expect(await getLocalVisualRecord(id.toUpperCase())).not.toBeNull();
    expect(resolveLocalVisual(id.toUpperCase())).toMatch(/^blob:/);
  });

  it('recreates an LRU-evicted blob URL for a visual still referenced in the DOM', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const firstPrepared = await prepareVisualBlob({ text: htmlDoc('<p>pinned</p>') });
    const first = await registerPreparedVisual(firstPrepared, 'pinned.html');
    // Pin the oldest ID into the DOM before eviction so its URL stays valid.
    host.innerHTML = `<div class="visual-embed-wrapper" data-visual-id="${first}"><iframe src="${resolveLocalVisual(first)}"></iframe></div>`;
    const urlBefore = resolveLocalVisual(first);
    expect(urlBefore).toMatch(/^blob:/);
    for (let i = 0; i < 305; i++) {
      const p = await prepareVisualBlob({ text: htmlDoc(`<p>lru-${i}</p>`) });
      await registerPreparedVisual(p, `lru-${i}.html`);
    }
    for (let i = 305; i < 320; i++) {
      const p = await prepareVisualBlob({ text: htmlDoc(`<p>more-${i}</p>`) });
      await registerPreparedVisual(p, `more-${i}.html`);
    }
    const urlAfter = resolveLocalVisual(first);
    expect(urlAfter).toMatch(/^blob:/);
    expect(getLocalVisualMeta(first)?.title).toBeTruthy();
    host.remove();
  });
});

describe('2 — User identity & avatar separation', () => {
  it('gives each signed-in account a distinct avatar, never the guest cartoon', () => {
    const a = getAvatarUrl({ uid: 'uid-aaa', email: 'alice@example.com', displayName: 'Alice' });
    const b = getAvatarUrl({ uid: 'uid-bbb', email: 'bob@example.com', displayName: 'Bob' });
    expect(a).toMatch(/^data:image\/svg\+xml/);
    expect(b).toMatch(/^data:image\/svg\+xml/);
    expect(a).not.toBe(b);
    expect(a).not.toBe(GUEST_AVATAR);
    expect(getAvatarUrl(null)).toBe(GUEST_AVATAR);
    expect(getAvatarUrl({ uid: 'uid-aaa', photoURL: 'https://example.com/avatar.png' }))
      .toBe('https://example.com/avatar.png');
  });
});

describe('3 — Image vault & multi-image resilience', () => {
  it('infers MIME from filename for phone folder blobs with empty type', async () => {
    const file = new File([Uint8Array.from([1, 2, 3, 4])], 'photo.jpg', { type: '' });
    expect(inferImageMime(file, file.name)).toBe('image/jpeg');
    const id = await registerLocalBlob(file, file.name);
    expect(id).toMatch(/^media_[a-f0-9]{64}\.jpeg$/);
    await hydrateMedia(`![x](${id})`);
    expect(resolveLocalImage(id)).toMatch(/^blob:/);
  });

  it('keeps many large image references resolvable simultaneously', async () => {
    const refs: string[] = [];
    for (let i = 0; i < 10; i++) {
      // ~2 MB unique bytes per image, distinct content-addressed IDs.
      const bytes = new Uint8Array(2 * 1024 * 1024);
      bytes.fill(i + 1);
      bytes[bytes.length - 1] = i;
      const blob = new Blob([bytes], { type: 'image/png' });
      refs.push(await registerLocalBlob(blob, `camera-${i}.png`));
    }
    expect(new Set(refs).size).toBe(10);
    await hydrateMedia(refs.map(id => `![img](${id})`).join('\n\n'));
    refs.forEach(id => expect(resolveLocalImage(id)).toMatch(/^blob:/));
  });
});

describe('4 — Extreme realistic scenarios', () => {
  it('handles a large 18 MB HTML simulation and multiple visuals in one section', async () => {
    const big = htmlDoc(`<canvas id="c"></canvas><script>/* ${'x'.repeat(18 * 1024 * 1024)} */</script>`);
    const p = await prepareVisualBlob({ text: big, title: 'Huge sim' });
    expect(p.mime).toBe('text/html');
    const bigId = await registerPreparedVisual(p, 'huge.html');
    const extraIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const q = await prepareVisualBlob({ text: htmlDoc(`<p>extra-${i}</p>`), title: `Extra ${i}` });
      extraIds.push(await registerPreparedVisual(q, `extra-${i}.html`));
    }
    const content = [bigId, ...extraIds].map(id => buildVisualMarker(id, 'center', 'large')).join('\n\n');
    await hydrateVisuals(content);
    const html = sanitizeNoteHtml(renderContent(content));
    expect(html.match(/<iframe\b/g)?.length).toBe(6);
    expect(html).not.toMatch(/<img[^>]+src=""/);
    [...new Set([bigId, ...extraIds])].forEach(id => {
      expect(html).toContain(`data-visual-id="${id}"`);
      expect(html).toContain(resolveLocalVisual(id));
      expect(html).toMatch(/sandbox="allow-scripts"/);
      expect(html).not.toMatch(/allow-same-origin/);
    });
  });

  it('keeps multiple non-runnable code fences and math intact alongside visuals', async () => {
    const p = await prepareVisualBlob({ text: svgId('', '<rect width="3" height="3"/>'), title: 'Rect' });
    const id = await registerPreparedVisual(p, 'rect.svg');
    const content = [
      '# Notes',
      '$$E = mc^2$$',
      fencedCodeBlock('int main(){return 0;}', 'cpp'),
      buildVisualMarker(id, 'right', 'medium'),
      fencedCodeBlock('print("hi")', 'python'),
    ].join('\n\n');
    await hydrateVisuals(content);
    const html = sanitizeNoteHtml(renderContent(content));
    expect(html).toContain('<img');
    expect(html).toContain(`data-visual-id="${id}"`);
    expect(html).toContain('int main()');
    expect(html).toContain('print("hi")');
  });

  it('round-trips a vault backup with images, visuals, math and code', async () => {
    const img = await registerLocalBlob(new Blob([Uint8Array.from([137, 80, 78, 71])], { type: 'image/png' }), 'pixel.png');
    const vis = await prepareVisualBlob({ text: htmlDoc('<p>roundtrip</p>'), title: 'RT' });
    const vid = await registerPreparedVisual(vis, 'rt.html');
    const note: Note = {
      id: 'n1', folderId: 'f1', title: 'Backup', createdAt: Date.now(),
      sections: [{ id: 's1', title: 'S1', content: `# Title\n\n![pic](${img})\n\n${buildVisualMarker(vid)}\n\n$$\n\\frac{1}{2}\n$$\n\n\`\`\`js\nconsole.log(1)\n\`\`\`` }],
    };
    const folder: Folder = { id: 'f1', name: 'F1', parentId: null, level: 1, createdAt: Date.now() };
    const backup = await createVaultBackup([note], [folder], async id => id === img ? new Blob([Uint8Array.from([137, 80, 78, 71])], { type: 'image/png' }) : null, async id => id === vid ? { blob: vis.blob, kind: vis.kind, title: vis.title, mime: vis.mime, sourceKind: vis.sourceKind } : null);
    expect(backup.version).toBe(3);
    const plan = planVaultImport(backup, 'dest');
    expect(plan.notes).toHaveLength(1);
    expect(plan.media[img]).toMatch(/^data:image\/png;base64,/);
    expect(plan.visuals[vid.toLowerCase()]?.dataUrl).toMatch(/^data:text\/html;base64,/);
    expect(plan.notes[0].sections[0].content).toContain(vid);
    expect(plan.notes[0].sections[0].content).toContain('\\frac{1}{2}');
  });

  it('remaps malformed SVG visual IDs on backup import so cloud hashes stay valid', async () => {
    const malformed = '<svg viewBox="0 0 10 10"><circle></svg>';
    const legacyId = 'visual_' + 'c'.repeat(64) + '.svg';
    const repaired = await repairVisualBlob(new Blob([malformed], { type: 'image/svg+xml' }), 'image/svg+xml');
    expect(repaired).not.toBeNull();
    const newId = await registerLocalVisual(repaired!.blob, {
      kind: repaired!.kind, mime: repaired!.mime, sourceKind: repaired!.sourceKind, title: 'Repaired', ext: repaired!.ext,
    });
    expect(newId).not.toBe(legacyId);
    expect(await computeVisualId(repaired!.blob, repaired!.ext)).toBe(newId);
    const content = `[pk-visual](${legacyId}) @@center:large@@`.replace(/visual_[a-f0-9]{64}\.[a-z0-9]+/gi, id => id === legacyId ? newId : id);
    await hydrateVisuals(content);
    expect(sanitizeNoteHtml(renderContent(content))).toContain(`sandbox="allow-scripts"`);
    expect(resolveLocalVisual(newId)).toMatch(/^blob:/);
  });

  it('classifies head-led HTML documents and keeps plain code as code', () => {
    expect(detectVisualFromText('<meta charset="utf-8"><title>Head</title><svg></svg>').sourceKind).toBe('html');
    expect(detectVisualFromText('int main() {}').runnable).toBe(false);
  });
});
