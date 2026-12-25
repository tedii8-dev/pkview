/** Import zencards-deck v2 ZIPs as ordinary, editable Pk-Note notes. */
import JSZip from 'jszip';
import type { Folder, Note } from '../supabase';

/** Local copy of the pack path rule, kept dependency-free to avoid a cycle. */
function normalizePackPath(raw: string): string | null {
  const slashed = (raw || '').replace(/\\/g, '/');
  if (!slashed || slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) return null;
  const parts = slashed.split('/').filter(part => part !== '' && part !== '.');
  if (parts.some(part => part === '..')) return null;
  return parts.join('/');
}

export interface DeckEntryFile { path: string; blob: Blob }
export interface PendingDeckImage { blob: Blob; filename: string; dataUrl: string }

export interface DeckImportOptions {
  destinationParentId: string | null;
  destinationLevel: number;
  existingFolders: Folder[];
  makeId?: () => string;
  now?: number;
}

export interface DeckImportPlan {
  folder: Folder;
  createdFolder: boolean;
  note: Note;
  imported: string[];
  skipped: { path: string; reason: string }[];
  pendingVisuals: [];
  pendingImages: PendingDeckImage[];
}

interface DeckCard {
  cardName?: unknown;
  frontImageFile?: unknown;
  backImageFile?: unknown;
  frontText?: unknown;
  backText?: unknown;
  text?: unknown;
  front?: unknown;
  back?: unknown;
}
interface DeckManifest {
  type?: unknown;
  version?: unknown;
  deckName?: unknown;
  cards?: unknown;
}

const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function parseManifest(value: string): DeckManifest | null {
  try {
    const parsed = JSON.parse(value);
    return object(parsed) ? parsed as DeckManifest : null;
  } catch {
    // A trailing comma is a common export/AI-editing mistake. This is data-only
    // parsing; no deck-provided function or script is ever evaluated.
    try {
      const parsed = JSON.parse(value.replace(/,\s*([}\]])/g, '$1'));
      return object(parsed) ? parsed as DeckManifest : null;
    } catch { return null; }
  }
}

async function findDeck(entries: DeckEntryFile[]): Promise<{ path: string; manifest: DeckManifest } | null> {
  const candidates = entries.filter(entry => normalizePackPath(entry.path) === 'deck.json' || /(?:^|\/)deck\.json$/i.test(entry.path));
  let fallback: { path: string; manifest: DeckManifest } | null = null;
  for (const entry of candidates) {
    const path = normalizePackPath(entry.path);
    if (!path) continue;
    const manifest = parseManifest(await entry.blob.text());
    if (!manifest) continue;
    // An archive can contain an unrelated deck.json alongside the actual
    // zencards manifest. Prefer the recognizable deck without changing the
    // ordinary study-pack fallback behavior.
    if (manifest.type === 'zencards-deck') return { path, manifest };
    if (!fallback) fallback = { path, manifest };
  }
  return fallback;
}

/** True only for a recognizable zencards deck, not an arbitrary data file. */
export async function isZenCardsDeckZip(file: Blob): Promise<boolean> {
  try {
    const zip = await JSZip.loadAsync(file);
    // Detection must not inflate every image in an archive. Only the small
    // manifest candidates are read; planDeckImport performs the full validated
    // extraction after the archive limits have been checked by its caller.
    const candidates = Object.values(zip.files).filter(entry =>
      !entry.dir && (entry.name === 'deck.json' || /(?:^|\/)deck\.json$/i.test(entry.name)),
    );
    for (const entry of candidates) {
      const declaredSize = (entry as any)._data?.uncompressedSize;
      if (typeof declaredSize === 'number' && declaredSize > 1024 * 1024) continue;
      const raw = await entry.async('string');
      if (raw.length > 1024 * 1024) continue;
      const manifest = parseManifest(raw);
      if (manifest?.type === 'zencards-deck') return true;
    }
    return false;
  } catch { return false; }
}

function imageExtension(path: string): string {
  return (path.split('.').pop() || '').toLowerCase();
}

function imageMime(blob: Blob, path: string): string | null {
  const declared = (blob.type || '').toLowerCase().split(';')[0].trim();
  if (declared.startsWith('image/')) return declared;
  const ext = imageExtension(path);
  return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' } as Record<string, string>)[ext] || null;
}

function markdownAlt(value: string): string {
  return value.replace(/[\\[\]\r\n]/g, ' ').trim() || 'Card image';
}

async function blobDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  if (typeof btoa === 'function') return `data:${blob.type};base64,${btoa(binary)}`;
  const reader = new FileReader();
  return new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not encode deck image'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Plan a deck without writing anything. The caller migrates the embedded image
 * data URLs through sanitizeContentImages before committing the note, which
 * puts the images in the normal media vault and backup format.
 */
