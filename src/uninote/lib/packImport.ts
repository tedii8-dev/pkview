/**
 * Study-pack ZIP import: one repeatable archive -> one folder + one note.
 *
 * Contract (docs/PACK-FORMAT.md): pack.json at the root is authoritative;
 * without it, folder inference applies (notes/ → sections, visuals/ →
 * simulations/diagrams, code/ → source section). Everything is validated
 * BEFORE anything is saved, mirroring planVaultImport: this module returns a
 * complete plan (folder record + note record + report); the caller commits
 * it with the existing saveGuestFolders/saveGuestNotes paths.
 *
 * Security rules: path normalisation + traversal rejection, entry/size/total
 * caps, MIME/extension allow-lists, unknown entries skipped and reported.
 * Nothing from a pack is ever executed outside the sandboxed visual frame,
 * and non-browser code is only ever shown as text.
 */
import { computeVisualId } from './visualsStore';
import {
  classifyByName, prepareVisualBlob, fencedCodeBlock, extensionOf,
  type PreparedVisual, type VisualKind,
} from './visualMarker';
import { bundleVisualFolder, type VisualBundleOptions } from './visualBundle';
import { isZenCardsDeckZip, planDeckImport, type PendingDeckImage } from './deckImport';
import JSZip from 'jszip';
import type { Folder, Note } from '../supabase';

export const PACK_MAX_ZIP_BYTES = 50 * 1024 * 1024;
export const PACK_MAX_ENTRIES = 300;
export const PACK_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const PACK_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_CODE_CHARS = 200_000;

export interface PackEntryFile {
  path: string;
  blob: Blob;
}

export interface ExtractedPackEntries {
  entries: PackEntryFile[];
  skipped: { path: string; reason: string }[];
}

/**
 * Read a ZIP without inflating the whole archive at once. JSZip has already
 * parsed its central directory; use those declared sizes to fail closed or
 * skip oversized entries before calling async('blob'). The actual Blob size is
 * checked again because archive metadata can be malformed.
 */
export async function extractPackEntries(zip: JSZip): Promise<ExtractedPackEntries> {
  const all = Object.values(zip.files).filter(entry => !entry.dir);
  if (all.length > PACK_MAX_ENTRIES) {
    throw new Error(`Study pack has more than ${PACK_MAX_ENTRIES} files. Split it into smaller packs.`);
  }
  const candidates: typeof all = [];
  const skipped: { path: string; reason: string }[] = [];
  let declaredTotal = 0;
  for (const entry of all) {
    const path = normalizePackPath(entry.name);
    if (!path) { skipped.push({ path: entry.name, reason: 'Unsafe path rejected' }); continue; }
    if (isJunk(path)) continue;
    const declared = (entry as any)._data?.uncompressedSize;
    if (typeof declared !== 'number' || !Number.isFinite(declared) || declared < 0) {
      throw new Error('ZIP entry sizes are unavailable. Re-compress the archive before importing it.');
    }
    if (declared > PACK_MAX_FILE_BYTES) {
      skipped.push({ path, reason: 'Exceeds the 25 MB per-file limit' });
      continue;
    }
    if (declaredTotal + declared > PACK_MAX_TOTAL_BYTES) {
      throw new Error('Study pack expands beyond 100 MB; split it into smaller packs.');
    }
    declaredTotal += declared;
    candidates.push(entry);
  }
  const entries: PackEntryFile[] = [];
  let actualTotal = 0;
  // Sequential extraction bounds peak memory and avoids hundreds of simultaneous
  // decompression jobs on mobile devices.
  for (const entry of candidates) {
    const blob = await entry.async('blob');
    if (blob.size > PACK_MAX_FILE_BYTES) {
      skipped.push({ path: entry.name, reason: 'Exceeds the 25 MB per-file limit' });
      continue;
    }
    actualTotal += blob.size;
    if (actualTotal > PACK_MAX_TOTAL_BYTES) {
      throw new Error('Study pack expands beyond 100 MB; split it into smaller packs.');
    }
    entries.push({ path: entry.name, blob });
  }
  return { entries, skipped };
}

