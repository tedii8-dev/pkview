import {
  acknowledgeConflictBackups as acknowledgeConflictBackupRecord,
  createWriteQueue,
  hasConflictBackups,
  mergeVersions,
  timestampMs,
  type Versioned,
} from './cloudSync';
export type AccountKind = 'notes' | 'folders';
export type AccountItem = Versioned & Record<string, any>;
interface PendingWrite { kind: AccountKind; data: AccountItem }
export interface AccountCommitOutcome {
  data: AccountItem;
  /** True when the cloud row was kept instead of applying the attempted write. */
  conflict?: boolean;
}
type AccountWarningKind = 'sync' | 'conflict';
export const CONFLICT_WARNING = 'A newer cloud version or deletion was kept. Download the conflict backup to recover your attempted edit.';
interface Dependencies {
  read(key: string): string | null;
  write(key: string, value: string): unknown;
  assertOwner(uid: string): void;
  prepare(uid: string, kind: AccountKind, data: AccountItem): Promise<AccountItem>;
  commit(uid: string, kind: AccountKind, data: AccountItem): Promise<AccountItem>;
  /** Optional explicit outcome used by the Supabase guard. */
  commitWithOutcome?(uid: string, kind: AccountKind, data: AccountItem): Promise<AccountCommitOutcome>;
  /** Optional legacy-backup reconciler supplied by the row-aware backend. */
  isConflictBackupResolved?(uid: string, record: any): boolean;
  cache(uid: string, kind: AccountKind, data: AccountItem): unknown;
  warn(message: string | null, kind?: AccountWarningKind): void;
}

const conflictKey = (uid: string) => `uninote_conflicts_${uid}`;
const outboxKey = (uid: string) => `uninote_outbox_${uid}`;
const timestampFields = new Set(['createdAt', 'updatedAt', 'deletedAt', 'created_at', 'updated_at', 'deleted_at']);
const volatileTimestampFields = new Set(['createdAt', 'created_at', 'updatedAt', 'updated_at', 'deletedAt', 'deleted_at']);

const normalizedTimestamp = (value: any): any => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : value;
  if (value instanceof Date) {
    const parsed = value.getTime();
    return Number.isFinite(parsed) ? parsed : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof value?.toMillis === 'function') return normalizedTimestamp(value.toMillis());
  if (typeof value?.seconds === 'number') return timestampMs(value);
  return value;
};

/** Canonicalize durable fields without letting client flags or timestamp
 * representations create a conflict. When includeTimestamps is false, creation,
 * update, and deletion timestamps are omitted; callers compare deletion state
 * separately. */
export function canonicalAccountItem(value: any, includeTimestamps = true): string {
  const { isLocalOnly: _localOnly, isImported: _imported, restoreRequested: _restoreRequested, permanentDeleteRequested: _permanentDeleteRequested, ...item } = value || {};
  const normalize = (entry: any, key = ''): any => {
    if (Array.isArray(entry)) return entry.map(child => normalize(child));
    if (entry && typeof entry === 'object' && !(entry instanceof Date)) {
      return Object.fromEntries(Object.entries(entry)
        .filter(([childKey]) => includeTimestamps || !volatileTimestampFields.has(childKey))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([childKey, childValue]) => [childKey, normalize(childValue, childKey)]));
    }
    if (timestampFields.has(key)) return normalizedTimestamp(entry);
    return entry;
  };
  return JSON.stringify(normalize(item));
}

/** Compare user-visible content, excluding volatile creation/update/deletion
 * times and client-only flags. Deletion state is handled by accountItemsConflict. */
export function accountContentEquals(left: any, right: any): boolean {
  return canonicalAccountItem(left, false) === canonicalAccountItem(right, false);
}

/** A cloud deletion or a different cloud payload is a real conflict. Two soft
 * deletes with the same content are idempotent: retrying a delete must not
 * create a warning just because the other device used a different timestamp.
 * Different deleted payloads still need a recovery copy. */
