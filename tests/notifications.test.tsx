import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ErrorNotice } from '../src/uninote/components/ErrorNotice';
import { ERROR_NOTICE_TIMEOUT_MS, toastTimeoutForType } from '../src/uninote/lib/notifications';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('deep-blue error notices', () => {
  it('uses a three-minute error lifetime but keeps short informational toasts', () => {
    expect(ERROR_NOTICE_TIMEOUT_MS).toBe(180_000);
    expect(toastTimeoutForType('error')).toBe(180_000);
    expect(toastTimeoutForType('info')).toBe(4_000);
    expect(toastTimeoutForType('success')).toBe(4_000);
  });

  it('has an accessible X control and dismisses automatically after three minutes', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<ErrorNotice message="Could not save this change" onDismiss={onDismiss} />);
    const alert = screen.getByRole('alert');
    expect(alert.className).toContain('bg-[#071a33]/95');
    expect(alert.className).not.toContain('amber');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    cleanup();

    onDismiss.mockClear();
    render(<ErrorNotice message="A different error" onDismiss={onDismiss} />);
    vi.advanceTimersByTime(ERROR_NOTICE_TIMEOUT_MS - 1);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('can keep a safety-critical conflict notice visible until the user acts', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<ErrorNotice message="Resolve the cloud conflict" onDismiss={onDismiss} autoDismiss={false} />);
    vi.advanceTimersByTime(ERROR_NOTICE_TIMEOUT_MS * 2);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
