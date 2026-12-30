export interface ProjectRuntimeModule {
  namespace: string;
  exports: string[];
}

export interface ProjectRuntimeManifest {
  version: 1;
  shared: string;
  modules: Record<string, ProjectRuntimeModule>;
}

export interface ProjectRuntime {
  /** ESM bundle which exports one namespace per supported package. */
  vendorCode: string;
  manifest: ProjectRuntimeManifest;
  /** Tailwind's browser compiler, embedded only when a project uses it. */
  tailwindCode: string;
}

let runtimePromise: Promise<ProjectRuntime> | null = null;

async function readRuntimeAsset(path: string): Promise<string> {
  // These generated files have stable URLs but change between deployments.
  // Revalidate them instead of pinning the first compiler forever; the service
  // worker still supplies its cached copy when the network is unavailable.
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`Project runtime asset ${path} is unavailable (${response.status}).`);
  return response.text();
}

/**
 * Load the build-generated runtime from Pk-Note's own origin. No package or
 * archive URL is fetched, and no uploaded code is used to locate these assets.
 */
export function loadProjectRuntime(): Promise<ProjectRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      if (typeof fetch !== 'function') throw new Error('The browser project compiler is unavailable in this environment.');
      const [vendorCode, manifestText, tailwindCode] = await Promise.all([
        readRuntimeAsset('/pk-project-vendor.js'),
        readRuntimeAsset('/pk-project-vendor-manifest.json'),
        readRuntimeAsset('/pk-tailwind-browser.js'),
      ]);
      let manifest: ProjectRuntimeManifest;
      try { manifest = JSON.parse(manifestText); }
      catch { throw new Error('The project compiler manifest is damaged. Rebuild Pk-Note and try again.'); }
      if (manifest?.version !== 1 || !manifest.shared || !manifest.modules || !vendorCode || !tailwindCode) {
        throw new Error('The project compiler runtime is incomplete. Rebuild Pk-Note and try again.');
      }
      return { vendorCode, manifest, tailwindCode };
    })().catch(error => {
      runtimePromise = null;
      throw error;
    });
  }
  return runtimePromise;
}
