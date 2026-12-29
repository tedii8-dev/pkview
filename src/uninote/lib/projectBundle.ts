/**
 * Browser-only bundling for Vite/React-style simulation folders.
 *
 * Uploaded package.json, vite.config.* and lockfiles are data, never executed.
 * Local TS/TSX/JS/JSX modules are transpiled with Sucrase and bundled with the
 * browser build of Rollup. A small build-generated ESM runtime supplies common
 * packages; unknown packages fail explicitly instead of becoming a blank frame.
 */
import { rollup } from 'rollup';
import { transform } from 'sucrase';
import { cleanVisualSource, type ScriptDiagnostic } from './codeHygiene';
import { injectVisualBridge, MAX_VISUAL_BYTES, type PreparedVisual } from './visualMarker';
import { loadProjectRuntime, type ProjectRuntime } from './projectRuntime';

export interface ProjectBundleFile { path: string; blob: Blob }
export interface ProjectBundleOptions { runtime?: ProjectRuntime }

const TEXT_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'css', 'json', 'html', 'htm', 'txt', 'md', 'markdown', 'csv', 'svg', 'xml']);
const SCRIPT_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts']);
const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.txt', '.md', '.csv'];
const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4',
  webm: 'video/webm', txt: 'text/plain', csv: 'text/csv', xml: 'text/xml',
  wasm: 'application/wasm',
};
const extensionOf = (path: string) => (path.split('.').pop() || '').toLowerCase();
const mimeFor = (path: string, blob: Blob) => blob.type || MIME_BY_EXT[extensionOf(path)] || 'application/octet-stream';
const dirname = (path: string) => {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
};
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Normalize an archive/module path without allowing it to escape its root. */
function normalizePath(raw: string, allowAbsolute = false): string | null {
  let value = (raw || '').replace(/\\/g, '/').replace(/^\uFEFF/, '').trim();
  if (!value || value.includes('\0')) return null;
  if (value.startsWith('/')) {
    if (!allowAbsolute) return null;
    value = value.replace(/^\/+/, '');
  }
  if (/^[a-z]:/i.test(value)) return null;
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

function joinPath(left: string, right: string): string | null {
  return normalizePath(`${left ? `${left}/` : ''}${right}`, true);
}

function stripUrlSuffix(ref: string): string {
  return (ref || '').split(/[?#]/)[0].trim();
}

function isExternalRef(ref: string): boolean {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(ref || '');
}

function attrValue(attrs: string, name: string): string | null {
  const quoted = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'));
  if (quoted) return quoted[2];
  const bare = attrs.match(new RegExp(`\\b${name}\\s*=\\s*([^\\s>]+)`, 'i'));
  return bare ? bare[1] : null;
}

async function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  return new Response(blob as BodyInit).text();
}

async function toDataUrl(blob: Blob, mime: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  if (typeof btoa === 'function') return `data:${mime};base64,${btoa(binary)}`;
  // All supported browsers have btoa; this fallback also helps non-DOM tests.
  const reader = new FileReader();
  return new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not encode simulation asset'));
    reader.readAsDataURL(blob);
  });
}

const escapeScriptClose = (text: string) => text.replace(/<\/script/gi, '<\\/script');
const escapeStyleClose = (text: string) => text.replace(/<\/style/gi, '<\\/style');

function resolveFile(files: Map<string, ProjectBundleFile>, raw: string): string | null {
  const clean = stripUrlSuffix(raw);
  let decoded = clean;
  try { decoded = decodeURIComponent(clean); } catch { /* use the literal path */ }
  const normalized = normalizePath(decoded, true);
  if (!normalized) return null;
  if (files.has(normalized)) return normalized;
  for (const extension of EXTENSIONS) if (files.has(normalized + extension)) return normalized + extension;
  for (const extension of ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs']) {
    const index = normalizePath(`${normalized}/index${extension}`, true);
    if (index && files.has(index)) return index;
  }
  return null;
}

