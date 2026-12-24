export const dynamic = "force-dynamic";

/**
 * Liveness endpoint for this browser-first app. Notes are stored on-device in
 * IndexedDB; a server database is intentionally optional and must not block
 * builds or the app shell from deploying.
 */
export async function GET() {
  return Response.json({ ok: true, storage: "browser-local" });
}
