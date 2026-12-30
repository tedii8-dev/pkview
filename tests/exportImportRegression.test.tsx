import { describe, expect, it } from 'vitest';
import {
  backupMarkdown, extractMarkdownAssetArchive, planVaultImport, selectNotesForExport,
  type VaultBackup,
} from '../src/uninote/lib/vaultBackup';
import { buildVisualMarker, prepareVisualBlob } from '../src/uninote/lib/visualMarker';
import {
  getLocalVisualMeta, registerPreparedVisual,
} from '../src/uninote/lib/visualsStore';
import { renderContent } from '../src/uninote/lib/renderContent';
import { sanitizeNoteHtml } from '../src/uninote/lib/sanitizeNoteHtml';
import { attachVisualLoadFallback } from '../src/uninote/lib/visualErrorHandlers';
import type { Note } from '../src/uninote/supabase';

const makeNote = (): Note => ({
  id: 'note_scope', folderId: 'general', title: 'Scope', createdAt: 1, updatedAt: 1,
  sections: [
    { id: 's1', title: 'One', content: 'FIRST_SECTION' },
    { id: 's2', title: 'Two', content: 'SECOND_SECTION' },
  ],
});

describe('export scope and portable Markdown', () => {
  it('exports the whole snapshot by default and only the requested section on request', () => {
    const note = makeNote();
    expect(selectNotesForExport([note], 1, false)[0].sections).toHaveLength(2);
    const current = selectNotesForExport([note], 1, true)[0];
    expect(current.sections).toHaveLength(1);
    expect(current.sections[0].content).toBe('SECOND_SECTION');
    expect(note.sections).toHaveLength(2);
    expect(() => selectNotesForExport([note], 4, true)).toThrow(/does not contain/);
  });

  it('keeps Markdown content and restores referenced media and visuals from its manifest', () => {
    const visualId = `visual_${'a'.repeat(64)}.html`;
    const mediaId = 'media_test.png';
    const marker = buildVisualMarker(visualId, 'center', 'large');
    const backup: VaultBackup = {
      format: 'uninote-vault', version: 3, exportedAt: 1,
      notes: [{
        ...makeNote(),
        sections: [
          { id: 's1', title: 'One', content: 'FIRST_SECTION' },
          { id: 's2', title: 'Two', content: `SECOND_SECTION\n\n![pixel](${mediaId})\n\n${marker}` },
        ],
      }],
      folders: [],
      media: { [mediaId]: 'data:image/png;base64,aGVsbG8=' },
      visuals: {
        [visualId]: {
          mime: 'text/html', kind: 'simulation', title: 'A --> <unsafe> title',
          dataUrl: 'data:text/html;base64,PGh0bWw+PC9odG1sPg==', sourceKind: 'html',
        },
      },
    };
    const markdown = backupMarkdown(backup);
    expect(markdown).toContain('FIRST_SECTION');
    expect(markdown).toContain('SECOND_SECTION');
    expect(markdown).toContain(marker);
    expect(markdown).toContain(mediaId);
    expect(markdown).not.toContain('[visual:');
    expect(markdown).toContain('\n\n');

    const extracted = extractMarkdownAssetArchive(markdown);
    expect(extracted).toBeTruthy();
    expect(extracted!.content).toContain('FIRST_SECTION');
    expect(extracted!.content).toContain(marker);
    expect(extracted!.content).not.toContain('pk-note-assets');
    expect(extracted!.media[mediaId]).toBe(backup.media[mediaId]);
    expect(extracted!.visuals[visualId].title).toBe('A --> <unsafe> title');

    expect(extracted!.notes).toHaveLength(1);
    expect(extracted!.notes![0].title).toBe('Scope');
    expect(extracted!.notes![0].sections.map(section => section.content)).toEqual([
      'FIRST_SECTION',
      `SECOND_SECTION\n\n![pixel](${mediaId})\n\n${marker}`,
    ]);
    const plan = planVaultImport({
      notes: extracted!.notes, folders: extracted!.folders,
      media: extracted!.media, visuals: extracted!.visuals,
    }, 'destination', () => 'import-id', 1);
    expect(plan.notes[0].title).toBe('Scope');
    expect(plan.notes[0].sections[1].content).toContain(marker);
    expect(plan.media[mediaId]).toBe(backup.media[mediaId]);
    expect(plan.visuals[visualId].dataUrl).toBe(backup.visuals![visualId].dataUrl);
  });

  it('restores multiple notes, folders, and exact section boundaries', () => {
    const first = makeNote();
    const second = {
      ...makeNote(), id: 'note_second', title: 'Second note', folderId: 'folder_a',
      sections: [{ id: 's_second', title: 'Only section', content: '# literal heading\n\nSECOND_NOTE_BODY' }],
    };
    const backup: VaultBackup = {
      format: 'uninote-vault', version: 2, exportedAt: 1,
      notes: [{ ...first, folderId: 'folder_a' }, second], media: {},
      folders: [{ id: 'folder_a', name: 'Folder A', parentId: null, level: 0, createdAt: 1, updatedAt: 1 }],
    };
    const extracted = extractMarkdownAssetArchive(backupMarkdown(backup));
    expect(extracted!.notes!.map(note => note.title)).toEqual(['Scope', 'Second note']);
    expect(extracted!.notes![0].sections.map(section => section.content)).toEqual(['FIRST_SECTION', 'SECOND_SECTION']);
    expect(extracted!.notes![1].sections[0].content).toBe('# literal heading\n\nSECOND_NOTE_BODY');
    expect(extracted!.folders![0].name).toBe('Folder A');
    const plan = planVaultImport({ notes: extracted!.notes, folders: extracted!.folders, media: {}, visuals: {} }, 'destination', () => 'import-id', 1);
    expect(plan.notes).toHaveLength(2);
    expect(plan.folders).toHaveLength(1);
    expect(plan.notes[1].sections[0].content).toBe('# literal heading\n\nSECOND_NOTE_BODY');

    const edited = extractMarkdownAssetArchive(backupMarkdown(backup).replace('FIRST_SECTION', 'EDITED_SECTION'));
    expect(edited!.notes).toBeUndefined();
    expect(edited!.content).toContain('EDITED_SECTION');
    expect(edited!.folders).toBeUndefined();

    const crlf = extractMarkdownAssetArchive(backupMarkdown(backup).replace(/\n/g, '\r\n'));
    expect(crlf!.notes).toBeUndefined();
    expect(crlf!.content).toContain('SECOND_NOTE_BODY');
    expect(crlf!.content).not.toContain('pk-note-assets');
  });

  it('leaves ordinary Markdown untouched', () => {
    const input = '# A note\n\nJust text.';
    expect(extractMarkdownAssetArchive(input)).toBeNull();
  });
});

