/**
 * Simulation-compilation worker.
 *
 * Compiling a multi-file project (Sucrase transpile + Rollup bundle over a
 * megabyte-scale vendor runtime) is seconds of synchronous CPU work. On the
 * main thread that froze the whole app at "Inserting…" — the exact symptom
 * reported for large ZIP uploads. Inside this worker the UI keeps animating
 * while the compile runs, and the result (including the compiled Blob) is
 * structured-cloned back.
 *
 * Every browser runtime piece used here is worker-safe: the bundlers are pure
 * JavaScript and the injected document scripts are strings, not DOM code.
 */
/// <reference lib="webworker" />
import { bundleVisualFolder, bundleVisualZip, type BundleFile } from './visualBundle';
import type { PreparedVisual } from './visualMarker';

interface WorkerRequest {
  id: number;
  op: 'zip' | 'folder';
  title?: string;
  files?: { path: string; blob: Blob }[];
  archive?: Blob | Uint8Array;
}

type WorkerResponse =
  | { id: number; ok: true; value: PreparedVisual }
  | { id: number; ok: false; error: string };

const post = (response: WorkerResponse) => {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(response);
};

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data || ({} as WorkerRequest);
  const { id, op, title } = request;
  try {
    if (op === 'folder') {
      const prepared = await bundleVisualFolder((request.files || []) as BundleFile[], title);
      post({ id, ok: true, value: prepared });
      return;
    }
    if (op === 'zip') {
      const prepared = await bundleVisualZip(request.archive as Blob | Uint8Array, title);
      post({ id, ok: true, value: prepared });
      return;
    }
    post({ id, ok: false, error: 'Unknown simulation compile operation.' });
  } catch (error: any) {
    post({ id, ok: false, error: error?.message || 'The simulation could not be compiled.' });
  }
};
