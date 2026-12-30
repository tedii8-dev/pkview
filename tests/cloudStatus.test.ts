import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearCloudWarning,
  getCloudWarning,
  getCloudWarningKind,
  setCloudWarning,
} from '../src/uninote/lib/cloudStatus';
import { hasConflictBackups } from '../src/uninote/lib/cloudSync';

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
  });
});
