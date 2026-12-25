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

export const VisualViewer: React.FC<VisualViewerProps> = ({ visualId, onClose }) => (
  <AnimatePresence>
    {visualId && <VisualViewerInner key={visualId} visualId={visualId} onClose={onClose} />}
  </AnimatePresence>
);

const VisualViewerInner: React.FC<{ visualId: string; onClose: () => void }> = ({ visualId, onClose }) => {
  const [record, setRecord] = useState<VisualRecord | null>(null);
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
  const recForceHtmlRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const id = String(visualId || '').toLowerCase();
    // Hydrate from the cloud vault too: a visual opened on a second device
    // must resolve through the same fallback the preview uses, not fail cold.
    void hydrateVisuals(id).catch(() => undefined).then(() => getLocalVisualRecord(id)).then(async rec => {
      if (cancelled) return;
      if (!rec || rec.blob.size === 0) { setFailed(true); return; }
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
      // Create the object URL in state (never during render): a URL minted in
      // useMemo can be revoked by an effect cleanup while the DOM still uses it.
      const url = URL.createObjectURL(rec.blob);
      blobUrlRef.current = url;
      setRecord(rec);
      setBlobUrl(url);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      if (blobUrlRef.current) { URL.revokeObjectURL(blobUrlRef.current); blobUrlRef.current = ''; }
    };
  }, [visualId]);

  // Zoom gestures from inside the simulation (bridge script postMessages).
  // Only messages from OUR iframe contentWindow are honoured.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (iframeRef.current && e.source !== iframeRef.current.contentWindow) return;
      const d = e.data as { __pkVisualBridge?: number; type?: string; deltaY?: number; ctrlKey?: boolean; message?: string } | null;
      if (!d || d.__pkVisualBridge !== 1) return;
      if (d.type === 'runtime-error' && typeof d.message === 'string') {
        setRuntimeError(d.message);
      } else if (d.type === 'wheel' && typeof d.deltaY === 'number') {
        const factor = d.ctrlKey ? (d.deltaY < 0 ? 1.12 : 1 / 1.12) : (d.deltaY < 0 ? 1.08 : 1 / 1.08);
        setScale(prev => Math.min(6, Math.max(0.25, prev * factor)));
      } else if (d.type === 'dblclick') {
        setScale(prev => (prev > 1.5 ? 1 : 2));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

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
      if (e.key === '+' || e.key === '=') setScale(s => Math.min(6, s * 1.2));
      if (e.key === '-') setScale(s => Math.max(0.25, s / 1.2));
      if (e.key === '0') { setScale(1); setOffset({ x: 0, y: 0 }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visualId, onClose]);

  // Wheel zoom (trackpad pinch arrives as wheel+ctrl in most browsers).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !visualId) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.ctrlKey ? (e.deltaY < 0 ? 1.12 : 1 / 1.12) : (e.deltaY < 0 ? 1.08 : 1 / 1.08);
      setScale(s => Math.min(6, Math.max(0.25, s * factor)));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [visualId, showSource]);

  const clampScale = (value: number) => Math.min(6, Math.max(0.25, value));
  const resetView = useCallback(() => { setScale(1); setOffset({ x: 0, y: 0 }); }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointersRef.current.get(e.pointerId);
    if (!prev) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > 0) setScale(s => clampScale(s * (dist / pinchRef.current!)));
      pinchRef.current = dist;
      return;
    }
    if (pointersRef.current.size === 1) {
      setOffset(o => ({ x: o.x + (e.clientX - prev.x), y: o.y + (e.clientY - prev.y) }));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
  };

  const hasTextSource = !record?.mime.startsWith('image/') || record.mime === 'image/svg+xml';
  const toggleSource = async () => {
    if (!showSource && record && hasTextSource && sourceText === null) {
      const text = record.sourceText ?? await record.blob.text().catch(() => '');
      setSourceText(text);
    }
    setShowSource(v => !v);
  };

  const download = () => {
    if (!record || !blobUrl) return;
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = record.filename || `${record.title.replace(/[^\w-]+/g, '-').toLowerCase() || 'visual'}.${(record.id.split('.').pop() || 'html')}`;
    a.click();
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await dialogRef.current?.requestFullscreen();
    } catch { /* fullscreen is an enhancement; ignore refusal */ }
  };

  // Switching a broken SVG to the HTML-diagram fallback mints a new blob URL;
  // revoke the previous one so we never leak object URLs while the viewer is up.
  useEffect(() => {
    if (!recForceHtmlRef.current || !record || record.mime !== 'text/html') return;
    const url = URL.createObjectURL(record.blob);
    blobUrlRef.current = url;
    setBlobUrl(url);
    recForceHtmlRef.current = false;
    return () => { URL.revokeObjectURL(url); };
  }, [record]);

  const isSimulation = record?.kind === 'simulation' || record?.mime === 'text/html';
  const kindLabel = record?.sourceKind === 'js' ? 'JavaScript simulation'
    : record?.sourceKind === 'css' ? 'CSS visual'
    : record?.sourceKind === 'json' ? 'JSON data'
    : record?.kind === 'simulation' ? 'Simulation'
    : record?.kind === 'graph' ? 'Graph' : 'Diagram';

  const toolBtn = "p-2 rounded-lg hover:bg-white/10 text-text/70 hover:text-text transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center";

  return (
        <div className="fixed inset-0 z-[100003] flex flex-col bg-black/85 backdrop-blur-md" role="dialog" aria-modal="true" aria-label={record?.title || 'Visual viewer'} onClick={onClose}>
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
              <div className="flex items-center gap-0.5 ml-auto">
                <button type="button" className={toolBtn} onClick={() => setScale(s => clampScale(s / 1.25))} title="Zoom out" aria-label="Zoom out"><ZoomOut className="w-4.5 h-4.5" /></button>
                <span className="text-xs font-mono text-text/70 w-12 text-center" aria-live="polite">{Math.round(scale * 100)}%</span>
                <button type="button" className={toolBtn} onClick={() => setScale(s => clampScale(s * 1.25))} title="Zoom in" aria-label="Zoom in"><ZoomIn className="w-4.5 h-4.5" /></button>
                <button type="button" className={cn(toolBtn, scale === 1 && 'text-accent')} onClick={resetView} title="Fit / reset view" aria-label="Fit or reset view"><RotateCcw className="w-4 h-4" /></button>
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
              className="relative flex-1 min-h-0 overflow-hidden touch-none select-none cursor-grab active:cursor-grabbing"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onDoubleClick={() => setScale(s => (s > 1.5 ? 1 : 2))}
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
                    style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, transformOrigin: 'center center' }}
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
                        onLoad={() => setFrameState('ready')}
                        onError={() => setFrameState('error')}
                        className="block w-full h-full min-h-[240px] rounded-2xl border border-white/15 bg-[#0c0c0e] shadow-2xl pointer-events-auto"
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
                        <button type="button" className="mt-1 px-3 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/40 text-xs text-violet-200" onClick={() => {
                          void record.blob.text().then(source => {
                            const html = injectVisualBridge(`<!doctype html><html><head><style>html,body{margin:0;background:#0c0c0e;display:flex;align-items:center;justify-content:center;min-height:100vh}svg{max-width:100%;max-height:100vh}</style></head><body>${source}</body></html>`);
                            recForceHtmlRef.current = true;
                            setRecord({ ...record, blob: new Blob([html], { type: 'text/html' }), mime: 'text/html', kind: 'simulation' });
                            setSvgDiagnostic(null);
                            setFrameState('loading');
                          }).catch(() => undefined);
                        }}>Open as HTML diagram instead</button>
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
              Drag to pan · scroll or pinch to zoom · double-click to toggle 200% · Esc to close
              {isSimulation ? ' · simulations run in a sandbox and cannot access your notes or storage' : ''}
            </p>
          </motion.div>
        </div>
  );
};
