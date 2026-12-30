/** A timeout must never release a write lane: the underlying operation may still commit. */
export function createWriteQueue() {
  const lanes = new Map<string, Promise<unknown>>();
  return function enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = lanes.get(key) || Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    lanes.set(key, next);
    void next.finally(() => { if (lanes.get(key) === next) lanes.delete(key); }).catch(() => undefined);
    return next;
  };
}
export const enqueueNoteWrite = createWriteQueue();

/** Parse every timestamp representation used by the local and cloud stores.
 * Invalid values deliberately become a stable zero instead of Date.now(): a
 * read must not manufacture a new cloud version on every request. */
export function timestampMs(value: any): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return 0;
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value instanceof Date) {
    const parsed = value.getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value?.toMillis === 'function') return timestampMs(value.toMillis());
  if (typeof value?.seconds === 'number') {
    const parsed = value.seconds * 1000 + (value.nanoseconds || 0) / 1e6;
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}
export interface Versioned { id: string; updatedAt?: any; createdAt?: any; deletedAt?: number }
export const version = (item: Versioned) => timestampMs(item.updatedAt == null || item.updatedAt === '' ? item.createdAt : item.updatedAt);

export interface ConflictBackupRecord {
  kind: string;
  original: Versioned & Record<string, any>;
  cloud: Versioned & Record<string, any>;
  recordedAt: number;
  /** Set only after the user has initiated a download of this backup. */
  acknowledgedAt?: number;
  /** Set when reconciliation proves an old backup was not a real conflict. */
  resolvedAt?: number;
  [key: string]: any;
}

const object = (value: any): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Empty conflict arrays and already-acknowledged archives are not active
 * warnings. Malformed non-empty values remain visible so they cannot be
 * silently discarded. */
export function hasConflictBackups(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.some(entry => !object(entry) || entry.acknowledgedAt == null && entry.resolvedAt == null);
    }
    // Any non-array legacy value is an archive to preserve, including falsy
    // JSON values. Truthiness would hide values such as null, false, or 0.
    return true;
  } catch {
    // A malformed non-empty value is safer to surface than to silently hide.
    return true;
  }
}

/** Mark a downloaded conflict archive as acknowledged without deleting it.
 * The original and cloud values remain available for recovery. Invalid legacy
 * values are wrapped rather than overwritten, preserving their exact bytes in
 * the JSON representation. */
export function acknowledgeConflictBackups(raw: string | null, at: number = Date.now()): string {
  if (!raw) throw new Error('There is no conflict backup to acknowledge.');
  let parsed: any;
  try { parsed = JSON.parse(raw); }
  catch {
    return JSON.stringify([{ legacyBackup: raw, acknowledgedAt: at }]);
  }
  if (!Array.isArray(parsed)) {
    return JSON.stringify([{ legacyBackup: parsed, acknowledgedAt: at }]);
  }
  if (!parsed.length) throw new Error('There is no conflict backup to acknowledge.');
  // Real records are objects. Keep an unusual legacy array intact as one
  // archived value instead of dropping or rewriting individual entries.
  if (!parsed.every(object)) {
    return JSON.stringify([{ legacyBackup: parsed, acknowledgedAt: at }]);
  }
  let changed = false;
  const next = parsed.map(entry => {
    if (entry.acknowledgedAt != null || entry.resolvedAt != null) return entry;
    changed = true;
    return { ...entry, acknowledgedAt: at };
  });
  return changed ? JSON.stringify(next) : raw;
}

/** Cloud wins timestamp ties; tombstones are never overridden by stale cached data. */
export function mergeVersions<T extends Versioned>(local: T[], cloud: T[]): T[] {
  const map = new Map(local.map(item => [item.id, item]));
  for (const item of cloud) {
    const cached = map.get(item.id);
    const restoring = (value: T | undefined) => Boolean((value as any)?.restoreRequested) && value?.deletedAt == null;
    // A tombstone normally wins over cached data. The sole exception is an
    // explicitly newer restore, which may clear that tombstone. Compare versions
    // in both directions so an older cloud delete cannot hide a pending restore.
    if (cached?.deletedAt != null && item.deletedAt == null && (!restoring(item) || version(item) <= version(cached))) continue;
    if (restoring(cached) && item.deletedAt != null && version(cached) > version(item)) continue;
    if (!cached || version(item) >= version(cached) || item.deletedAt != null) map.set(item.id, item);
  }
  return [...map.values()].filter(item => item.deletedAt == null);
}
export function authTransitionGuard() {
  let uid: string | null | undefined;
  let epoch = 0;
  return {
    change(next: string | null) {
      if (uid === next) return null;
      uid = next;
      const captured = ++epoch;
      return () => captured === epoch;
    },
    invalidate() { epoch++; uid = undefined; }
  };
}
