/**
 * Pk-Note "VS" visuals: diagrams, graphs and code-made simulations.
 *
 * This module is the SINGLE source of truth for the visual marker grammar and
 * for classifying pasted/uploaded code. The preview renderer
 * (renderContent.ts), the structured editor parser (sectionContent.ts), the
 * sanitizer, backups and pack import all import from here — they cannot drift
 * apart, which is exactly the failure mode the image/video code paths avoid by
 * sharing isMediaLine/updateMediaMarker.
 *
 * Marker (mirrors the image/video convention exactly):
 *   [pk-visual](visual_<sha256>.<ext>) @@center:large@@
 *
 * Runnable kinds (anything that works in a browser) are stored as blobs and
 * rendered in a sandboxed, opaque-origin iframe (simulations) or as an inert
 * <img> (SVG diagrams). Non-browser languages (C++, Python, …) are never
 * executed — they are inserted as fenced code blocks instead.
 */

import { cleanVisualSource, type ScriptDiagnostic } from './codeHygiene';

export type VisualKind = 'simulation' | 'diagram' | 'graph';
export type VisualSourceKind = 'html' | 'svg' | 'js' | 'css' | 'json' | 'image' | 'code';

export interface ClassifiedVisual {
  kind: VisualKind;
  sourceKind: VisualSourceKind;
  /** MIME of the blob that will be stored (harnesses are text/html). */
  mime: string;
  ext: string;
  /** True when the stored blob is a runnable document (html/js/css/json harness). */
  runnable: boolean;
  /** Programming language for non-runnable code (fence tag). */
  language?: string;
}

export const VISUAL_ID_PATTERN = /^visual_[a-f0-9]{64}\.[a-z0-9]+$/i;
export const isVisualId = (value: unknown): value is string =>
  typeof value === 'string' && VISUAL_ID_PATTERN.test(value.trim());

const MARKER_RE = /\[pk-visual\]\(((?:[^()]+|\([^()]*\))+)\)(?:[ \t]*@{2,}(left|center|right)[-:](small|medium|large|full)@{2,})?/i;

export interface ParsedVisualMarker {
  id: string;
  align: 'left' | 'center' | 'right';
  size: 'small' | 'medium' | 'large' | 'full';
}

/** Parse a whole (already suffix-stripped or not) visual marker line. */
export function parseVisualMarkerLine(line: string): ParsedVisualMarker | null {
  if (!line || typeof line !== 'string') return null;
  const text = line.trim();
  const match = text.match(MARKER_RE);
  if (!match) return null;
  const id = match[1].trim();
  if (!isVisualId(id) || /\s|@@/.test(id)) return null;
  return {
    id,
    align: ((match[2] || 'center').toLowerCase() as ParsedVisualMarker['align']),
    size: ((match[3] || 'large').toLowerCase() as ParsedVisualMarker['size']),
  };
}

export const isVisualLine = (line: string): boolean => parseVisualMarkerLine(line) !== null;

export function buildVisualMarker(
  id: string,
  align: 'left' | 'center' | 'right' = 'center',
  size: 'small' | 'medium' | 'large' | 'full' = 'large',
): string {
  return `[pk-visual](${id}) @@${align}:${size}@@`;
}

/** Every visual_<id> reference in note content (for hydration/backups). */
export function getVisualReferences(content: string): string[] {
  if (!content) return [];
  const found = content.match(/visual_[a-f0-9]{64}\.[a-z0-9]+/gi) || [];
  return [...new Set(found.map(value => value.toLowerCase()))];
}

/* ---------------------------------- MIME ---------------------------------- */

export const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html', htm: 'text/html',
  svg: 'image/svg+xml',
  js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp',
  txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown',
  csv: 'text/csv', xml: 'text/xml',
};

export const EXT_BY_MIME: Record<string, string> = {
  'text/html': 'html',
  'image/svg+xml': 'svg',
  'text/javascript': 'js',
  'application/javascript': 'js',
  'text/css': 'css',
  'application/json': 'json',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp',
};

export const LANGUAGE_BY_EXT: Record<string, string> = {
  py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx', jsx: 'jsx',
  java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
  cs: 'csharp', go: 'go', rs: 'rust', rb: 'ruby', php: 'php', swift: 'swift',
  kt: 'kotlin', scala: 'scala', pl: 'perl', lua: 'lua', r: 'r', jl: 'julia',
  m: 'matlab', mm: 'objectivec', sh: 'bash', bash: 'bash', zsh: 'bash',
  ps1: 'powershell', sql: 'sql', hs: 'haskell', ml: 'ocaml', ex: 'elixir',
  erl: 'erlang', clj: 'clojure', dart: 'dart', groovy: 'groovy', wasm: 'wasm',
};

