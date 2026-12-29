/**
 * Hygiene for code copied out of chat UIs, IDEs and web pages before it is
 * stored as a Pk-Note "VS" visual.
 *
 * The Pascal hydraulic-press incident had two independent failure modes:
 *  1. Pasting a full HTML document into the editor inserted it as note text;
 *     the note sanitizer stripped <script>/<canvas>/<input>, leaving only a
 *     sitting button and dead readouts.  `detectRunnableCodePaste` routes
 *     that paste into the visual vault instead.
 *  2. Chat-generated HTML contained literal "Use code with caution." inside
 *     a <script> and had lost backticks around ${...} template literals, so
 *     the browser refused to parse the script and the canvas stayed blank.
 *     `cleanVisualSource` removes known contamination and applies targeted,
 *     syntax-verified repairs, and `inspectVisualScripts` reports anything
 *     that still cannot parse so the user gets a clear diagnostic instead of
 *     a silently dead simulation.
 *
 * Never executes pasted code: `new Function` only compiles/parses the source
 * (no invocation), and is skipped entirely if the runtime forbids eval.
 */

import { detectVisualFromText, stripMarkdownFence, type ClassifiedVisual } from './visualMarker';

export interface ScriptDiagnostic {
  message: string;
  line?: number;
}

export interface VisualHygieneResult {
  text: string;
  repaired: boolean;
  diagnostics: ScriptDiagnostic[];
}

/**
 * Harmless normalisation for code copied from chat, IDEs, PDFs or mobile
 * clipboards: BOM/zero-width characters, Windows line endings, trailing spaces
 * at the end of lines, and chat blockquote/prompt prefixes. None of these are
 * valid reasons for a simulation to refuse to parse. Any transformation that
 * could affect string contents is only accepted when a syntax check confirms
 * it repairs an otherwise broken script.
 */
export function normalizePastedCode(source: string): string {
  return String(source || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

function stripChatPromptPrefixes(source: string): string {
  return source
    .split('\n')
    .map(line => line.replace(/^\s*(?:>\s?|»\s?|\d+\s*\|\s?)/, ''))
    .join('\n');
}

/** Remove trailing commas in object/array/call lists (syntax-gated by caller). */
function removeTrailingCommas(source: string): string {
  return source.replace(/,([ \t\r\n]*[}\])])/g, '$1');
}