export interface PendingPackVisual {
  id: string;
  prepared: PreparedVisual;
  filename?: string;
}

export interface PackImportPlan {
  folder: Folder;
  createdFolder: boolean;
  note: Note;
  imported: string[];
  skipped: { path: string; reason: string }[];
  /** Visuals are NOT persisted during planning; the caller registers them
   *  before committing the folder+note so a storage failure cannot leave
   *  a note pointing at missing content. */
  pendingVisuals: PendingPackVisual[];
  /** Deck images remain data URLs until the caller migrates them to the media vault. */
  pendingImages: PendingDeckImage[];
}

interface PackManifestVisual { file: string; kind?: string; title?: string; after?: string }
interface PackManifest {
  format?: string; version?: number; title?: string; folder?: string;
  notes?: { file: string; title?: string }[];
  visuals?: PackManifestVisual[];
  code?: { file: string; language?: string; title?: string }[];
}

const naturalCompare = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Normalise a zip entry path; return null when the path is unsafe. */
export function normalizePackPath(raw: string): string | null {
  const slashed = (raw || '').replace(/\\/g, '/');
  if (!slashed || slashed.includes('\0') || slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) return null;
  const parts = slashed.split('/').filter(part => part !== '' && part !== '.');
  if (parts.some(part => part === '..')) return null;
  return parts.join('/');
}

const isJunk = (path: string) =>
  path.startsWith('__MACOSX/') || path.split('/').includes('.DS_Store') || path.endsWith('/.DS_Store');

