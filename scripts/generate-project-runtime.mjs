/**
 * Build the small, shared browser runtime used by uploaded Vite/React projects.
 *
 * This runs at development/build time, never inside an uploaded project. The
 * output is a static asset fetched by Pk-Note and embedded into the sandboxed
 * simulation; no archive configuration or package script is executed.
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
import * as THREE from 'three';
import * as OrbitControls from 'three/examples/jsm/controls/OrbitControls.js';

const require = createRequire(import.meta.url);
const root = process.cwd();
const outputDir = path.join(root, 'public');
fs.mkdirSync(outputDir, { recursive: true });

const entry = `
import * as React from 'react';
import * as ReactDOMClient from 'react-dom/client';
import * as ReactDOM from 'react-dom';
import * as JSXRuntime from 'react/jsx-runtime';
import * as JSXDevRuntime from 'react/jsx-dev-runtime';
import * as clsx from 'clsx';
import * as tailwindMerge from 'tailwind-merge';
import * as THREE from 'three';
import * as OrbitControls from 'three/examples/jsm/controls/OrbitControls.js';
export { React, ReactDOMClient, ReactDOM, JSXRuntime, JSXDevRuntime, clsx, tailwindMerge, THREE, OrbitControls };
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
  ['three', 'THREE', THREE],
  ['three/examples/jsm/controls/OrbitControls.js', 'OrbitControls', OrbitControls],
  ['three/addons/controls/OrbitControls.js', 'OrbitControls', OrbitControls],
];
const modules = Object.fromEntries(definitions.map(([specifier, namespace, value]) => [specifier, {
  namespace,
  exports: Object.keys(value).filter(name => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name)).sort(),
}]));
const manifest = { version: 1, shared: 'pk-vendor-shared', modules };

fs.writeFileSync(path.join(outputDir, 'pk-project-vendor.js'), vendorCode + '\n');
fs.writeFileSync(path.join(outputDir, 'pk-project-vendor-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.copyFileSync(require.resolve('@tailwindcss/browser'), path.join(outputDir, 'pk-tailwind-browser.js'));
console.log(`Generated Pk-Note project runtime (${Buffer.byteLength(vendorCode)} bytes vendor bundle).`);