export function extensionOf(filename: string): string {
  const match = (filename || '').toLowerCase().match(/\.([a-z0-9]+)(?:[?#].*)?$/);
  return match ? match[1] : '';
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp']);

/* ------------------------------ classification ----------------------------- */

/** Classify by filename extension and/or declared MIME type (no content needed). */
export function classifyByName(filename: string, mime = ''): ClassifiedVisual | null {
  const ext = extensionOf(filename);
  const type = (mime || '').toLowerCase().split(';')[0].trim();
  if (ext === 'html' || ext === 'htm' || type === 'text/html') {
    return { kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html', runnable: true };
  }
  if (ext === 'svg' || type === 'image/svg+xml') {
    return { kind: 'diagram', sourceKind: 'svg', mime: 'image/svg+xml', ext: 'svg', runnable: true };
  }
  if (['js', 'mjs', 'cjs'].includes(ext) || type === 'text/javascript' || type === 'application/javascript') {
    return { kind: 'simulation', sourceKind: 'js', mime: 'text/html', ext: 'html', runnable: true, language: 'javascript' };
  }
  if (ext === 'css' || type === 'text/css') {
    return { kind: 'simulation', sourceKind: 'css', mime: 'text/html', ext: 'html', runnable: true, language: 'css' };
  }
  if (ext === 'json' || type === 'application/json') {
    return { kind: 'diagram', sourceKind: 'json', mime: 'text/html', ext: 'html', runnable: true, language: 'json' };
  }
  if (IMAGE_EXTS.has(ext) || type.startsWith('image/')) {
    return { kind: 'diagram', sourceKind: 'image', mime: type || MIME_BY_EXT[ext] || 'application/octet-stream', ext: EXT_BY_MIME[type] || ext || 'png', runnable: false };
  }
  if (ext && (LANGUAGE_BY_EXT[ext] || ['md', 'markdown', 'txt', 'text', 'xml', 'csv'].includes(ext))) {
    return { kind: 'diagram', sourceKind: 'code', mime: MIME_BY_EXT[ext] || type || 'text/plain', ext, runnable: false, language: LANGUAGE_BY_EXT[ext] || ext };
  }
  if (type.startsWith('text/')) {
    return { kind: 'diagram', sourceKind: 'code', mime: type, ext: 'txt', runnable: false, language: 'text' };
  }
  return null;
}

/**
 * Strip one outer Markdown fenced code block (```lang ... ```), so code copied
 * from chat/IDE/docs is detected and run as code rather than stored verbatim
 * with its backtick wrapper. Ambiguous/unbalanced fences are left untouched.
 */
export function stripMarkdownFence(text: string): { text: string; language?: string; unwrapped: boolean } {
  const src = (text || '').replace(/^\uFEFF/, '');
  const match = src.trim().match(/^(`{3,})([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/);
  if (!match) return { text: src, unwrapped: false };
  // Do not trim the code body: leading indentation is significant in Python,
  // YAML, Makefiles and other suitable source languages.
  return { text: match[3], language: match[2].toLowerCase() || undefined, unwrapped: true };
}

const HTML_DOC_RE = /^(?:<\?xml[^>]*>\s*)?(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/i;
const SVG_ROOT_RE = /^(?:<\?xml[^>]*>\s*)?(?:<!doctype\s+svg[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i;
const FIRST_TAG_RE = /^<\s*([a-zA-Z][a-zA-Z0-9-]*)/;

const HTML_TAGS = new Set([
  'a', 'article', 'aside', 'audio', 'b', 'base', 'blockquote', 'body', 'br', 'button',
  'canvas', 'code', 'div', 'em', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'head', 'header', 'hr', 'i', 'iframe', 'img', 'input', 'label', 'link', 'main',
  'meta', 'nav', 'noscript', 'ol', 'p', 'pre', 'script', 'section', 'select', 'span',
  'strong', 'style', 'table', 'tbody', 'td', 'textarea', 'th', 'thead', 'title', 'tr',
  'ul', 'video',
]);

/** True only for an actual SVG document root (not an HTML doc containing <svg>). */
export function isSvgDocument(text: string): boolean {
  return SVG_ROOT_RE.test((text || '').replace(/^\uFEFF/, '').trimStart());
}

/**
 * SVG shown via `<img src="blob:…">` is parsed as strict XML, not HTML. Real
 * snippets copied from chat/IDEs/Figma routinely have a missing xmlns, bare
 * `&`, HTML-only named entities or invalid control characters — any of which
 * makes the browser fire `<img onerror>` and show "Visual file could not be
 * displayed" even though the code is perfectly viewable inline.
 *
 * Repair what is safely repairable and verify XML well-formedness with
 * DOMParser. If it still cannot be a standalone SVG document, return null so
 * the caller wraps it as an HTML document (HTML's lenient parser renders the
 * inline <svg> reliably inside the sandboxed viewer).
 */
export function normalizeSvgDocument(source: string): string | null {
  let text = (source || '').replace(/^\uFEFF/, '').trimStart();
  if (!SVG_ROOT_RE.test(text)) return null;
  // XML forbids most C0 controls; HTML snippets often carry them accidentally.
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const htmlEntities: Record<string, string> = {
    nbsp: '&#160;', copy: '&#169;', reg: '&#174;', trade: '&#8482;',
    amp: '&amp;', lt: '&lt;', gt: '&gt;', quot: '&quot;', apos: '&apos;',
    mdash: '&#8212;', ndash: '&#8211;', hellip: '&#8230;', bull: '&#8226;',
    euro: '&#8364;', pound: '&#163;', yen: '&#165;', deg: '&#176;',
    times: '&#215;', divide: '&#247;', plusmn: '&#177;', laquo: '&#171;',
    raquo: '&#187;', lsquo: '&#8216;', rsquo: '&#8217;', ldquo: '&#8220;',
    rdquo: '&#8221;', alpha: '&#945;', beta: '&#946;', pi: '&#960;',
    sigma: '&#963;', omega: '&#969;', mu: '&#956;',
  };
  text = text.replace(/&([A-Za-z][A-Za-z0-9]+);/g, (match, name: string) => htmlEntities[name] || match);
  // Escape bare ampersands that are not valid XML entity references.
  text = text.replace(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);)/g, '&amp;');
  // A standalone SVG image MUST declare the SVG namespace on its root element.
  // Some generators emit a wrong `xmlns` (e.g. `http://w3.org` instead of
  // `http://www.w3.org/2000/svg`). XML parses cleanly with the wrong namespace,
  // so no parsererror is raised — but browsers refuse to decode the blob in
  // <img>, producing "Visual file could not be displayed". Repair both missing
  // and wrong namespaces and verify namespaceURI, not just attribute presence.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const rootTag = text.match(/<svg\b[^>]*>/i)?.[0];
  if (rootTag) {
    const nsAttr = rootTag.match(/\bxmlns\s*=\s*(["'])([\s\S]*?)\1/i);
    if (!nsAttr) text = text.replace(/<svg\b/i, `<svg xmlns="${SVG_NS}"`);
    else if (nsAttr[2].trim() !== SVG_NS) {
      text = text.replace(/(\bxmlns\s*=\s*)(["'])[\s\S]*?\2/i, `$1"${SVG_NS}"`);
    }
  }
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
      const root = doc.documentElement;
      if (!root || root.localName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length) return null;
      if (root.getAttribute('xmlns') !== SVG_NS) return null;
      if (root.namespaceURI && root.namespaceURI !== SVG_NS) return null;
    } catch {
      return null;
    }
  }
  return text;
}

/** Read a Blob as text across browser realms and jsdom/Node test shims. */
async function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob?.text === 'function') return blob.text();
  if (typeof Response !== 'undefined') return new Response(blob as BodyInit).text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/**
 * Cheap digest for the repair memo (FNV-1a over both ends plus the length).
 * A collision at worst re-runs a pure repair; it can never corrupt data.
 * Full SHA-256 was rejected deliberately: visual hydration runs on every boot
 * and on every realtime sync push, and hashing megabytes each time was part
 * of the reload jank this memo removes.
 */
function repairDigest(text: string, mime: string): string {
  const sample = 8_192;
  let seed = 0x811c9dc5;
  const step = (value: string) => {
    for (let i = 0; i < value.length; i++) {
      seed ^= value.charCodeAt(i);
      seed = Math.imul(seed, 0x01000193) >>> 0;
    }
  };
  step(mime);
  step(String(text.length));
  step(text.slice(0, sample));
  if (text.length > sample) step(text.slice(-sample));
  return seed.toString(16) + ':' + text.length;
}

const repairMemo = new Map<string, RepairVisualResult | null>();
const REPAIR_MEMO_LIMIT = 48;

function rememberRepair(key: string, value: RepairVisualResult | null): void {
  repairMemo.set(key, value);
  while (repairMemo.size > REPAIR_MEMO_LIMIT) {
    const oldest = repairMemo.keys().next().value as string;
    repairMemo.delete(oldest);
  }
}

export interface RepairVisualResult {
  blob: Blob;
  mime: string;
  kind: VisualKind;
  sourceKind: VisualSourceKind;
  ext: string;
  diagnostics?: ScriptDiagnostic[];
}

/** Deterministic, content-preserving repair for an HTML/SVG visual blob. */
export async function repairVisualBlob(
  blob: Blob,
  mime: string,
  originalSourceKind?: VisualSourceKind,
): Promise<RepairVisualResult | null> {
  // Legacy HTML simulations saved before chat-artifact cleanup may carry
  // "Use code with caution." or mangled template literals. Repair them on
  // hydration too, so already-saved notes (including cloud ones) self-heal.
  if (mime === 'text/html') {
    const source = await readBlobText(blob).catch(() => '');
    if (!source) return null;
    // Hydration calls this for every referenced visual on boot and after every
    // realtime sync push. Repairing is pure and deterministic, so an identical
    // document must never pay the cost twice.
    const memoKey = repairDigest(source, mime);
    if (repairMemo.has(memoKey)) return repairMemo.get(memoKey)!;
    // Compiler-generated documents (bundled multi-file projects) already went
    // through hygiene per source file and are routinely megabytes. Re-running
    // the chat-repair pass over them served no purpose and was the main cause
    // of multi-second reload freezes; the current-bridge marker proves they
    // were produced by this pipeline.
    // Check the cheap marker before scanning every script in a multi-megabyte
    // compiled project. If the current bridge is present there is no legacy
    // writer patch to remove; avoiding that regex pass is a major reload win.
    const hugeWithCurrentBridge = source.length > 1_000_000
      && source.includes('__pkVisualBridgeMode:1')
      && !source.includes('__pkSafeDocumentWriter');
    const withoutRejectedPatch = hugeWithCurrentBridge ? source : stripLegacyVisualRuntimePatch(source);
    const hygiene = hugeWithCurrentBridge
      ? { text: withoutRejectedPatch, repaired: false, diagnostics: [] as ScriptDiagnostic[] }
      : cleanVisualSource(withoutRejectedPatch);
    // Ordinary HTML keeps native document.write semantics. Install or upgrade
    // only the display bridge; old synthetic writer patches are removed from
    // the in-memory representation. Do not skip legacy bridges here: inline
    // previews use this same repair path, and the original blob stays untouched.
    const withRuntime = injectVisualBridge(hygiene.text);
    const result: RepairVisualResult | null = withRuntime === source ? null : {
      blob: new Blob([withRuntime], { type: 'text/html' }),
      mime: 'text/html', kind: 'simulation',
      // The stored document is HTML, but the viewer's Source tab and cloud
      // metadata must still identify the original JS/CSS/JSON program.
      sourceKind: originalSourceKind && originalSourceKind !== 'svg' && originalSourceKind !== 'image'
        ? originalSourceKind : 'html',
      ext: 'html', diagnostics: hygiene.diagnostics,
    };
    rememberRepair(memoKey, result);
    return result;
  }
  if (mime !== 'image/svg+xml') return null;
  const source = await readBlobText(blob).catch(() => '');
  const normalized = normalizeSvgDocument(source);
  if (normalized !== null) {
    if (normalized === source) return null;
    return {
      blob: new Blob([normalized], { type: 'image/svg+xml' }),
      mime: 'image/svg+xml', kind: 'diagram', sourceKind: 'svg', ext: 'svg',
    };
  }
  // Malformed or HTML-flavoured SVG: render inline in a sandboxed HTML document
  // instead of an inert <img> that browsers refuse to decode.
  const html = injectVisualBridge(wrapHtmlFragment(source));
  return {
    blob: new Blob([html], { type: 'text/html' }),
    mime: 'text/html', kind: 'simulation', sourceKind: 'html', ext: 'html',
  };
}

function isHtmlFragment(text: string): boolean {
  const match = text.match(FIRST_TAG_RE);
  return Boolean(match && HTML_TAGS.has(match[1].toLowerCase()) && text.includes('>'));
}

const FENCE_LANGUAGE: Record<string, ClassifiedVisual> = {
  html: { kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html', runnable: true },
  htm: { kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html', runnable: true },
  svg: { kind: 'diagram', sourceKind: 'svg', mime: 'image/svg+xml', ext: 'svg', runnable: true },
  js: { kind: 'simulation', sourceKind: 'js', mime: 'text/html', ext: 'html', runnable: true, language: 'javascript' },
  javascript: { kind: 'simulation', sourceKind: 'js', mime: 'text/html', ext: 'html', runnable: true, language: 'javascript' },
  mjs: { kind: 'simulation', sourceKind: 'js', mime: 'text/html', ext: 'html', runnable: true, language: 'javascript' },
  css: { kind: 'simulation', sourceKind: 'css', mime: 'text/html', ext: 'html', runnable: true, language: 'css' },
  json: { kind: 'diagram', sourceKind: 'json', mime: 'text/html', ext: 'html', runnable: true, language: 'json' },
};

function fromFenceHint(language: string): ClassifiedVisual | null {
  const preset = FENCE_LANGUAGE[language];
  if (preset) return { ...preset };
  if (!language || language === 'text' || language === 'plaintext' || language === 'txt') return null;
  return {
    kind: 'diagram', sourceKind: 'code', mime: 'text/plain', ext: 'txt',
    runnable: false, language: LANGUAGE_BY_EXT[language] || language,
  };
}

/** Detect what pasted code/text actually is (used by the paste-code tab). */
export function detectVisualFromText(text: string): ClassifiedVisual {
  const { text: cleaned, language } = stripMarkdownFence(text);
  const hinted = language ? fromFenceHint(language) : null;
  // An explicit language fence wins over content sniffing (e.g. ```html around
  // a document with inline <svg>, or ```python around source with "const").
  if (hinted) {
    // Never store an HTML document as image/svg+xml just because the fence said svg.
    if (hinted.sourceKind === 'svg' && !isSvgDocument(cleaned)) {
      return { kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html', runnable: true };
    }
    return hinted;
  }
  const trimmed = cleaned.trim();
  // HTML document BEFORE SVG: HTML simulations routinely contain inline <svg>,
  // and treating such a document as image/svg+xml breaks the <img> preview.
  if (HTML_DOC_RE.test(trimmed)) {
    return { kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html', runnable: true };
  }
  if (isSvgDocument(trimmed)) {
    return { kind: 'diagram', sourceKind: 'svg', mime: 'image/svg+xml', ext: 'svg', runnable: true };
  }
  if (isHtmlFragment(trimmed)) {
    return { kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html', runnable: true };
  }
  // A JSON-ish object/array with quoted keys is still JSON when it has a small
  // copy mistake (trailing comma, smart quotes): route it to the tolerant JSON
  // cleaner instead of misclassifying it as CSS.
  if ((trimmed.startsWith('{') || trimmed.startsWith('['))
    && (looksLikeJson(trimmed) || /"[^"\n]+"\s*:/.test(trimmed))) {
    return { kind: 'diagram', sourceKind: 'json', mime: 'text/html', ext: 'html', runnable: true, language: 'json' };
  }
  if (looksLikeCss(trimmed)) {
    return { kind: 'simulation', sourceKind: 'css', mime: 'text/html', ext: 'html', runnable: true, language: 'css' };
  }
  if (looksLikeJs(trimmed)) {
    return { kind: 'simulation', sourceKind: 'js', mime: 'text/html', ext: 'html', runnable: true, language: 'javascript' };
  }
  return { kind: 'diagram', sourceKind: 'code', mime: 'text/plain', ext: 'txt', runnable: false, language: 'text' };
}

function looksLikeJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

function looksLikeCss(text: string): boolean {
  if (!text.includes('{') || !text.includes('}')) return false;
  if (text.includes('<')) return false;
  if (/\b(function|const|let|var|return)\b/.test(text.slice(0, 400))) return false;
  // @media/@keyframes/@import-led sheets with a declaration inside any block.
  if (/@(media|keyframes|import|font-face|supports|page|charset)\b/.test(text)) {
    return /\{[^}]*:[^}]*\}/.test(text);
  }
  // selector { property: value; } shapes anywhere, at least one declaration.
  return /(^|[\n;\s}])([.#*a-zA-Z][^{}\n]*)\{[^}]*:[^}]*\}/.test(text);
}

function looksLikeJs(text: string): boolean {
  if (!text.trim()) return false;
  return /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*[=;]/.test(text)
    || /\bfunction\s+[A-Za-z_$][\w$]*\s*\(/.test(text)
    || /\bclass\s+[A-Za-z_$][\w$]*\s*\{/.test(text)
    || /=>/.test(text)
    || /\b(?:import|export)\s+/.test(text)
    || /\b(document|window|console|localStorage|sessionStorage|requestAnimationFrame|addEventListener|setInterval|setTimeout)\s*\./.test(text)
    || /;\s*\n/.test(text);
}

/* --------------------------------- harnesses -------------------------------- */

/**
 * Tiny bridge injected into every generated simulation document. It forwards
 * wheel / double-click / pointer gestures to the viewer only when the viewer
 * explicitly enables Zoom mode. Fixed mode is the default, so native simulation
 * controls keep their normal touch behavior. The viewer validates both the
 * message shape and `event.source` before acting.
 */
const BRIDGE_SCRIPT = `<script>(function(){try{
/* __pkVisualBridgeMode:1 */
var gesturesEnabled=false;
var mem={};var shim={getItem:function(k){return k in mem?mem[k]:null;},setItem:function(k,v){mem[k]=String(v);},removeItem:function(k){delete mem[k];},clear:function(){mem={};},key:function(i){var ks=Object.keys(mem);return i<ks.length?ks[i]:null;},get length(){return Object.keys(mem).length;}};
try{Object.defineProperty(window,'localStorage',{value:shim,configurable:true});Object.defineProperty(window,'sessionStorage',{value:shim,configurable:true});}catch(e){}
/* Simulation code written for a normal page resolves asset URLs against
   document.baseURI / import.meta.url / location.href. A sandboxed visual
   document lives at a blob: URL, and per the URL spec a blob: URL cannot be a
   base - every such "new URL(relative, base)" threw "Invalid URL" even though
   the same code worked from a file or localhost. Rescue exactly that case:
   when the base is a blob: URL, fall back to its inner origin root, where the
   asset fetch shim serves the project's embedded files. */
try{
  var NativeURL=window.URL;
  function PkURL(input,base){
    if(arguments.length>1){
      try{return new NativeURL(String(input),String(base));}
      catch(err){
        var pkBase=String(base);
        var pkMatch=/^blob:(https?:\\/\\/[^\\/?#]+)/i.exec(pkBase);
        if(pkMatch){return new NativeURL(String(input),pkMatch[1]+'/');}
        throw err;
      }
    }
    return new NativeURL(String(input));
  }
  PkURL.prototype=NativeURL.prototype;
  for(var pkNames=Object.getOwnPropertyNames(NativeURL),pkI=0;pkI<pkNames.length;pkI++){
    var pkN=pkNames[pkI];
    if(pkN==='prototype'||pkN==='length'||pkN==='name')continue;
    try{var pkD=Object.getOwnPropertyDescriptor(NativeURL,pkN);if(pkD)Object.defineProperty(PkURL,pkN,pkD);}catch(_){}
  }
  try{Object.defineProperty(window,'URL',{value:PkURL,configurable:true,writable:true});}catch(_){try{window.URL=PkURL;}catch(__){}}
}catch(_){}
var reportCount=0;
function report(m){
  if(reportCount<25){reportCount++;}
  else{if(reportCount===25){reportCount++;try{parent.postMessage({__pkVisualBridge:1,type:'runtime-error',message:'+ additional script errors suppressed to keep Pk-Note responsive'},'*');}catch(_){}}return;}
  try{parent.postMessage({__pkVisualBridge:1,type:'runtime-error',message:String(m||'').slice(0,400)},'*');}catch(_){}
  try{if(document.getElementById('__pk-visual-error'))return;
    var errorTimer=null;
    var box=document.createElement('div');box.id='__pk-visual-error';
    box.style.cssText='position:fixed;left:8px;right:8px;top:8px;z-index:2147483000;background:rgba(7,26,51,.97);color:#dbeafe;border:1px solid rgba(30,73,118,.9);border-radius:10px;padding:8px 12px;font:12px/1.45 ui-monospace,monospace;box-shadow:0 8px 24px rgba(0,0,0,.45);display:flex;gap:8px;align-items:flex-start';
    var text=document.createElement('span');text.style.flex='1';text.textContent='Simulation script error: '+String(m||'Unknown error').slice(0,400);
    var close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label','Dismiss error');close.style.cssText='background:none;border:0;color:#dbeafe;font-size:16px;cursor:pointer;line-height:1';close.onclick=function(){if(errorTimer)clearTimeout(errorTimer);box.remove();};
    box.appendChild(text);box.appendChild(close);(document.body||document.documentElement).appendChild(box);
    errorTimer=setTimeout(function(){box.remove();},180000);
  }catch(_){}}
window.addEventListener('error',function(e){var t=e.target;if(t&&t!==window&&(t.tagName==='SCRIPT'||t.tagName==='LINK'||t.tagName==='IMG')){var local=t.getAttribute('src')||t.getAttribute('href')||'';report('Could not load "'+local+'" — include that file in the same ZIP or folder as the simulation.');return;}report((e.message||(e.error&&e.error.message)||'Unknown script error')+(e.lineno?' (line '+e.lineno+')':''));},true);
window.addEventListener('unhandledrejection',function(e){report('Unhandled promise rejection: '+(e.reason&&e.reason.message||e.reason));});
function send(m){m.__pkVisualBridge=1;try{parent.postMessage(m,'*');}catch(_){}}
window.addEventListener('message',function(e){
  if(e.source!==window.parent)return;
  var d=e.data;
  if(d&&d.__pkVisualBridge===1&&d.type==='view-mode')gesturesEnabled=d.mode==='zoom';
});
function point(type,e){if(!gesturesEnabled)return;send({type:type,pointerId:e.pointerId,x:e.clientX,y:e.clientY,pointerType:e.pointerType||''});}
function capture(e){if(!gesturesEnabled)return;try{if(e.target&&e.target.setPointerCapture)e.target.setPointerCapture(e.pointerId);}catch(_){}}
['pointerdown','pointermove','pointerup','pointercancel'].forEach(function(type){window.addEventListener(type,function(e){if(!gesturesEnabled)return;if(type==='pointerdown'&&e.pointerType==='mouse'&&e.button!==0)return;if(type==='pointerdown')capture(e);point(type,e);},{passive:true});});
window.addEventListener('lostpointercapture',function(e){point('lostpointercapture',e);},{passive:true});
if(!window.PointerEvent){
  function touchPoint(type,t){send({type:type,pointerId:t.identifier,x:t.clientX,y:t.clientY,pointerType:'touch'});}
  window.addEventListener('touchstart',function(e){if(!gesturesEnabled)return;if(e.cancelable)e.preventDefault();for(var i=0;i<e.changedTouches.length;i++)touchPoint('pointerdown',e.changedTouches[i]);},{passive:false});
  window.addEventListener('touchmove',function(e){if(!gesturesEnabled)return;if(e.cancelable)e.preventDefault();for(var i=0;i<e.changedTouches.length;i++)touchPoint('pointermove',e.changedTouches[i]);},{passive:false});
  window.addEventListener('touchend',function(e){if(!gesturesEnabled)return;for(var i=0;i<e.changedTouches.length;i++)touchPoint('pointerup',e.changedTouches[i]);},{passive:true});
  window.addEventListener('touchcancel',function(e){if(!gesturesEnabled)return;for(var i=0;i<e.changedTouches.length;i++)touchPoint('pointercancel',e.changedTouches[i]);},{passive:true});
}
window.addEventListener('wheel',function(e){if(!gesturesEnabled)return;send({type:'wheel',deltaY:e.deltaY,ctrlKey:!!e.ctrlKey})},{passive:true});
window.addEventListener('dblclick',function(){if(!gesturesEnabled)return;send({type:'dblclick'})});
}catch(_){}})();<\/script>`;

// Dark fallback document background: a simulation whose CSS or scripts fail
// to load must never appear as an unexplained white blank rectangle. Later
// author styles override this because it is injected first in <head>.
const FALLBACK_BG_STYLE = '<style>html,body{background:#0c0c0e;color:#e8eaed}</style>';

/**
 * Older builds injected a synthetic document.write/document.open replacement.
 * That changed native browser semantics and was deliberately rejected. Remove
 * only that exact legacy script when a stored visual is repaired for display;
 * original bytes remain untouched in the content-addressed vault.
 */
function stripLegacyVisualRuntimePatch(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, script =>
    script.includes('__pkSafeDocumentWriter')
    && script.includes('__pk_document_output')
    && script.includes("replaceMethod('write'") ? '' : script,
  );
}

export function injectVisualBridge(html: string): string {
  const source = stripLegacyVisualRuntimePatch(html);
  const oldBridge = /<script\b[^>]*>[\s\S]*?__pkVisualBridge:1[\s\S]*?<\/script\s*>/gi;
  const existing = source.match(oldBridge)?.[0];
  if (existing) {
    // Upgrade only the display-only bridge. The original content-addressed
    // Blob is never rewritten; newer mode-aware bridges are left untouched.
    if (existing.includes('__pkVisualBridgeMode:1')) return source;
    return source.replace(oldBridge, BRIDGE_SCRIPT);
  }
  if (source.includes('__pkVisualBridge')) return source;
  const injections = FALLBACK_BG_STYLE + BRIDGE_SCRIPT;
  const headOpen = source.match(/<head\b[^>]*>/i);
  if (headOpen && headOpen.index !== undefined) {
    const at = headOpen.index + headOpen[0].length;
    return source.slice(0, at) + injections + source.slice(at);
  }
  const htmlOpen = source.match(/<html\b[^>]*>/i);
  if (htmlOpen && htmlOpen.index !== undefined) {
    // Keep the doctype first and create a real head when the source omitted one.
    const at = htmlOpen.index + htmlOpen[0].length;
    return source.slice(0, at) + `<head>${injections}</head>` + source.slice(at);
  }
  const doctype = source.match(/^\s*<!doctype\s+html\b[^>]*>/i);
  if (doctype && doctype.index === 0) {
    const at = doctype[0].length;
    return source.slice(0, at) + `<head>${injections}</head>` + source.slice(at);
  }
  return `<head>${injections}</head>` + source;
}

/** Wrap an HTML fragment (no <html> shell) in a minimal runnable document. */
export function wrapHtmlFragment(source: string): string {
  if (HTML_DOC_RE.test(source.replace(/^\uFEFF/, '').trimStart())) return source;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Visual</title><style>html,body{margin:0;background:#0c0c0e;color:#e8eaed;font-family:system-ui,sans-serif}</style></head><body>\n${source}\n</body></html>`;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** Wrap a bare JS program in a minimal runnable page (canvas + log console). */
export function wrapJsAsHtml(source: string): string {
  const safe = source.replace(/<\/script/gi, '<\\/script');
  const isModule = /(^|\n)\s*(import|export)\s/.test(source);
  const scriptType = isModule ? ' type="module"' : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>JavaScript visual</title>
<style>html,body{margin:0;height:100%;background:#0c0c0e;color:#fff;font-family:system-ui,sans-serif}
#stage{display:flex;flex-direction:column;height:100%}
canvas{max-width:100%;height:auto}
#pk-log{margin:0;padding:8px 12px;border-top:1px solid #33343b;font:12px/1.5 ui-monospace,monospace;color:#c9ccd4;white-space:pre-wrap;max-height:30%;overflow:auto}
#pk-log:empty{display:none}</style></head>
<body data-pk-visual-harness="js"><div id="stage"><canvas id="stage-canvas" width="800" height="450"></canvas><pre id="pk-log"></pre></div>
<script>
(function(){
  var log=document.getElementById('pk-log');
  function note(s){ if(log){ log.textContent += s + '\\n'; } }
  ['log','info','warn','error'].forEach(function(k){ var o=console[k].bind(console); console[k]=function(){ try{ note(Array.prototype.map.call(arguments,function(a){ return typeof a==='string'?a:JSON.stringify(a); }).join(' ')); }catch(e){} o.apply(null,arguments); }; });
  window.addEventListener('error',function(e){ note('Error: '+(e.message||e.error)); });
  window.__pkCanvas=document.getElementById('stage-canvas');
  window.__pkCtx=window.__pkCanvas.getContext('2d');
  window.canvas=window.__pkCanvas;
  window.ctx=window.__pkCtx;
  try {
    var mem={};
    var shim={getItem:function(k){return k in mem?mem[k]:null;},setItem:function(k,v){mem[k]=String(v);},removeItem:function(k){delete mem[k];},clear:function(){mem={};},key:function(i){var ks=Object.keys(mem);return i<ks.length?ks[i]:null;},get length(){return Object.keys(mem).length;}};
    Object.defineProperty(window,'localStorage',{value:shim,configurable:true});
    Object.defineProperty(window,'sessionStorage',{value:shim,configurable:true});
  } catch(e) {}
})();
<\/script>
<script${scriptType}>
${safe}
<\/script>
</body></html>`;
}

/** Wrap a CSS stylesheet in a page that demos it on representative elements. */
export function wrapCssAsHtml(source: string, title = 'CSS visual'): string {
  const safe = source.replace(/<\/style/gi, '<\\/style');
  const classes = [...new Set([...source.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map(m => m[1]))].slice(0, 8);
  const demos = classes.length
    ? classes.map(c => `<div class="${escapeHtml(c)}">${escapeHtml('.' + c)}</div>`).join('\n')
    : '<div class="pk-demo">Sample content — headings, text, a <a href="#" onclick="return false">link</a> and a <button type="button">button</button>.</div>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>
html,body{margin:0;background:#0c0c0e;color:#e8eaed;font-family:system-ui,sans-serif}
.pk-wrap{padding:20px;display:flex;flex-direction:column;gap:14px}
h1,h2,h3{margin:0}.pk-demo{line-height:1.6}
</style><style>
${safe}
</style></head>
<body><div class="pk-wrap">
<h1>Heading 1</h1><h2>Heading 2</h2><h3>Heading 3</h3>
<p>Paragraph text showing your CSS typography, colours and spacing. <a href="#" onclick="return false">A link</a> and <strong>strong text</strong>.</p>
<button type="button" onclick="this.textContent='Clicked'">A button</button>
${demos}
</div></body></html>`;
}

/** Wrap JSON text in a readable dark page (also a safe way to show data). */
export function wrapJsonAsHtml(source: string): string {
  let pretty = source.trim();
  try { pretty = JSON.stringify(JSON.parse(source), null, 2); } catch { /* keep raw */ }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>JSON visual</title><style>body{margin:0;background:#0c0c0e;color:#e8eaed;font-family:ui-monospace,monospace;padding:16px}
pre{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.55}</style></head>
<body><pre>${escapeHtml(pretty)}</pre></body></html>`;
}

/* ------------------------------- preparation ------------------------------- */

export interface PreparedVisual {
  blob: Blob;
  kind: VisualKind;
  sourceKind: VisualSourceKind;
  mime: string;
  ext: string;
  language?: string;
  /** Original source text when the stored blob is a generated harness. */
  sourceText?: string;
  /** Inline script diagnostics that survived syntax-verified cleanup. */
  diagnostics?: ScriptDiagnostic[];
  title: string;
}

export const MAX_VISUAL_BYTES = 25 * 1024 * 1024;

function titleFrom(filename: string, fallback: string): string {
  const base = (filename || '').replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '').trim();
  return (base || fallback).replace(/[-_]+/g, ' ').slice(0, 120) || fallback;
}

/**
 * Turn an uploaded file / pasted code into the blob that will be stored.
 * HTML and SVG are stored as-is; JS/CSS/JSON get runnable harnesses (the
 * original source is retained for the viewer's Source tab); images are stored
 * as-is for the viewer (callers may still route single uploads through the
 * classic image pipeline instead — see VisualModal).
 */
export async function prepareVisualBlob(input: {
  file?: File | Blob;
  text?: string;
  filename?: string;
  title?: string;
  kindHint?: VisualKind;
}): Promise<PreparedVisual> {
  const filename = input.filename || (typeof File !== 'undefined' && input.file instanceof File ? input.file.name : '');
  const declaredMime = input.file?.type || '';
  if (input.file && input.file.size > MAX_VISUAL_BYTES) throw new Error('Visual exceeds the 25 MB limit.');
  // Do not decode binary images as text merely to classify them. A Blob may
  // have no filename (for example a drag/drop or backup restore), so its MIME
  // is enough to select the image path and preserve the original bytes.
  let text = input.text;
  const declaredType = (input.file?.type || '').toLowerCase().split(';')[0].trim();
  if (text === undefined && input.file && (!declaredType.startsWith('image/') || declaredType === 'image/svg+xml')) {
    text = await input.file.text().catch(() => undefined);
  }
  const unwrapped = text !== undefined ? stripMarkdownFence(text) : null;
  if (unwrapped?.unwrapped) text = unwrapped.text;

  const byName = (filename || declaredMime) ? classifyByName(filename, declaredMime) : null;
  // A known programming-language extension is authoritative: never sniff a
  // .cpp/.py/.java file's contents into a runnable harness. Extensionless
  // and .txt inputs still get content detection.
  const extIsCode = Boolean(byName && byName.sourceKind === 'code' && byName.language && byName.language !== 'text');
  let classified = extIsCode
    ? byName
    : (byName && byName.sourceKind !== 'code'
      ? byName
      : (text !== undefined ? detectVisualFromText(text) : byName));
  if (!classified) throw new Error('That file type is not supported as a visual. Use HTML, SVG, JS, CSS, JSON or an image.');
  // Strip chat-UI contamination and apply syntax-verified repairs before any
  // bytes are stored or hashed. A broken pasted script must never become a
  // silently dead visual whose canvas stays blank.
  const hygiene = text !== undefined && classified.runnable
    ? cleanVisualSource(text, classified)
    : null;
  if (hygiene && text !== undefined) text = hygiene.text;

  const title = (input.title || '').trim() || titleFrom(filename, classified.sourceKind === 'code' ? 'Code' : 'Visual');
  const kind = (input.kindHint || classified.kind) as VisualKind;

  if (classified.sourceKind === 'image') {
    const blob = input.file instanceof Blob ? input.file : new Blob([text || ''], { type: classified.mime });
    if (blob.size > MAX_VISUAL_BYTES) throw new Error('Visual exceeds the 25 MB limit.');
    return { blob, kind, sourceKind: 'image', mime: classified.mime, ext: classified.ext, title };
  }
  if (classified.sourceKind === 'code') {
    throw new Error('This code cannot run in a browser, so it will be inserted as a code block instead.');
  }
  const source = text ?? '';
  if (source.length > MAX_VISUAL_BYTES) throw new Error('Visual exceeds the 25 MB limit.');

  // An SVG blob rendered via <img> MUST be a well-formed standalone XML
  // document. Repair common XML defects; fall back to an inline HTML document
  // (lenient parser) rather than ever storing an image that browsers reject.
  if (classified.sourceKind === 'svg') {
    // An explicitly named .svg upload containing a full HTML document is a
    // mislabeled file: reject loudly rather than silently executing HTML.
    if (byName?.sourceKind === 'svg' && HTML_DOC_RE.test(source.trim())) {
      throw new Error('That SVG file does not contain a valid <svg> root element.');
    }
    const normalized = normalizeSvgDocument(source);
    if (normalized !== null) {
      return {
        blob: new Blob([normalized], { type: 'image/svg+xml' }),
        kind, sourceKind: 'svg', mime: 'image/svg+xml', ext: 'svg', sourceText: source, title, diagnostics: hygiene?.diagnostics,
      };
    }
    const doc = injectVisualBridge(wrapHtmlFragment(source));
    return {
      blob: new Blob([doc], { type: 'text/html' }),
      kind: 'simulation', sourceKind: 'html', mime: 'text/html', ext: 'html', sourceText: source, title,
    };
  }

  if (classified.sourceKind === 'html') {
    const doc = injectVisualBridge(wrapHtmlFragment(source));
    return { blob: new Blob([doc], { type: 'text/html' }), kind, sourceKind: 'html', mime: 'text/html', ext: 'html', title, diagnostics: hygiene?.diagnostics };
  }
  if (classified.sourceKind === 'js') {
    return { blob: new Blob([injectVisualBridge(wrapJsAsHtml(source))], { type: 'text/html' }), kind, sourceKind: 'js', mime: 'text/html', ext: 'html', language: 'javascript', sourceText: source, title, diagnostics: hygiene?.diagnostics };
  }
  if (classified.sourceKind === 'css') {
    return { blob: new Blob([injectVisualBridge(wrapCssAsHtml(source, title))], { type: 'text/html' }), kind, sourceKind: 'css', mime: 'text/html', ext: 'html', language: 'css', sourceText: source, title, diagnostics: hygiene?.diagnostics };
  }
  // json
  return { blob: new Blob([injectVisualBridge(wrapJsonAsHtml(source))], { type: 'text/html' }), kind, sourceKind: 'json', mime: 'text/html', ext: 'html', language: 'json', sourceText: source, title, diagnostics: hygiene?.diagnostics };
}

/** Fence a code block safely (fence longer than any backtick run inside). */
export function fencedCodeBlock(code: string, language = '', title = ''): string {
  let longest = 0;
  for (const run of code.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const header = title.trim() ? `${title.trim()}\n\n` : '';
  return `${header}${fence}${language}\n${code.replace(/\n$/, '')}\n${fence}`;
}
