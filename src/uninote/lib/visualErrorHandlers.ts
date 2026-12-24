import { repairVisualAsset } from './visualsStore';

/**
 * Capture-phase load/error handling for previewed visual embeds.
 *
 * Two invariants matter:
 *  - Only a real `blob:` failure may mark a wrapper `.visual-broken`. An
 *    empty/unset `src` during async hydration must never poison the DOM.
 *  - A successful load ALWAYS clears `.visual-broken`; without this, React
 *    reusing the wrapper DOM node after hydration kept showing the old error
 *    message even though valid visual bytes had loaded.
 *
 * A real `blob:` decode failure also triggers a one-shot self-heal: legacy
 * visuals with a wrong SVG `xmlns` or invalid XML are repaired under the same
 * content-addressed ID and their `<img>` is refreshed in place, so notes that
 * were already saved with broken bytes recover automatically.
 */
export function attachVisualStatusHandlers(container: HTMLElement): () => void {
  const attempted = new Set<string>();
  const onMediaError = (e: Event) => {
    const img = e.target as HTMLImageElement | null;
    const wrapper = img?.closest?.('.visual-embed-wrapper');
    if (!wrapper) return;
    if (!/^blob:/i.test(img.getAttribute('src') || '')) {
      wrapper.classList.remove('visual-broken');
      return;
    }
    wrapper.classList.add('visual-broken');
    const id = (wrapper.getAttribute('data-visual-id') || '').toLowerCase();
    if (!id || attempted.has(id)) return;
    attempted.add(id);
    void repairVisualAsset(id).then(url => {
      if (!url) return;
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
      container.querySelectorAll(`.visual-embed-wrapper[data-visual-id="${escaped}"] img`).forEach(node => {
        if ((node as HTMLImageElement).getAttribute('src') !== url) (node as HTMLImageElement).src = url;
      });
    }).catch(() => undefined);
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
