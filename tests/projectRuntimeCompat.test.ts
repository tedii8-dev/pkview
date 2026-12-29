/**
 * Simulation-compatibility regression suite.
 *
 * Every case here is a realistic way an uploaded project (like the
 * RoomEnvironment repro that originally failed) can be authored. None of
 * them may hard-refuse the whole simulation any more: known packages resolve
 * from the offline runtime, everything else degrades to a descriptive
 * in-page error while the rest of the project still runs.
 *
 * All fixtures include a package.json so they route through the browser
 * project compiler (that is also how real Vite-style uploads arrive).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { bundleVisualFolder } from '../src/uninote/lib/visualBundle';
import type { ProjectRuntime } from '../src/uninote/lib/projectRuntime';

const runtime: ProjectRuntime = {
  vendorCode: fs.readFileSync(path.join(__dirname, '../public/pk-project-vendor.js'), 'utf8'),
  manifest: JSON.parse(fs.readFileSync(path.join(__dirname, '../public/pk-project-vendor-manifest.json'), 'utf8')),
  tailwindCode: fs.readFileSync(path.join(__dirname, '../public/pk-tailwind-browser.js'), 'utf8'),
};
const blob = (text: string, type = 'text/plain') => new Blob([text], { type });
const project = (main: string, extras: { path: string; blob: Blob }[] = [], deps: Record<string, string> = {}) => [
  { path: 'index.html', blob: blob('<!doctype html><html><head><title>Compat</title></head><body><div id="root"></div><script type="module" src="./main.js"></script></body></html>', 'text/html') },
  { path: 'main.js', blob: blob(main) },
  { path: 'package.json', blob: blob(JSON.stringify({ dependencies: deps })) },
  ...extras,
];
const bundle = (files: { path: string; blob: Blob }[]) => bundleVisualFolder(files, undefined, { runtime });
const ranOffline = (d: { message: string }[]) => d.filter(item => item.message.includes('offline simulation runtime') || item.message.includes('Node.js built-in'));

describe('offline runtime compatibility', () => {
  it('resolves the RoomEnvironment example module that failed in the user repro', async () => {
    const prepared = await bundle(project(
      `import * as THREE from 'three';\nimport { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';\nnew THREE.Scene(); console.log('room-env-ok');`,
      [], { three: '^0.188.0' },
    ));
    expect((await prepared.blob.text())).toContain('room-env-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  }, 120_000);

  it('accepts the three/addons alias for every bundled example module', async () => {
    const prepared = await bundle(project(
      `import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\nimport { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';\nimport { Sky } from 'three/addons/objects/Sky.js';\nimport { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';\nconsole.log('addons-ok');`,
      [], { three: '^0.188.0' },
    ));
    expect((await prepared.blob.text())).toContain('addons-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });

  it('bundles the common loaders, postprocessing chain and controls without refusing', async () => {
    const prepared = await bundle(project(
      `import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';\nimport { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';\nimport { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';\nimport { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';\nimport { MapControls, TransformControls, PointerLockControls } from 'three/addons/controls/MapControls.js';\nconsole.log('loaders-ok');`,
      [], { three: '^0.188.0' },
    ));
    expect((await prepared.blob.text())).toContain('loaders-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });

  it('keeps the legacy examples path working (regression guard)', async () => {
    const prepared = await bundle(project(
      `import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';\nconsole.log('legacy-ok');`,
      [], { three: '^0.188.0' },
    ));
    expect((await prepared.blob.text())).toContain('legacy-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });

  it('unknown package: project still bundles, runs and reports the gap as a diagnostic', async () => {
    const prepared = await bundle(project(
      `import { factory } from '@myorg/physics';\nconsole.log('scoped-ran');`,
      [], { '@myorg/physics': '^1.0.0' },
    ));
    const html = await prepared.blob.text();
    expect(html).toContain('scoped-ran');
    expect(html).toContain('@myorg/physics');
    expect(html).toContain('does not include the package');
    expect(prepared.diagnostics.some(d => d.message.includes('@myorg/physics'))).toBe(true);
  });

  it('default and namespace imports of unknown packages also degrade gracefully', async () => {
    const prepared = await bundle(project(
      `import anything from 'unknown-one';\nimport * as Missing from 'missing-thing';\nconsole.log(anything, Missing.Scene);`,
    ));
    const html = await prepared.blob.text();
    expect(html).toContain('unknown-one');
    expect(html).toContain('missing-thing');
    expect(prepared.diagnostics.some(d => d.message.includes('unknown-one'))).toBe(true);
    expect(prepared.diagnostics.some(d => d.message.includes('missing-thing'))).toBe(true);
  });

  it('Node.js built-ins get their own clear message instead of a hard failure', async () => {
    const prepared = await bundle(project(
      `import { join } from 'node:path';\nconsole.log('node-builtin-ran');`,
    ));
    const html = await prepared.blob.text();
    expect(html).toContain('node-builtin-ran');
    expect(html).toContain('Node.js built-in');
    expect(prepared.diagnostics.some(d => d.message.includes('Node.js built-in'))).toBe(true);
  });

  it('tsconfig path aliases (Vite style) resolve to local files', async () => {
    const prepared = await bundle([
      { path: 'index.html', blob: blob('<!doctype html><html><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>', 'text/html') },
      { path: 'main.tsx', blob: blob(`import { createRoot } from 'react-dom/client';\nimport Panel from '@/components/Panel';\nimport { tag } from '@lib';\ncreateRoot(document.getElementById('root')!).render(<main data-tag={tag}><Panel /></main>);`, 'text/tsx') },
      { path: 'tsconfig.json', blob: blob(JSON.stringify({
        compilerOptions: { baseUrl: '.', paths: { '@components/*': ['./src/components/*'], '@lib': ['./src/lib/index.ts'] } },
      })) },
      { path: 'src/components/Panel.tsx', blob: blob(`export default function Panel() { return <b id="panel-ok">Panel</b>; }`, 'text/tsx') },
      { path: 'src/lib/index.ts', blob: blob(`export const tag = 'lib-ok';`, 'text/ts') },
    ]);
    const html = await prepared.blob.text();
    expect(html).toContain('lib-ok');
    expect(html).toContain('panel-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });

  it('query-suffix specifiers resolve to both the runtime and local files', async () => {
    const prepared = await bundle(project(
      `import { OrbitControls } from 'three/addons/controls/OrbitControls.js?dev';\nimport { value } from './util.js?v=2';\nconsole.log('query-ok', value);`,
      [{ path: 'util.js', blob: blob('export const value = 42;') }],
    ));
    expect((await prepared.blob.text())).toContain('query-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });

  it('dynamic import() of a runtime package resolves through the vendor bundle', async () => {
    const prepared = await bundle(project(
      `const THREE = await import('three');\nconsole.log('dyn-ok', typeof THREE.Scene);`,
    ));
    expect((await prepared.blob.text())).toContain('dyn-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });

  it('re-exports and default imports from runtime packages keep working', async () => {
    const prepared = await bundle(project(
      `import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\nexport { OrbitControls as OC };\nimport * as THREE from 'three';\nconsole.log('reexport-ok', typeof THREE.Scene);`,
    ));
    expect((await prepared.blob.text())).toContain('reexport-ok');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });

  it('hybrid projects mixing vendor packages, aliases and assets stay offline-safe', async () => {
    const prepared = await bundle([
      { path: 'index.html', blob: blob('<!doctype html><html><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>', 'text/html') },
      { path: 'main.tsx', blob: blob(`import { createRoot } from 'react-dom/client';\nimport { useState } from 'react';\nimport * as THREE from 'three';\nimport { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';\nimport data from './data.json';\nimport { Panel } from '@/ui/Panel';\nfunction App() { const [n, setN] = useState(data.count); return <button id="go" onClick={() => setN(n + 1)}>{n}-{Panel.label}</button>; }\ncreateRoot(document.getElementById('root')!).render(<App />);`, 'text/tsx') },
      { path: 'tsconfig.json', blob: blob(JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./src/*'] } } })) },
      { path: 'src/ui/Panel.tsx', blob: blob(`export const Panel = { label: 'panel' };`, 'text/tsx') },
      { path: 'data.json', blob: blob('{"count": 7}') },
      { path: 'package.json', blob: blob('{"dependencies":{"three":"1.0.0"}}') },
    ]);
    const html = await prepared.blob.text();
    expect(html).toContain('panel');
    expect(html).toContain('"go"');
    expect(html).toContain('RoomEnvironment');
    expect(ranOffline(prepared.diagnostics)).toHaveLength(0);
  });
});
