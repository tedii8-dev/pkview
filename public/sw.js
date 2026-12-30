/* Pk-Note offline shell. Notes/images remain in IndexedDB; this caches only
 * same-origin application code and static assets. */
const CACHE_PREFIX = 'pk-note-shell-';
const CACHE = `${CACHE_PREFIX}v8`;
const ROOT = '/';
const ROOT_URL = new URL(ROOT, self.location.origin).href;
const PRECACHE_ASSETS = [
  '/manifest.webmanifest',
  '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png',
  // The offline simulation compiler: without these, bundled projects could
  // not open on a fresh offline load even though the notes themselves were fine.
  '/pk-project-vendor.js', '/pk-project-vendor-manifest.json', '/pk-tailwind-browser.js',
  '/prompts/DiagramC.pdf', '/prompts/Simulation.pdf',
  '/fonts/JetBrainsMono-Bold.woff2', '/fonts/JetBrainsMono-Medium.woff2', '/fonts/JetBrainsMono-Regular.woff2',
  '/fonts/Lexend-Bold.woff2', '/fonts/Lexend-Medium.woff2', '/fonts/Lexend-Regular.woff2', '/fonts/Lexend-SemiBold.woff2',
  '/fonts/Lora-Bold.woff2', '/fonts/Lora-Italic.woff2', '/fonts/Lora-Medium.woff2', '/fonts/Lora-Regular.woff2', '/fonts/Lora-SemiBold.woff2',
  '/fonts/SourceSerif-Bold.woff2', '/fonts/SourceSerif-Italic.woff2', '/fonts/SourceSerif-Regular.woff2', '/fonts/SourceSerif-SemiBold.woff2',
];

const sameOrigin = url => url.origin === self.location.origin;
const staticAsset = url => sameOrigin(url) && (
  url.pathname.startsWith('/_next/static/')
  || url.pathname.startsWith('/fonts/')
  || url.pathname.startsWith('/pk-project-vendor')
  || url.pathname === '/pk-tailwind-browser.js'
  || url.pathname.startsWith('/prompts/')
  || /\.(?:png|svg|ico|woff2?)$/i.test(url.pathname)
);
// Next's /_next/static and bundled font files are content-addressed or
// effectively immutable. Generated vendor files and other static assets must
// instead revalidate so a deployment is not hidden by an old cache entry.
const cacheFirstAsset = url => sameOrigin(url) && (
  url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/fonts/')
);
const requestFor = value => new Request(new URL(value, self.location.origin).href, { cache: 'no-store' });

async function cacheResponse(cache, request, response) {
  if (!response || !response.ok || response.type === 'opaque') return false;
  try {
    await cache.put(request, response.clone());
    return true;
  } catch {
    // A full/quota-limited cache must not discard a valid network response or
    // make an otherwise usable offline navigation fail.
    return false;
  }
}

async function fetchAndCache(cache, value) {
  const request = typeof value === 'string' ? requestFor(value) : value;
  const response = await fetch(request);
  await cacheResponse(cache, request, response);
  return response;
}

/* Next's CSS can reference KaTeX and other font/media files which are not
 * present as HTML tags. Follow those same-origin URLs while precaching. */
async function cacheCssDependencies(cache, request, response) {
  if (!request.url.includes('.css')) return;
  let css;
  try { css = await response.clone().text(); } catch { return; }
  const dependencies = new Set();
  for (const match of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
    const value = match[2].trim();
    if (!value || /^(?:data|blob):/i.test(value)) continue;
    try {
      const url = new URL(value, request.url);
      if (sameOrigin(url) && staticAsset(url)) dependencies.add(url.href);
    } catch { /* Ignore malformed CSS URLs. */ }
  }
  await Promise.all([...dependencies].map(async url => {
    try { await fetchAndCache(cache, url); } catch { /* Keep the rest of the shell. */ }
  }));
}

async function precacheShell() {
  const cache = await caches.open(CACHE);
  // The HTML is required; a worker that cannot cache it should not replace a
  // working older worker. Individual optional assets may fail independently.
  const rootResponse = await fetch(requestFor(ROOT_URL));
  if (!rootResponse.ok) throw new Error(`Offline shell unavailable: ${rootResponse.status}`);
  const rootCached = await cacheResponse(cache, requestFor(ROOT_URL), rootResponse);
  if (!rootCached) throw new Error('Offline shell could not be cached');
  const html = await rootResponse.clone().text();
  const assets = new Set(PRECACHE_ASSETS);
  for (const match of html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const url = new URL(match[1], self.location.origin);
      if (sameOrigin(url) && url.pathname.startsWith('/_next/static/')) assets.add(url.pathname + url.search);
    } catch { /* Ignore malformed HTML asset URLs. */ }
  }
  await Promise.all([...assets].map(async asset => {
    try {
      const request = requestFor(asset);
      const response = await fetch(request);
      await cacheResponse(cache, request, response);
      await cacheCssDependencies(cache, request, response);
    } catch { /* A later runtime request can retry an optional asset. */ }
  }));
}

async function primeCache(values) {
  const cache = await caches.open(CACHE);
  await Promise.all(values.map(async value => {
    try {
      const url = new URL(value, self.location.origin);
      if (!staticAsset(url)) return;
      const request = requestFor(url.href);
      if (await cache.match(request)) return;
      await fetchAndCache(cache, request);
    } catch { /* Best-effort priming; runtime caching remains available. */ }
  }));
}

self.addEventListener('install', event => {
  event.waitUntil(precacheShell());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') {
    void self.skipWaiting();
    return;
  }
  if (event.data?.type === 'PRIME_CACHE' && Array.isArray(event.data.urls)) {
    event.waitUntil(primeCache(event.data.urls.slice(0, 200)));
  }
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!sameOrigin(url) || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        // Cache the app shell, not a protected/login redirect or an API-like
        // response. The original deep link remains in the browser URL.
        if (response.ok && sameOrigin(new URL(response.url))) {
          const cache = await caches.open(CACHE);
          await cacheResponse(cache, requestFor(ROOT_URL), response);
          return response;
        }
        if (!response.ok) {
          // Captive portals and offline proxies sometimes return a 503 instead
          // of rejecting fetch. Serve the saved app shell in that case too.
          const cache = await caches.open(CACHE);
          const cached = (await cache.match(request)) || (await cache.match(ROOT_URL));
          if (cached) return cached;
        }
        return response;
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match(request)) || (await cache.match(ROOT_URL)) || Response.error();
      }
    })());
    return;
  }

  if (!staticAsset(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request) || await cache.match(request, { ignoreSearch: true });
    if (cacheFirstAsset(url) && cached) return cached;
    try {
      const response = await fetch(request);
      await cacheResponse(cache, request, response);
      return response;
    } catch {
      // Offline fallback applies to every static asset, including assets that
      // normally revalidate while online.
      if (cached) return cached;
      return Response.error();
    }
  })());
});
