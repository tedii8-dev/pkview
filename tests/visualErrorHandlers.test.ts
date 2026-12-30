import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachVisualStatusHandlers } from '../src/uninote/lib/visualErrorHandlers';
import { ERROR_NOTICE_TIMEOUT_MS } from '../src/uninote/lib/notifications';

describe('visual error notices', () => {
  let cleanup: (() => void) | undefined;

  beforeEach(() => {
    document.body.innerHTML = '<div class="image-embed-wrapper"><img src="blob:https://example.test/broken"></div>';
    cleanup = attachVisualStatusHandlers(document.body);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('offers an accessible dismiss control and removes only the notice', () => {
    const image = document.querySelector('img')!;
    image.dispatchEvent(new Event('error', { bubbles: true }));
    const notice = document.querySelector('.visual-runtime-hint')!;
    expect(notice.getAttribute('role')).toBe('alert');
    const dismiss = notice.querySelector('button[aria-label="Dismiss visual error"]') as HTMLButtonElement;
    expect(dismiss).toBeTruthy();
    dismiss.click();
    expect(document.querySelector('.visual-runtime-hint')).toBeNull();
    expect(document.querySelector('img')).toBe(image);
  });

  it('dismisses after 180000 ms and clears a recovered image', () => {
    vi.useFakeTimers();
    const image = document.querySelector('img')!;
    image.dispatchEvent(new Event('error', { bubbles: true }));
    expect(document.querySelector('.visual-runtime-hint')).toBeTruthy();
    vi.advanceTimersByTime(ERROR_NOTICE_TIMEOUT_MS - 1);
    expect(document.querySelector('.visual-runtime-hint')).toBeTruthy();
    vi.advanceTimersByTime(1);
    expect(document.querySelector('.visual-runtime-hint')).toBeNull();

    image.dispatchEvent(new Event('error', { bubbles: true }));
    image.dispatchEvent(new Event('load', { bubbles: true }));
    expect(document.querySelector('.visual-runtime-hint')).toBeNull();
    expect(document.querySelector('.image-embed-wrapper')!.classList.contains('visual-broken')).toBe(false);
  });
});
