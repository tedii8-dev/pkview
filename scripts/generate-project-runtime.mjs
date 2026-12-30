/**
 * Build the small, shared browser runtime used by uploaded Vite/React projects.
 *
 * This runs at development/build time, never inside an uploaded project. The
 * output is a static asset fetched by Pk-Note and embedded into the sandboxed
 * simulation; no archive configuration or package script is executed.
 *
 * The vendor bundle includes React and a curated set of three.js example
 * modules (controls, loaders, postprocessing, environments) because those are
 * the imports uploaded simulations most commonly rely on. Specifiers outside
 * this runtime are not a hard failure any more: the bundler inserts a stub
 * module whose only job is to raise a descriptive in-page error when the
 * missing package is actually touched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import * as React from 'react';
import * as ReactDOMClient from 'react-dom/client';
import * as ReactDOM from 'react-dom';
import * as JSXRuntime from 'react/jsx-runtime';
import * as JSXDevRuntime from 'react/jsx-dev-runtime';
import * as clsx from 'clsx';
import * as tailwindMerge from 'tailwind-merge';
import * as LucideReact from 'lucide-react';
import * as Marked from 'marked';
import * as DOMPurifyModule from 'dompurify';
import * as Motion from 'motion/react';
import * as THREE from 'three';
import * as OrbitControls from 'three/examples/jsm/controls/OrbitControls.js';

const require = createRequire(import.meta.url);
const root = process.cwd();
const outputDir = path.join(root, 'public');
fs.mkdirSync(outputDir, { recursive: true });

/** Commonly imported three.js example modules, bundled into the offline runtime. */
const ADDONS = [
  ['OrbitControls', 'three/examples/jsm/controls/OrbitControls.js'],
  ['MapControls', 'three/examples/jsm/controls/MapControls.js'],
  ['TrackballControls', 'three/examples/jsm/controls/TrackballControls.js'],
  ['PointerLockControls', 'three/examples/jsm/controls/PointerLockControls.js'],
  ['FirstPersonControls', 'three/examples/jsm/controls/FirstPersonControls.js'],
  ['TransformControls', 'three/examples/jsm/controls/TransformControls.js'],
  ['DragControls', 'three/examples/jsm/controls/DragControls.js'],
  ['FlyControls', 'three/examples/jsm/controls/FlyControls.js'],
  ['RoomEnvironment', 'three/examples/jsm/environments/RoomEnvironment.js'],
  ['GLTFLoader', 'three/examples/jsm/loaders/GLTFLoader.js'],
  ['OBJLoader', 'three/examples/jsm/loaders/OBJLoader.js'],
  ['STLLoader', 'three/examples/jsm/loaders/STLLoader.js'],
  ['SVGLoader', 'three/examples/jsm/loaders/SVGLoader.js'],
  ['PLYLoader', 'three/examples/jsm/loaders/PLYLoader.js'],
  ['FontLoader', 'three/examples/jsm/loaders/FontLoader.js'],
  ['DRACOLoader', 'three/examples/jsm/loaders/DRACOLoader.js'],
  ['TextGeometry', 'three/examples/jsm/geometries/TextGeometry.js'],
  ['RoundedBoxGeometry', 'three/examples/jsm/geometries/RoundedBoxGeometry.js'],
  ['ParametricGeometry', 'three/examples/jsm/geometries/ParametricGeometry.js'],
  ['BufferGeometryUtils', 'three/examples/jsm/utils/BufferGeometryUtils.js'],
  ['EffectComposer', 'three/examples/jsm/postprocessing/EffectComposer.js'],
  ['RenderPass', 'three/examples/jsm/postprocessing/RenderPass.js'],
  ['ShaderPass', 'three/examples/jsm/postprocessing/ShaderPass.js'],
  ['UnrealBloomPass', 'three/examples/jsm/postprocessing/UnrealBloomPass.js'],
  ['OutputPass', 'three/examples/jsm/postprocessing/OutputPass.js'],
  ['Sky', 'three/examples/jsm/objects/Sky.js'],
  ['Water', 'three/examples/jsm/objects/Water.js'],
  ['StatsModule', 'three/examples/jsm/libs/stats.module.js'],
];

