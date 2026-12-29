import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { bundleVisualFolder } from '../src/uninote/lib/visualBundle';
import { planPackImport } from '../src/uninote/lib/packImport';
import { isZenCardsDeckZip } from '../src/uninote/lib/deckImport';
import { createVaultBackup } from '../src/uninote/lib/vaultBackup';
import { sanitizeContentImages, getLocalMediaBlob } from '../src/uninote/utils/mediaStore';
import type { ProjectRuntime } from '../src/uninote/lib/projectRuntime';

const runtime: ProjectRuntime = {
  vendorCode: fs.readFileSync(path.join(__dirname, '../public/pk-project-vendor.js'), 'utf8'),
  manifest: JSON.parse(fs.readFileSync(path.join(__dirname, '../public/pk-project-vendor-manifest.json'), 'utf8')),
  tailwindCode: fs.readFileSync(path.join(__dirname, '../public/pk-tailwind-browser.js'), 'utf8'),
};
const blob = (text: string, type = 'text/plain') => new Blob([text], { type });
const projectFiles = (prefix = ''): { path: string; blob: Blob }[] => [
  { path: `${prefix}index.html`, blob: blob('<!doctype html><html><head><title>Project test</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>', 'text/html') },
  { path: `${prefix}src/main.tsx`, blob: blob(`import { createRoot } from 'react-dom/client';\nimport { useState } from 'react';\nimport './index.css';\nfunction App(){ const [n,setN]=useState(0); return <button id="increment" onClick={()=>setN(n+1)}>Count {n}</button>; }\ncreateRoot(document.getElementById('root')!).render(<App />);`, 'text/tsx') },
  { path: `${prefix}src/index.css`, blob: blob('@import "tailwindcss";\n#increment { color: rgb(1 2 3); }', 'text/css') },
  { path: `${prefix}package.json`, blob: blob(JSON.stringify({ scripts: { build: 'node -e "throw new Error(\'must not execute\')"' } })) },
  { path: `${prefix}vite.config.ts`, blob: blob('throw new Error("archive config must not execute");') },
];

describe('browser project bundling', () => {
  it.each(['', 'nested/'])('bundles TSX, React and Tailwind without executing archive config (prefix %s)', async prefix => {
    const prepared = await bundleVisualFolder(projectFiles(prefix), undefined, { runtime });
    const html = await prepared.blob.text();
    expect(prepared.kind).toBe('simulation');
    expect(html).toContain('id="root"');
    expect(html).toContain('Count');
    expect(html).toContain('text/tailwindcss');
    expect(html).not.toContain('src="/src/main.tsx"');
    expect(html).not.toContain('allow-same-origin');
    expect(html).not.toContain('archive config must not execute');
    expect(html).not.toContain('must not execute');
  }, 120_000);

  it('deduplicates nested project asset aliases without dropping them', async () => {
    const prepared = await bundleVisualFolder([
      ...projectFiles('nested/'),
      { path: 'nested/src/img/a.png', blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }) },
    ], undefined, { runtime });
    const html = await prepared.blob.text();
    const serialized = html.match(/var A=(.*?);\nvar aliases=/)?.[1] || '';
    expect(serialized).toBeTruthy();
    expect(serialized.match(/data:image\/png/g)).toHaveLength(1);
    expect(html).toContain('var aliases=');
    expect(html).toContain('src/img/a.png');
    expect(html).toContain('img/a.png');
  });

  it('bundles packages outside the offline runtime with a descriptive in-page error instead of refusing', async () => {
    const prepared = await bundleVisualFolder([
      { path: 'index.html', blob: blob('<html><body><script type="module" src="./main.js"></script></body></html>', 'text/html') },
      { path: 'main.js', blob: blob('import { x } from "not-in-the-runtime"; console.log("project-ran"); setTimeout(() => x.y, 0);') },
      { path: 'package.json', blob: blob('{"dependencies":{"not-in-the-runtime":"1.0.0"}}') },
    ], undefined, { runtime });
    const html = await prepared.blob.text();
    // The project still bundles and runs; only the missing package itself
    // raises a descriptive error inside the sandboxed frame.
    expect(html).toContain('project-ran');
    expect(html).toContain('not-in-the-runtime');
    expect(html).toContain('does not include the package');
    expect(prepared.diagnostics.some(d => d.message.includes('not-in-the-runtime'))).toBe(true);
  });

  it('keeps classic-script folders on the legacy inliner', async () => {
    const prepared = await bundleVisualFolder([
      { path: 'index.html', blob: blob('<html><body><script src="./app.js"></script></body></html>', 'text/html') },
      { path: 'app.js', blob: blob('window.classicProject = true;') },
      { path: 'package.json', blob: blob('{"name":"classic-project"}') },
    ], undefined, { runtime });
    const html = await prepared.blob.text();
    expect(html).toMatch(/<script[^>]*>window\.classicProject = true;<\/script>/);
    expect(html).not.toContain('<script type="module">');
  });
});

