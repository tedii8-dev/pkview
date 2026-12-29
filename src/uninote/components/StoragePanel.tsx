import { useCallback, useEffect, useState } from 'react';
import { HardDrive, FolderSync, ShieldCheck } from 'lucide-react';
import { cn } from '../lib/utils';
import { getStorageStatus, type StorageStatus } from '../lib/localPersistence';
import { getActiveFolderVault, getSavedFolderVaultName } from '../lib/folderVault';

export const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

function useStorageStatus() {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const refresh = useCallback(() => { void getStorageStatus().then(setStatus); }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  return { status, refresh };
}

/** Real storage usage plus the explicit folder-vault destination. */
export function StorageMeter({ noteBytes }: { noteBytes: number }) {
  const { status } = useStorageStatus();
  const folder = getActiveFolderVault();
  const savedVaultName = !folder ? getSavedFolderVaultName() : null;
  const quota = status?.quota || 0;
  const usage = status?.usage || 0;
  const ratio = quota ? Math.min(1, usage / quota) : 0;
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
      <div className="flex items-start gap-2 text-[11px] text-text/50 leading-relaxed">
        {folder ? <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" /> : <HardDrive className="w-4 h-4 shrink-0" />}
        <span>{folder ? `Local folder vault: ${folder.name}. Notes, images and visuals are mirrored there.` : 'Browser storage is active. Open the user panel and choose Switch local Vault to select a device folder.'}</span>
      </div>
      {!folder && savedVaultName && (
        <div className="flex items-start gap-2 text-[11px] text-amber-400/90 leading-relaxed">
          <FolderSync className="w-4 h-4 shrink-0" />
          <span>Saved folder vault “{savedVaultName}” is not connected on this device. Your notes are safe in browser storage — open the user panel and choose Switch local Vault, then pick that folder again to reconnect mirroring.</span>
        </div>
      )}
    </div>
  );
}
