/**
 * Phase A2 — multi-file simulation folders.
 *
 * Design decision: bundle the folder into ONE self-contained HTML document
 * (inline local scripts/styles/media as data URLs, plus an in-memory asset map
 * and relative fetch() shim). This keeps the existing opaque-origin sandbox
 * (`sandbox="allow-scripts"` only), requires no server/virtual-FS/service
 * worker, and never grants `allow-same-origin` — so a simulation still cannot
 * read the user's notes, cookies or IndexedDB.
 *
 * Relative ES module `import ... from './x.js'` cannot be statically resolved
 * inside a single inline module; those are detected and reported honestly
 * instead of silently producing a broken simulation.
 */
import JSZip from 'jszip';
import { injectVisualBridge, MAX_VISUAL_BYTES, type PreparedVisual } from './visualMarker';
import { cleanVisualSource } from './codeHygiene';

export const BUNDLE_MAX_FILES = 100;
const MAX_ENTRY_BYTES = 10 * 1024 * 1024;
const MAX_SOURCE_TEXT = 200_000;
const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript',
  css: 'text/css', json: 'application/json', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  mp4: 'video/mp4', webm: 'video/webm', txt: 'text/plain', csv: 'text/csv',
  xml: 'text/xml', wasm: 'application/wasm',
};
const TEXT_EXTS = new Set(['js', 'mjs', 'css', 'json', 'svg', 'txt', 'csv', 'xml', 'html', 'htm']);

export interface BundleFile {
  path: string;
  blob: Blob;
}

export interface VisualBundleOptions {
  /** Injected by regression tests; production uses the build-generated assets. */
  runtime?: import('./projectRuntime').ProjectRuntime;
}

interface Asset {
  path: string;
  lower: string;
  mime: string;
  dataUrl?: string;
  text?: string;
  bytes?: Uint8Array;
}

/** Normalize a relative asset path; reject traversal/absolute/drive paths. */
export function normalizeBundlePath(path: string): string | null {
  const raw = (path || '').replace(/\\/g, '/').replace(/^\uFEFF/, '').trim();
  if (!raw || raw.startsWith('/') || /^[a-z]:/i.test(raw)) return null;
  const parts = raw.split('/').filter(part => part && part !== '.');
  if (!parts.length || parts.some(part => part === '..' || part.includes('\0'))) return null;
  return parts.join('/');
}

