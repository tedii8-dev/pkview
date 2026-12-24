/**
 * Browser-safe Supabase client for Pk-Note.
 *
 * Only the publishable/anon key is ever present here. Row Level Security on
 * folders/notes/media and on the private `vault-media` bucket is the sole
 * authorisation boundary; never add a service-role/secret key to NEXT_PUBLIC_*.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const publishableKey = (
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  ''
).trim();

export const isSupabaseConfigured = Boolean(url && publishableKey);

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
  }
  if (!client) {
    client = createClient(url, publishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'pk_note_supabase_auth',
      },
    });
  }
  return client;
}

/** Exposed for tests that inject a mock client. */
export function setSupabaseClientForTests(next: SupabaseClient | null) {
  client = next;
}
