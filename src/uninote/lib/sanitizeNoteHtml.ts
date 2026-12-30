import { isLocalMediaObjectUrl } from '../utils/mediaStore';
import { getLocalVisualMeta, isLocalVisualObjectUrl } from './visualsStore';
import DOMPurify from 'dompurify';
import { isVisualId } from './visualMarker';

// Keep a narrow note vocabulary. Scripts, forms, base, objects, arbitrary SVG,
// srcdoc, event handlers and CSS are never accepted from note content.
const tags = [
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote',
  'ul', 'ol', 'li', 'pre', 'code', 'strong', 'b', 'em', 'i', 'del', 's',
  'u', 'mark', 'sub', 'sup', 'a', 'img', 'div', 'span', 'table', 'thead',
  'tbody', 'tfoot', 'tr', 'th', 'td', 'iframe', 'button', 'svg', 'path', 'circle',
];
const attributes = [
  'style', 'class', 'title', 'href', 'src', 'alt', 'width', 'height', 'loading', 'hidden',
  'colspan', 'rowspan', 'start', 'type', 'aria-label',
  'data-video-id', 'data-raw-url', 'data-media-type', 'data-align', 'data-size', 'data-visual-id', 'data-visual-kind', 'data-visual-title',
  // Deferred simulation source (inline sims boot only when the user taps Run).
  'data-src',
  'viewBox', 'fill', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'd', 'cx', 'cy', 'r', 'xmlns', 'allowfullscreen',
];

const isSafeUrl = (value: string, image = false): boolean => {
  if (/^[\u0000-\u0020]|[\u0000-\u001f\u007f]/.test(value)) return false;
  if (image && (isLocalMediaObjectUrl(value) || isLocalVisualObjectUrl(value))) return true;
  // Never accept arbitrary blob: URLs from note content. A top-level navigation
  // to a same-origin blob executes with full origin privileges; only URLs this
  // app minted for a known local image/visual may appear, and only in src.
  if (image && /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]+$/i.test(value)) return true;
  // Relative paths, local media IDs, fragments, and explicit web links only.
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return /^https?:\/\//i.test(value);
  return !value.startsWith('//') && !value.includes('\\');
};

const ALLOWED_DATA_ATTRS = new Set([
  'data-video-id', 'data-raw-url', 'data-media-type', 'data-align', 'data-size',
  'data-visual-id', 'data-visual-kind', 'data-visual-title',
]);

DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  // Deferred simulation source: the exact same ownership gate as src, so a
  // lazy visual iframe can only ever point at the app-minted URL for its own
  // visual ID. Everything else about it stays stripped.
  if (data.attrName === 'data-src') {
    const lazyVisualId = node.nodeName === 'IFRAME' ? (node.getAttribute('data-visual-id') || '').toLowerCase() : '';
    data.keepAttr = node.nodeName === 'IFRAME' && isVisualId(lazyVisualId)
      && /^blob:[a-z][a-z\d+.-]*:[^\s"']+$/i.test(data.attrValue)
      && getLocalVisualMeta(lazyVisualId)?.url === data.attrValue;
    return;
  }
  // Explicit data-* allowlist: ALLOW_DATA_ATTR:false with a custom
  // ALLOWED_URI_REGEXP drops validated data-video-id, so enforce the narrow
  // allowlist here instead and keep every media attribute intact.
  if (data.attrName.startsWith('data-') && !ALLOWED_DATA_ATTRS.has(data.attrName)) {
    data.keepAttr = false;
    return;
  }
  // Preserve the editor's highlight colors, never arbitrary note CSS.
  if (data.attrName === 'style') {
    const highlight = node.nodeName === 'MARK' && data.attrValue.match(
      /^background-color:\s*(#[a-f\d]{6});\s*color:\s*black;\s*border-radius:\s*2px;\s*padding:\s*0 4px;?$/i,
    );
    const lazyVisualId = node.nodeName === 'IFRAME' ? (node.getAttribute('data-visual-id') || '').toLowerCase() : '';
    const hiddenLazyVisual = node.nodeName === 'IFRAME' && isVisualId(lazyVisualId)
      && getLocalVisualMeta(lazyVisualId)?.url === node.getAttribute('data-src')
      && /^display\s*:\s*none\s*;?$/i.test(data.attrValue);
    // The block utility on a simulation iframe can override the HTML hidden
    // attribute. Preserve only this exact, ownership-checked lazy-player style;
    // arbitrary note CSS remains forbidden.
    data.keepAttr = Boolean(highlight || hiddenLazyVisual);
    if (highlight) data.attrValue = `background-color: ${highlight[1]}; color: black; border-radius: 2px; padding: 0 4px;`;
    else if (hiddenLazyVisual) data.attrValue = 'display:none';
  }
  if (['fill', 'stroke'].includes(data.attrName)) {
    data.keepAttr = /^(none|currentColor|#[a-f\d]{3,8})$/i.test(data.attrValue);
  }
  if (['src', 'href', 'data-raw-url'].includes(data.attrName)) {
    const isBlob = /^blob:/i.test(data.attrValue);
    // A visual iframe must use the exact blob URL minted for its own visual
    // ID. A valid-looking ID or URL shape alone is not proof of ownership.
    const isValidBlob = /^blob:[a-z][a-z\d+.-]*:[^\s"']+$/i.test(data.attrValue);
    // Iframe src is finally vetted in afterSanitizeAttributes; any iframe
    // without the exact app-minted visual URL is removed from the DOM.
    const visualId = node.nodeName === 'IFRAME' ? (node.getAttribute('data-visual-id') || '').toLowerCase() : '';
    const ownedVisualBlob = node.nodeName === 'IFRAME' && isVisualId(visualId)
      && getLocalVisualMeta(visualId)?.url === data.attrValue;
    const canUseBlob = data.attrName === 'src' && (
      (node.nodeName === 'IFRAME' && isValidBlob && ownedVisualBlob)
      || (node.nodeName === 'IMG' && (isLocalMediaObjectUrl(data.attrValue) || isLocalVisualObjectUrl(data.attrValue)))
    );
    data.keepAttr = isBlob ? canUseBlob : isSafeUrl(data.attrValue, data.attrName !== 'href');
  }
  if (data.attrName === 'data-align') data.keepAttr = /^(left|center|right)$/.test(data.attrValue);
  if (data.attrName === 'data-size') data.keepAttr = /^(small|medium|large|full)$/.test(data.attrValue);
  if (data.attrName === 'data-video-id') data.keepAttr = /^[\w-]{11}$/.test(data.attrValue);
  if (data.attrName === 'data-media-type') data.keepAttr = /^(image|video|visual)$/.test(data.attrValue);
  if (data.attrName === 'data-visual-id') data.keepAttr = isVisualId(data.attrValue);
  if (data.attrName === 'data-visual-kind') data.keepAttr = /^(simulation|diagram|graph)$/.test(data.attrValue);
});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeName !== 'IFRAME') return;
  const frame = node as HTMLIFrameElement;
  // Absolute, exact host, exact embed path, numeric start only. No alternate
  // hosts, credentials, ports, srcdoc, arbitrary query parameters or fragments.
  const src = frame.getAttribute('src') || '';
  if (/^https:\/\/www\.youtube-nocookie\.com\/embed\/[a-zA-Z0-9_-]{11}(?:\?start=\d+)?$/.test(src)) {
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    frame.setAttribute('loading', 'lazy');
    frame.removeAttribute('allowfullscreen');
    frame.setAttribute('allow', 'encrypted-media; picture-in-picture; fullscreen');
    return;
  }
  // VS visuals: a same-origin blob document in an opaque-origin sandbox.
  // allow-scripts WITHOUT allow-same-origin: the simulation can run, draw and
  // interact, but cannot read the note, storage, cookies or parent page.
  // Inline simulations boot lazily, so the URL may still sit in data-src with
  // src empty until the user taps Run; the same strict gate applies to it.
  const visualId = frame.getAttribute('data-visual-id') || '';
  const visualUrl = frame.getAttribute('src') || frame.getAttribute('data-src') || '';
  if (isVisualId(visualId) && getLocalVisualMeta(visualId.toLowerCase())?.url === visualUrl) {
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.removeAttribute('loading');
    frame.removeAttribute('allowfullscreen');
    // Simulations may request fullscreen / pointer-lock (user-gesture gated);
    // the opaque sandbox still blocks storage, cookies and parent access.
    frame.setAttribute('allow', 'fullscreen; pointer-lock');
    return;
  }
  frame.remove();
});

export function sanitizeNoteHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: tags,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
    ALLOWED_ATTR: attributes,
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: false,
    // DOMPurify v3 URI-checks SVG geometry attributes against ALLOWED_URI_REGEXP,
    // stripping <path d="..."> (the gear icon's outline, and every SVG diagram's
    // paths) and leaving only <circle r="3"> — the tiny white "sitting dot".
    // These attributes are pure geometry/paint data, never URLs.
    ADD_URI_SAFE_ATTR: ['d', 'viewBox', 'cx', 'cy', 'r', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'width', 'height'],
    FORBID_TAGS: ['script', 'style', 'base', 'form', 'input', 'object', 'embed', 'link', 'meta'],
    FORBID_ATTR: ['srcdoc', 'action', 'formaction', 'id', 'name'],
    SANITIZE_NAMED_PROPS: true,
  });
}