const stripFrontmatter = (text: string): { title?: string; body: string } => {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { body: text };
  const title = match[1].match(/^title:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
  return { title: title || undefined, body: text.slice(match[0].length) };
};

const titleFromText = (body: string, fallback: string): string => {
  const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  return (h1 || fallback).replace(/[-_]+/g, ' ').slice(0, 200);
};

/** True when a ZIP carries a pack manifest or Markdown/text note files,
 * as opposed to a plain simulation bundle (HTML + CSS + JS) pasted into a note. */
export async function looksLikeStudyPackZip(file: Blob | File): Promise<boolean> {
  try {
    if (await isZenCardsDeckZip(file)) return true;
    const zip = await JSZip.loadAsync(file);
    return Object.values(zip.files).some(e => {
      if (e.dir) return false;
      const name = normalizePackPath(e.name);
      if (!name || isJunk(name)) return false;
      return name === 'pack.json' || /\.(md|markdown|txt)$/i.test(name);
    });
  } catch { return false; }
}

export async function planPackImport(
  entries: PackEntryFile[],
  opts: {
    destinationParentId: string | null;
    destinationLevel: number;
    existingFolders: Folder[];
    makeId?: () => string;
    now?: number;
    projectRuntime?: VisualBundleOptions['runtime'];
  },
): Promise<PackImportPlan> {
  const makeId = opts.makeId || (() => crypto.randomUUID());
  const now = opts.now ?? Date.now();
  const skipped: { path: string; reason: string }[] = [];
  const imported: string[] = [];

  if (entries.length > PACK_MAX_ENTRIES) {
    throw new Error(`Study pack has more than ${PACK_MAX_ENTRIES} files. Split it into smaller packs.`);
  }

  // ---- validate + index entries -------------------------------------------
  const byPath = new Map<string, PackEntryFile>();
  let totalBytes = 0;
  for (const entry of entries) {
    const path = normalizePackPath(entry.path);
    if (!path) { skipped.push({ path: entry.path, reason: 'Unsafe path rejected' }); continue; }
    if (isJunk(path)) continue;
    if (byPath.has(path)) { skipped.push({ path, reason: 'Duplicate entry ignored' }); continue; }
    if (entry.blob.size > PACK_MAX_FILE_BYTES) { skipped.push({ path, reason: 'Exceeds the 25 MB per-file limit' }); continue; }
    totalBytes += entry.blob.size;
    byPath.set(path, { path, blob: entry.blob });
  }
  if (totalBytes > PACK_MAX_TOTAL_BYTES) {
    throw new Error('Study pack extracts to more than 100 MB. Split it into smaller packs.');
  }
  if (!byPath.size) throw new Error('The ZIP contains no usable files.');

  // A zencards archive is a note deck, not an HTML simulation. Plan it before
  // looking for pack.json or an HTML entry so its images are never discarded.
  const deckPlan = await planDeckImport([...byPath.values()], opts);
  if (deckPlan) return deckPlan;

  // ---- manifest (authoritative when present) -------------------------------
  let manifest: PackManifest | null = null;
  const manifestEntry = byPath.get('pack.json');
  if (manifestEntry) {
    try {
      manifest = JSON.parse(await manifestEntry.blob.text());
    } catch {
      throw new Error('pack.json is not valid JSON. Fix the manifest or remove it to use folder inference.');
    }
    if (manifest.format !== 'pk-note-pack' || manifest.version !== 1) {
      throw new Error('Unsupported pack.json (expected format "pk-note-pack", version 1).');
    }
  }

  const allPaths = [...byPath.keys()];
  const notePaths = (manifest?.notes?.map(n => normalizePackPath(n.file) || n.file)
    || allPaths.filter(p => !p.startsWith('visuals/') && !p.startsWith('code/')
      && /\.(md|markdown|txt)$/i.test(p) && p !== 'pack.json'))
    .filter(p => byPath.has(p))
    .sort(naturalCompare);
  // Manifest order wins: re-sort by manifest index when a manifest exists.
  if (manifest?.notes?.length) {
    const order = new Map(manifest.notes.map((n, i) => [normalizePackPath(n.file), i]));
    notePaths.sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999));
  }

  // Detect simulation directories at ANY depth (visuals/<name>/..., or a plain
  // ZIP whose root is <name>/index.html with js/, css/ and data siblings).
  // Each directory containing an HTML entry becomes ONE bundled visual instead
  // of separate note embeds/code blocks. Nested subdirectories of that entry's
  // directory are bundled as its assets.
  const htmlDirs = new Map<string, string>();
  for (const p of allPaths) {
    if (!/\.html?$/i.test(p)) continue;
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    const prev = htmlDirs.get(dir);
    if (!prev || (/^index\.html?$/i.test(p.split('/').pop() || '') && !/^index\.html?$/i.test(prev.split('/').pop() || ''))
      || ((/^index\.html?$/i.test(p.split('/').pop() || '') === /^index\.html?$/i.test(prev.split('/').pop() || '')) && p.localeCompare(prev) < 0)) {
      htmlDirs.set(dir, p);
    }
  }
  const visualFolderEntry = new Map<string, string>();
  for (const [dir, entry] of htmlDirs) {
    // Do not claim an inner directory when its parent already owns an HTML entry.
    const parent = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : null;
    if (parent !== null && htmlDirs.has(parent)) continue;
    // Manifest-declared standalone visuals stay standalone.
    if (manifest?.visuals?.some(v => (normalizePackPath(v.file) || v.file) === entry)) continue;
    visualFolderEntry.set(dir, entry);
  }
  // Canonical directory for a path: the nearest owning HTML ancestor (or root).
  const ownerDirOf = (p: string): string => {
    let dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    while (true) {
      if (visualFolderEntry.has(dir)) return dir;
      if (!dir) break;
      dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    }
    return '';
  };
  const isSiblingInVisualFolder = (p: string) => {
    const owner = ownerDirOf(p);
    // The empty string is a valid root project directory; do not use truthiness
    // here or root index.html files lose all of their src/ siblings.
    return visualFolderEntry.has(owner) && visualFolderEntry.get(owner) !== p && !consumedVisualRoots.has(p);
  };
  const consumedVisualRoots = new Set<string>();
  // All files under a visual directory are accounted for by that bundle.
  for (const entry of visualFolderEntry.values()) consumedVisualRoots.add(entry);

  // Inferred pack visuals: explicit visuals/ files plus HTML entry files of
  // bundled simulation directories anywhere in the archive (manifest wins).
  const inferredVisualFiles = [
    ...allPaths.filter(p => p.startsWith('visuals/')),
    ...visualFolderEntry.values(),
  ].filter((p, i, list) => list.findIndex(other => other === p) === i).sort(naturalCompare);
  const visualSpecs: PackManifestVisual[] = (manifest?.visuals?.length
    ? manifest.visuals.map(v => ({ ...v, file: normalizePackPath(v.file) || v.file }))
    : inferredVisualFiles.map(file => ({ file })))
    .map(spec => ({
      ...spec,
      file: (visualFolderEntry.has(spec.file) ? spec.file : visualFolderEntry.get(ownerDirOf(spec.file)))
        || (visualFolderEntry.get(spec.file.split('/').slice(0, 2).join('/')) ?? spec.file),
    }))
    .filter((spec, i, list) => list.findIndex(other => other.file === spec.file) === i);

  const codeSpecs: { file: string; language?: string; title?: string }[] = (manifest?.code?.length
    ? manifest.code.map(c => ({ ...c, file: normalizePackPath(c.file) || c.file }))
    : allPaths.filter(p => p.startsWith('code/')).sort(naturalCompare).map(file => ({ file })));

  if (!notePaths.length && !visualSpecs.length) {
    throw new Error('No notes or visuals found. Expected notes/*.md and/or visuals/*, or a pack.json manifest (see PACK-FORMAT).');
  }

  // ---- folder (reuse a same-name sibling on re-import) ----------------------
  const packTitle = (manifest?.title || '').trim() || 'Study Pack';
  const folderName = (manifest?.folder || packTitle).trim().slice(0, 200) || 'Study Pack';
  const existing = opts.existingFolders.find(f =>
    f.name.toLowerCase() === folderName.toLowerCase()
    && ((f.parentId || null) === (opts.destinationParentId || null)));
  const folder: Folder = existing || {
    id: `folder_${makeId()}`,
    name: folderName,
    parentId: opts.destinationParentId,
    level: opts.destinationLevel,
    createdAt: now,
    updatedAt: now,
  } as Folder;

  // ---- sections from notes --------------------------------------------------
  interface SectionDraft { title: string; content: string; sourcePath: string }
  const sections: SectionDraft[] = [];
  const sectionIndexByPath = new Map<string, number>();
  for (const path of notePaths) {
    const raw = await byPath.get(path)!.blob.text();
    const { title: fmTitle, body } = stripFrontmatter(raw);
    const manifestTitle = manifest?.notes?.find(n => (normalizePackPath(n.file) || n.file) === path)?.title;
    const fallback = path.split('/').pop()!.replace(/\.[a-z0-9]+$/i, '');
    sectionIndexByPath.set(path, sections.length);
    sections.push({ title: (manifestTitle || fmTitle || titleFromText(body, fallback)).slice(0, 200), content: body, sourcePath: path });
    imported.push(path);
  }

  // ---- visuals ---------------------------------------------------------------
  const unplacedVisuals: string[] = [];
  const appendMarker = (afterPath: string | undefined, marker: string) => {
    const idx = afterPath ? sectionIndexByPath.get(afterPath) : undefined;
    if (idx === undefined) { unplacedVisuals.push(marker); return; }
    const section = sections[idx];
    section.content = `${section.content.replace(/\s+$/, '')}\n\n${marker}\n`;
  };

  const consumed = new Set<string>(['pack.json', ...notePaths]);
  const pendingVisuals: PendingPackVisual[] = [];
  const codeBlocks: string[] = [];
  const codeFiles = new Set<string>();
  const appendCodeBlock = async (
    spec: { file: string; language?: string; title?: string },
    entry: PackEntryFile,
  ) => {
    if (codeFiles.has(spec.file)) return;
    codeFiles.add(spec.file);
    let text = await entry.blob.text().catch(() => '');
    if (text.length > MAX_CODE_CHARS) {
      text = `${text.slice(0, MAX_CODE_CHARS)}\n… (truncated at 200 KB for display — see the file inside the ZIP)`;
    }
    const language = spec.language || classifyByName(spec.file, entry.blob.type)?.language || extensionOf(spec.file) || 'text';
    codeBlocks.push(fencedCodeBlock(text, language, spec.title || ''));
    consumed.add(spec.file);
    imported.push(spec.file);
  };
  for (const spec of visualSpecs) {
    const entry = byPath.get(spec.file);
    if (!entry) { skipped.push({ path: spec.file, reason: 'Listed in pack.json but missing from the ZIP' }); continue; }
    consumed.add(spec.file);
    const ownerDir = ownerDirOf(spec.file);
    const folderDir = visualFolderEntry.has(ownerDir) ? ownerDir : null;
    const classified = folderDir !== null ? null : classifyByName(spec.file, entry.blob.type);
    if (folderDir === null && !classified) { skipped.push({ path: spec.file, reason: 'Unsupported visual type' }); continue; }
    if (folderDir === null && classified!.sourceKind === 'code') {
      // Non-browser languages are still useful study material. Preserve them
      // as readable source rather than silently dropping the file.
      await appendCodeBlock({ file: spec.file, language: classified!.language, title: spec.title }, entry);
      continue;
    }
    try {
      if (folderDir !== null || classified!.sourceKind === 'image' || classified!.runnable) {
        // Raster diagrams/graphs and bundled multi-file folders ride the
        // unified visual viewer in packs (single uploads still use the
        // classic image pipeline). Registration is deferred to the caller
        // (after the note save succeeds).
        const prepared = folderDir !== null
          ? await bundleVisualFolder(
            allPaths.filter(p => ownerDirOf(p) === folderDir).map(p => ({
              path: folderDir ? p.slice(folderDir.length + 1) : p,
              blob: byPath.get(p)!.blob,
            })),
            spec.title,
            { runtime: opts.projectRuntime },
          )
          : await prepareVisualBlob({ file: entry.blob, filename: spec.file, title: spec.title, kindHint: (spec.kind as VisualKind) || undefined });
        const id = await computeVisualId(prepared.blob, prepared.ext);
        pendingVisuals.push({ id, prepared, filename: spec.file });
        appendMarker(spec.after ? (normalizePackPath(spec.after) || spec.after) : undefined, `[pk-visual](${id}) @@center:large@@`);
      } else {
        skipped.push({ path: spec.file, reason: 'Not a browser-runnable visual (use .html/.svg/.js/.css/.json or an image)' });
        continue;
      }
      imported.push(spec.file);
    } catch (err: any) {
      skipped.push({ path: spec.file, reason: err?.message || 'Could not import this visual' });
    }
  }
  for (const p of allPaths) {
    if (!consumed.has(p) && isSiblingInVisualFolder(p)) { consumed.add(p); imported.push(p); }
  }

  // ---- code section ------------------------------------------------------------
  for (const spec of codeSpecs) {
    const entry = byPath.get(spec.file);
    if (!entry) { skipped.push({ path: spec.file, reason: 'Listed in pack.json but missing from the ZIP' }); continue; }
    await appendCodeBlock(spec, entry);
  }

  if (unplacedVisuals.length) {
    sections.push({
      title: 'Visuals & Simulations',
      content: unplacedVisuals.join('\n\n'),
      sourcePath: '__visuals__',
    });
  }
  if (codeBlocks.length) {
    sections.push({ title: 'Source code', content: codeBlocks.join('\n\n'), sourcePath: '__code__' });
  }
  if (!sections.length) sections.push({ title: 'Introduction', content: '', sourcePath: '__empty__' });

  for (const path of allPaths) {
    if (!consumed.has(path)) skipped.push({ path, reason: 'Not referenced by the pack (ignored)' });
  }

  const note: Note = {
    id: `note_${makeId()}`,
    folderId: folder.id,
    title: packTitle.slice(0, 300),
    sections: sections.map(section => ({
      id: `s_${makeId()}`,
      title: section.title,
      content: section.content,
    })),
    createdAt: now,
    updatedAt: now,
    isImported: true,
    isLocalOnly: true,
  } as Note;

  return { folder, createdFolder: !existing, note, imported, skipped, pendingVisuals, pendingImages: [] };
}

