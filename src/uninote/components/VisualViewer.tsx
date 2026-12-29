import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X, ZoomIn, ZoomOut, Maximize, RefreshCw, Download, Code, Eye,
  RotateCcw,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { getLocalVisualRecord, hydrateVisuals, type VisualRecord } from '../lib/visualsStore';
import { injectVisualBridge, repairVisualBlob } from '../lib/visualMarker';

/**
 * Full-screen viewer for VS visuals: zoom (buttons / wheel / pinch),
 * drag-pan, fit/reset, fullscreen, simulation reload, source view and
 * download of the original file. Lives in a fixed overlay OUTSIDE the
 * scrolling note column, so it never fights scroll-restore or note zoom.
 */
interface VisualViewerProps {
  visualId: string | null;
  onClose: () => void;
}

type PointerId = number | string;
type PointerSample = { x: number; y: number; bridged: boolean };
type PinchState = { distance: number; center: { x: number; y: number } };
type ViewMode = 'fixed' | 'zoom';
const clampScale = (value: number) => Math.min(6, Math.max(0.25, value));
const isSimulationRecord = (record: VisualRecord | null) =>
  record?.kind === 'simulation' || record?.mime === 'text/html';

/** Convert coordinates local to a transformed iframe into parent viewport pixels. */
const iframePoint = (frame: HTMLIFrameElement, x: number, y: number) => {
  const rect = frame.getBoundingClientRect();
  const layoutWidth = frame.offsetWidth || frame.clientWidth;
  const layoutHeight = frame.offsetHeight || frame.clientHeight;
  const scaleX = layoutWidth > 0 && rect.width > 0 ? rect.width / layoutWidth : 1;
  const scaleY = layoutHeight > 0 && rect.height > 0 ? rect.height / layoutHeight : 1;
  return { x: rect.left + x * scaleX, y: rect.top + y * scaleY };
};

export const VisualViewer: React.FC<VisualViewerProps> = ({ visualId, onClose }) => (
  <AnimatePresence>
    {visualId && <VisualViewerInner key={visualId} visualId={visualId} onClose={onClose} />}
  </AnimatePresence>
);