function wrapperForModule(runtime: ProjectRuntime, specifier: string, summaries?: Map<string, BareImportSummary>): string {
  const definition = runtime.manifest.modules[specifier];
  if (!definition) throw new Error(`Unsupported package "${specifier}".`);
  const namespace = definition.namespace;
  if (!/^[A-Za-z_$][\w$]*$/.test(namespace)) throw new Error(`Invalid runtime namespace for ${specifier}.`);
  let source = `import { ${namespace} as __pkNs } from ${JSON.stringify(runtime.manifest.shared)};\n`
    + 'const __pkDefault = __pkNs.default !== undefined ? __pkNs.default : __pkNs;\n'
    + 'export default __pkDefault;\n';
  // A name the manifest does not list must NEVER refuse the whole compile:
  // it degrades to an undefined binding (an icon that draws nothing, a helper
  // that is undefined) so one exotic import cannot break the project.
  const names = new Set<string>(definition.exports);
  const summary = summaries?.get(specifier) || summaries?.get(normalizeBareSpecifier(specifier));
  if (summary) for (const name of summary.names) {
    if (name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
  }
  [...names].forEach((name, index) => {
    source += `const __pkExport${index} = __pkNs[${JSON.stringify(name)}]; export { __pkExport${index} as ${name} };\n`;
  });
  return source;
}

const NODE_BUILTINS = /^(?:node:)?(?:assert|async_hooks|buffer|child_process|cluster|console|constants|crypto|dgram|diagnostics_channel|dns|domain|events|fs|http|https|inspector|module|net|os|path|perf_hooks|process|punycode|querystring|readline|repl|stream|string_decoder|sys|timers|tls|trace_events|tty|url|util|v8|vm|wasi|worker_threads|zlib)$/i;

/** Uploaded projects use three/addons/*, node_modules/* prefixes and query suffixes interchangeably. */
function normalizeBareSpecifier(raw: string): string {
  let value = stripUrlSuffix(raw).trim();
  value = value.replace(/^node_modules\//i, '');
  const addon = value.match(/^three\/addons\/(.+)$/i);
  if (addon) value = `three/examples/jsm/${addon[1]}`;
  return value;
}

interface BareImportSummary { names: Set<string> }

/**
 * Collect which names, namespace aliases and default bindings uploaded code
 * pulls from bare specifiers, so a stub module can export exactly the names
 * the project imports. Type-only imports are skipped (Sucrase removes them).
 */
function scanBareImports(sources: string[]): Map<string, BareImportSummary> {
  const summaries = new Map<string, BareImportSummary>();
  const summaryFor = (specifier: string): BareImportSummary => {
    let summary = summaries.get(specifier);
    if (!summary) { summary = { names: new Set() }; summaries.set(specifier, summary); }
    return summary;
  };
  const joined = sources.filter(Boolean).join('\n');
  const addClause = (clause: string, specifier: string) => {
    const summary = summaryFor(specifier);
    const braces = clause.match(/\{([\s\S]*?)\}/);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const entry = part.trim();
        if (!entry || /^type\s/.test(entry)) continue;
        const name = entry.split(/\s+as\s+/)[0].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name)) summary.names.add(name);
      }
    }
    if (!braces && clause.trim()) summary.names.add('default');
  };
  for (const match of joined.matchAll(/(?:^|[^\w.$])import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) summaryFor(normalizeBareSpecifier(match[1]));
  for (const match of joined.matchAll(/(?:^|[^\w.$])import\s*['"]([^'"]+)['"]/g)) summaryFor(normalizeBareSpecifier(match[1]));
  for (const match of joined.matchAll(/(?:^|[^\w.$])import\s+([^;]+?)\s+from\s*['"]([^'"]+)['"]/g)) {
    if (/^type\s/.test(match[1].trim())) continue;
    addClause(match[1].trim(), normalizeBareSpecifier(match[2]));
  }
  for (const match of joined.matchAll(/(?:^|[^\w.$])export\s+([^;]+?)\s+from\s*['"]([^'"]+)['"]/g)) {
    if (match[1].trim() === '*') { summaryFor(normalizeBareSpecifier(match[2])); continue; }
    addClause(match[1].trim(), normalizeBareSpecifier(match[2]));
  }
  // A namespace import binds every future member access, so scan the source
  // for `alias.member` reads and export exactly those members from the stub.
  for (const match of joined.matchAll(/(?:^|[^\w.$])import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]/g)) {
    const specifier = normalizeBareSpecifier(match[2]);
    const summary = summaryFor(specifier);
    const escaped = match[1].replace(/\$/g, '\\$');
    for (const member of joined.matchAll(new RegExp(`(?:^|[^\\w$.])${escaped}\\s*(?:\\?\\.)?\\.(\\w+)`, 'g'))) {
      if (/^[A-Za-z_$][\w$]*$/.test(member[1])) summary.names.add(member[1]);
    }
  }
  return summaries;
}

