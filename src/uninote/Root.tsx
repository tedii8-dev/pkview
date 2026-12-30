'use client';

import 'katex/dist/katex.min.css';
import React, { ErrorInfo, ReactNode, useEffect, useState } from 'react';
import App from './App';
import { hydrateLocalStore, reportStorageFailure, requestPersistentStorage } from './lib/localPersistence';
import { initializeMediaVault } from './utils/mediaStore';
import { restoreFolderVault } from './lib/folderVault';
import { restoreFolderVaultData } from './lib/folderVaultSync';
import { offerPwaUpdate, setupPwa } from './lib/pwa';
import { withBootTimeout } from './lib/bootTimeout';

class RootErrorBoundary extends React.Component<{ children: ReactNode }, { hasError: boolean; error: Error | null }> {
  public override state = { hasError: false, error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { hasError: true, error }; }
  override componentDidCatch(error: Error, errorInfo: ErrorInfo) { console.error('Uncaught application error:', error, errorInfo); }
  handleReload = () => { window.location.reload(); };
  handleReset = () => {
    try { localStorage.removeItem('uninote_reading_state'); localStorage.removeItem('uninote_cached_local_note'); } catch { /* noop */ }
    window.location.href = window.location.pathname;
  };
  override render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen bg-[#131314] text-white flex flex-col items-center justify-center p-6 text-center font-sans">
        <div role="alert" className="relative max-w-md w-full bg-[#071a33] border border-[#1e4976] rounded-3xl p-8 shadow-2xl space-y-5">
          <button type="button" onClick={this.handleReset} aria-label="Dismiss error and return to main vault" className="absolute top-4 right-4 p-1 rounded-lg text-blue-300 hover:text-blue-100 hover:bg-blue-400/10 cursor-pointer">×</button>
          <div className="w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/20 text-blue-300 flex items-center justify-center mx-auto text-2xl font-bold">!</div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold text-white tracking-tight">Something went wrong</h1>
            <p className="text-xs text-white/50 leading-relaxed">An unexpected interface issue occurred. Your notes are stored safely on this device; reloading will not delete them.</p>
          </div>
          {this.state.error && <pre className="text-[11px] text-blue-200/80 bg-black/40 p-3 rounded-xl overflow-x-auto text-left font-mono max-h-32 no-scrollbar">{this.state.error.message || String(this.state.error)}</pre>}
          <div className="flex flex-col gap-2 pt-2">
            <button type="button" onClick={this.handleReload} className="w-full py-3 px-4 rounded-xl bg-white text-black font-semibold text-xs transition-all hover:bg-white/90 active:scale-[0.98] cursor-pointer">Reload Application</button>
            <button type="button" onClick={this.handleReset} className="w-full py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white/70 hover:text-white text-xs font-medium transition-all cursor-pointer">Reset to Main Vault</button>
          </div>
        </div>
      </div>
    );
  }
}

function primeServiceWorkerCache() {
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.ready.then(registration => {
    const urls = performance.getEntriesByType('resource')
      .map(entry => entry.name)
      .filter(url => {
        try { return new URL(url, window.location.origin).origin === window.location.origin; }
        catch { return false; }
      })
      .slice(0, 200);
    registration.active?.postMessage({ type: 'PRIME_CACHE', urls });
  }).catch(() => undefined);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || process.env.NODE_ENV !== 'production') return;
  navigator.serviceWorker.register('/sw.js').then(registration => {
    primeServiceWorkerCache();
    const announce = (worker: ServiceWorker | null) => {
      if (!worker || !navigator.serviceWorker.controller) return;
      offerPwaUpdate(async () => {
        navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
        worker.postMessage('SKIP_WAITING');
      });
    };
    if (registration.waiting) announce(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => { if (worker.state === 'installed') announce(worker); });
    });
  }).catch(() => undefined);
}

export default function Root() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setupPwa();
    // Register before vault restoration so a slow/blocked storage handle can
    // never prevent the offline application shell from being installed.
    registerServiceWorker();

    // These operations are independent. In particular, do not serialize four
    // 12-second timeouts: a slow folder handle used to keep the entire app on
    // its loading screen even when the browser vault was ready.
    const folderRestoration = restoreFolderVault();
    const deviceRestoration = hydrateLocalStore();
    const mediaRestoration = initializeMediaVault().catch(error => {
      reportStorageFailure('Legacy image migration could not complete. The original data was kept; no notes or images were pruned.');
      console.warn('Legacy image migration failed', error);
    });
    const folderStep = withBootTimeout(folderRestoration, 'folder vault');
    const deviceStep = withBootTimeout(deviceRestoration, 'device storage');
    // Keep the legacy migration timeout visible without making it a UI gate.
    void withBootTimeout(mediaRestoration, 'image vault').catch(() => undefined);

    // Folder-only values and blobs must be restored after their source handle
    // and the browser mirror are ready. This chain continues after the UI opens
    // and after a timeout, so a slow filesystem cannot indefinitely block it.
    const folderDataRestoration = (async () => {
      await Promise.allSettled([folderRestoration, deviceRestoration, mediaRestoration]);
      await restoreFolderVaultData();
    })();
    void withBootTimeout(folderDataRestoration, 'folder vault data').catch(error => {
      console.warn('Folder vault data restoration was incomplete', error);
    });
    // Attach a rejection handler to the underlying chain as well: after a
    // timeout the race is already settled, but the real operation can still fail.
    void folderDataRestoration.catch(error => {
      console.warn('Folder vault data restoration failed', error);
    });

    void (async () => {
      try {
        // Only the essential browser mirror and folder-handle checks gate the
        // first render. Media migration and folder-file hydration continue in
        // the background and their stores notify the UI when they finish.
        await Promise.all([folderStep, deviceStep]);
        if (!cancelled) {
          setReady(true);
          // Installed apps may request permanent browser storage silently.
          // Folder vaulting remains an explicit sidebar choice.
          void requestPersistentStorageIfInstalled();
        }
      } catch (error) {
        // A malformed saved handle or blocked browser database must not leave
        // the app stuck on its loading screen.
        console.warn('Vault startup restoration was incomplete', error);
        reportStorageFailure('The saved folder vault could not be restored. Your browser data is still available; reconnect the folder or export a backup.');
        if (!cancelled) setReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (!ready) {
    return <div className="min-h-screen flex items-center justify-center bg-[#131314] text-white/40 text-sm font-medium tracking-wide">Opening your vault…</div>;
  }
  return (
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  );
}

async function requestPersistentStorageIfInstalled() {
  try {
    if (window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone) await requestPersistentStorage();
  } catch { /* noop */ }
}
