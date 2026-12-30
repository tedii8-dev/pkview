import type { Note, Folder } from '../supabase';
import { getMediaReferences } from './mediaPromotion';
import { dataUrlToBlob } from '../utils/mediaStore';
import { dataUrlToBlobGeneral } from './visualsStore';
import { getVisualReferences, isVisualId } from './visualMarker';
export interface VaultVisual { mime: string; kind: string; title: string; dataUrl: string; sourceKind?: string; filename?: string; sourceText?: string }
export interface VaultBackup { format: 'uninote-vault'; version: 2 | 3; exportedAt: number; notes: Note[]; folders: Folder[]; media: Record<string, string>; visuals?: Record<string, VaultVisual> }
export interface ImportPlan { notes: Note[]; folders: Folder[]; media: Record<string, string>; visuals: Record<string, VaultVisual> }

const ARCHIVED_BLOB_LIMIT = 25 * 1024 * 1024;

/** Avoid allocating a second, decoded copy of an obviously oversized base64
 * entry. The exact Blob size is still checked after decoding below. */
function rejectOversizedBase64(dataUrl: string, label: string): void {
  const comma = dataUrl.indexOf(',');
  if (comma < 0 || !/;base64,/i.test(dataUrl.slice(0, comma))) return;
  let payloadLength = 0;
  // Scan in place instead of creating a whitespace-stripped copy of a potentially
  // hundreds-of-megabytes string. Malformed input is left to the decoder below.
  for (let i = comma + 1; i < dataUrl.length; i++) {
    const code = dataUrl.charCodeAt(i);
    if (code === 32 || (code >= 9 && code <= 13)) continue;
    const valid = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57) || code === 43 || code === 47 || code === 61;
    if (!valid) return;
    payloadLength++;
  }
  if (payloadLength && Math.floor(payloadLength * 3 / 4) > ARCHIVED_BLOB_LIMIT + 3) {
    throw new Error(`${label} exceeds 25 MB`);
  }
}

