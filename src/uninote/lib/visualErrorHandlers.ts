/**
 * Capture-phase load/error handling for previewed visual embeds.
 *
 * Two invariants matter:
 *  - Only a real `blob:` failure may mark a wrapper `.visual-broken`. An
 *    empty/unset `src` during async hydration must never poison the DOM.
 *  - A successful load ALWAYS clears `.visual-broken`; without this, React
 *    reusing the wrapper DOM node after hydration kept showing the old error
 *    message even though valid visual bytes had loaded.
 */
export function attachVisualStatusHandlers(container: HTMLElement): () => void {
  const onMediaError = (e: Event) => {
    const img = e.target as HTMLImageElement | null;
    const wrapper = img?.closest?.('.visual-embed-wrapper');
    if (!wrapper) return;
    if (/^blob:/i.test(img.getAttribute('src') || '')) wrapper.classList.add('visual-broken');
    else wrapper.classList.remove('visual-broken');
  };
  const onMediaLoad = (e: Event) => {
    const img = e.target as HTMLImageElement | null;
    const wrapper = img?.closest?.('.visual-embed-wrapper');
    if (wrapper) wrapper.classList.remove('visual-broken');
  };
  container.addEventListener('error', onMediaError, true);
  container.addEventListener('load', onMediaLoad, true);
  return () => {
    container.removeEventListener('error', onMediaError, true);
    container.removeEventListener('load', onMediaLoad, true);
  };
}

/** Drop stale broken markers whose image has since loaded successfully. */
export function clearRecoveredVisualErrors(container: HTMLElement): void {
  container.querySelectorAll('.visual-embed-wrapper.visual-broken').forEach(wrapper => {
    const img = wrapper.querySelector('img');
    if (img && /^blob:/i.test(img.getAttribute('src') || '') && img.complete && img.naturalWidth > 0) {
      wrapper.classList.remove('visual-broken');
    }
  });
}
