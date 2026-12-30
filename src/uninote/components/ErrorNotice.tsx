import React, { useEffect, useRef } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { ERROR_NOTICE_CLASS_NAME, ERROR_NOTICE_TIMEOUT_MS } from '../lib/notifications';

interface ErrorNoticeProps {
  message: string;
  onDismiss: () => void;
  actions?: React.ReactNode;
  className?: string;
  /** Safety-critical conflict notices can opt out of the timer. Ordinary
   * errors, import failures and storage notices dismiss after three minutes. */
  autoDismiss?: boolean;
  dismissLabel?: string;
}

/** Shared deep-blue error surface with an explicit close control and a
 * bounded, message-scoped lifetime. The callback ref prevents an inline
 * callback from restarting the timer on every parent render. */
export function ErrorNotice({
  message,
  onDismiss,
  actions,
  className,
  autoDismiss = true,
  dismissLabel = 'Dismiss error',
}: ErrorNoticeProps) {
  const dismissRef = useRef(onDismiss);
  useEffect(() => { dismissRef.current = onDismiss; }, [onDismiss]);
  useEffect(() => {
    if (!autoDismiss) return;
    const timer = setTimeout(() => dismissRef.current(), ERROR_NOTICE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [message, autoDismiss]);

  return (
    <div
      role="alert"
      className={cn(
        'error-notice rounded-xl border px-3.5 py-3 text-xs shadow-md flex items-center gap-3',
        ERROR_NOTICE_CLASS_NAME,
        className,
      )}
    >
      <AlertCircle className="w-4 h-4 shrink-0 text-blue-300" aria-hidden="true" />
      <div className="flex-1 min-w-0 leading-relaxed">{message}</div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      <button
        type="button"
        onClick={() => dismissRef.current()}
        className="p-1 rounded-lg text-blue-300/80 hover:text-blue-100 hover:bg-blue-400/10 transition-colors shrink-0 cursor-pointer"
        aria-label={dismissLabel}
        title={dismissLabel}
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
