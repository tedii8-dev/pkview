import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCloudWarning,
  getCloudWarning,
  subscribeCloudStatus,
  getCloudWarningKind,
  setCloudWarning,
} from '../src/uninote/lib/cloudStatus';
import { acknowledgeConflictBackups, hasConflictBackups } from '../src/uninote/lib/cloudSync';

describe('cloud warning recovery', () => {
  beforeEach(() => setCloudWarning(null));

  it('clears only the warning kind whose operation recovered', () => {
    setCloudWarning('Missing image', 'health');
    clearCloudWarning('refresh');
    expect(getCloudWarning()).toBe('Missing image');

    setCloudWarning('Connection is weak', 'refresh');
    expect(getCloudWarningKind()).toBe('refresh');
    clearCloudWarning('refresh');
    expect(getCloudWarning()).toBeNull();
    expect(getCloudWarningKind()).toBeNull();
  });

  it('also clears the legacy recurring refresh message', () => {
    setCloudWarning('Could not refresh cloud notes. Showing the local account cache and pending changes; Retry cloud sync when connected.');
    clearCloudWarning('refresh');
    expect(getCloudWarning()).toBeNull();
  });

  it('does not treat an empty conflict array as a backup', () => {
    expect(hasConflictBackups(null)).toBe(false);
    expect(hasConflictBackups('[]')).toBe(false);
    expect(hasConflictBackups('[{"kind":"notes"}]')).toBe(true);
    expect(hasConflictBackups('not-json')).toBe(true);
    // Falsy JSON legacy values must not disappear without a recovery copy.
    expect(hasConflictBackups('null')).toBe(true);
    expect(hasConflictBackups('false')).toBe(true);
    expect(hasConflictBackups('0')).toBe(true);
    expect(hasConflictBackups('""')).toBe(true);
  });

  it('retains acknowledged backups without keeping the warning active', () => {
    const raw = JSON.stringify([{ kind: 'notes', original: { id: 'n1' }, cloud: { id: 'n1', title: 'cloud' } }]);
    const acknowledged = acknowledgeConflictBackups(raw, 123);
    expect(hasConflictBackups(acknowledged)).toBe(false);
    expect(JSON.parse(acknowledged)[0]).toMatchObject({ acknowledgedAt: 123, original: { id: 'n1' }, cloud: { id: 'n1', title: 'cloud' } });
    expect(acknowledgeConflictBackups(acknowledged, 456)).toBe(acknowledged);
  });

  it('preserves a malformed legacy backup when it is acknowledged', () => {
    const acknowledged = acknowledgeConflictBackups('not-json', 123);
    expect(hasConflictBackups(acknowledged)).toBe(false);
    expect(JSON.parse(acknowledged)[0].legacyBackup).toBe('not-json');
  });

  it('does not notify listeners repeatedly for the same retry warning', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCloudStatus(listener);
    setCloudWarning('Same conflict', 'conflict');
    setCloudWarning('Same conflict', 'conflict');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