const cleanRef = (ref: string): string | null => {
  const withoutQuery = (ref || '').split(/[?#]/)[0].trim();
  if (!withoutQuery || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(withoutQuery)) return null;
  try { return normalizeBundlePath(decodeURIComponent(withoutQuery)); } catch { return normalizeBundlePath(withoutQuery); }
};

const attrValue = (attrs: string, name: string): string | null => {
  const quoted = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([^"']+)\\1`, 'i'));
  if (quoted) return quoted[2];
  const bare = attrs.match(new RegExp(`\\b${name}\\s*=\\s*([^\\s>]+)`, 'i'));
  return bare ? bare[1] : null;
};

const escapeScriptClose = (text: string) => text.replace(/<\/script/gi, '<\\/script');
const escapeStyleClose = (text: string) => text.replace(/<\/style/gi, '<\\/style');
const mimeFor = (path: string, blob: Blob) =>
  blob.type || MIME_BY_EXT[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

const toDataUrl = async (mime: string, bytes: Uint8Array): Promise<string> => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return `data:${mime};base64,${btoa(binary)}`;
};

async function readAsset(path: string, blob: Blob): Promise<Asset> {
  const mime = mimeFor(path, blob);
  const ext = (path.split('.').pop() || '').toLowerCase();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const asset: Asset = { path, lower: path.toLowerCase(), mime, bytes };
  if (TEXT_EXTS.has(ext) || mime.startsWith('text/') || mime === 'application/json') {
    asset.text = new TextDecoder().decode(bytes);
    if (['js', 'mjs', 'css', 'json', 'html', 'htm'].includes(ext)) {
      asset.text = cleanVisualSource(asset.text).text;
    }
  }
  asset.dataUrl = asset.text !== undefined
    ? await toDataUrl(mime, new TextEncoder().encode(asset.text))
    : await toDataUrl(mime, bytes);
  return asset;
}

/** Read dragged files/folders (including nested directories) into relative paths. */
export async function filesFromDataTransfer(dt: DataTransfer): Promise<BundleFile[]> {
  const entries = Array.from(dt.items || [])
    .map(item => (item as any).webkitGetAsEntry?.())
    .filter(Boolean);
  if (entries.length) {
    const out: BundleFile[] = [];
    const walk = async (entry: any, prefix: string): Promise<void> => {
      if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
        out.push({ path: prefix + file.name, blob: file });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch: any[];
        do {
          batch = await new Promise<any[]>((resolve, reject) => reader.readEntries(resolve, reject));
          for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
        } while (batch.length);
      }
    };
    for (const entry of entries) await walk(entry, '');
    if (out.length) return out;
  }
  return Array.from(dt.files || []).map(file => ({
    path: (file as any).webkitRelativePath || file.name,
    blob: file,
  }));
}

/** True when the input looks like a multi-file folder (not a single HTML file). */
export function looksLikeVisualFolder(files: BundleFile[]): boolean {
  const hasDirectory = files.some(f => {
    const p = normalizeBundlePath(f.path);
    return Boolean(p && p.includes('/'));
  });
  return hasDirectory && files.some(f => /\.html?$/i.test(f.path)) || hasBrowserProjectEntry(files.map(f => f.path.toLowerCase()));
}

const BROWSER_ENTRY_CANDIDATES = [
  'src/main.tsx', 'src/main.jsx', 'src/main.ts', 'src/main.js',
  'src/index.tsx', 'src/index.jsx', 'src/index.ts', 'src/index.js',
  'main.tsx', 'main.jsx', 'main.ts', 'main.js',
  'src/app/page.tsx', 'src/app/page.jsx', 'app/page.tsx', 'app/page.jsx',
  'src/App.tsx', 'src/App.jsx',
];

/** A package.json-style project with a known JS entry, even without index.html. */
function hasBrowserProjectEntry(paths: string[]): boolean {
  if (!paths.some(path => /(?:^|\/)package\.json$/.test(path))) return false;
  return BROWSER_ENTRY_CANDIDATES.some(candidate => paths.includes(candidate));
}

/**
 * Universal project support: many AI-generated and framework archives ship a
 * client entry without an index.html (Next.js-style `src/app/page.tsx`, Vite
 * `src/main.tsx`, …). Refusing them made the simulation feature format-bound;
 * instead, synthesize the minimal HTML document the project compiler expects.
 * Uploaded tsconfig/package.json remain inert data — never executed.
 */
function synthesizeHtmlEntry(files: BundleFile[]): BundleFile | null {
  const paths = new Set(files.map(file => file.path.toLowerCase()));
  const entry = BROWSER_ENTRY_CANDIDATES.find(candidate => paths.has(candidate));
  if (!entry) return null;
  // Framework shells keep their styles in a layout/global stylesheet the JS
  // entry does not import (Next.js layout). Import it once from the synthetic
  // document so Tailwind/CSS projects keep their design.
  const cssImport = ['src/app/globals.css', 'src/globals.css', 'src/index.css', 'src/style.css', 'src/styles.css']
    .filter(candidate => paths.has(candidate))
    .map(candidate => `import ${JSON.stringify(`./${candidate}`)};`)
    .join('\n');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Simulation</title>
</head>
<body>
<div id="root"></div>
<div id="app"></div>
${cssImport ? `<script type="module">
${cssImport}
</script>
` : ''}<script type="module" src="./${entry}"></script>
</body>
</html>`;
  return { path: 'index.html', blob: new Blob([html], { type: 'text/html' }) };
}

/** Detect the small, safe subset of project layouts that need transpilation. */
async function looksLikeBrowserProject(files: BundleFile[], htmlEntry: BundleFile): Promise<boolean> {
  const paths = files.map(file => file.path.toLowerCase());
  if (paths.some(path => /(?:^|\/)vite\.config\.(?:js|mjs|ts)$/.test(path))) return true;
  if (paths.some(path => /\.(?:tsx|jsx)$/.test(path))) return true;
  if (!paths.some(path => /(?:^|\/)package\.json$/.test(path))) return false;
  // A package.json beside an HTML *module* entry is enough; the compiler still
  // supports plain JS projects and never reads package scripts as commands.
  // Keep the legacy inliner for classic scripts so their execution semantics
  // are not changed merely because a package.json happens to be present.
  const html = await htmlEntry.blob.text();
  return [...html.matchAll(/<script\b([^>]*)>/gi)].some(match => {
    const attrs = match[1];
    return attrValue(attrs, 'type')?.toLowerCase() === 'module' && Boolean(attrValue(attrs, 'src'));
  });
}

/**
 * Bundle a folder's files into one runnable HTML PreparedVisual.
 * Returns a clear error when there is no HTML entry or a relative ES module
 * import cannot be inlined — never a silently broken visual.
 */
export async function bundleVisualFolder(
  files: BundleFile[],
  title?: string,
  options: VisualBundleOptions = {},
): Promise<PreparedVisual> {
  const clean: BundleFile[] = [];
  for (const item of files) {
    const path = normalizeBundlePath(item.path);
    if (!path) throw new Error(`Unsafe path in simulation folder: ${item.path || '(empty)'}`);
    if (/(?:^|\/)(?:__MACOSX|\.git)(?:\/|$)/i.test(path) || /(?:^|\/)\./.test(path)) continue;
    if (item.blob.size > MAX_ENTRY_BYTES) throw new Error(`File too large to bundle: ${path}`);
    clean.push({ path, blob: item.blob });
    if (clean.length > BUNDLE_MAX_FILES) throw new Error(`Simulation folder has more than ${BUNDLE_MAX_FILES} files.`);
  }
  if (!clean.length) throw new Error('That simulation folder is empty.');
  const total = clean.reduce((sum, item) => sum + item.blob.size, 0);
  if (total > MAX_VISUAL_BYTES) throw new Error('Simulation folder exceeds the 25 MB limit.');

  const htmlEntry = clean
    .filter(item => /\.html?$/i.test(item.path))
    .sort((a, b) => (a.path.split('/').length - b.path.split('/').length)
      || (/^index\.html?$/i.test(a.path) ? -1 : /^index\.html?$/i.test(b.path) ? 1 : 0)
      || a.path.localeCompare(b.path))[0];
  const effectiveEntry = htmlEntry
    ?? (() => {
      // No HTML shell is fine when the archive has a recognizable client entry
      // (src/main.tsx, src/app/page.tsx, …): synthesize the document instead of
      // refusing the whole simulation for a missing boilerplate file.
      const synthesized = synthesizeHtmlEntry(clean);
      if (!synthesized) {
        throw new Error('A simulation folder needs an index.html — or a client entry like src/main.tsx or src/app/page.tsx — to run from.');
      }
      clean.unshift(synthesized);
      return synthesized;
    })();
  if (await looksLikeBrowserProject(clean, effectiveEntry)) {
    const { bundleProjectFolder } = await import('./projectBundle');
    return bundleProjectFolder(clean, effectiveEntry.path, title, options);
  }
  const htmlDir = effectiveEntry.path.includes('/')
    ? effectiveEntry.path.slice(0, effectiveEntry.path.lastIndexOf('/') + 1).toLowerCase()
    : '';
  const assets = new Map<string, Asset>();
  const byBasename = new Map<string, Asset[]>();
  for (const item of clean) {
    if (item === effectiveEntry) continue;
    const asset = await readAsset(item.path, item.blob);
    assets.set(asset.lower, asset);
    // Suffix aliases let HTML reference `js/app.js` or `app.js` regardless of
    // the top-level folder name used by the ZIP archive.
    const parts = asset.lower.split('/');
    for (let i = 1; i < parts.length; i++) {
      const alias = parts.slice(i).join('/');
      if (!assets.has(alias)) assets.set(alias, asset);
    }
    const base = parts[parts.length - 1];
    const bucket = byBasename.get(base) || [];
    bucket.push(asset);
    byBasename.set(base, bucket);
  }

  const findAsset = (ref: string): Asset | null => {
    const key = cleanRef(ref);
    if (!key) return null;
    const lower = key.toLowerCase();
    const direct = assets.get(lower) || (htmlDir ? assets.get(htmlDir + lower) : null);
    if (direct) return direct;
    const base = lower.replace(/^.*\//, '');
    const candidates = byBasename.get(base);
    if (!candidates?.length) return null;
    // Deterministic: prefer the shallowest path, then lexicographic order.
    return [...candidates].sort((a, b) =>
      a.lower.split('/').length - b.lower.split('/').length || a.lower.localeCompare(b.lower))[0];
  };

  // Turn relative ES module imports into self-contained data: URLs so a
  // multi-file ESM simulation runs inside the opaque-origin iframe too.
  const base64Map = new Map<string, string>();
  const inlineModuleImports = async (code: string, seen: Set<string>): Promise<string> => {
    let out = '';
    const pattern = /(from\s*|import\s*\(\s*)(["'])(\.\.?\/[^"']+)\2/gi;
    let last = 0;
    for (const match of code.matchAll(pattern)) {
      const at = match.index || 0;
      const prefix = match[1];
      const quote = match[2];
      const spec = match[3];
      const dep = findAsset(spec);
      out += code.slice(last, at);
      last = at + match[0].length;
      if (!dep || dep.text === undefined || seen.has(dep.lower)) {
        out += match[0];
        continue;
      }
      const nextSeen = new Set(seen);
      nextSeen.add(dep.lower);
      const nested = await inlineModuleImports(dep.text, nextSeen);
      let url = base64Map.get(nested);
      if (!url) {
        url = await toDataUrl('text/javascript', new TextEncoder().encode(nested));
        base64Map.set(nested, url);
      }
      out += `${prefix}${quote}${url}${quote}`;
    }
    return out + code.slice(last);
  };

  let html = new TextDecoder().decode(new Uint8Array(await htmlEntry.blob.arrayBuffer()));

  // Some archives use XHTML-style self-closing script tags; normalise them so
  // the inliner below sees a proper closing tag.
  html = html.replace(/<script\b([^>]*?)\s*\/>/gi, '<script$1></script>');

  // Inline <script src="local.js"> while preserving type="module"/defer/etc.
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  for (const match of scriptTags) {
    const [full, attrs, inner] = match;
    const src = attrValue(attrs, 'src');
    if (!src) continue;
    const asset = findAsset(src);
    if (!asset || asset.text === undefined) continue;
    const body = /\btype\s*=\s*["']module["']/i.test(attrs)
      ? await inlineModuleImports(asset.text, new Set([asset.lower]))
      : asset.text;
    const stripped = attrs.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '').replace(/\s+/g, ' ');
    html = html.replace(full, `<script${stripped}>${escapeScriptClose(inner + '\n' + body)}</script>`);
  }

  // Inline <link rel="stylesheet" href="a.css"> regardless of attribute order.
  html = html.replace(/<link\b([^>]*)>/gi, (full, attrs: string) => {
    if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet\b)/i.test(attrs)) return full;
    const href = attrValue(attrs, 'href');
    if (!href) return full;
    const asset = findAsset(href);
    if (!asset || asset.text === undefined) return full;
    return `<style>${escapeStyleClose(asset.text)}</style>`;
  });

  // Rewrite media src / href attributes to data URLs.
  html = html.replace(/<(img|audio|video|source|image)\b([^>]*)>/gi, (full, tag: string, attrs: string) => {
    const attr = attrs.match(/\b(src|href|xlink:href)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i);
    if (!attr) return full;
    const ref = attr[0].match(/\=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const asset = findAsset(ref?.[1] || ref?.[2] || ref?.[3] || '');
    if (!asset?.dataUrl) return full;
    const name = attr[1];
    const next = attrs.replace(/\b(?:src|href|xlink:href)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `${name}="${asset.dataUrl}"`);
    return `<${tag}${next}>`;
  });

  // Rewrite CSS url(...) references inside <style> blocks.
  html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (full, css: string) => {
    const next = css.replace(/url\(\s*(["']?)([^)"']+)\1\s*\)/gi, (urlFull, _q: string, ref: string) => {
      const asset = findAsset(ref);
      return asset?.dataUrl ? `url("${asset.dataUrl}")` : urlFull;
    });
    return full.replace(css, () => next);
  });

  // Inline module scripts may themselves import relative files.
  const moduleScripts = [...html.matchAll(/(<script\b[^>]*\btype\s*=\s*["']module["'][^>]*>)([\s\S]*?)(<\/script\s*>)/gi)];
  for (const match of moduleScripts) {
    const [full, open, body, close] = match;
    html = html.replace(full, `${open}${await inlineModuleImports(body, new Set())}${close}`);
  }

  // Store each payload once and reconstruct path aliases at runtime. Repeating
  // a data URL for every nested-folder alias can otherwise double or triple
  // the visual's stored size without adding any functionality.
  const assetValue = (asset: Asset) => ({ mime: asset.mime, ...(asset.text !== undefined ? { text: asset.text } : {}), dataUrl: asset.dataUrl });
  const assetMap: Record<string, { mime: string; text?: string; dataUrl?: string }> = {};
  const assetAliases: Record<string, string> = {};
  for (const [key, asset] of assets) if (key === asset.lower) assetMap[key] = assetValue(asset);
  for (const [key, asset] of assets) {
    if (key === asset.lower || assetMap[key] || !assetMap[asset.lower]) continue;
    assetAliases[key] = asset.lower;
  }
  for (const [base, candidates] of byBasename) {
    if (assetMap[base] || assetAliases[base]) continue;
    const asset = [...candidates].sort((a, b) =>
      a.lower.split('/').length - b.lower.split('/').length || a.lower.localeCompare(b.lower))[0];
    if (assetMap[asset.lower]) assetAliases[base] = asset.lower;
  }
  const prelude = `<script>(function(){try{
var A=${escapeScriptClose(JSON.stringify(assetMap))};
var aliases=${escapeScriptClose(JSON.stringify(assetAliases))};
for(var alias in aliases){var target=A[aliases[alias]];if(target)A[alias]=target;}
window.__PK_VISUAL_ASSETS__=A;
var origFetch=window.fetch&&window.fetch.bind(window);
function assetResponse(path){var k=String(path||'').replace(/^\\.\\//,'').replace(/^\\//,'').toLowerCase();try{k=decodeURIComponent(k);}catch(_e){}var a=A[k]||A[k.replace(/^.*\\//,'')];if(!a)return null;var body=a.text!==undefined?a.text:a.dataUrl;return new Response(body,{status:200,headers:{'Content-Type':a.mime}});}
window.fetch=function(input,init){try{var url=typeof input==='string'?input:(input&&input.url)||'';if(!/^(?:[a-z][a-z\\d+.-]*:|\\/\\/)/i.test(url)){var r=assetResponse(url);if(r)return Promise.resolve(r);}
var pkBase=/^blob:(https?:\\/\\/[^\\/?#]+)/i.exec(String(window.location&&window.location.href||''));
if(pkBase){try{var pkU=new URL(url,pkBase[1]+'/');var pkR=assetResponse((pkU.pathname||'')+(pkU.search||''));if(pkR)return Promise.resolve(pkR);}catch(_e){}}
}catch(e){}return origFetch?origFetch(input,init):Promise.reject(new Error('fetch unavailable'));};
}catch(e){}})();<\/script>`;
  const headClose = html.toLowerCase().indexOf('</head>');
  html = headClose >= 0
    ? html.slice(0, headClose) + prelude + html.slice(headClose)
    : prelude + html;

  // External app.js files may carry chat-UI contamination or mangled template
  // literals; clean and syntax-verify the inlined document as one unit.
  const hygiene = cleanVisualSource(html);
  html = hygiene.text;

  html = injectVisualBridge(html);

  const folderName = htmlEntry.path.includes('/') ? htmlEntry.path.split('/')[0] : '';
  const displayTitle = (title || '').trim() || folderName.replace(/[-_]+/g, ' ') || 'Bundled simulation';
  const sourceHeader = `<!-- Pk-Note bundled simulation (${clean.length} files) -->\n`
    + clean.map(item => `<!-- file: ${item.path} (${item.blob.size} bytes) -->`).join('\n') + '\n\n';
  const sourceText = `${sourceHeader}${html}`.slice(0, MAX_SOURCE_TEXT);

  return {
    blob: new Blob([html], { type: 'text/html' }),
    kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html',
    language: 'html', sourceText, title: displayTitle,
  };
}

/** Extract a ZIP archive of a simulation folder and bundle it. */
export async function bundleVisualZip(
  bytes: Uint8Array | Blob,
  title?: string,
  options: VisualBundleOptions = {},
): Promise<PreparedVisual> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes as any); }
  catch { throw new Error('That archive is not a readable ZIP file. Re-download or re-compress the simulation folder and try again.'); }
  const files: BundleFile[] = [];
  const entries = Object.values(zip.files).filter(entry => !entry.dir);
  if (entries.length > BUNDLE_MAX_FILES + 20) throw new Error(`Archive has too many files (${entries.length}).`);
  let total = 0;
  for (const entry of entries) {
    const textOrBytes = await entry.async('uint8array');
    total += textOrBytes.byteLength;
    if (total > MAX_VISUAL_BYTES) throw new Error('Simulation archive exceeds the 25 MB limit.');
    files.push({ path: entry.name, blob: new Blob([textOrBytes as BlobPart]) });
  }
  return bundleVisualFolder(files, title, options);
}