const VisualViewerInner: React.FC<{ visualId: string; onClose: () => void }> = ({ visualId, onClose }) => {
  const [record, setRecord] = useState<VisualRecord | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('fixed');
  const isSimulation = isSimulationRecord(record);
  const [originalRecord, setOriginalRecord] = useState<VisualRecord | null>(null);
  const [failed, setFailed] = useState(false);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [showSource, setShowSource] = useState(false);
  const [sourceText, setSourceText] = useState<string | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [blobUrl, setBlobUrl] = useState('');
  const [frameState, setFrameState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [svgDiagnostic, setSvgDiagnostic] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const blobUrlRef = useRef('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef(new Map<PointerId, PointerSample>());
  const pinchRef = useRef<PinchState | null>(null);

  useEffect(() => {
    let cancelled = false;
    const id = String(visualId || '').toLowerCase();
    if (blobUrlRef.current) { URL.revokeObjectURL(blobUrlRef.current); blobUrlRef.current = ''; }
    // The outer component keys this inner component by visualId, so a new ID
    // remounts with fresh state. Avoid synchronous setState cascades here.
    // Hydrate from the cloud vault too: a visual opened on a second device
    // must resolve through the same fallback the preview uses, not fail cold.
    void hydrateVisuals(id).catch(() => undefined).then(() => getLocalVisualRecord(id)).then(async rec => {
      if (cancelled) return;
      if (!rec || rec.blob.size === 0) { setFailed(true); return; }
      // Keep the exact stored bytes for Source and Download. Repairs below are
      // only a display representation and must never replace the original.
      const original = rec;
      const repaired = await repairVisualBlob(rec.blob, rec.mime, rec.sourceKind).catch(() => null);
      if (repaired && !cancelled) rec = { ...rec, blob: repaired.blob, mime: repaired.mime, kind: repaired.kind, sourceKind: repaired.sourceKind };
      if (cancelled) return;
      // SVG/code diagrams are parsed as strict XML in <img>. A record that
      // passes DOMParser in jsdom-like environments can still be rejected by
      // Blink's stricter SVG decoder (bad xmlns, unsupported entities). Open
      // such diagrams in the same vetted sandboxed HTML frame that the preview
      // self-heal uses, instead of showing an unexplained blank viewer.
      if (rec.mime === 'image/svg+xml') {
        try {
          const source = await rec.blob.text();
          const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
          const root = parsed.documentElement;
          const svgNs = 'http://www.w3.org/2000/svg';
          if (!root || root.localName.toLowerCase() !== 'svg'
            || parsed.getElementsByTagName('parsererror').length
            || (root.namespaceURI && root.namespaceURI !== svgNs)) {
            const html = injectVisualBridge(`<!doctype html><html><head><style>html,body{margin:0;background:#0c0c0e;display:flex;align-items:center;justify-content:center;min-height:100vh}svg{max-width:100%;max-height:100vh}</style></head><body>${source}</body></html>`);
            rec = { ...rec, blob: new Blob([html], { type: 'text/html' }), mime: 'text/html', kind: 'simulation' };
          }
        } catch { /* keep the SVG record as-is */ }
      }
      if (rec.mime === 'text/html') {
        try {
          const source = await rec.blob.text();
          const display = injectVisualBridge(source);
          if (display !== source) rec = { ...rec, blob: new Blob([display], { type: 'text/html' }) };
        } catch { /* Keep the exact display Blob if it cannot be read. */ }
      }
      if (cancelled) return;
      // Create the object URL in state (never during render): a URL minted in
      // useMemo can be revoked by an effect cleanup while the DOM still uses it.
      const url = URL.createObjectURL(rec.blob);
      blobUrlRef.current = url;
      // Simulations open fixed so their own touch controls remain usable.
      // Diagrams retain the existing zoom-first experience.
      setViewMode(isSimulationRecord(rec) ? 'fixed' : 'zoom');
      setScale(1);
      setOffset({ x: 0, y: 0 });
      setOriginalRecord(original);
      setRecord(rec);
      setBlobUrl(url);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      if (blobUrlRef.current) { URL.revokeObjectURL(blobUrlRef.current); blobUrlRef.current = ''; }
    };
  }, [visualId]);

  const beginPointer = useCallback((id: PointerId, x: number, y: number, bridged: boolean) => {
    pointersRef.current.set(id, { x, y, bridged });
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
    } else if (pointersRef.current.size < 2) {
      pinchRef.current = null;
    }
  }, []);

  const movePointer = useCallback((id: PointerId, x: number, y: number) => {
    const previous = pointersRef.current.get(id);
    if (!previous) return;
    pointersRef.current.set(id, { ...previous, x, y });
    if (pointersRef.current.size >= 2) {
      const [a, b] = [...pointersRef.current.values()];
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const pinch = pinchRef.current;
      if (!pinch) {
        pinchRef.current = { distance, center };
        return;
      }
      const ratio = distance / Math.max(1, pinch.distance);
      setScale(value => clampScale(value * ratio));
      setOffset(value => ({
        x: value.x + center.x - pinch.center.x,
        y: value.y + center.y - pinch.center.y,
      }));
      pinchRef.current = { distance, center };
      return;
    }
    if (pointersRef.current.size === 1) {
      setOffset(value => ({ x: value.x + x - previous.x, y: value.y + y - previous.y }));
    }
  }, []);

  const endPointer = useCallback((id: PointerId) => {
    pointersRef.current.delete(id);
    if (pointersRef.current.size < 2) pinchRef.current = null;
  }, []);

  // Zoom gestures from inside the simulation (bridge script postMessages).
  // Only messages from OUR iframe contentWindow are honoured. Pointer messages
  // are needed because events inside a sandboxed iframe never bubble to the
  // parent stage; the iframe bridge captures the active pointer and forwards it.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      const d = e.data as {
        __pkVisualBridge?: number; type?: string; deltaY?: number; ctrlKey?: boolean;
        message?: string; pointerId?: number; x?: number; y?: number;
      } | null;
      if (!d || d.__pkVisualBridge !== 1) return;
      if (d.type === 'runtime-error' && typeof d.message === 'string') {
        setRuntimeError(d.message.slice(0, 400));
        return;
      }
      // Fixed mode is deliberately gesture-transparent: the simulation keeps
      // its own pointer, wheel and double-click behavior.
      if (viewMode === 'fixed') return;
      if (d.type === 'wheel' && Number.isFinite(d.deltaY)) {
        const delta = d.deltaY!;
        if (delta === 0) return;
        const factor = d.ctrlKey ? (delta < 0 ? 1.12 : 1 / 1.12) : (delta < 0 ? 1.08 : 1 / 1.08);
        setScale(prev => clampScale(prev * factor));
      } else if (d.type === 'dblclick') {
        setScale(prev => (prev > 1.5 ? 1 : 2));
      } else if ((d.type?.startsWith('pointer') || d.type === 'lostpointercapture')
        && Number.isFinite(d.pointerId) && Number.isFinite(d.x) && Number.isFinite(d.y)) {
        // Pointer IDs are only unique within their document. Keep iframe and
        // stage captures in separate lanes so a handoff cannot merge fingers.
        const id = `iframe:${d.pointerId}`;
        const point = iframePoint(frame, d.x!, d.y!);
        if (d.type === 'pointerdown') beginPointer(id, point.x, point.y, true);
        else if (d.type === 'pointermove') movePointer(id, point.x, point.y);
        else if (d.type === 'pointerup' || d.type === 'pointercancel' || d.type === 'lostpointercapture') endPointer(id);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [beginPointer, movePointer, endPointer, viewMode]);

  useEffect(() => {
    if (!visualId) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape while fullscreen belongs to the browser's fullscreen exit first;
      // closing the viewer at the same time feels like a glitch and loses zoom.
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          e.preventDefault();
          void document.exitFullscreen().catch(() => undefined);
          return;
        }
        onClose();
      }
      if (viewMode === 'zoom') {
        if (e.key === '+' || e.key === '=') setScale(s => Math.min(6, s * 1.2));
        if (e.key === '-') setScale(s => Math.max(0.25, s / 1.2));
        if (e.key === '0') { setScale(1); setOffset({ x: 0, y: 0 }); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visualId, onClose, viewMode]);

  // Wheel zoom (trackpad pinch arrives as wheel+ctrl in most browsers).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !visualId || viewMode === 'fixed') return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.ctrlKey ? (e.deltaY < 0 ? 1.12 : 1 / 1.12) : (e.deltaY < 0 ? 1.08 : 1 / 1.08);
      setScale(s => Math.min(6, Math.max(0.25, s * factor)));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [visualId, showSource, viewMode]);

  const resetView = useCallback(() => {
    pointersRef.current.clear();
    pinchRef.current = null;
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const changeViewMode = (mode: ViewMode) => {
    if (mode === 'fixed') {
      pointersRef.current.clear();
      pinchRef.current = null;
      setScale(1);
      setOffset({ x: 0, y: 0 });
    }
    setViewMode(mode);
  };

  const postViewMode = useCallback(() => {
    iframeRef.current?.contentWindow?.postMessage({
      __pkVisualBridge: 1, type: 'view-mode', mode: viewMode,
    }, '*');
  }, [viewMode]);

  useEffect(() => {
    postViewMode();
  }, [postViewMode, blobUrl, frameKey, showSource]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (viewMode === 'fixed') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    beginPointer(e.pointerId, e.clientX, e.clientY, false);
    // Capture on the stage, not e.target. An image, SVG, or other child can
    // otherwise retain the pointer and starve the stage's move/up handlers.
    try { stageRef.current?.setPointerCapture(e.pointerId); } catch { /* pointer may already be captured by the iframe */ }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (viewMode === 'fixed') return;
    movePointer(e.pointerId, e.clientX, e.clientY);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    endPointer(e.pointerId);
    try {
      if (stageRef.current?.hasPointerCapture(e.pointerId)) stageRef.current.releasePointerCapture(e.pointerId);
    } catch { /* capture may already have been released */ }
  };

  const hasTextSource = !record?.mime.startsWith('image/') || record.mime === 'image/svg+xml';
  const toggleSource = async () => {
    const sourceRecord = originalRecord || record;
    if (!showSource && sourceRecord && hasTextSource && sourceText === null) {
      const text = sourceRecord.sourceText ?? await sourceRecord.blob.text().catch(() => '');
      setSourceText(text);
    }
    setShowSource(v => !v);
  };

  const download = () => {
    const original = originalRecord || record;
    if (!original) return;
    // Download the exact content-addressed bytes, not a repaired display blob.
    const url = URL.createObjectURL(original.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = original.filename || `${original.title.replace(/[^\w-]+/g, '-').toLowerCase() || 'visual'}.${(original.id.split('.').pop() || 'html')}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await dialogRef.current?.requestFullscreen();
    } catch { /* fullscreen is an enhancement; ignore refusal */ }
  };

  const openAsHtmlDiagram = async () => {
    const sourceRecord = originalRecord || record;
    if (!sourceRecord || sourceRecord.mime !== 'image/svg+xml') return;
    try {
      const source = await sourceRecord.blob.text();
      const html = injectVisualBridge(`<!doctype html><html><head><style>html,body{margin:0;background:#0c0c0e;display:flex;align-items:center;justify-content:center;min-height:100vh}svg{max-width:100%;max-height:100vh}</style></head><body>${source}</body></html>`);
      const next = { ...record!, blob: new Blob([html], { type: 'text/html' }), mime: 'text/html', kind: 'simulation' as const };
      const url = URL.createObjectURL(next.blob);
      const previous = blobUrlRef.current;
      blobUrlRef.current = url;
      setViewMode('fixed');
      setScale(1);
      setOffset({ x: 0, y: 0 });
      setRecord(next);
      setBlobUrl(url);
      setSvgDiagnostic(null);
      setFrameState('loading');
      if (previous && previous !== url) URL.revokeObjectURL(previous);
    } catch { /* keep the original diagnostic available */ }
  };

  const kindLabel = record?.sourceKind === 'js' ? 'JavaScript simulation'
    : record?.sourceKind === 'css' ? 'CSS visual'
    : record?.sourceKind === 'json' ? 'JSON data'
    : record?.kind === 'simulation' ? 'Simulation'
    : record?.kind === 'graph' ? 'Graph' : 'Diagram';

  const toolBtn = "p-2 rounded-lg hover:bg-white/10 text-text/70 hover:text-text transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center";

  return (
        <div className="fixed inset-0 z-[190] flex flex-col bg-black/85 backdrop-blur-md" role="dialog" aria-modal="true" aria-label={record?.title || 'Visual viewer'} onClick={onClose}>
          <motion.div
            ref={dialogRef}
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="flex flex-col h-full min-h-0"
            onClick={e => e.stopPropagation()}
          >
            {/* Toolbar */}
            <div className="flex items-center gap-1.5 px-3 py-2 border-b border-white/10 bg-surface/95 flex-wrap">
              <div className="flex items-center gap-2 min-w-0 mr-1">
                <span className="w-8 h-8 rounded-xl bg-violet-500/10 text-violet-300 border border-violet-500/20 flex items-center justify-center shrink-0"><Code className="w-4 h-4" /></span>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-text truncate max-w-[220px] sm:max-w-xs">{record?.title || 'Visual'}</p>
                  <p className="text-[11px] text-text/45">{kindLabel}{record?.sourceKind && record.sourceKind !== 'html' ? ` · ${record.sourceKind}` : ''}</p>
                </div>
              </div>
              <div className="flex items-center gap-2 ml-auto flex-wrap justify-end">
                <div className="flex items-center rounded-xl border border-white/10 bg-white/[0.04] p-0.5" aria-label="View mode">
                  <button
                    type="button"
                    aria-label="Fixed view"
                    aria-pressed={viewMode === 'fixed'}
                    title="Fixed view: keep the visual controls interactive"
                    onClick={() => changeViewMode('fixed')}
                    className={cn('min-h-[40px] px-3 rounded-lg text-xs font-semibold transition-colors', viewMode === 'fixed' ? 'bg-accent text-on-accent' : 'text-text/60 hover:bg-white/10 hover:text-text')}
                  >Fixed</button>
                  <button
                    type="button"
                    aria-label="Zoom view"
                    aria-pressed={viewMode === 'zoom'}
                    title="Zoom view: pan, scroll or pinch"
                    onClick={() => changeViewMode('zoom')}
                    className={cn('min-h-[40px] px-3 rounded-lg text-xs font-semibold transition-colors', viewMode === 'zoom' ? 'bg-accent text-on-accent' : 'text-text/60 hover:bg-white/10 hover:text-text')}
                  >Zoom</button>
                </div>
                {viewMode === 'zoom' && (
                  <div className="flex items-center gap-0.5" aria-label="Zoom controls">
                    <button type="button" className={toolBtn} onClick={() => setScale(s => clampScale(s / 1.25))} title="Zoom out" aria-label="Zoom out"><ZoomOut className="w-4.5 h-4.5" /></button>
                    <span className="text-xs font-mono text-text/70 w-12 text-center" aria-live="polite">{Math.round(scale * 100)}%</span>
                    <button type="button" className={toolBtn} onClick={() => setScale(s => clampScale(s * 1.25))} title="Zoom in" aria-label="Zoom in"><ZoomIn className="w-4.5 h-4.5" /></button>
                    <button type="button" className={cn(toolBtn, scale === 1 && 'text-accent')} onClick={resetView} title="Fit / reset view" aria-label="Fit or reset view"><RotateCcw className="w-4 h-4" /></button>
                  </div>
                )}
                {isSimulation && (
                  <button type="button" className={toolBtn} onClick={() => { setFrameState('loading'); setRuntimeError(null); setFrameKey(k => k + 1); }} title="Reload simulation" aria-label="Reload simulation"><RefreshCw className="w-4 h-4" /></button>
                )}
                <button type="button" className={cn(toolBtn, showSource && 'bg-accent/20 text-accent')} onClick={() => void toggleSource()} title={showSource ? 'Back to visual' : 'View source code'} aria-label="Toggle source view">
                  {showSource ? <Eye className="w-4.5 h-4.5" /> : <Code className="w-4.5 h-4.5" />}
                </button>
                <button type="button" className={toolBtn} onClick={download} title="Download original file" aria-label="Download original file"><Download className="w-4 h-4" /></button>
                <button type="button" className={toolBtn} onClick={() => void toggleFullscreen()} title="Fullscreen" aria-label="Toggle fullscreen"><Maximize className="w-4 h-4" /></button>
                <button type="button" className={toolBtn} onClick={onClose} title="Close (Esc)" aria-label="Close viewer"><X className="w-5 h-5" /></button>
              </div>
            </div>

            {/* Stage */}
            <div
              ref={stageRef}
              data-testid="visual-gesture-stage"
              className={cn('relative flex-1 min-h-0 overflow-hidden select-none', viewMode === 'fixed' ? 'touch-auto cursor-default' : 'touch-none cursor-grab active:cursor-grabbing')}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onLostPointerCapture={onPointerUp}
              onContextMenu={event => event.preventDefault()}
              onDragStart={event => event.preventDefault()}
              onDoubleClick={() => { if (viewMode === 'zoom') setScale(s => (s > 1.5 ? 1 : 2)); }}
            >
              {failed && (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-center p-6">
                  <p className="text-text font-semibold">This visual could not be found on this device.</p>
                  <p className="text-text/50 text-sm max-w-sm">It may belong to a backup from another device. Import the study pack or JSON backup that contains it.</p>
                </div>
              )}
              {!failed && !record && <p className="h-full flex items-center justify-center text-text/40 text-sm">Loading visual…</p>}
              {record && !showSource && (
                <div className={cn('absolute inset-0 p-3 sm:p-6', !isSimulation && 'flex items-center justify-center')}>
                  {/* A definite flex stage is required for SVGs whose root uses
                      percentage dimensions; a shrink-to-fit wrapper can collapse
                      to its border. The same stage also preserves raster fit. */}
                  <div
                    className={cn(isSimulation ? 'w-full h-full max-w-6xl mx-auto' : 'w-full h-full flex items-center justify-center')}
                    style={{ transform: viewMode === 'zoom' ? `translate(${offset.x}px, ${offset.y}px) scale(${scale})` : 'none', transformOrigin: 'center center' }}
                  >
                    {isSimulation ? (
                      <iframe
                        key={frameKey}
                        ref={iframeRef}
                        src={blobUrl}
                        title={record.title}
                        sandbox="allow-scripts"
                        allow="fullscreen; pointer-lock"
                        allowFullScreen
                        onLoad={() => { setFrameState('ready'); postViewMode(); }}
                        onError={() => setFrameState('error')}
                        className={cn('block w-full h-full min-h-[240px] rounded-2xl border border-white/15 bg-[var(--bg-main)] shadow-2xl pointer-events-auto', viewMode === 'fixed' ? 'touch-auto' : 'touch-none')}
                        style={{ touchAction: viewMode === 'fixed' ? 'auto' : 'none' }}
                      />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element -- blob: URL from the local vault; next/image cannot optimise it
                      <img
                        src={blobUrl}
                        alt={record.title}
                        draggable={false}
                        onLoad={(e) => {
                          const img = e.currentTarget;
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            setFrameState('ready');
                            setSvgDiagnostic(null);
                          } else {
                            setFrameState('error');
                            if (record.mime === 'image/svg+xml') setSvgDiagnostic('This SVG decoded to an empty image.');
                          }
                        }}
                        onError={() => {
                          setFrameState('error');
                          if (record.mime === 'image/svg+xml') setSvgDiagnostic('This SVG could not be decoded as a standalone XML image.');
                        }}
                        className="max-w-full max-h-full object-contain rounded-2xl border border-white/15 shadow-2xl pointer-events-none"
                        style={{ maxHeight: 'calc(100dvh - 160px)' }}
                      />
                    )}
                  </div>
                  {runtimeError && (
                    <div className="absolute left-4 right-4 bottom-4 z-20 flex items-center gap-3 rounded-xl bg-red-950/90 border border-red-400/40 px-3 py-2 text-xs text-red-200 shadow-lg">
                      <span className="flex-1 min-w-0 truncate" title={runtimeError}>Simulation script error: {runtimeError}</span>
                      <button type="button" className="shrink-0 underline hover:text-white" onClick={() => void toggleSource()}>View source</button>
                      <button type="button" className="shrink-0 text-red-300 hover:text-white" onClick={() => setRuntimeError(null)} aria-label="Dismiss error">×</button>
                    </div>
                  )}
                  {isSimulation && frameState === 'loading' && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <p className="text-text/50 text-sm bg-black/60 border border-white/10 rounded-full px-4 py-2">Loading simulation…</p>
                    </div>
                  )}
                  {frameState === 'error' && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center p-6 pointer-events-auto">
                      <p className="text-text font-semibold">This visual could not be displayed.</p>
                      <p className="text-text/50 text-sm max-w-sm">{svgDiagnostic || 'The stored file may be damaged. Use the Source button above to inspect it, or re-insert the visual.'}</p>
                      {svgDiagnostic && (
                        <button type="button" className="mt-1 px-3 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/40 text-xs text-violet-200" onClick={() => void openAsHtmlDiagram()}>Open as HTML diagram instead</button>
                      )}
                    </div>
                  )}
                </div>
              )}
              {record && showSource && (
                <div className="absolute inset-0 overflow-auto p-4 sm:p-6">
                  <pre className="text-xs sm:text-sm leading-relaxed text-emerald-100/90 font-mono whitespace-pre-wrap break-words max-w-5xl mx-auto bg-black/40 border border-white/10 rounded-2xl p-4">{hasTextSource ? (sourceText ?? 'Loading source…') : 'Binary image — source view is available for code and SVG visuals.'}</pre>
                </div>
              )}
            </div>

            <p className="px-4 py-2 text-[11px] text-text/40 border-t border-white/10 bg-surface/95">
              {viewMode === 'fixed'
                ? `Fixed view · ${isSimulation ? 'simulation controls stay interactive' : 'choose Zoom to pan or zoom'} · Esc to close`
                : 'Drag to pan · scroll or pinch to zoom · double-click to toggle 200% · Esc to close'}
              {isSimulation ? ' · simulations run in a sandbox and cannot access your notes or storage' : ''}
            </p>
          </motion.div>
        </div>
  );
};
