import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('zooms and restores a diagram with the toolbar buttons', async () => {
    render(<VisualViewer visualId={id} onClose={() => undefined} />);
    await screen.findByAltText('Percentage SVG');
    const stage = screen.getByTestId('visual-gesture-stage');
    const transformed = stage.querySelector('[style*="transform"]');

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(screen.getByText('125%')).toBeTruthy());
    expect(transformed?.getAttribute('style')).toContain('scale(1.25)');

    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    await waitFor(() => expect(screen.getByText('100%')).toBeTruthy());
    expect(transformed?.getAttribute('style')).toContain('scale(1)');
  });

  it('captures pointers on the stage and supports two-finger zoom', async () => {
    render(<VisualViewer visualId={id} onClose={() => undefined} />);
    await screen.findByAltText('Percentage SVG');
    const stage = screen.getByTestId('visual-gesture-stage') as HTMLDivElement;
    const capture = vi.fn();
    stage.setPointerCapture = capture;
    stage.hasPointerCapture = vi.fn(() => false);
    stage.releasePointerCapture = vi.fn();

    fireEvent.pointerDown(stage, { pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0, button: 0 });
    fireEvent.pointerDown(stage, { pointerId: 2, pointerType: 'touch', clientX: 100, clientY: 0, button: 0 });
    fireEvent.pointerMove(stage, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 0 });

    expect(capture).toHaveBeenCalledWith(1);
    expect(capture).toHaveBeenCalledWith(2);
    expect(screen.getByText('200%')).toBeTruthy();
  });

  it('accepts touch gestures only from its own simulation iframe', async () => {
    const simulationId = `visual_${'b'.repeat(64)}.html`;
    const simulation = {
      ...record,
      id: simulationId,
      blob: new Blob(['<html><body>touch simulation</body></html>'], { type: 'text/html' }),
      kind: 'simulation' as const,
      mime: 'text/html',
      sourceKind: 'html' as const,
      title: 'Touch simulation',
    };
    vi.mocked(getLocalVisualRecord).mockResolvedValue(simulation);
    render(<VisualViewer visualId={simulationId} onClose={() => undefined} />);
    const frame = await screen.findByTitle('Touch simulation') as HTMLIFrameElement;
    expect(screen.getByRole('button', { name: 'Fixed view' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view' }));
    const send = (source: MessageEventSource | null, data: unknown) => {
      window.dispatchEvent(new MessageEvent('message', { source, data }));
    };
    const message = (type: string, pointerId: number, x: number) => ({
      __pkVisualBridge: 1, type, pointerId, x, y: 0,
    });

    // A same-shaped message from another window must not move the viewer.
    send(window, message('pointerdown', 1, 0));
    send(frame.contentWindow, message('pointerdown', 1, 0));
    send(frame.contentWindow, message('pointerdown', 2, 100));
    send(frame.contentWindow, message('pointermove', 2, 200));
    await waitFor(() => expect(screen.getByText('200%')).toBeTruthy());
  });

  it('keeps a simulation fixed until the user explicitly enables Zoom', async () => {
    const simulationId = `visual_${'e'.repeat(64)}.html`;
    vi.mocked(getLocalVisualRecord).mockResolvedValue({
      ...record,
      id: simulationId,
      blob: new Blob(['<html><body>fixed simulation</body></html>'], { type: 'text/html' }),
      kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'Fixed simulation',
    });
    render(<VisualViewer visualId={simulationId} onClose={() => undefined} />);
    const frame = await screen.findByTitle('Fixed simulation') as HTMLIFrameElement;
    const stage = screen.getByTestId('visual-gesture-stage');
    const transformed = stage.querySelector('[style*="transform"]');
    const send = (type: string, pointerId: number, x: number) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { __pkVisualBridge: 1, type, pointerId, x, y: 0 },
    }));

    expect(screen.getByRole('button', { name: 'Fixed view' }).getAttribute('aria-pressed')).toBe('true');
    expect(stage.classList.contains('touch-auto')).toBe(true);
    send('pointerdown', 1, 0);
    send('pointerdown', 2, 100);
    send('pointermove', 2, 200);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByText('200%')).toBeNull();
    expect(transformed?.getAttribute('style')).toContain('transform: none');

    fireEvent.click(screen.getByRole('button', { name: 'Zoom view' }));
    send('pointerdown', 1, 0);
    send('pointerdown', 2, 100);
    send('pointermove', 2, 200);
    await waitFor(() => expect(screen.getByText('200%')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Fixed view' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull());
    expect(transformed?.getAttribute('style')).toContain('transform: none');
  });

  it('maps transformed iframe gesture coordinates into parent pixels', async () => {
    const simulationId = `visual_${'d'.repeat(64)}.html`;
    vi.mocked(getLocalVisualRecord).mockResolvedValue({
      ...record,
      id: simulationId,
      blob: new Blob(['<html><body>coordinate test</body></html>'], { type: 'text/html' }),
      kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'Coordinate test',
    });
    render(<VisualViewer visualId={simulationId} onClose={() => undefined} />);
    const frame = await screen.findByTitle('Coordinate test') as HTMLIFrameElement;
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view' }));
    Object.defineProperty(frame, 'offsetWidth', { configurable: true, value: 100 });
    Object.defineProperty(frame, 'offsetHeight', { configurable: true, value: 50 });
    frame.getBoundingClientRect = () => ({
      left: 100, top: 50, width: 200, height: 100, right: 300, bottom: 150, x: 100, y: 50,
      toJSON: () => ({}),
    }) as DOMRect;
    const send = (type: string, x: number, y: number) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { __pkVisualBridge: 1, type, pointerId: 1, x, y },
    }));
    send('pointerdown', 0, 0);
    send('pointermove', 10, 10);
    const transformed = screen.getByTestId('visual-gesture-stage').querySelector('[style*="transform"]');
    await waitFor(() => expect(transformed?.getAttribute('style')).toContain('translate(20px, 20px)'));
  });

  it('clears an iframe pointer when capture is lost', async () => {
    const simulationId = `visual_${'c'.repeat(64)}.html`;
    vi.mocked(getLocalVisualRecord).mockResolvedValue({
      ...record,
      id: simulationId,
      blob: new Blob(['<html><body>capture test</body></html>'], { type: 'text/html' }),
      kind: 'simulation', mime: 'text/html', sourceKind: 'html', title: 'Capture test',
    });
    render(<VisualViewer visualId={simulationId} onClose={() => undefined} />);
    const frame = await screen.findByTitle('Capture test') as HTMLIFrameElement;
    fireEvent.click(screen.getByRole('button', { name: 'Zoom view' }));
    const send = (type: string, x: number) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { __pkVisualBridge: 1, type, pointerId: 1, x, y: 0 },
    }));
    send('pointerdown', 0);
    send('pointermove', 40);
    const stage = screen.getByTestId('visual-gesture-stage');
    const transformed = stage.querySelector('[style*="transform"]');
    // CSS serializers may emit either translate(x) or translate(x, 0).
    const offsetPattern = /translate\(40px(?:, 0px)?\)/;
    await waitFor(() => expect(transformed?.getAttribute('style')).toMatch(offsetPattern));

    send('lostpointercapture', 40);
    send('pointermove', 80);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(transformed?.getAttribute('style')).toMatch(offsetPattern);
  });

  it('downloads original bytes when the displayed SVG needs repair', async () => {
    const malformed = '<svg xmlns="http://w3.org" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"></svg>';
    const original = { ...record, blob: new Blob([malformed], { type: 'image/svg+xml' }) };
    vi.mocked(getLocalVisualRecord).mockResolvedValue(original);
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      render(<VisualViewer visualId={id} onClose={() => undefined} />);
      // The toolbar exists before hydration; wait for the loaded record so the
      // click cannot happen while originalRecord is still null.
      await screen.findByText('Percentage SVG');
      const button = await screen.findByRole('button', { name: 'Download original file' });
      fireEvent.click(button);
      const downloaded = createUrl.mock.calls.at(-1)?.[0] as Blob;
      expect(downloaded).toBeTruthy();
      expect(await downloaded.text()).toBe(malformed);
    } finally {
      createUrl.mockRestore();
      click.mockRestore();
    }
  });
});
