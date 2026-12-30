/**
 * Main-thread client for the simulation-compilation worker.
 *
 * Every call tries the worker first so heavy compiles never block the UI; any
 * worker failure (unsupported environment, construction error, lost message,
 * timeout) transparently falls back to the direct main-thread implementation,
 * which remains the code path all regression tests exercise.
 */
import { type BundleFile, type VisualBundleOptions } from './visualBundle';
import type { PreparedVisual } from './visualMarker';

const WORKER_TIMEOUT_MS = 240_000;

type WorkerOutcome =
  | { status: 'ok'; value: PreparedVisual }
  | { status: 'error'; message: string };

let workerInstance: Worker | null = null;
let workerAttempted = false;
let nextRequestId = 0;
const pendingRequests = new Map<number, (outcome: WorkerOutcome | null) => void>();

function abandonPending() {
  const waiting = [...pendingRequests.values()];
  pendingRequests.clear();
  // A crashed, timed-out, or unpostable worker is an infrastructure failure,
  // not a project compile error. Resolve its callers as unavailable so the
  // public wrappers can retry the same operation on the main thread.
  waiting.forEach(resolve => resolve(null));
}

function discardWorker(worker: Worker) {
  worker.terminate();
  // A late error from an older worker must not cancel requests belonging to a
  // newer worker that has already replaced it.
  if (workerInstance !== worker) return;
  workerInstance = null;
  workerAttempted = false;
  abandonPending();
}

function getWorker(): Worker | null {
  if (workerAttempted) return workerInstance;
  workerAttempted = true;
  workerInstance = null;
  // Node/test environments and unsupported browsers compile on the main
  // thread; the fallback below is the same code path they always used.
  if (typeof Worker === 'undefined' || typeof window === 'undefined') return null;
  try {
    const worker = new Worker(new URL('./visualBundle.worker.ts', import.meta.url), { type: 'module' });
    // Publish the instance before installing handlers so even a synchronous
    // constructor/error callback cannot leave a dead worker cached.
    workerInstance = worker;
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as { id?: number; ok?: boolean; value?: PreparedVisual; error?: string } | null;
      const resolve = data && typeof data.id === 'number' ? pendingRequests.get(data.id) : undefined;
      if (!resolve) return;
      pendingRequests.delete(data.id!);
      if (data.ok) resolve({ status: 'ok', value: data.value as PreparedVisual });
      else resolve({ status: 'error', message: data.error || 'The simulation could not be compiled.' });
    };
    worker.onerror = () => {
      // Stop the failed worker before retrying elsewhere. Merely clearing the
      // reference would leave a running/zombie worker consuming CPU and could
      // allow a late response to be mistaken for a new request.
      discardWorker(worker);
    };
  } catch {
    workerInstance = null;
  }
  return workerInstance;
}

function runInWorker(op: 'zip' | 'folder', payload: Record<string, unknown>): Promise<WorkerOutcome | null> {
  const worker = getWorker();
  if (!worker) return Promise.resolve(null);
  return new Promise<WorkerOutcome | null>(resolve => {
    const id = ++nextRequestId;
    const timer = setTimeout(() => {
      if (pendingRequests.delete(id)) {
        // A timed-out compile may still be running. Terminate it and release
        // every queued request before falling back, rather than duplicating
        // the same heavy CPU work on the main thread.
        discardWorker(worker);
        resolve(null);
      }
    }, WORKER_TIMEOUT_MS);
    pendingRequests.set(id, outcome => {
      clearTimeout(timer);
      resolve(outcome);
    });
    try {
      worker.postMessage({ id, op, ...payload });
    } catch {
      pendingRequests.delete(id);
      clearTimeout(timer);
      discardWorker(worker);
      resolve(null);
    }
  });
}

/** ZIP → runnable simulation, compiled off the main thread when possible. */
export async function bundleVisualZipAsync(
  bytes: Uint8Array | Blob,
  title?: string,
  options: VisualBundleOptions = {},
): Promise<PreparedVisual> {
  if (!options.runtime) {
    const outcome = await runInWorker('zip', { archive: bytes, title });
    if (outcome) {
      if (outcome.status === 'ok') return outcome.value;
      throw new Error(outcome.message);
    }
  }
  // The direct bundlers stay out of the application bundle entirely: they are
  // only imported when a worker could not be used (tests, older browsers).
  const { bundleVisualZip } = await import('./visualBundle');
  return bundleVisualZip(bytes, title, options);
}

/** Folder/drag-drop → runnable simulation, compiled off the main thread when possible. */
export async function bundleVisualFolderAsync(
  files: BundleFile[],
  title?: string,
  options: VisualBundleOptions = {},
): Promise<PreparedVisual> {
  if (!options.runtime) {
    const outcome = await runInWorker('folder', {
      files: files.map(file => ({ path: file.path, blob: file.blob })),
      title,
    });
    if (outcome) {
      if (outcome.status === 'ok') return outcome.value;
      throw new Error(outcome.message);
    }
  }
  const { bundleVisualFolder } = await import('./visualBundle');
  return bundleVisualFolder(files, title, options);
}
