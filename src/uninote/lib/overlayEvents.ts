/**
 * Notify both overlay owners that a new panel is about to open.
 *
 * The event is deliberately emitted before the opening state update. Each
 * owner closes its own panels synchronously; the initiating panel then opens
 * normally. This keeps dashboard and editor panels mutually exclusive without
 * tying their React state together.
 */
export const OVERLAY_OPEN_EVENT = 'pk-overlay-open';

export function emitOverlayOpen(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OVERLAY_OPEN_EVENT));
}
