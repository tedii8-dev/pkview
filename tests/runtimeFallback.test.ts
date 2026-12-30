import { afterEach, describe, expect, it, vi } from 'vitest';

const classicProject = [
  { path: 'index.html', blob: new Blob(['<!doctype html><html><body><script src="./app.js"></script></body></html>'], { type: 'text/html' }) },
  { path: 'app.js', blob: new Blob(['window.classicProject = true;']) },
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('simulation runtime resilience', () => {
  it('retries a crashed compiler worker on the main thread', async () => {
    const workers: { terminated: boolean }[] = [];
    class CrashingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      terminated = false;
      constructor() {
        workers.push(this);
        queueMicrotask(() => this.onerror?.());
      }
      postMessage() { /* The crash happens before a compile can be posted. */ }
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal('Worker', CrashingWorker);
    vi.resetModules();
    const { bundleVisualFolderAsync } = await import('../src/uninote/lib/visualBundleClient');

    const prepared = await bundleVisualFolderAsync(classicProject);

    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(true);
    expect(await prepared.blob.text()).toContain('window.classicProject = true;');
  });

  it('does not hide a real worker compile error behind a fallback', async () => {
    class FailingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage(message: { id: number }) {
        queueMicrotask(() => this.onmessage?.({
          data: { id: message.id, ok: false, error: 'invalid project source' },
        } as MessageEvent));
      }
      terminate() { /* A compile error is not an infrastructure failure. */ }
    }
    vi.stubGlobal('Worker', FailingWorker);
    vi.resetModules();
    const { bundleVisualFolderAsync } = await import('../src/uninote/lib/visualBundleClient');

    await expect(bundleVisualFolderAsync(classicProject)).rejects.toThrow('invalid project source');
  });

  it('revalidates generated runtime assets and shares one in-flight load', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const body = path.endsWith('.json')
        ? JSON.stringify({ version: 1, shared: 'shared', modules: {} })
        : path.endsWith('pk-project-vendor.js') ? 'vendor' : 'tailwind';
      return { ok: true, text: async () => body } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const { loadProjectRuntime } = await import('../src/uninote/lib/projectRuntime');

    const [first, second] = await Promise.all([loadProjectRuntime(), loadProjectRuntime()]);

    expect(first).toBe(second);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) expect(call[1]?.cache).toBe('no-cache');
  });
});
