export const BOOT_STEP_TIMEOUT_MS = 12_000;

/** Race a startup step without leaving a timer behind after it succeeds. */
export function withBootTimeout<T>(promise: Promise<T>, label: string): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => {
      console.warn(`Startup step "${label}" exceeded ${BOOT_STEP_TIMEOUT_MS}ms; continuing without it.`);
      resolve(null);
    }, BOOT_STEP_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
