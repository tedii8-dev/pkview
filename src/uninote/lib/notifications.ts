/** User-facing error notices stay readable long enough to act on, without
 * becoming permanent screen clutter. Success and informational toasts keep
 * their short lifetime; errors and actionable warnings use this duration. */
export const ERROR_NOTICE_TIMEOUT_MS = 3 * 60 * 1000;
export const SHORT_TOAST_TIMEOUT_MS = 4000;

/** Deep navy is intentional: amber/red error treatment made failures look
 * like ordinary warnings and was difficult to distinguish in dark themes. */
export const ERROR_NOTICE_CLASS_NAME = 'bg-[#071a33]/95 border-[#1e4976] text-[#dbeafe]';

export function toastTimeoutForType(type: 'info' | 'success' | 'error'): number {
  return type === 'error' ? ERROR_NOTICE_TIMEOUT_MS : SHORT_TOAST_TIMEOUT_MS;
}