const importLines = ADDONS.map(([namespace, specifier]) => `import * as ${namespace} from '${specifier}';`).join('\n');
const entry = `
import * as React from 'react';
import * as ReactDOMClient from 'react-dom/client';
import * as ReactDOM from 'react-dom';
import * as JSXRuntime from 'react/jsx-runtime';
import * as JSXDevRuntime from 'react/jsx-dev-runtime';
import * as clsx from 'clsx';
import * as tailwindMerge from 'tailwind-merge';
import * as LucideReact from 'lucide-react';
import * as Marked from 'marked';
import * as DOMPurifyModule from 'dompurify';
import * as Motion from 'motion/react';
import * as THREE from 'three';
${importLines}
export { React, ReactDOMClient, ReactDOM, JSXRuntime, JSXDevRuntime, clsx, tailwindMerge, LucideReact, Marked, DOMPurifyModule, Motion, THREE, ${ADDONS.map(([namespace]) => namespace).join(', ')} };
`;

const result = await esbuild.build({
  stdin: { contents: entry, resolveDir: root, sourcefile: 'pk-project-vendor-entry.js', loader: 'js' },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  charset: 'utf8',
});
const vendorCode = result.outputFiles[0]?.text;
if (!vendorCode) throw new Error('The project runtime bundle was not generated.');

const definitions = [
  ['react', 'React', React],
  ['react-dom/client', 'ReactDOMClient', ReactDOMClient],
  ['react-dom', 'ReactDOM', ReactDOM],
  ['react/jsx-runtime', 'JSXRuntime', JSXRuntime],
  ['react/jsx-dev-runtime', 'JSXDevRuntime', JSXDevRuntime],
  ['clsx', 'clsx', clsx],
  ['tailwind-merge', 'tailwindMerge', tailwindMerge],
  // Packages uploaded simulations import most often after React itself.
  ['lucide-react', 'LucideReact', LucideReact],
  ['marked', 'Marked', Marked],
  ['dompurify', 'DOMPurifyModule', DOMPurifyModule],
  ['motion/react', 'Motion', Motion],
  // The package root and /react specifier both resolve to the same animation API.
  ['motion', 'Motion', Motion],
  ['three', 'THREE', THREE],
];
for (const [namespace, specifier] of ADDONS) {
  const addonModule = await import(specifier);
  // Every addon is reachable both via its examples path and the three/addons
  // alias, so uploaded code never has to know the difference.
  definitions.push([specifier, namespace, addonModule]);
  definitions.push([specifier.replace(/^three\/examples\/jsm\//, 'three/addons/'), namespace, addonModule]);
}

/** Static export surface for one namespace object (CJS APIs live on `default`). */
function exportNamesOf(value) {
  const names = new Set(Object.keys(value).filter(name => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name)));
  const fallback = value.default && typeof value.default === 'object' ? value.default : null;
  if (fallback) for (const name of Object.keys(fallback)) if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
  return [...names].sort();
}

const modules = Object.fromEntries(definitions.map(([specifier, namespace, value]) => [specifier, {
  namespace,
  exports: exportNamesOf(value),
}]));
const manifest = { version: 1, shared: 'pk-vendor-shared', modules };

fs.writeFileSync(path.join(outputDir, 'pk-project-vendor.js'), vendorCode + '\n');
fs.writeFileSync(path.join(outputDir, 'pk-project-vendor-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.copyFileSync(require.resolve('@tailwindcss/browser'), path.join(outputDir, 'pk-tailwind-browser.js'));
console.log(`Generated Pk-Note project runtime (${Buffer.byteLength(vendorCode)} bytes vendor bundle, ${Object.keys(modules).length} module specifiers).`);
