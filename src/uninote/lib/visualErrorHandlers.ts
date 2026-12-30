import { repairVisualAsset } from './visualsStore';
import { ERROR_NOTICE_TIMEOUT_MS } from './notifications';

function clearVisualRuntimeHint(wrapper: Element): void {
  wrapper.querySelectorAll('.visual-runtime-hint').forEach(note => note.remove());
}

function showVisualRuntimeHint(wrapper: HTMLElement, message: string): void {
  clearVisualRuntimeHint(wrapper);
  const note = document.createElement('div');
  note.className = 'visual-runtime-hint';
  note.setAttribute('role', 'alert');
  const text = document.createElement('span');
  text.style.flex = '1';
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Dismiss visual error');
  close.style.cssText = 'background:none;border:0;color:#dbeafe;font-size:16px;cursor:pointer;line-height:1;padding:0 2px';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dismiss = () => { if (timer) clearTimeout(timer); note.remove(); };
  close.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });
  note.append(text, close);
  wrapper.appendChild(note);
  timer = setTimeout(dismiss, ERROR_NOTICE_TIMEOUT_MS);
}

/** Diagnose external assets without booting a deferred visual.
 *
 * An iframe with no src initially loads about:blank. That load event is not an
 * error and must never call repairVisualAsset: doing so mints a replacement
 * URL, revokes the deferred URL, and can leave Run pointing at a dead blob.
 * Real blob failures are handled by attachVisualStatusHandlers below. */
export function attachVisualLoadFallback(container: HTMLElement): () => void {
  const onMediaEvent = (e: Event) => {
    const el = e.target as HTMLIFrameElement | HTMLImageElement | HTMLScriptElement | null;
    const wrapper = el?.closest?.('.visual-embed-wrapper');
    if (!wrapper) return;
    const src = el?.getAttribute('src') || '';
    // Empty src is a hydration/deferred state, including about:blank load.
    if (!src || /^blob:/i.test(src)) return;
    if (e.type === 'error' && (el?.tagName === 'IMG' || el?.tagName === 'SCRIPT')) {
      showVisualRuntimeHint(wrapper as HTMLElement, `External asset "${src}" could not be loaded inside the sandbox.`);
    }
  };
  container.addEventListener('load', onMediaEvent, true);
  container.addEventListener('error', onMediaEvent, true);
  return () => {
    container.removeEventListener('load', onMediaEvent, true);
    container.removeEventListener('error', onMediaEvent, true);
  };
}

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
 * A real `blob:` decode failure also triggers a self-heal: legacy visuals with
 * a wrong SVG `xmlns` or invalid XML are repaired under the same
 * content-addressed ID and their `<img>` is refreshed in place. If the repair
 * converts an undecodable SVG into a sandboxed HTML document, the broken
 * `<img>` is replaced with an `<iframe>` inside the same wrapper. The guard is
 * keyed by `${id}:${src}` so a later cloud hydration or fresh blob URL gets a
 * new healing attempt instead of being permanently blocked.
 */
export function attachVisualStatusHandlers(container: HTMLElement): () => void {
  const attempted = new Set<string>();
  const onMediaError = (e: Event) => {
    const img = e.target as HTMLImageElement | null;
    const wrapper = img?.closest?.('.visual-embed-wrapper, .image-embed-wrapper, .media-embed-wrapper');
    if (!wrapper) return;
    const src = img.getAttribute('src') || '';
    if (!/^blob:/i.test(src)) {
      wrapper.classList.remove('visual-broken');
      clearVisualRuntimeHint(wrapper);
      return;
    }
    wrapper.classList.add('visual-broken');
    showVisualRuntimeHint(wrapper as HTMLElement, 'This image or visual could not be displayed — use the gear icon for options or re-insert it');
    // Ordinary image embeds (HEIC, corrupt bytes, unsupported codec) get an
    // honest notice instead of a blank frame; only VS visuals can self-heal.
    if (!wrapper.classList.contains('visual-embed-wrapper')) return;
    const id = (wrapper.getAttribute('data-visual-id') || '').toLowerCase();
    const guard = `${id}:${src}`;
    if (!id || attempted.has(guard)) return;
    attempted.add(guard);
    void repairVisualAsset(id).then(result => {
      if (!result?.url) return;
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
      if (result.html) {
        // Undecodable SVG repaired into a lenient sandboxed HTML document:
        // an <img> can never decode that blob, so swap in an iframe.
        container.querySelectorAll(`.visual-embed-wrapper[data-visual-id="${escaped}"]`).forEach(node => {
          const frame = document.createElement('iframe');
          frame.setAttribute('data-visual-id', id);
          frame.setAttribute('src', result.url);
          frame.setAttribute('title', wrapper.getAttribute('data-visual-title') || 'Visual');
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.setAttribute('referrerpolicy', 'no-referrer');
          frame.setAttribute('allow', 'fullscreen; pointer-lock');
          frame.className = 'w-full h-full absolute inset-0 rounded-2xl pointer-events-auto';
          const old = node.querySelector('img');
          if (old) old.replaceWith(frame);
          node.setAttribute('data-visual-kind', 'simulation');
          node.classList.add('visual-simulation-wrapper');
          node.classList.remove('visual-broken');
          clearVisualRuntimeHint(node);
        });
        return;
      }
      container.querySelectorAll(`.visual-embed-wrapper[data-visual-id="${escaped}"] img`).forEach(node => {
        if ((node as HTMLImageElement).getAttribute('src') !== result.url) (node as HTMLImageElement).src = result.url;
      });
    }).catch(() => undefined);
  };
  const onMediaLoad = (e: Event) => {
    const img = e.target as HTMLImageElement | null;
    const wrapper = img?.closest?.('.visual-embed-wrapper, .image-embed-wrapper, .media-embed-wrapper');
    if (wrapper) {
      wrapper.classList.remove('visual-broken');
      clearVisualRuntimeHint(wrapper);
    }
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
  container.querySelectorAll('.media-embed-wrapper.visual-broken').forEach(wrapper => {
    const img = wrapper.querySelector('img');
    if (img && /^blob:/i.test(img.getAttribute('src') || '') && img.complete && img.naturalWidth > 0) {
      wrapper.classList.remove('visual-broken');
      clearVisualRuntimeHint(wrapper);
    }
  });
}
