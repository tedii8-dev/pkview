export type CloudWarningKind = 'refresh' | 'health' | 'sync' | 'conflict' | 'other';

let warning: string | null = null;
let warningKind: CloudWarningKind | null = null;
const listeners = new Set<() => void>();

export const getCloudWarning = () => warning;
export const getCloudWarningKind = () => warningKind;
export const subscribeCloudStatus = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const setCloudWarning = (message: string | null, kind: CloudWarningKind = 'other') => {
  const nextKind = message ? kind : null;
  // Repeated retry acknowledgements are idempotent. Avoid notifying React (and
  // restarting warning-driven work) when the same state is already visible.
  if (warning === message && warningKind === nextKind) return;
  warning = message;
  warningKind = nextKind;
  listeners.forEach(listener => listener());
};

/**
 * Clear only the warning produced by the operation that just succeeded.
 * A notes read, for example, must not hide a separate missing-media warning.
 * Legacy refresh/sync messages are included so an already-open app can recover
 * when a hot update replaces the warning implementation.
 */
export const clearCloudWarning = (kind: CloudWarningKind) => {
  if (!warning) return;
  const legacyRefresh = kind === 'refresh'
    && (/^Could not refresh cloud (notes|folders)\./.test(warning)
      || /^Connection is weak — showing your saved (notes|folders)\./.test(warning));
  const legacySync = kind === 'sync'
    && (/^Cloud sync is pending\./.test(warning)
      || /^Cloud delete is pending\./.test(warning)
      || /^Permanent deletion is pending\./.test(warning)
      || /^Some cloud changes are pending\./.test(warning)
      || /^Some images or visuals are still uploading\./.test(warning)
      || /^Image saved in this browser\. Cloud upload is pending\./.test(warning));
  if (warningKind === kind || legacyRefresh || legacySync) setCloudWarning(null);
};
