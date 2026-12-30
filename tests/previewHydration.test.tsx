import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MarkdownPreview } from '../src/uninote/App';
import { buildVisualMarker, prepareVisualBlob } from '../src/uninote/lib/visualMarker';
import { computeVisualId, getLocalVisualMeta, registerPreparedVisual } from '../src/uninote/lib/visualsStore';

afterEach(() => cleanup());

describe('MarkdownPreview visual hydration', () => {
  it('replaces a loading placeholder when a visual resolves without a note-text edit', async () => {
    const prepared = await prepareVisualBlob({
      text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#102a43"/></svg>',
      title: 'Hydration regression',
    });
    const id = await computeVisualId(prepared.blob, 'svg');
    const content = buildVisualMarker(id, 'center', 'large');
    const { container } = render(<MarkdownPreview content={content} isEditing={false} />);

    await waitFor(() => {
      expect(container.querySelector('.visual-embed-wrapper')?.textContent).toContain('Loading visual');
    });

    // This notifies the visual revision store without changing `content`.
    await registerPreparedVisual(prepared, 'hydration.svg');

    await waitFor(() => {
      expect(container.querySelector('.visual-embed-wrapper img')).toBeTruthy();
    });
    expect(container.querySelector('.visual-embed-wrapper')?.textContent).not.toContain('Loading visual');
    expect(container.querySelector('.visual-embed-wrapper img')?.getAttribute('alt')).toBe('Hydration regression');
  });

  it('does not recreate a running simulation when another visual hydrates', async () => {
    const prepared = await prepareVisualBlob({ text: '<!doctype html><html><body><canvas></canvas></body></html>', title: 'Running simulation' });
    const id = await registerPreparedVisual(prepared, 'running.html');
    const content = buildVisualMarker(id, 'center', 'large');
    const { container } = render(<MarkdownPreview content={content} isEditing={false} />);
    await waitFor(() => expect(container.querySelector('.visual-run-btn')).toBeTruthy());
    const run = container.querySelector('.visual-run-btn') as HTMLButtonElement | null;
    expect(run).toBeTruthy();
    fireEvent.click(run!);
    const frame = container.querySelector('iframe[data-visual-id]') as HTMLIFrameElement | null;
    expect(frame).toBeTruthy();
    const source = getLocalVisualMeta(id)?.url || '';
    expect(frame?.getAttribute('src')).toBe(source);

    // A different visual notification must not replace the live iframe node.
    const other = await prepareVisualBlob({ text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>', title: 'Other visual' });
    await registerPreparedVisual(other, 'other.svg');
    await waitFor(() => expect(container.querySelector('iframe[data-visual-id]')).toBe(frame));
    expect(container.querySelector('iframe[data-visual-id]')?.getAttribute('src')).toBe(source);
  });
});