/**
 * A module outside the offline runtime no longer refuses the whole project:
 * it exports the names the project imports, and each of them raises a clear
 * in-page error only when actually touched (called, constructed or read).
 */
function unsupportedModuleSource(specifier: string, summaries: Map<string, BareImportSummary>): string {
  const summary = summaries.get(normalizeBareSpecifier(specifier)) || summaries.get(specifier);
  const isNodeBuiltin = NODE_BUILTINS.test(specifier);
  const reason = isNodeBuiltin
    ? `Node.js built-in "${specifier}" is not available inside the browser sandbox.`
    : `Pk-Note's offline simulation runtime does not include the package "${specifier}".`;
  const advice = isNodeBuiltin ? '' : ' Everything else in this simulation still runs.';
  const names = [...(summary?.names || [])].filter(name => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name));
  return [
    `const __pkMissing = ${JSON.stringify(specifier)};`,
    `const __pkMessage = ${JSON.stringify(`${reason}${advice}`)};`,
    `const __pkFail = (prop) => { throw new Error(__pkMessage + (prop === undefined ? '' : ' (accessed: ' + String(prop) + ')')); };`,
    'const __pkStub = new Proxy(function __pkUnsupported() { __pkFail(); }, {',
    '  get: (_target, prop) => {',
    '    if (prop === "toString" || prop === Symbol.toPrimitive || prop === Symbol.toStringTag) return () => __pkMissing;',
    '    __pkFail(prop);',
    '  },',
    '  apply: () => __pkFail(),',
    '});',
    'export default __pkStub;',
    ...names.map(name => `export const ${name} = __pkStub;`),
  ].join('\n') + '\n';
}

function applyTsconfigAlias(source: string, alias: { find: string; replacement: string }): string | null {
  if (alias.find === source) return alias.replacement;
  if (alias.find.endsWith('/*') && source.startsWith(alias.find.slice(0, -1))) {
    const rest = source.slice(alias.find.length - 1);
    return alias.replacement.includes('*') ? alias.replacement.replace(/\*/g, rest) : alias.replacement + rest;
  }
  return null;
}

function makeAssetPrelude(
  assetMap: Record<string, { mime: string; text?: string; dataUrl?: string }>,
  assetAliases: Record<string, string> = {},
): string {
  return `<script>(function(){try{
var A=${escapeScriptClose(JSON.stringify(assetMap))};
var aliases=${escapeScriptClose(JSON.stringify(assetAliases))};
for(var alias in aliases){var target=A[aliases[alias]];if(target)A[alias]=target;}
window.__PK_VISUAL_ASSETS__=A;
var originalFetch=window.fetch&&window.fetch.bind(window);
function assetResponse(path){var k=String(path||'').replace(/^\\.\\//,'').replace(/^\\//,'').toLowerCase();try{k=decodeURIComponent(k);}catch(_e){}var a=A[k]||A[k.replace(/^.*\\//,'')];if(!a)return null;var body=a.text!==undefined?a.text:a.dataUrl;return new Response(body,{status:200,headers:{'Content-Type':a.mime}});}
window.fetch=function(input,init){try{var url=typeof input==='string'?input:(input&&input.url)||'';if(!/^(?:[a-z][a-z\\d+.-]*:|\\/\\/)/i.test(url)){var r=assetResponse(url);if(r)return Promise.resolve(r);}
var pkBase=/^blob:(https?:\\/\\/[^\\/?#]+)/i.exec(String(window.location&&window.location.href||''));
if(pkBase){try{var pkU=new URL(url,pkBase[1]+'/');var pkR=assetResponse((pkU.pathname||'')+(pkU.search||''));if(pkR)return Promise.resolve(pkR);}catch(_e){}}
}catch(e){}return originalFetch?originalFetch(input,init):Promise.reject(new Error('fetch unavailable'));};
}catch(e){}})();<\/script>`;
}