function repairJsonSource(source: string): { text: string; repaired: boolean; diagnostics: ScriptDiagnostic[] } {
  const cleaned = stripChatArtifacts(source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
  const trial = (candidate: string): string | null => {
    try { JSON.parse(candidate); return candidate; } catch { return null; }
  };
  const candidates = [
    cleaned,
    normalizePastedCode(cleaned),
    stripChatPromptPrefixes(cleaned),
    removeTrailingCommas(cleaned),
    removeTrailingCommas(normalizePastedCode(stripChatPromptPrefixes(cleaned))),
    cleaned.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"'),
  ];
  for (const candidate of candidates) {
    const ok = trial(candidate);
    if (ok !== null) return { text: ok, repaired: ok !== source, diagnostics: [] };
  }
  try { JSON.parse(cleaned); return { text: cleaned, repaired: cleaned !== source, diagnostics: [] }; }
  catch (error) {
    return { text: cleaned, repaired: cleaned !== source, diagnostics: [{ message: error instanceof Error ? error.message : String(error) }] };
  }
}

const CHATTER_LINES = [
  /^\s*use code with caution\.?\s*$/i,
  /^\s*(?:here(?:'s| is)|this is)\s+(?:the\s+|your\s+|a\s+)?(?:complete\s+|full\s+|updated\s+|corrected\s+)?(?:html|svg|code|script|simulation|file|snippet|example)(?:\s+code)?(?:\s+for\s+[^\n]*)?\s*[:.!]?\s*$/i,
  /^\s*(?:copy|paste)\s+(?:and\s+)?(?:run|save|use)\s+(?:this|the)\s+(?:code|file|snippet)\.?\s*$/i,
  /^\s*`{3,}[a-z0-9_+-]*\s*$/i,
  /^\s*i hope this helps[.!]?\s*$/i,
  /^\s*let me know if (?:you|anything)[^\n]*[.!?]?\s*$/i,
  /^\s*note\s*:\s*use code with caution\.?\s*$/i,
  /^\s*(?:sure|certainly|of course)[!,. ]\s*(?:here[^<\n]*|i[^<\n]*|below[^<\n]*)$/i,
  /^\s*(?:below is|above is)\s+(?:the\s+|your\s+|a\s+)?(?:complete\s+|full\s+|updated\s+|corrected\s+)?(?:code|html|svg|javascript|css|json|simulation)[^<\n]*$/i,
];

const isChatterLine = (line: string) => CHATTER_LINES.some(re => re.test(line));

/** Remove known chat-UI contamination lines without touching code lines. */
export function stripChatArtifacts(text: string): string {
  const original = String(text || '').replace(/^\uFEFF/, '');
  const lines = original.split(/\r?\n/);
  const firstCode = lines.findIndex(line => line.trim() !== '' && !isChatterLine(line));
  // Leading chat preamble is dropped wholesale; trailing chatter is removed
  // line by line so legitimate code lines are never treated as prose.
  const afterPreamble = firstCode >= 0 ? lines.slice(firstCode) : lines;
  const cleaned = afterPreamble.filter(line => !isChatterLine(line));
  return (cleaned.length ? cleaned.join('\n') : original).replace(/\n{4,}/g, '\n\n\n');
}

/** Extract a fenced code block even when chat prose precedes or follows it. */
export function extractCodeFence(text: string): string {
  const direct = stripMarkdownFence(text);
  if (direct.unwrapped) return direct.text;
  const match = String(text || '').match(/(`{3,})([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*(?=\s*$)/);
  return match ? match[3].trim() : text;
}

let evalSupported: boolean | null = null;
const canCompile = (): boolean => {
  if (evalSupported !== null) return evalSupported;
  try { new Function('return 1'); evalSupported = true; }
  catch { evalSupported = false; }
  return evalSupported;
};

/**
 * Upper bound for non-module syntax verification. Bundled simulation output
 * (vendor runtime + transpiled project code) is megabytes; `new Function`
 * parsing that on the main thread pins phones for seconds — and the browser's
 * own module parser reports those errors inside the iframe anyway. Chat-repair
 * targets pasted snippets, never compiler output.
 */
const MAX_SYNTAX_CHECK_BYTES = 300_000;

/** Compile-only syntax check; never runs the code. */
export function checkJsSyntax(source: string): ScriptDiagnostic | null {
  if (!canCompile()) return null;
  const code = String(source || '');
  if (!code.trim()) return null;
  if (code.length > MAX_SYNTAX_CHECK_BYTES) return null;
  // ES module import/export declarations cannot be parsed by new Function;
  // the browser's own module parser will report those inside the iframe.
  if (/(?:^|\n)\s*(?:import|export)\s/.test(code)) return null;
  // `import.meta` is only legal in modules for the same reason; bundled ESM
  // chunks routinely carry it while keeping every import on one line.
  if (/\bimport\s*\.\s*meta\b/.test(code)) return null;
  try {
    new Function(code);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const line = locateSyntaxErrorLine(code, message);
    return { message, line };
  }
}

function locateSyntaxErrorLine(code: string, originalMessage: string): number | undefined {
  const lines = code.split('\n');
  // Each attempt re-parses a growing prefix; beyond this budget the combined
  // parse cost outweighs the value of a line number (especially on phones).
  if (lines.length > 250) return undefined;
  for (let i = 1; i <= lines.length; i++) {
    try { new Function(lines.slice(0, i).join('\n')); }
    catch (error) {
      const msg = error instanceof Error ? error.message : '';
      // Incomplete expressions at the prefix boundary are expected; the first
      // other error is where the real syntax problem begins.
      if (!/unexpected end of input|unterminated|unexpected token ['"]?[})]/i.test(msg)) return i;
    }
  }
  return originalMessage ? undefined : undefined;
}

const ENTITY_MAP: Record<string, string> = {
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ',
};

function decodeCommonEntities(source: string): string {
  return source
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITY_MAP[name.toLowerCase()] ?? match);
}

function splitTopLevelArgs(text: string): string[] {
  const parts: string[] = [];
  let depth = 0; let quote = ''; let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

function wrapQuotedInterpolations(line: string): string {
  return line.replace(/(["'])((?:\\.|(?!\1)[^\\])*?\$\{(?:\\.|[^\\])*?\}(?:\\.|(?!\1)[^\\])*?)\1/g,
    (_, _q, inner) => `\`${inner.replace(/`/g, '\\`')}\``);
}

function wrapBareInterpolations(line: string): string {
  if (line.includes('`')) return line;
  const assign = line.match(/^(\s*[\w$.[\]]+\s*(?:\+\-|\*|\/)?=\s*)([^;]+)(;?\s*)$/);
  if (assign && assign[2].includes('${')) {
    return `${assign[1]}\`${assign[2].trim()}\`${assign[3]}`;
  }
  const call = line.match(/^(\s*(?!if\b|for\b|while\b|switch\b|catch\b|return\b|function\b|new\b|typeof\b|delete\b|void\b|await\b|else\b)[\w$.]+\s*\()(.+?)(\)\s*;?\s*)$/);
  if (call) {
    const args = splitTopLevelArgs(call[2]);
    const fixed = args.map(arg => {
      const value = arg.trim();
      if (/^\s*["'`]/.test(arg)) return arg;
      // Lost quotes/backticks on a display label (e.g. F₁ = 100 N, 20 cm²)
      // are a common chat-copy corruption; syntax verification gates acceptance.
      const label = /[\u00C0-\u024F₁₂²³°]/.test(value)
        || (/^[A-Za-z\u00C0-\u024F\d₁₂²³\s=:.%°+\-\/]+$/.test(value) && /\b[A-Za-z]+\s+[A-Za-z]+\b/.test(value));
      return arg.includes('${') || label ? `\`${value}\`` : arg;
    });
    return `${call[1]}${fixed.join(',')}${call[3]}`;
  }
  return line;
}

/** Split a code line on semicolons that are outside strings/comments/brackets. */
function splitCodeStatements(line: string): string[] {
  const out: string[] = [];
  let quote = '';
  let depth = 0;
  let lineComment = false;
  let blockComment = false;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i++; }
      continue;
    }
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); continue; }
    if (ch === ';' && depth === 0) {
      out.push(line.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < line.length) out.push(line.slice(start));
  return out;
}

/** Conservative repair for chat-mangled template literals and bare colours. Always syntax-gated. */
function repairTemplateLiterals(source: string): string {
  return source.split('\n').map(line => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return line;
    const parts = splitCodeStatements(line);
    // The leading statement keeps the original indentation; later statements
    // on the same line are separated by a space (only ever whitespace).
    return parts.map((part, i) => {
      let piece = wrapQuotedInterpolations(part);
      piece = wrapBareInterpolations(piece);
      // Chat copying sometimes drops the quotes around CSS hex colours.
      piece = piece.replace(/(\s*=\s*)#([0-9a-fA-F]{3,8})\b/g, "$1'#$2'");
      return (i ? ' ' : '') + piece;
    }).join('');
  }).join('\n');
}

function repairScriptSource(source: string, syntaxCheck = true): { text: string; repaired: boolean; diagnostics: ScriptDiagnostic[] } {
  const cleaned = stripChatArtifacts(source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
  if (!syntaxCheck) {
    // CSS and other non-JS text: normalise harmless clipboard whitespace and
    // chat chatter, never run a JS parser over a stylesheet.
    return { text: normalizePastedCode(cleaned), repaired: normalizePastedCode(cleaned) !== source, diagnostics: [] };
  }
  let best = cleaned;
  // Compiler output (bundled chunks, minified libraries) never benefits from
  // chat-repair heuristics; parsing megabytes across dozens of candidates once
  // froze the whole app for minutes. Huge scripts go straight to the iframe,
  // where the browser's own module parser reports any real problem.
  if (best.length > MAX_SYNTAX_CHECK_BYTES) {
    return { text: best, repaired: best !== source, diagnostics: [] };
  }
  const initial = checkJsSyntax(best);
  let diagnostics = initial ? [initial] : [];

  if (initial) {
    // The candidate repairs below run only when the source fails to parse —
    // an already-valid script skips every one of them.
    const smartQuotes = (value: string) => value.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
    // Tolerant, low-risk repairs first: trailing spaces, chat prompt prefixes,
    // zero-width characters and trailing commas are common copy mistakes.
    const tolerant = [
      normalizePastedCode(best),
      stripChatPromptPrefixes(best),
      removeTrailingCommas(best),
      removeTrailingCommas(normalizePastedCode(best)),
      removeTrailingCommas(normalizePastedCode(stripChatPromptPrefixes(best))),
    ];
    const candidates = [
      ...tolerant,
      decodeCommonEntities(best),
      smartQuotes(best),
      repairTemplateLiterals(best),
    ].flatMap(first => [first, normalizePastedCode(first), repairTemplateLiterals(first), decodeCommonEntities(first), removeTrailingCommas(first)])
     .flatMap(first => [first, repairTemplateLiterals(first)])

      .map(candidate => smartQuotes(candidate));
    for (const candidate of candidates) {
      if (candidate === best) continue;
      const diag = checkJsSyntax(candidate);
      if (!diag) { best = candidate; diagnostics = []; break; }
      if (diag.line && initial.line && diag.line > initial.line) {
        best = candidate; diagnostics = [diag];
      }
    }
  }
  return { text: best, repaired: best !== source, diagnostics };
}

const SCRIPT_BLOCK_RE = /(<script\b([^>]*)>)([\s\S]*?)(<\/script\s*>)/gi;
const STYLE_BLOCK_RE = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;

/** Clean and syntax-check every inline <script> in an HTML document. */
export function inspectVisualScripts(html: string): VisualHygieneResult {
  let repaired = false;
  const diagnostics: ScriptDiagnostic[] = [];
  const cleanHtml = String(html || '').replace(SCRIPT_BLOCK_RE, (full, open: string, attrs: string, body: string, close: string) => {
    if (/\bsrc\s*=/i.test(attrs)) return full;
    // Megabyte-scale scripts (bundled chunks, minified runtimes) are compiler
    // output, not chat pastes: repairing them cannot help and verifying them
    // with `new Function` once froze the app for minutes. Pass them through.
    if (body.length > MAX_SYNTAX_CHECK_BYTES) return full;
    const result = repairScriptSource(body);
    if (result.repaired) repaired = true;
    result.diagnostics.forEach(d => diagnostics.push({ ...d, message: d.message }));
    return `${open}${result.text}${close}`;
  }).replace(STYLE_BLOCK_RE, (full, open: string, body: string, close: string) => {
    const cleaned = stripChatArtifacts(body);
    if (cleaned !== body) repaired = true;
    return `${open}${cleaned}${close}`;
  });
  // Remove chat chatter outside tags too (preamble/postscript around a doc).
  let withoutOuterChatter = cleanHtml;
  for (let i = 0; i < 3; i++) {
    const next = withoutOuterChatter.replace(/^[ \t]*(?:use code with caution\.?|(?:sure|certainly|of course)[!,. ]\s*(?:here|i|below)[^\n]*|(?:here(?:'s| is)|this is|below is)\s+[^\n]*)\r?\n/i, '');
    if (next === withoutOuterChatter) break;
    withoutOuterChatter = next;
  }
  if (withoutOuterChatter !== cleanHtml) repaired = true;
  return { text: withoutOuterChatter, repaired, diagnostics };
}

/**
 * Prepare pasted/uploaded source text for the visual pipeline. Syntax repair
 * is applied only to HTML/JS/CSS/JSON/SVG text; binary images are untouched.
 */
export function cleanVisualSource(source: string, classified?: ClassifiedVisual | null): VisualHygieneResult {
  const trimmed = String(source || '').replace(/^\uFEFF/, '');
  const unfenced = extractCodeFence(trimmed);
  const chatterStripped = stripChatArtifacts(unfenced);
  const kind = classified || detectVisualFromText(chatterStripped);
  if (kind.sourceKind === 'html') {
    const result = inspectVisualScripts(chatterStripped);
    return { ...result, repaired: result.repaired || result.text !== source };
  }
  if (kind.sourceKind === 'js') {
    const result = repairScriptSource(chatterStripped, true);
    return { ...result, repaired: result.repaired || result.text !== source };
  }
  if (kind.sourceKind === 'css') {
    const result = repairScriptSource(chatterStripped, false);
    return { ...result, repaired: result.repaired || result.text !== source };
  }
  if (kind.sourceKind === 'json') {
    const result = repairJsonSource(chatterStripped);
    return { ...result, repaired: result.repaired || result.text !== source };
  }
  return { text: chatterStripped, repaired: chatterStripped !== source, diagnostics: [] };
}

/**
 * Strong-signal detection for code pasted directly into the note editor.
 * Deliberately conservative: ordinary Markdown prose, a single inline tag,
 * or a short code snippet must NOT be hijacked into the visual vault.
 */
export function detectRunnableCodePaste(text: string): ClassifiedVisual | null {
  const raw = normalizePastedCode(text);
  if (!raw) return null;
  const cleaned = stripChatArtifacts(extractCodeFence(raw)).trim();
  const classified = detectVisualFromText(cleaned);
  if (!classified.runnable) return null;
  const effective = classified;

  // Prose with one HTML tag or a tiny snippet is not a visual.
  if (effective.sourceKind === 'html') {
    const strong = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<script\b|<style\b|<canvas\b|<svg\b|<\/html\s*>/i.test(cleaned);
    if (!strong || cleaned.length < 100) return null;
    return effective;
  }
  if (effective.sourceKind === 'svg') {
    return /<svg\b[\s\S]*<\/svg\s*>/i.test(cleaned) ? effective : null;
  }
  // Valid JSON objects/arrays are unambiguously data visuals even when short;
  // JS/CSS still need enough substance to avoid hijacking tiny prose snippets.
  if (effective.sourceKind === 'json') {
    try { JSON.parse(cleaned); return effective; } catch { /* fall through to the size guard */ }
  }
  return cleaned.length >= 40 && /[\n;{}]/.test(cleaned) ? classified : null;
}

/** Detect a ZIP archive even when a clipboard/drop supplies no filename. */
export async function isZipBlob(blob: Blob | null | undefined): Promise<boolean> {
  if (!blob) return false;
  if (/\.zip$/i.test((blob as File).name || '') || /zip|compressed/i.test(blob.type || '')) return true;
  if (blob.size < 4) return false;
  try {
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    return head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07);
  } catch { return false; }
}
