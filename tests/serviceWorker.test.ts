import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ORIGIN = 'https://pk-note.test';
const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');

class FakeRequest {
  url: string;
  method: string;
  mode: string;
  constructor(input: string | FakeRequest, init: { method?: string; mode?: string } = {}) {
    this.url = typeof input === 'string' ? new URL(input, ORIGIN).href : input.url;
    this.method = init.method || (typeof input === 'string' ? 'GET' : input.method) || 'GET';
    this.mode = init.mode || (typeof input === 'string' ? 'same-origin' : input.mode) || 'same-origin';
  }
}

class FakeResponse {
  body: string;
  status: number;
  ok: boolean;
  type = 'default';
  url: string;
  constructor(body = '', init: { status?: number; url?: string } = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    this.ok = this.status >= 200 && this.status < 300;
    this.url = init.url || ORIGIN + '/';
  }
  clone() { return new FakeResponse(this.body, { status: this.status, url: this.url }); }
  async text() { return this.body; }
}

class FakeCache {
  entries = new Map<string, FakeResponse>();
  failPut = false;
  async put(request: FakeRequest, response: FakeResponse) {
    if (this.failPut) throw new Error('quota');
    this.entries.set(request.url, response.clone());
  }
  async match(request: FakeRequest | string, options: { ignoreSearch?: boolean } = {}) {
    const url = typeof request === 'string' ? new URL(request, ORIGIN).href : request.url;
    if (this.entries.has(url)) return this.entries.get(url)!.clone();
    if (options.ignoreSearch) {
      const target = new URL(url);
      for (const [key, value] of this.entries) {
        const candidate = new URL(key);
        if (candidate.origin === target.origin && candidate.pathname === target.pathname) return value.clone();
      }
    }
    return undefined;
  }
}

function makeWorker() {
  const cachesByName = new Map<string, FakeCache>();
  const listeners = new Map<string, Array<(event: any) => void>>();
  let online = true;
  let rootStatus = 200;
  const cacheFor = (name: string) => {
    if (!cachesByName.has(name)) cachesByName.set(name, new FakeCache());
    return cachesByName.get(name)!;
  };
  const caches = {
    open: async (name: string) => cacheFor(name),
    keys: async () => [...cachesByName.keys()],
    delete: async (name: string) => cachesByName.delete(name),
  };
  const fetchMock = vi.fn(async (request: FakeRequest) => {
    if (!online) throw new TypeError('offline');
    const url = new URL(request.url);
    if (request.mode === 'navigate' || url.pathname === '/') return new FakeResponse('<!doctype html><html><head><script src="/_next/static/chunks/app.js"></script><link rel="stylesheet" href="/_next/static/css/app.css"></head><body>Pk-Note offline shell</body></html>', { url: request.url, status: rootStatus });
    if (url.pathname.endsWith('.css')) return new FakeResponse('body{background:url("/fonts/Lexend-Regular.woff2")}', { url: request.url });
    return new FakeResponse(`asset:${url.pathname}`, { url: request.url });
  });
  const self = {
    location: { origin: ORIGIN },
    clients: { claim: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(async () => undefined),
    addEventListener: (type: string, listener: (event: any) => void) => {
      listeners.set(type, [...(listeners.get(type) || []), listener]);
    },
  };
  const context = {
    self, caches, fetch: fetchMock, URL, Request: FakeRequest, Response: FakeResponse, console,
  };
  vm.runInNewContext(source, context, { filename: 'sw.js' });
  const dispatch = async (type: string, event: any = {}) => {
    let pending: Promise<unknown> | undefined;
    event.waitUntil = (promise: Promise<unknown>) => { pending = promise; };
    event.respondWith = (promise: Promise<unknown>) => { pending = promise; };
    for (const listener of listeners.get(type) || []) listener(event);
    if (pending) await pending;
    return pending;
  };
  return {
    cacheFor, cachesByName, dispatch, fetchMock, self,
    setOnline: (value: boolean) => { online = value; },
    setRootStatus: (value: number) => { rootStatus = value; },
  };
}

describe('offline application shell', () => {
  let worker: ReturnType<typeof makeWorker>;
  beforeEach(() => { worker = makeWorker(); });

  it('precaches the root, Next assets and CSS dependencies for a new tab', async () => {
    await worker.dispatch('install');
    const cache = worker.cacheFor('pk-note-shell-v8');
    expect(await cache.match(ORIGIN + '/')).toBeTruthy();
    expect(await cache.match(ORIGIN + '/_next/static/chunks/app.js')).toBeTruthy();
    expect(await cache.match(ORIGIN + '/_next/static/css/app.css')).toBeTruthy();
    expect(await cache.match(ORIGIN + '/fonts/Lexend-Regular.woff2')).toBeTruthy();
  });

  it('serves the cached shell for offline root and deep-link navigations', async () => {
    await worker.dispatch('install');
    worker.setOnline(false);
    for (const url of [ORIGIN + '/', ORIGIN + '/notes/abc?section=2']) {
      const response = await worker.dispatch('fetch', {
        request: new FakeRequest(url, { mode: 'navigate' }),
      }) as FakeResponse;
      expect(await response.text()).toContain('Pk-Note offline shell');
    }
  });

  it('falls back to the shell for a captive-portal 503', async () => {
    await worker.dispatch('install');
    worker.setRootStatus(503);
    const navigation = await worker.dispatch('fetch', {
      request: new FakeRequest(ORIGIN + '/notes/offline', { mode: 'navigate' }),
    }) as FakeResponse;
    expect(await navigation.text()).toContain('Pk-Note offline shell');
  });

  it('returns a valid runtime asset when its cache write hits quota', async () => {
    await worker.dispatch('install');
    worker.cacheFor('pk-note-shell-v8').failPut = true;
    const response = await worker.dispatch('fetch', {
      request: new FakeRequest(ORIGIN + '/fonts/Quota.woff2'),
    }) as FakeResponse;
    expect(response.ok).toBe(true);
    expect(await response.text()).toBe('asset:/fonts/Quota.woff2');
  });

  it('claims clients and removes older shell caches on activation', async () => {
    worker.cachesByName.set('pk-note-shell-v7', new FakeCache());
    await worker.dispatch('activate');
    expect(worker.cachesByName.has('pk-note-shell-v7')).toBe(false);
    expect(worker.self.clients.claim).toHaveBeenCalledTimes(1);
  });
});
