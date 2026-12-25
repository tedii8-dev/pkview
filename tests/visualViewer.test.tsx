import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { VisualViewer } from '../src/uninote/components/VisualViewer';
import { getLocalVisualRecord, hydrateVisuals } from '../src/uninote/lib/visualsStore';
import type { VisualRecord } from '../src/uninote/lib/visualsStore';

vi.mock('../src/uninote/lib/visualsStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/uninote/lib/visualsStore')>();
  return {
    ...actual,
    getLocalVisualRecord: vi.fn(),
    hydrateVisuals: vi.fn(),
  };
});

const id = `visual_${'a'.repeat(64)}.svg`;
const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 850 560" width="100%" height="100%">'
  + '<rect width="850" height="560" fill="#0f172a"/><circle cx="425" cy="280" r="100" fill="#38bdf8"/>'
  + '</svg>';
const record: VisualRecord = {
  id,
  blob: new Blob([source], { type: 'image/svg+xml' }),
  kind: 'diagram',
  mime: 'image/svg+xml',
  sourceKind: 'svg',
  title: 'Percentage SVG',
  createdAt: 1,
};

beforeEach(() => {
  vi.mocked(hydrateVisuals).mockResolvedValue(undefined);
  vi.mocked(getLocalVisualRecord).mockResolvedValue(record);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('VisualViewer image layout', () => {
  it('gives percentage-sized SVGs a definite, centered stage instead of a zero-sized box', async () => {
    render(<VisualViewer visualId={id} onClose={() => undefined} />);
    const image = await screen.findByAltText('Percentage SVG');
    await waitFor(() => expect(image.getAttribute('src')).toMatch(/^blob:/));

    // The old shrink-to-fit wrapper collapsed to its 2px border for this valid
    // SVG. A definite flex stage works for SVG and ordinary raster images.
    const stage = image.parentElement;
    expect(stage?.classList.contains('w-full')).toBe(true);
    expect(stage?.classList.contains('h-full')).toBe(true);
    expect(stage?.classList.contains('flex')).toBe(true);
    expect(stage?.classList.contains('items-center')).toBe(true);
    expect(stage?.classList.contains('justify-center')).toBe(true);
  });
});
