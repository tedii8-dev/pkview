import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOOT_STEP_TIMEOUT_MS, withBootTimeout } from '../src/uninote/lib/bootTimeout';
import { mapWithConcurrency } from '../src/uninote/lib/concurrency';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('startup and bounded asynchronous work', () => {
  it('clears a successful boot timeout instead of warning later', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = withBootTimeout(Promise.resolve('ready'), 'device storage');
    await expect(result).resolves.toBe('ready');
    await vi.advanceTimersByTimeAsync(BOOT_STEP_TIMEOUT_MS * 2);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reports a genuinely stalled boot step and releases the UI', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = withBootTimeout(new Promise(() => undefined), 'folder vault');
    await vi.advanceTimersByTimeAsync(BOOT_STEP_TIMEOUT_MS);
    await expect(result).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('folder vault'));
  });

  it('bounds concurrency while preserving result order', async () => {
    let active = 0;
    let maximum = 0;
    const result = await mapWithConcurrency([1, 2, 3, 4, 5], async (value, index) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 4 + index));
      active--;
      return value * 2;
    }, 2);
    expect(result).toEqual([2, 4, 6, 8, 10]);
    expect(maximum).toBe(2);
  });
});
