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
import { bundleVisualFolder } from './visualBundle';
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
   *  only after the folder+note save succeeds (no orphaned blobs). */
  pendingVisuals: PendingPackVisual[];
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
  if (!slashed || slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) return null;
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

export async function planPackImport(
  entries: PackEntryFile[],
  opts: {
    destinationParentId: string | null;
    destinationLevel: number;
    existingFolders: Folder[];
    makeId?: () => string;
    now?: number;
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

  // Detect multi-file simulation folders (visuals/<name>/index.html + siblings).
  // They become ONE bundled visual instead of separate note embeds/code blocks.
  const visualFolderEntry = new Map<string, string>();
  for (const p of allPaths) {
    if (!p.startsWith('visuals/') || !/\.html?$/i.test(p)) continue;
    const parts = p.split('/');
    if (parts.length < 3) continue;
    const dir = parts.slice(0, 2).join('/');
    const prev = visualFolderEntry.get(dir);
    if (!prev || (/^index\.html?$/i.test(p) && !/^index\.html?$/i.test(prev))
      || ((/^index\.html?$/i.test(p) === /^index\.html?$/i.test(prev)) && p.localeCompare(prev) < 0)) {
      visualFolderEntry.set(dir, p);
    }
  }
  const isSiblingInVisualFolder = (p: string) => {
    const dir = p.split('/').slice(0, 2).join('/');
    return visualFolderEntry.has(dir) && visualFolderEntry.get(dir) !== p && p.startsWith(`${dir}/`);
  };

  const visualSpecs: PackManifestVisual[] = (manifest?.visuals?.length
    ? manifest.visuals.map(v => ({ ...v, file: normalizePackPath(v.file) || v.file }))
    : allPaths.filter(p => p.startsWith('visuals/')).sort(naturalCompare).map(file => ({ file })))
    .map(spec => ({ ...spec, file: visualFolderEntry.get(spec.file.split('/').slice(0, 2).join('/')) || spec.file }))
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
  for (const spec of visualSpecs) {
    const entry = byPath.get(spec.file);
    if (!entry) { skipped.push({ path: spec.file, reason: 'Listed in pack.json but missing from the ZIP' }); continue; }
    consumed.add(spec.file);
    const candidateDir = spec.file.split('/').slice(0, 2).join('/');
    const folderDir = visualFolderEntry.has(candidateDir) ? candidateDir : null;
    const classified = folderDir ? null : classifyByName(spec.file, entry.blob.type);
    if (!folderDir && !classified) { skipped.push({ path: spec.file, reason: 'Unsupported visual type' }); continue; }
    try {
      if (folderDir || classified!.sourceKind === 'image' || classified!.runnable) {
        // Raster diagrams/graphs and bundled multi-file folders ride the
        // unified visual viewer in packs (single uploads still use the
        // classic image pipeline). Registration is deferred to the caller
        // (after the note save succeeds).
        const prepared = folderDir
          ? await bundleVisualFolder(
            allPaths.filter(p => p.startsWith(`${folderDir}/`)).map(p => ({ path: p.slice(folderDir.length + 1), blob: byPath.get(p)!.blob })),
            spec.title,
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
  const codeBlocks: string[] = [];
  for (const spec of codeSpecs) {
    const entry = byPath.get(spec.file);
    if (!entry) { skipped.push({ path: spec.file, reason: 'Listed in pack.json but missing from the ZIP' }); continue; }
    consumed.add(spec.file);
    let text = await entry.blob.text().catch(() => '');
    if (text.length > MAX_CODE_CHARS) {
      text = `${text.slice(0, MAX_CODE_CHARS)}\n… (truncated at 200 KB for display — see the file inside the ZIP)`;
    }
    const language = spec.language || classifyByName(spec.file, entry.blob.type)?.language || extensionOf(spec.file) || 'text';
    codeBlocks.push(fencedCodeBlock(text, language, spec.title || ''));
    imported.push(spec.file);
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

  return { folder, createdFolder: !existing, note, imported, skipped, pendingVisuals };
}