const object = (value: any) => value && typeof value === 'object' && !Array.isArray(value);
const string = (value: any, fallback: string) => typeof value === 'string' ? value : fallback;
const timestamp = (value: any, fallback: number) => {
  if (value == null) return fallback;
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (object(value) && typeof value.seconds === 'number' && Number.isFinite(value.seconds) && (value.nanoseconds == null || Number.isInteger(value.nanoseconds) && value.nanoseconds >= 0 && value.nanoseconds < 1e9)) return { seconds: value.seconds, nanoseconds: value.nanoseconds || 0 };
  throw new Error('Invalid backup timestamp');
};
/** Validate the entire document before committing any notes. Every source identity is remapped. */
export function planVaultImport(input: unknown, destination: string, makeId: () => string = () => crypto.randomUUID(), now = Date.now()): ImportPlan {
  const notes: any[] = []; const folders: any[] = []; const media: Record<string, string> = {}; const visuals: Record<string, VaultVisual> = {};
  const addNote = (note: any, folderId?: string) => { if (notes.length >= 2000) throw new Error('Backup exceeds 2,000 notes'); if (!object(note)) throw new Error('Invalid note record'); notes.push({ ...note, folderId: folderId ?? note.folderId }); };
  const addFolders = (items: any[], parentId?: string, depth = 0) => {
    if (depth > 50) throw new Error('Folder nesting exceeds 50 levels');
    for (const folder of items) {
      if (folders.length >= 2000) throw new Error('Backup exceeds 2,000 folders');
      if (!object(folder) || folder.id != null && typeof folder.id !== 'string' || folder.parentId != null && typeof folder.parentId !== 'string') throw new Error('Invalid folder record');
      const id = string(folder.id, `source_folder_${folders.length}`);
      folders.push({ ...folder, id, parentId: parentId ?? folder.parentId ?? null });
      if (folder.notes != null) { if (!Array.isArray(folder.notes)) throw new Error('Invalid folder notes'); folder.notes.forEach((note: any) => addNote(note, id)); }
      const children = folder.folders ?? folder.children;
      if (children != null) { if (!Array.isArray(children)) throw new Error('Invalid subfolders'); addFolders(children, id, depth + 1); }
    }
  };
  if (Array.isArray(input)) input.forEach(note => addNote(note));
  else if (object(input)) {
    const data = input as any;
    if (data.version != null && data.format === 'uninote-vault' && data.version !== 2 && data.version !== 3) throw new Error('Unsupported backup version');
    if (data.notes != null || data.folders != null) {
      if (data.notes != null && !Array.isArray(data.notes) || data.folders != null && !Array.isArray(data.folders)) throw new Error('Invalid vault collections');
      (data.notes || []).forEach((note: any) => addNote(note)); addFolders(data.folders || []);
    } else addNote(data);
    if (data.media != null) {
      if (!object(data.media)) throw new Error('Invalid media archive');
      for (const [id, value] of Object.entries(data.media)) {
        if (!/^media_[a-zA-Z0-9._-]+$/.test(id) || typeof value !== 'string') throw new Error('Invalid media archive entry');
        rejectOversizedBase64(value, 'Archived image');
        const blob = dataUrlToBlob(value);
        if (blob.size > ARCHIVED_BLOB_LIMIT) throw new Error('Archived image exceeds 25 MB');
        media[id] = value;
      }
    }
    if (data.visuals != null) {
      if (!object(data.visuals)) throw new Error('Invalid visuals archive');
      const allowedMimes = new Set(['text/html', 'image/svg+xml', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
      for (const [id, value] of Object.entries(data.visuals as Record<string, any>)) {
        if (!isVisualId(id) || !object(value) || typeof value.dataUrl !== 'string') throw new Error('Invalid visuals archive entry');
        const mime = typeof value.mime === 'string' ? value.mime.toLowerCase() : '';
        const kind = typeof value.kind === 'string' ? value.kind : 'diagram';
        if (!allowedMimes.has(mime) || !['simulation', 'diagram', 'graph'].includes(kind)) throw new Error('Invalid visuals archive entry');
        rejectOversizedBase64(value.dataUrl, 'Archived visual');
        const { blob } = dataUrlToBlobGeneral(value.dataUrl);
        if (blob.size > ARCHIVED_BLOB_LIMIT) throw new Error('Archived visual exceeds 25 MB');
        const allowedSources = new Set(['html', 'svg', 'js', 'css', 'json', 'image', 'code']);
        const sourceKind = typeof value.sourceKind === 'string' && allowedSources.has(value.sourceKind) ? value.sourceKind : undefined;
        visuals[id.toLowerCase()] = {
          mime, kind, title: string(value.title, 'Visual').slice(0, 200), dataUrl: value.dataUrl,
          ...(sourceKind ? { sourceKind } : {}),
          ...(typeof value.filename === 'string' ? { filename: value.filename.slice(0, 260) } : {}),
          ...(typeof value.sourceText === 'string' ? { sourceText: value.sourceText.slice(0, 2_000_000) } : {}),
        };
      }
    }
  } else throw new Error('Expected a note, note array or vault backup');
  if (notes.length > 2000 || folders.length > 2000) throw new Error('Backup exceeds 2,000 notes or folders');
  if (!notes.length && !folders.length) throw new Error('Backup is empty');
  const folderMap = new Map<string, string>(); const sourceFolders = new Map<string, any>();
  for (const folder of folders) {
    if (folderMap.has(folder.id)) throw new Error('Duplicate folder ID');
    folderMap.set(folder.id, `folder_${makeId()}`); sourceFolders.set(folder.id, folder);
  }
  const importedFolders = folders.map(folder => {
    let parent = folder.parentId; let level = 0; const visited = new Set<string>([folder.id]);
    while (parent && sourceFolders.has(parent)) {
      if (visited.has(parent)) throw new Error('Backup contains a folder cycle');
      visited.add(parent); level++; parent = sourceFolders.get(parent).parentId;
    }
    return { id: folderMap.get(folder.id)!, name: string(folder.name, 'Imported Folder').slice(0, 200), parentId: folderMap.get(folder.parentId) || null, level, createdAt: timestamp(folder.createdAt, now), updatedAt: timestamp(folder.updatedAt, now) };
  });
  const noteIds = new Set<string>();
  const importedNotes = notes.map(note => {
    if (note.id != null) { if (typeof note.id !== 'string' || noteIds.has(note.id)) throw new Error('Invalid or duplicate note ID'); noteIds.add(note.id); }
    const sections = note.sections ?? note.sectionsArray ?? (typeof note.content === 'string' ? [{ title: 'Introduction', content: note.content }] : null);
    if (!Array.isArray(sections) || !sections.length || sections.length > 500) throw new Error('Each note must contain 1–500 sections');
    const sectionIds = new Set<string>();
    return { id: `note_${makeId()}`, folderId: folderMap.get(note.folderId) || destination, title: string(note.title ?? note.name, 'Imported Note').slice(0, 300), createdAt: timestamp(note.createdAt, now), updatedAt: timestamp(note.updatedAt, now), isImported: true, isLocalOnly: true,
      sections: sections.map((section: any, index: number) => {
        if (!object(section) || typeof section.content !== 'string') throw new Error('Invalid section content');
        const id = string(section.id, `s_${index}`); if (sectionIds.has(id)) throw new Error('Duplicate section ID'); sectionIds.add(id);
        return { id, title: string(section.title, `Section ${index + 1}`), content: section.content };
      }) } as Note;
  });
  return { notes: importedNotes, folders: importedFolders, media, visuals };
}
export async function createVaultBackup(
  notes: Note[], folders: Folder[],
  readBlob: (id: string) => Promise<Blob | null>,
  readVisual?: (id: string) => Promise<{ blob: Blob; kind: string; title: string; mime: string; sourceKind?: string; filename?: string; sourceText?: string } | null>,
): Promise<VaultBackup> {
  const media: Record<string, string> = {};
  const visuals: Record<string, VaultVisual> = {};
  let bytes = new TextEncoder().encode(JSON.stringify({ notes, folders })).length;
  for (const id of new Set(notes.flatMap(note => note.sections.flatMap(section => getMediaReferences(section.content))))) {
    const blob = await readBlob(id); if (!blob) throw new Error(`Cannot export missing image ${id}; restore it before backing up.`);
    bytes += Math.ceil(blob.size / 3) * 4 + id.length + blob.type.length + 64;
    if (bytes > 50 * 1024 * 1024 - 1024) throw new Error('Portable backup exceeds 50 MB. Export fewer notes or individual sections instead.');
    media[id] = await blobDataUrl(blob);
  }
  const visualIds = new Set(notes.flatMap(note => note.sections.flatMap(section => getVisualReferences(section.content))));
  if (visualIds.size && !readVisual) throw new Error('This backup includes code visuals, which need the visuals vault reader.');
  for (const id of visualIds) {
    const rec = await readVisual!(id);
    if (!rec) throw new Error(`Cannot export missing visual ${id}; restore it before backing up.`);
    const mime = (rec.blob.type || rec.mime || 'application/octet-stream').toLowerCase();
    bytes += Math.ceil(rec.blob.size / 3) * 4 + id.length + mime.length + 128;
    if (bytes > 50 * 1024 * 1024 - 1024) throw new Error('Portable backup exceeds 50 MB. Export fewer notes or individual sections instead.');
    visuals[id] = { mime, kind: rec.kind || 'diagram', title: rec.title || 'Visual', dataUrl: await blobDataUrl(rec.blob, mime), ...(rec.sourceKind ? { sourceKind: rec.sourceKind } : {}), ...(rec.filename ? { filename: rec.filename } : {}), ...(rec.sourceText ? { sourceText: rec.sourceText } : {}) };
  }
  const hasVisuals = Object.keys(visuals).length > 0;
  return { format: 'uninote-vault', version: hasVisuals ? 3 : 2, exportedAt: Date.now(), notes: structuredClone(notes), folders: structuredClone(folders), media, ...(hasVisuals ? { visuals } : {}) };
}
export async function blobDataUrl(blob: Blob, declaredMime?: string): Promise<string> {
  const mime = (declaredMime || blob.type || 'application/octet-stream').toLowerCase();
  // Read bytes without assuming Blob.arrayBuffer/FileReader realm support:
  // prefer arrayBuffer, fall back to FileReader, then to Response.
  let bytes: Uint8Array | null = null;
  if (typeof (blob as any).arrayBuffer === 'function') {
    try { bytes = new Uint8Array(await blob.arrayBuffer()); } catch { bytes = null; }
  }
  if (!bytes) {
    bytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error || new Error('Could not encode backup data'));
      try { reader.readAsArrayBuffer(blob); } catch (err) { reject(err); }
    }).catch(async () => new Uint8Array(await new Response(blob as unknown as BodyInit).arrayBuffer()));
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:${mime};base64,${btoa(binary)}`;
}
export function backupMarkdown(backup: VaultBackup): string {
  return backup.notes.map(note => `# ${note.title}\n\n` + note.sections.map(section => `## ${section.title}\n\n${section.content.replace(/(^|[\s(])(media_[a-zA-Z0-9._-]+)(?=[\s)"']|$)/gm, (_, prefix, id) => prefix + (backup.media[id] || id)).replace(/visual_[a-f0-9]{64}\.[a-z0-9]+/gi, id => `[visual: ${backup.visuals?.[id.toLowerCase()]?.title || id}]`)}`).join('\n\n')).join('\n\n---\n\n');
}
export function downloadFile(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.replace(/[\\/:*?"<>|]/g, '_');
  // Some browsers ignore clicks on anchors that are not in the document.
  document.body.appendChild(link);
  try { link.click(); } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