export async function planDeckImport(
  input: DeckEntryFile[],
  opts: DeckImportOptions,
): Promise<DeckImportPlan | null> {
  const entries = new Map<string, DeckEntryFile>();
  const skipped: { path: string; reason: string }[] = [];
  for (const entry of input) {
    const path = normalizePackPath(entry.path);
    if (!path) { skipped.push({ path: entry.path, reason: 'Unsafe path rejected' }); continue; }
    if (!entries.has(path)) entries.set(path, { ...entry, path });
  }
  const deck = await findDeck([...entries.values()]);
  if (!deck || deck.manifest.type !== 'zencards-deck') return null;
  if (deck.manifest.version !== 2) throw new Error(`Unsupported zencards deck version ${String(deck.manifest.version)}; version 2 is supported.`);
  if (!Array.isArray(deck.manifest.cards) || !deck.manifest.cards.length) throw new Error('This zencards deck has no cards.');
  if (deck.manifest.cards.length > 500) throw new Error('A deck can contain at most 500 cards.');

  const makeId = opts.makeId || (() => crypto.randomUUID());
  const now = opts.now ?? Date.now();
  const deckName = text(deck.manifest.deckName, 'Card Deck').trim().slice(0, 300) || 'Card Deck';
  const existing = opts.existingFolders.find(folder => folder.name.toLowerCase() === deckName.toLowerCase()
    && (folder.parentId || null) === (opts.destinationParentId || null));
  const folder: Folder = existing || {
    id: `folder_${makeId()}`, name: deckName.slice(0, 200), parentId: opts.destinationParentId,
    level: opts.destinationLevel, createdAt: now, updatedAt: now,
  } as Folder;

  const imported = [deck.path];
  const pendingImages: PendingDeckImage[] = [];
  const imageIds = new Map<string, string>();
  const sections: { title: string; content: string }[] = [];
  const consumed = new Set<string>([deck.path]);

  for (let index = 0; index < deck.manifest.cards.length; index++) {
    const raw = deck.manifest.cards[index];
    if (!object(raw)) throw new Error(`Card ${index + 1} is not a valid card object.`);
    const card = raw as DeckCard;
    const title = text(card.cardName, `Card ${index + 1}`).trim().slice(0, 200) || `Card ${index + 1}`;
    const parts: string[] = [];
    for (const side of ['front', 'back'] as const) {
      const imageValue = side === 'front' ? card.frontImageFile : card.backImageFile;
      const sideText = text(side === 'front' ? card.frontText ?? card.front : card.backText ?? card.back,
        side === 'front' ? text(card.text) : '');
      if (imageValue != null) {
        if (typeof imageValue !== 'string') throw new Error(`${title} ${side} image path is not a string.`);
        const path = normalizePackPath(imageValue);
        if (!path) throw new Error(`${title} ${side} image has an unsafe path.`);
        const image = entries.get(path);
        if (!image) throw new Error(`${title} ${side} image is missing from the ZIP: ${path}`);
        const mime = imageMime(image.blob, path);
        if (!mime) throw new Error(`${title} ${side} image must be a PNG, JPEG, WebP or GIF.`);
        const normalizedBlob = new Blob([image.blob], { type: mime });
        const dataUrl = await blobDataUrl(normalizedBlob);
        if (!imageIds.has(path)) {
          imageIds.set(path, path);
          pendingImages.push({ blob: normalizedBlob, filename: path, dataUrl });
        }
        parts.push(`### ${side === 'front' ? 'Front' : 'Back'}\n\n![${markdownAlt(`${title} ${side}`)}](${dataUrl}) @@center:large@@`);
        imported.push(path); consumed.add(path);
      } else if (sideText.trim()) {
        parts.push(`### ${side === 'front' ? 'Front' : 'Back'}\n\n${sideText.trim()}`);
      }
    }
    if (!parts.length) parts.push(`_${title} has no front or back content._`);
    sections.push({ title, content: parts.join('\n\n') });
  }

  for (const path of entries.keys()) if (!consumed.has(path)) skipped.push({ path, reason: 'Not referenced by the deck (ignored)' });
  const note: Note = {
    id: `note_${makeId()}`, folderId: folder.id, title: deckName,
    sections: sections.map(section => ({ id: `s_${makeId()}`, title: section.title, content: section.content })),
    createdAt: now, updatedAt: now, isImported: true, isLocalOnly: true,
  } as Note;
  return { folder, createdFolder: !existing, note, imported, skipped, pendingVisuals: [], pendingImages };
}