describe('zencards deck import', () => {
  it('detects a nested deck manifest without confusing an unrelated deck.json', async () => {
    const zip = new JSZip();
    zip.file('notes/deck.json', JSON.stringify({ type: 'other-deck', version: 1 }));
    zip.file('nested/deck.json', JSON.stringify({ type: 'zencards-deck', version: 2, cards: [] }));
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    expect(await isZenCardsDeckZip(new Blob([bytes as BlobPart], { type: 'application/zip' }))).toBe(true);
  });

  it('creates editable card sections and migrates images to the media vault', async () => {
    const zip = new JSZip();
    zip.file('deck.json', JSON.stringify({ type: 'zencards-deck', version: 2, deckName: 'Deck test', cards: [
      { cardName: 'One', frontImageFile: 'images/one-front.jpg', backImageFile: 'images/one-back.jpg' },
      { cardName: 'Two', frontText: 'Front text', backImageFile: 'images/two-back.jpg' },
    ] }));
    zip.file('images/one-front.jpg', new Uint8Array([255, 216, 1, 217]));
    zip.file('images/one-back.jpg', new Uint8Array([255, 216, 2, 217]));
    zip.file('images/two-back.jpg', new Uint8Array([255, 216, 3, 217]));
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const loaded = await JSZip.loadAsync(bytes);
    const entries = [];
    for (const entry of Object.values(loaded.files)) if (!entry.dir) entries.push({ path: entry.name, blob: await entry.async('blob') });
    const plan = await planPackImport(entries, { destinationParentId: null, destinationLevel: 0, existingFolders: [] });
    expect(plan.note.title).toBe('Deck test');
    expect(plan.note.sections.map(section => section.title)).toEqual(['One', 'Two']);
    expect(plan.pendingImages).toHaveLength(3);
    expect(plan.skipped).toHaveLength(0);
    expect(plan.note.sections[0].content).toContain('data:image/jpeg;base64,');
    for (const section of plan.note.sections) section.content = await sanitizeContentImages(section.content);
    const ids = plan.note.sections.flatMap(section => [...section.content.matchAll(/(media_[a-zA-Z0-9._-]+)/g)].map(match => match[1]));
    expect(ids).toHaveLength(3);
    for (const id of ids) expect(await getLocalMediaBlob(id)).toBeTruthy();
    expect(plan.note.sections[0].content).not.toContain('data:image/');
    const backup = await createVaultBackup([plan.note], [plan.folder], async id => {
      const stored = await getLocalMediaBlob(id);
      return stored ? new Blob([stored], { type: stored.type || 'image/jpeg' }) : null;
    });
    expect(backup.version).toBe(2);
    expect(Object.keys(backup.media)).toHaveLength(3);
    expect(backup.notes[0].sections[0].content).toContain('media_');
  });
});

const exactNames = ['interactive-dynamo-physics-simulator.zip', 'interactive-dynamo-physics-simulator-1.zip', 'sample_cards.zip'];
const exactDirectory = path.join(__dirname, '../google_drive');
const exactAvailable = exactNames.every(name => fs.existsSync(path.join(exactDirectory, name)));

describe.runIf(exactAvailable)('exact Drive repro archives', () => {
  it.each(exactNames.slice(0, 2))('bundles %s without losing its project files', async name => {
    const bytes = fs.readFileSync(path.join(exactDirectory, name));
    const zip = await JSZip.loadAsync(bytes);
    const entries = [];
    for (const entry of Object.values(zip.files)) if (!entry.dir) entries.push({ path: entry.name, blob: await entry.async('blob') });
    const plan = await planPackImport(entries, { destinationParentId: null, destinationLevel: 0, existingFolders: [], projectRuntime: runtime });
    expect(plan.pendingVisuals).toHaveLength(1);
    expect(plan.skipped).toHaveLength(0);
    const html = await plan.pendingVisuals[0].prepared.blob.text();
    expect(html).toContain('id="root"');
    expect(html).not.toContain('/src/main.tsx');
    expect(html).not.toContain('allow-same-origin');
  });

  it('imports all four cards and eight images from sample_cards.zip', async () => {
    const bytes = fs.readFileSync(path.join(exactDirectory, 'sample_cards.zip'));
    const zip = await JSZip.loadAsync(bytes);
    const entries = [];
    for (const entry of Object.values(zip.files)) if (!entry.dir) entries.push({ path: entry.name, blob: await entry.async('blob') });
    const plan = await planPackImport(entries, { destinationParentId: null, destinationLevel: 0, existingFolders: [] });
    expect(plan.note.title).toBe('Try sample');
    expect(plan.note.sections).toHaveLength(4);
    expect(plan.pendingImages).toHaveLength(8);
    expect(plan.skipped).toHaveLength(0);
  });
});
