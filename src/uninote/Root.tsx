'use client';

import 'katex/dist/katex.min.css';
import React, { ErrorInfo, ReactNode, useEffect, useState } from 'react';
import App from './App';
import { hydrateLocalStore, reportStorageFailure, requestPersistentStorage } from './lib/localPersistence';
import { initializeMediaVault } from './utils/mediaStore';
import { restoreFolderVault } from './lib/folderVault';
import { restoreFolderVaultData } from './lib/folderVaultSync';
import { offerPwaUpdate, setupPwa } from './lib/pwa';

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
        <div className="max-w-md w-full bg-[#1c1d22] border border-white/10 rounded-3xl p-8 shadow-2xl space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto text-2xl font-bold">!</div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold text-white tracking-tight">Something went wrong</h1>
            <p className="text-xs text-white/50 leading-relaxed">An unexpected interface issue occurred. Your notes are stored safely on this device; reloading will not delete them.</p>
          </div>
          {this.state.error && <pre className="text-[11px] text-amber-300/80 bg-black/40 p-3 rounded-xl overflow-x-auto text-left font-mono max-h-32 no-scrollbar">{this.state.error.message || String(this.state.error)}</pre>}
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

const BOOT_STEP_TIMEOUT_MS = 12_000;

/**
 * Startup must never hang on one stalled step (a blocked database, a wedged
 * handle query, a slow filesystem): each phase is raced against a timeout and
 * the application proceeds with whatever hydrated. Steps that lose the race
 * keep running and their stores still notify the UI when they finish.
 */
function withBootTimeout<T>(promise: Promise<T>, label: string): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>(resolve => setTimeout(() => {
      console.warn(`Startup step "${label}" exceeded ${BOOT_STEP_TIMEOUT_MS}ms; continuing without it.`);
      resolve(null);
    }, BOOT_STEP_TIMEOUT_MS)),
  ]);
}

export default function Root() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setupPwa();
    // Register before vault restoration so a slow/blocked storage handle can
    // never prevent the offline application shell from being installed.
    registerServiceWorker();
    (async () => {
      try {
        // Restore the handle before hydrating any store. Permission is queried,
        // never requested during startup, so this cannot trigger a picker prompt.
        await withBootTimeout(restoreFolderVault(), 'folder vault');
        await withBootTimeout(hydrateLocalStore(), 'device storage');
        try { await withBootTimeout(initializeMediaVault(), 'image vault'); }
        catch { reportStorageFailure('Legacy image migration could not complete. The original data was kept; no notes or images were pruned.'); }
        await withBootTimeout(restoreFolderVaultData(), 'folder vault data');
        // Installed apps may request permanent browser storage silently. Folder
        // vaulting remains an explicit sidebar choice, not a hidden permission.
        void requestPersistentStorageIfInstalled();
      } catch (error) {
        // A malformed saved handle or a blocked browser database must not leave
        // the app stuck on its loading screen. Keep the in-memory/browser vault
        // usable and make the failed destination visible to the user.
        console.warn('Vault startup restoration was incomplete', error);
        reportStorageFailure('The saved folder vault could not be restored. Your browser data is still available; reconnect the folder or export a backup.');
      } finally {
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