interface CompiledProject {
  html: string;
  diagnostics: ScriptDiagnostic[];
  files: ProjectBundleFile[];
}

async function compileProject(
  inputFiles: ProjectBundleFile[],
  htmlPath: string,
  runtime: ProjectRuntime,
): Promise<CompiledProject> {
  const htmlEntry = inputFiles.find(file => file.path === htmlPath);
  if (!htmlEntry) throw new Error('The project HTML entry is missing.');
  const archiveRoot = dirname(htmlPath);
  const prefix = archiveRoot ? `${archiveRoot}/` : '';
  const files: ProjectBundleFile[] = [];
  const seen = new Set<string>();
  for (const file of inputFiles) {
    const normalized = normalizePath(file.path, true);
    if (!normalized) continue;
    // A ZIP may contain one top-level folder. Compile only that project root;
    // unrelated archives/notes must not become simulation dependencies.
    if (prefix && normalized !== htmlPath && !normalized.startsWith(prefix)) continue;
    const relative = prefix ? normalized.slice(prefix.length) : normalized;
    const cleanRelative = normalizePath(relative, true);
    if (!cleanRelative || seen.has(cleanRelative)) continue;
    seen.add(cleanRelative);
    files.push({ path: cleanRelative, blob: file.blob });
  }
  if (!files.some(file => file.path === basename(htmlPath))) {
    // The entry itself is always retained, including when its path was not
    // under a conventional directory.
    files.push({ path: basename(htmlPath), blob: htmlEntry.blob });
  }
  const byPath = new Map(files.map(file => [file.path, file]));
  // All subsequent module and asset paths are relative to the project root,
  // not to the ZIP's optional top-level folder.
  const root = '';
  const html = await blobText(htmlEntry.blob);

  // Read text and asset data once. This keeps recursive CSS imports synchronous
  // and makes the final document deterministic across repeated imports.
  const textCache = new Map<string, string>();
  const dataCache = new Map<string, string>();
  for (const file of files) {
    const ext = extensionOf(file.path);
    if (TEXT_EXTENSIONS.has(ext)) textCache.set(file.path, await blobText(file.blob));
    // SVG is text for module loading but still needs a data URL for <img> and
    // CSS url(...) references. Other binary assets only need the data URL.
    if (ext === 'svg' || !TEXT_EXTENSIONS.has(ext)) dataCache.set(file.path, await toDataUrl(file.blob, mimeFor(file.path, file.blob)));
  }

  // tsconfig "paths" are data: parse (never execute) them so uploads that use
  // Vite-style aliases like '@/components/Foo' or '@lib/*' resolve offline.
  const tsconfigAliases: { find: string; replacement: string }[] = [];
  if (byPath.has('tsconfig.json')) {
    try {
      const parsed = JSON.parse((textCache.get('tsconfig.json') || '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '$1'));
      const options = parsed?.compilerOptions || {};
      const base = typeof options.baseUrl === 'string' ? normalizePath(options.baseUrl, true) || '' : '';
      const paths = options.paths && typeof options.paths === 'object' ? options.paths : {};
      for (const [key, values] of Object.entries(paths)) {
        const first = Array.isArray(values) && values.length && typeof values[0] === 'string' ? values[0] : null;
        const target = first === null ? null : normalizePath(`${base ? `${base}/` : ''}${first}`, true);
        if (target) tsconfigAliases.push({ find: key, replacement: target });
      }
      if (base) tsconfigAliases.push({ find: '*', replacement: base });
    } catch { /* A malformed tsconfig is data, never a reason to refuse the project. */ }
  }

  const usedCss = new Set<string>();
  const diagnostics: ScriptDiagnostic[] = [];
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  const localScripts = new Set<string>();
  let entrySource = '';
  for (const match of scriptTags) {
    const [full, attrs, body] = match;
    const src = attrValue(attrs, 'src');
    if (src && !isExternalRef(src)) {
      localScripts.add(full);
      entrySource += `import ${JSON.stringify(src)};\n`;
    } else if (!src && /\btype\s*=\s*["']module["']/i.test(attrs)) {
      localScripts.add(full);
      entrySource += `${body}\n`;
    }
  }
  if (!entrySource.trim()) {
    for (const candidate of ['src/main.tsx', 'src/main.jsx', 'src/main.ts', 'src/main.js', 'src/index.tsx', 'src/index.jsx', 'src/index.js', 'main.tsx', 'main.jsx', 'main.js']) {
      if (byPath.has(candidate)) { entrySource = `import ${JSON.stringify(`./${candidate}`)};\n`; break; }
    }
  }
  if (!entrySource.trim()) throw new Error('This project has no browser entry script. Include an index.html with a module script or src/main.tsx.');

  const bareImports = scanBareImports([entrySource, ...[...byPath.values()]
    .filter(file => SCRIPT_EXTENSIONS.has(extensionOf(file.path)))
    .map(file => textCache.get(file.path) || '')]);
  const unsupportedReported = new Set<string>();

  const entryId = '\0pk-project-entry';
  const sharedId = '\0pk-project-vendor-shared';
  const plugin: any = {
    name: 'pk-note-project',
    resolveId(source: string, importer?: string) {
      if (source === 'entry') return entryId;
      if (source === runtime.manifest.shared) return sharedId;
      if (source.startsWith('.') || source.startsWith('/')) {
        const importerPath = importer?.startsWith('file:') ? importer.slice(5) : '';
        const base = source.startsWith('/')
          ? normalizePath(source, true)
          : joinPath(dirname(importerPath), stripUrlSuffix(source));
        const resolved = base ? resolveFile(byPath, base) : null;
        if (resolved) return `file:${resolved}`;
        // A relative import that matches no project file is a real defect in
        // the upload; keep failing loudly for it.
        throw new Error(`Cannot resolve "${source}" from ${importer || 'the project entry'}.`);
      }
      // Bare specifier: normalise the alias forms uploaded projects use, then
      // resolve through the offline runtime, tsconfig paths, or the src/ shortcut.
      const normalized = normalizeBareSpecifier(source);
      for (const candidate of [source, normalized]) {
        if (runtime.manifest.modules[candidate]) return `\0pk-project-vendor:${candidate}`;
      }
      for (const alias of tsconfigAliases) {
        const mapped = applyTsconfigAlias(source, alias);
        if (!mapped) continue;
        const resolved = resolveFile(byPath, mapped);
        if (resolved) return `file:${resolved}`;
      }
      if (source.startsWith('@/')) {
        const resolved = resolveFile(byPath, `src/${source.slice(2)}`);
        if (resolved) return `file:${resolved}`;
      }
      // Unknown package: still bundle the project. The stub raises a clear
      // in-page error only if the missing package is actually touched, so one
      // exotic import can no longer refuse the whole simulation.
      if (!unsupportedReported.has(normalized)) {
        unsupportedReported.add(normalized);
        diagnostics.push({
          message: NODE_BUILTINS.test(normalized)
            ? `"${source}" is a Node.js built-in; browser simulations cannot use it directly. The rest of the project still runs.`
            : `Package "${source}" is not in Pk-Note's offline simulation runtime — that part will show an in-page error until the package is bundled. Everything else still runs.`,
        });
      }
      return `\0pk-project-unsupported:${source}`;
    },
    async load(id: string) {
      if (id === entryId) return entrySource;
      if (id === sharedId) return runtime.vendorCode;
      if (id.startsWith('\0pk-project-vendor:')) return wrapperForModule(runtime, id.slice('\0pk-project-vendor:'.length), bareImports);
      if (id.startsWith('\0pk-project-unsupported:')) return unsupportedModuleSource(id.slice('\0pk-project-unsupported:'.length), bareImports);
      if (!id.startsWith('file:')) throw new Error(`Unknown project module ${id}`);
      const path = id.slice(5);
      const file = byPath.get(path);
      if (!file) throw new Error(`Project file ${path} is missing.`);
      const ext = extensionOf(path);
      if (ext === 'css') { usedCss.add(path); return 'export default {};'; }
      if (ext === 'json') {
        const text = textCache.get(path) || await blobText(file.blob);
        try {
          const value = JSON.parse(text);
          return `export default ${JSON.stringify(value)};`;
        } catch {
          // tolerate a trailing comma from AI-generated data files
          try {
            const value = JSON.parse(text.replace(/,\s*([}\]])/g, '$1'));
            return `export default ${JSON.stringify(value)};`;
          } catch { throw new Error(`Invalid JSON in ${path}.`); }
        }
      }
      if (['txt', 'md', 'markdown', 'csv', 'xml'].includes(ext)) return `export default ${JSON.stringify(textCache.get(path) || await blobText(file.blob))};`;
      if (ext === 'svg' || !SCRIPT_EXTENSIONS.has(ext) && ext !== 'css' && ext !== 'json') {
        return `export default ${JSON.stringify(dataCache.get(path) || await toDataUrl(file.blob, mimeFor(path, file.blob)))};`;
      }
      if (!SCRIPT_EXTENSIONS.has(ext)) return `export default ${JSON.stringify(dataCache.get(path) || await toDataUrl(file.blob, mimeFor(path, file.blob)))};`;
      const source = cleanVisualSource(textCache.get(path) || await blobText(file.blob));
      if (source.diagnostics.length) diagnostics.push(...source.diagnostics.map(item => ({ ...item, file: path })));
      const transforms: ('typescript' | 'jsx')[] = ['ts', 'tsx', 'mts', 'cts'].includes(ext) ? ['typescript', 'jsx'] : ['jsx'];
      try {
        return transform(source.text, { transforms, jsxRuntime: 'automatic', production: true, filePath: path }).code;
      } catch (error: any) {
        throw new Error(`Could not transpile ${path}: ${error?.message || String(error)}`);
      }
    },
  };

  let bundle;
  let code = '';
  try {
    bundle = await rollup({ input: 'entry', plugins: [plugin], onwarn: () => undefined });
    const generated = await bundle.generate({ format: 'es', inlineDynamicImports: true, sourcemap: false });
    const chunk = generated.output.find(item => item.type === 'chunk');
    if (!chunk) throw new Error('The project bundler did not produce a script.');
    code = chunk.code;
  } catch (error: any) {
    throw new Error(error?.message || 'The project could not be bundled.');
  } finally {
    if (bundle) await bundle.close().catch(() => undefined);
  }

  // Collect CSS imported by JS and linked from HTML. Local @import rules are
  // recursively inlined; Tailwind's own virtual import is left to its browser
  // compiler, which is embedded below.
  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet\b)/i.test(attrs)) continue;
    const href = attrValue(attrs, 'href');
    if (!href || isExternalRef(href)) continue;
    const resolved = resolveFile(byPath, href.startsWith('/') ? normalizePath(href, true) || '' : joinPath(root, href) || '');
    if (resolved && extensionOf(resolved) === 'css') usedCss.add(resolved);
  }
  if (!usedCss.size && byPath.has('src/index.css')) usedCss.add('src/index.css');

  const cssDependencies = new Set<string>();
  const cssCache = new Map<string, string>();
  const getCss = (path: string, seen = new Set<string>()): string => {
    if (cssCache.has(path)) return cssCache.get(path)!;
    if (seen.has(path)) return '';
    const nextSeen = new Set(seen); nextSeen.add(path);
    let css = textCache.get(path) || '';
    css = css.replace(/@import\s+(?:url\(\s*)?(["'])([^"']+)\1\s*\)?\s*;/gi, (full, _quote, ref) => {
      if (/^tailwindcss(?:\/|$)/i.test(ref) || isExternalRef(ref)) return full;
      const dependency = resolveFile(byPath, joinPath(dirname(path), ref) || '');
      if (!dependency || extensionOf(dependency) !== 'css') return full;
      cssDependencies.add(dependency);
      return getCss(dependency, nextSeen);
    });
    css = css.replace(/url\(\s*(["']?)([^)"']+)\1\s*\)/gi, (full, _quote, ref) => {
      if (isExternalRef(ref) || ref.startsWith('data:')) return full;
      const dependency = resolveFile(byPath, joinPath(dirname(path), ref) || '');
      const dataUrl = dependency ? dataCache.get(dependency) : undefined;
      return dataUrl ? `url("${dataUrl}")` : full;
    });
    cssCache.set(path, css);
    return css;
  };

  const styleTags: string[] = [];
  let needsTailwind = false;
  const cssRoots = [...usedCss].filter(path => !cssDependencies.has(path) || usedCss.size === 1).sort();
  for (const path of cssRoots) {
    let css = getCss(path);
    const tailwind = /@import\s+["']tailwindcss["']|@tailwind\b/i.test(css);
    if (tailwind) needsTailwind = true;
    css = css.replace(/@import\s+["']tailwindcss["']\s*;/gi, '/* tailwindcss runtime */');
    styleTags.push(`<style${tailwind ? ' type="text/tailwindcss"' : ''}>${escapeStyleClose(css)}</style>`);
  }

  // Remove only local scripts which were folded into the Rollup entry. External
  // scripts and inline classic scripts retain their original behavior.
  let output = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (full, attrs) => localScripts.has(full) ? '' : full);
  output = output.replace(/<link\b([^>]*)>/gi, (full, attrs) => {
    if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet\b)/i.test(attrs)) return full;
    const href = attrValue(attrs, 'href');
    if (!href || isExternalRef(href)) return full;
    const resolved = resolveFile(byPath, href.startsWith('/') ? normalizePath(href, true) || '' : joinPath(root, href) || '');
    return resolved && usedCss.has(resolved) ? '' : full;
  });

  // Rewrite local HTML media references to data URLs.
  output = output.replace(/<(img|audio|video|source|image)\b([^>]*)>/gi, (full, tag, attrs) => {
    const match = attrs.match(/\b(src|href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!match) return full;
    const ref = match[2] || match[3] || match[4] || '';
    if (isExternalRef(ref) || ref.startsWith('data:')) return full;
    const resolved = resolveFile(byPath, ref.startsWith('/') ? normalizePath(ref, true) || '' : joinPath(root, ref) || '');
    const dataUrl = resolved ? dataCache.get(resolved) : undefined;
    return dataUrl ? full.replace(match[0], `${match[1]}="${dataUrl}"`) : full;
  });

  // Existing inline Tailwind styles are handled by the same browser compiler.
  output = output.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (full, attrs, css) => {
    if (!/@import\s+["']tailwindcss["']|@tailwind\b/i.test(css)) return full;
    needsTailwind = true;
    const next = css.replace(/@import\s+["']tailwindcss["']\s*;/gi, '/* tailwindcss runtime */');
    return `<style${/\btype\s*=/i.test(attrs) ? attrs : `${attrs} type="text/tailwindcss"`}>${escapeStyleClose(next)}</style>`;
  });

  const assetMap: Record<string, { mime: string; text?: string; dataUrl?: string }> = {};
  const assetAliases: Record<string, string> = {};
  const assetValues = new Map<string, { mime: string; text?: string; dataUrl?: string }>();
  const assetExtensions = new Set(['json', 'csv', 'txt', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'svg', 'woff', 'woff2', 'ttf', 'otf', 'mp3', 'wav', 'ogg', 'mp4', 'webm', 'wasm']);
  for (const file of files) {
    const ext = extensionOf(file.path);
    if (!assetExtensions.has(ext)) continue;
    // Build manifests and compiler config are not runtime data. Keeping them
    // out of the asset map also avoids copying archive scripts into the visual.
    if (/(?:^|\/)(?:package(?:-lock)?\.json|vite\.config\.[a-z]+|tsconfig\.json)$/i.test(file.path)) continue;
    const value: { mime: string; text?: string; dataUrl?: string } = { mime: mimeFor(file.path, file.blob) };
    if (TEXT_EXTENSIONS.has(ext)) value.text = textCache.get(file.path) || await blobText(file.blob);
    else value.dataUrl = dataCache.get(file.path) || await toDataUrl(file.blob, value.mime);
    const key = file.path.toLowerCase();
    assetValues.set(key, value);
    assetMap[key] = value;
  }
  // Aliases are references, not copies of the payload. This keeps nested ZIP
  // layouts compact while retaining every key exposed to fetch/shim consumers.
  for (const key of assetValues.keys()) {
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) {
      const alias = parts.slice(i).join('/');
      if (!assetMap[alias] && !assetAliases[alias]) assetAliases[alias] = key;
    }
  }
  const prelude = makeAssetPrelude(assetMap, assetAliases);
  const headClose = output.toLowerCase().indexOf('</head>');
  const headAdditions = `${styleTags.join('\n')}${needsTailwind ? `<script>${escapeScriptClose(runtime.tailwindCode)}</script>` : ''}${prelude}`;
  if (headClose >= 0) output = output.slice(0, headClose) + headAdditions + output.slice(headClose);
  else output = headAdditions + output;
  const moduleTag = `<script type="module">${escapeScriptClose(code)}</script>`;
  const bodyClose = output.toLowerCase().lastIndexOf('</body>');
  output = bodyClose >= 0 ? output.slice(0, bodyClose) + moduleTag + output.slice(bodyClose) : output + moduleTag;
  output = injectVisualBridge(output);
  if (new TextEncoder().encode(output).length > MAX_VISUAL_BYTES) throw new Error('The bundled project exceeds the 25 MB visual limit.');
  return { html: output, diagnostics, files };
}

/** Bundle a detected project folder into one self-contained HTML visual. */
export async function bundleProjectFolder(
  inputFiles: ProjectBundleFile[],
  htmlPath: string,
  title?: string,
  options: ProjectBundleOptions = {},
): Promise<PreparedVisual> {
  const runtime = options.runtime || await loadProjectRuntime();
  const compiled = await compileProject(inputFiles, htmlPath, runtime);
  const htmlTitle = (compiled.html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/<[^>]+>/g, '').trim();
  const folderName = dirname(htmlPath).split('/').pop() || '';
  const displayTitle = (title || '').trim() || htmlTitle || folderName.replace(/[-_]+/g, ' ') || 'Browser project';
  const sourceHeader = `<!-- Pk-Note browser project (${compiled.files.length} files; archive config not executed) -->\n`
    + compiled.files.map(file => `<!-- file: ${file.path} (${file.blob.size} bytes) -->`).join('\n') + '\n\n';
  return {
    blob: new Blob([compiled.html], { type: 'text/html' }),
    kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html',
    language: 'html', sourceText: `${sourceHeader}${compiled.html}`.slice(0, 200_000),
    title: displayTitle, diagnostics: compiled.diagnostics,
  };
}
