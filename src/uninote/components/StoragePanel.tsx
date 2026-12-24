import { useCallback, useEffect, useState } from 'react';
import { HardDrive, ShieldCheck } from 'lucide-react';
import { cn } from '../lib/utils';
import { getStorageStatus, requestPersistentStorage, type StorageStatus } from '../lib/localPersistence';

export const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

function useStorageStatus() {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const refresh = useCallback(() => { void getStorageStatus().then(setStatus); }, []);
  useEffect(() => { refresh(); const timer = setInterval(refresh, 5000); return () => clearInterval(timer); }, [refresh]);
  return { status, refresh };
}

/** Real device-storage meter + permanent-storage permission (replaces the old fake 1MB database meter). */
export function StorageMeter({ noteBytes }: { noteBytes: number }) {
  const { status, refresh } = useStorageStatus();
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const quota = status?.quota || 0;
  const usage = status?.usage || 0;
  const ratio = quota ? Math.min(1, usage / quota) : 0;
  const allow = async () => {
    setBusy(true);
    const granted = await requestPersistentStorage();
    setDenied(!granted);
    setBusy(false);
    refresh();
  };
  return (
    <div className="p-4 rounded-2xl bg-white/5 border border-white/10 space-y-3">
      <div className="flex items-center justify-between text-xs font-bold text-text/30 uppercase tracking-widest">
        <span>Device Storage</span>
        <span className={cn('normal-case tracking-normal', ratio > 0.9 ? 'text-red-400' : 'text-accent')}>
          {formatBytes(usage)} / {quota ? formatBytes(quota) : 'device free space'}
        </span>
      </div>
      <div className="h-1.5 w-full bg-white/5 rounded-full overflow-hidden">
        <div className={cn('h-full transition-all duration-500', ratio > 0.9 ? 'bg-red-400' : 'bg-accent')} style={{ width: `${Math.max(ratio * 100, usage ? 1 : 0)}%` }} />
      </div>
      <div className="flex items-center justify-between text-[11px] text-text/40">
        <span>This note: {formatBytes(noteBytes)}</span>
        <span>No 1 MB limit · images stored as files</span>
      </div>
      {status?.supported && (
        status.persisted ? (
          <div className="flex items-center gap-2 text-[11px] text-emerald-400 font-medium"><ShieldCheck className="w-4 h-4" /> Permanent storage allowed — your device won’t clear your notes.</div>
        ) : (
          <div className="space-y-2">
            <button onClick={allow} disabled={busy} className="w-full py-2.5 rounded-xl bg-accent/15 border border-accent/30 text-accent text-xs font-bold flex items-center justify-center gap-2 hover:bg-accent/25 transition-all disabled:opacity-50">
              <HardDrive className="w-4 h-4" /> {busy ? 'Asking…' : 'Allow permanent device storage'}
            </button>
            {denied && <p className="text-[11px] text-amber-400/90 leading-relaxed">Your browser didn’t grant it. Install Pk-Note to your Home Screen (or bookmark it) and try again. Notes are still saved on this device.</p>}
          </div>
        )
      )}
    </div>
  );
}

/** First-launch permission prompt asking to keep notes + images in the device's storage. */
export function StoragePermissionPrompt() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<'granted' | 'denied' | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let dismissed = false;
      try { dismissed = localStorage.getItem('uninote_storage_prompt') === 'done'; } catch { /* noop */ }
      const status = await getStorageStatus();
      if (!cancelled && status.supported && !status.persisted && !dismissed) setOpen(true);
    })();
    return () => { cancelled = true; };
  }, []);
  const finish = () => { try { localStorage.setItem('uninote_storage_prompt', 'done'); } catch { /* noop */ } setOpen(false); };
  const allow = async () => {
    setBusy(true);
    const granted = await requestPersistentStorage();
    setBusy(false);
    setResult(granted ? 'granted' : 'denied');
    if (granted) setTimeout(finish, 1400);
  };
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[300] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-4">
      <div className="w-full max-w-sm bg-[#1c1d22] border border-white/10 rounded-3xl p-6 shadow-2xl space-y-4 text-white">
        <div className="w-12 h-12 rounded-2xl bg-[#a8c7fa]/15 border border-[#a8c7fa]/30 text-[#a8c7fa] flex items-center justify-center"><HardDrive className="w-6 h-6" /></div>
        <div className="space-y-1.5">
          <h2 className="text-lg font-bold tracking-tight">Keep notes on this device?</h2>
          <p className="text-xs text-white/55 leading-relaxed">Pk-Note saves your notes, folders and every image directly in your phone’s storage — no size cap and no server. Allow permanent storage so the system never clears it when space runs low.</p>
        </div>
        {result === 'granted' && <p className="text-xs text-emerald-400 font-medium">Permission granted. Your vault is now protected.</p>}
        {result === 'denied' && <p className="text-xs text-amber-400 leading-relaxed">Not granted by the browser yet. Your notes are still saved on this device; installing the app to your Home Screen usually enables it.</p>}
        <div className="flex gap-2 pt-1">
          <button onClick={finish} className="flex-1 py-3 rounded-xl bg-white/5 border border-white/10 text-white/70 text-xs font-semibold hover:bg-white/10 transition-all">{result === 'denied' ? 'Close' : 'Not now'}</button>
          {result !== 'granted' && <button onClick={allow} disabled={busy} className="flex-1 py-3 rounded-xl bg-[#a8c7fa] text-[#0b1220] text-xs font-bold hover:brightness-110 transition-all disabled:opacity-60">{busy ? 'Requesting…' : 'Allow'}</button>}
        </div>
      </div>
    </div>
  );
}