describe('simulation hydration and deferred playback regressions', () => {
  it('sanitizes a lazy iframe as hidden with no src', async () => {
    const prepared = await prepareVisualBlob({ text: '<!doctype html><html><body>lazy</body></html>', title: 'Lazy' });
    const id = await registerPreparedVisual(prepared, 'lazy.html');
    const html = sanitizeNoteHtml(renderContent(buildVisualMarker(id)));
    expect(html).toContain('data-visual-title="Lazy"');
    const host = document.createElement('div');
    host.innerHTML = html;
    const frame = host.querySelector('iframe') as HTMLIFrameElement;
    expect(frame).toBeTruthy();
    expect(frame.hidden).toBe(true);
    expect(frame.style.display).toBe('none');
    expect(frame.getAttribute('src')).toBeNull();
    expect(frame.getAttribute('data-src')).toBe(getLocalVisualMeta(id)?.url);
  });

  it('does not start or repair an iframe on its initial empty load event', async () => {
    const prepared = await prepareVisualBlob({ text: '<!doctype html><html><body>lazy</body></html>', title: 'Lazy load' });
    const id = await registerPreparedVisual(prepared, 'lazy-load.html');
    const host = document.createElement('div');
    host.innerHTML = sanitizeNoteHtml(renderContent(buildVisualMarker(id)));
    document.body.appendChild(host);
    const frame = host.querySelector('iframe') as HTMLIFrameElement;
    const deferred = frame.getAttribute('data-src');
    const detach = attachVisualLoadFallback(host);
    frame.dispatchEvent(new Event('load', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(frame.getAttribute('src')).toBeNull();
    expect(frame.getAttribute('data-src')).toBe(deferred);
    detach();
    host.remove();
  });
});