export function accountItemsConflict(cloud: any, attempted: any): boolean {
  const cloudDeleted = cloud?.deletedAt != null;
  const attemptedDeleted = attempted?.deletedAt != null;
  if (cloudDeleted !== attemptedDeleted) return true;
  return !accountContentEquals(cloud, attempted);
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
    reconcileConflictRecords(uid);
    if (hasConflictBackups(deps.read(conflictKey(uid)))) {
      warn(uid, CONFLICT_WARNING, 'conflict');
    } else {
      // Clear both lanes: a conflict warning must not survive after its last
      // backup has been acknowledged, even when no outbox entry remains.
      warn(uid, null, 'conflict');
      warn(uid, null, 'sync');
    }
  };
  const pending = (uid: string): PendingWrite[] => {
    const raw = deps.read(outboxKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Invalid outbox. Export local data before attempting recovery.');
    return parsed;
  };
  const write = (key: string, value: string, label: string) => {
    let result: unknown;
    try { result = deps.write(key, value); }
    catch (error) { throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`); }
    // writeLocalValue returns false when a durable lane has failed. Keep the
    // outbox entry in that case rather than acknowledging the only copy.
    if (result === false) throw new Error(`${label}: device storage is not writable`);
  };
  const readConflictRecords = (uid: string): any[] => {
    const raw = deps.read(conflictKey(uid));
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
      // Preserve an unusual legacy value inside a valid archive instead of
      // replacing it with a new array and losing the recovery copy.
      return [{ legacyBackup: parsed }];
    } catch {
      return [{ legacyBackup: raw }];
    }
  };
  function reconcileConflictRecords(uid: string) {
    const reconciler = deps.isConflictBackupResolved;
    const raw = deps.read(conflictKey(uid));
    if (!reconciler || !raw || !hasConflictBackups(raw)) return;
    let records: any[];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      records = parsed;
    } catch { return; }
    const now = Date.now();
    let changed = false;
    const next = records.map(record => {
      if (!record || typeof record !== 'object' || record.acknowledgedAt != null || record.resolvedAt != null) return record;
      let resolved = false;
      try { resolved = reconciler(uid, record); } catch { return record; }
      if (!resolved) return record;
      changed = true;
      return { ...record, resolvedAt: now, resolution: 'superseded' };
    });
    if (!changed) return;
    try { write(conflictKey(uid), JSON.stringify(next), 'Could not reconcile conflict backup'); }
    catch { /* Keep the active warning if the archive cannot be updated. */ }
  }
  const recordConflict = (uid: string, kind: AccountKind, snapshot: AccountItem, result: AccountItem) => {
    const previous = readConflictRecords(uid);
    const entry = { kind, original: snapshot, cloud: result, recordedAt: Date.now() };
    const duplicate = previous.some((record: any) => record && typeof record === 'object'
      && record.acknowledgedAt == null && record.resolvedAt == null
      && record.kind === kind
      && canonicalAccountItem(record.original) === canonicalAccountItem(snapshot)
      && canonicalAccountItem(record.cloud) === canonicalAccountItem(result));
    if (!duplicate) write(conflictKey(uid), JSON.stringify([...previous, entry]), 'Could not save conflict backup');
  };

  function stage(uid: string, kind: AccountKind, data: AccountItem) {
    deps.assertOwner(uid);
    const entries = pending(uid).filter(p => p.kind !== kind || p.data.id !== data.id);
    deps.write(outboxKey(uid), JSON.stringify([...entries, { kind, data }]));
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
      const outcome = deps.commitWithOutcome
        ? await deps.commitWithOutcome(uid, kind, data)
        : { data: await deps.commit(uid, kind, data) };
      const result = outcome.data;
      const conflict = outcome.conflict ?? accountItemsConflict(result, data);
      // Persist the recovery copy before acknowledging the outbox or changing
      // the local cache. If this fails, the attempted edit remains staged.
      if (conflict) recordConflict(uid, kind, snapshot, result);

      // A late acknowledgement must never clear a more recent pending edit.
      const entries = pending(uid);
      const own = entries.find(p => p.kind === kind && p.data.id === snapshot.id);
      if (own && JSON.stringify(own.data) === JSON.stringify(snapshot)) {
        // Cache first. If caching throws, leave the outbox entry in place so a
        // later retry can finish the acknowledgement without losing the edit.
        deps.cache(uid, kind, result);
        write(outboxKey(uid), JSON.stringify(entries.filter(p => p !== own)), 'Could not acknowledge cloud write');
      }
      if (conflict) warn(uid, CONFLICT_WARNING, 'conflict');
      else if (!pending(uid).length) warnSyncSettled(uid);
      return result;
    }).catch(error => {
      warn(uid, 'Cloud sync is pending or failed. Local data and image Blobs are retained; they will retry automatically when connected.');
      throw error;
    });
  }

  const acknowledgeConflicts = (uid: string): boolean => {
    deps.assertOwner(uid);
    const raw = deps.read(conflictKey(uid));
    if (!hasConflictBackups(raw)) {
      warnSyncSettled(uid);
      return false;
    }
    // The UI calls this only after downloadFile has initiated the download.
    // Keep the archive itself; acknowledgement controls warning state only.
    write(conflictKey(uid), acknowledgeConflictBackupRecord(raw), 'Could not acknowledge conflict backup');
    warnSyncSettled(uid);
    return true;
  };

  return {
    stage, commit, acknowledgeConflicts,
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
