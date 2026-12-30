import { createWriteQueue, hasConflictBackups, mergeVersions, version, type Versioned } from './cloudSync';
export type AccountKind = 'notes' | 'folders';
export type AccountItem = Versioned & Record<string, any>;
interface PendingWrite { kind: AccountKind; data: AccountItem }
type AccountWarningKind = 'sync' | 'conflict';
const CONFLICT_WARNING = 'A newer cloud version or deletion was kept. Download the conflict backup to recover your attempted edit.';
interface Dependencies {
  read(key: string): string | null;
  write(key: string, value: string): unknown;
  assertOwner(uid: string): void;
  prepare(uid: string, kind: AccountKind, data: AccountItem): Promise<AccountItem>;
  commit(uid: string, kind: AccountKind, data: AccountItem): Promise<AccountItem>;
  cache(uid: string, kind: AccountKind, data: AccountItem): void;
  warn(message: string | null, kind?: AccountWarningKind): void;
}
/** Durable staging is separate from acknowledgement, so failed/time-limited writes remain replayable. */
export function createAccountSync(deps: Dependencies) {
  const enqueue = createWriteQueue();
  const retryInFlight = new Map<string, Promise<void>>();
  const warn = (uid: string, message: string | null, kind: AccountWarningKind = 'sync') => {
    try { deps.assertOwner(uid); } catch { return; }
    deps.warn(message, kind);
  };
  const warnSyncSettled = (uid: string) => {
    // A durable conflict backup is still actionable; never leave a stale
    // generic "pending" message after the outbox has actually drained.
    if (hasConflictBackups(deps.read(`uninote_conflicts_${uid}`))) warn(uid, CONFLICT_WARNING, 'conflict');
    else warn(uid, null, 'sync');
  };
  // Compare only durable cloud fields. Client-only flags (isLocalOnly,
  // isImported) and string-vs-number timestamps from PostgREST are never
  // conflicts: treating them as such produced a false "newer cloud version"
  // warning on every newly created note and left a stale conflict backup.
  const canonical = (value: any): string => {
    const { isLocalOnly: _localOnly, isImported: _imported, restoreRequested: _restoreRequested, permanentDeleteRequested: _permanentDeleteRequested, ...item } = value || {};
    const normalize = (entry: any, key = ''): any => {
      if (Array.isArray(entry)) return entry.map(child => normalize(child));
      if (entry && typeof entry === 'object') {
        return Object.fromEntries(Object.entries(entry)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([childKey, childValue]) => [childKey, normalize(childValue, childKey)]));
      }
      if (['createdAt', 'updatedAt', 'deletedAt', 'created_at', 'updated_at', 'deleted_at'].includes(key)
        && typeof entry === 'string' && entry.trim() !== '' && Number.isFinite(Number(entry))) return Number(entry);
      return entry;
    };
    return JSON.stringify(normalize(item));
  };
  const key = (uid: string) => `uninote_outbox_${uid}`;
  const pending = (uid: string): PendingWrite[] => {
    const raw = deps.read(key(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Invalid outbox. Export local data before attempting recovery.');
    return parsed;
  };
  function stage(uid: string, kind: AccountKind, data: AccountItem) {
    deps.assertOwner(uid);
    const entries = pending(uid).filter(p => p.kind !== kind || p.data.id !== data.id);
    deps.write(key(uid), JSON.stringify([...entries, { kind, data }]));
    // Deliberately NO warning here: staging is the normal first step of every
    // save, and warning at this point cried wolf on every keystroke-edit
    // even when the commit confirmed a second later. The commit path warns
    // only on actual failure, and clears the warning once nothing is pending.
  }
  function commit(uid: string, kind: AccountKind, original: AccountItem) {
    // Clone at submission, not when a queued task eventually starts.
    const snapshot = structuredClone(original);
    return enqueue(`${uid}/${kind}/${snapshot.id}`, async () => {
      deps.assertOwner(uid);
      const data = await deps.prepare(uid, kind, structuredClone(snapshot));
      deps.assertOwner(uid);
      const result = await deps.commit(uid, kind, data);
      const conflict = Boolean(result.deletedAt && !snapshot.deletedAt || version(result) > version(snapshot) || version(result) === version(snapshot) && canonical(result) !== canonical(data));
      if (conflict) {
        const conflictKey = `uninote_conflicts_${uid}`;
        const previous = JSON.parse(deps.read(conflictKey) || '[]');
        if (!previous.some((p: any) => p.kind === kind && JSON.stringify(p.original) === JSON.stringify(snapshot))) {
          deps.write(conflictKey, JSON.stringify([...previous, { kind, original: snapshot, cloud: result, recordedAt: Date.now() }]));
        }
      }
      // A late acknowledgement must never clear a more recent pending edit.
      const entries = pending(uid);
      const own = entries.find(p => p.kind === kind && p.data.id === snapshot.id);
      if (own && JSON.stringify(own.data) === JSON.stringify(snapshot)) {
        deps.write(key(uid), JSON.stringify(entries.filter(p => p !== own)));
        deps.cache(uid, kind, result);
      }
      if (conflict) warn(uid, CONFLICT_WARNING, 'conflict');
      else if (!pending(uid).length) warnSyncSettled(uid);
      return result;
    }).catch(error => {
      warn(uid, 'Cloud sync is pending or failed. Local data and image Blobs are retained; they will retry automatically when connected.');
      throw error;
    });
  }
  return {
    stage, commit,
    hasPending: (uid: string, kind: AccountKind, id: string) => pending(uid).some(p => p.kind === kind && p.data.id === id),
    retry(uid: string): Promise<void> {
      try { deps.assertOwner(uid); }
      catch (error) { return Promise.reject(error); }
      const existing = retryInFlight.get(uid);
      if (existing) return existing;
      const run = (async () => {
        // Auth and online events can request a retry while another one is in
        // flight. Share that work, and loop so items staged during the batch
        // are not left behind when the caller reports completion.
        while (pending(uid).length) {
          const batch = pending(uid);
          // A fast failure must not let callers refresh while another queued
          // commit is still in flight. Surface the first failure afterwards.
          const results = await Promise.allSettled(batch.map(p => commit(uid, p.kind, p.data)));
          const failure = results.find(result => result.status === 'rejected') as PromiseRejectedResult | undefined;
          if (failure) throw failure.reason;
        }
        warnSyncSettled(uid);
      })();
      retryInFlight.set(uid, run);
      void run.finally(() => {
        if (retryInFlight.get(uid) === run) retryInFlight.delete(uid);
      }).catch(() => undefined);
      return run;
    },
    merge<T extends AccountItem>(uid: string, kind: AccountKind, local: T[], cloud: T[]): T[] {
      return mergeVersions(local, [...pending(uid).filter(p => p.kind === kind).map(p => p.data as T), ...cloud]);
    },
  };
}
