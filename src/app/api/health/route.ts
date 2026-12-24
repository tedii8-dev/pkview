export const dynamic = "force-dynamic";

/**
 * Liveness endpoint for Pk-Note. Notes, images and visuals are cached
 * on-device in IndexedDB; Supabase Auth/Postgres/Storage is configured via
 * browser-safe public env vars and enforces access with Row Level Security.
 */
export async function GET() {
  const supabaseConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
  );
  return Response.json({
    ok: true,
    storage: supabaseConfigured ? "supabase" : "browser-local",
    auth: supabaseConfigured ? "email" : "guest",
  });
}
