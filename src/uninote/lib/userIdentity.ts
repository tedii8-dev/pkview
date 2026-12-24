import type { AuthUser } from '../supabase';

/** Guest/local-vault icon (the only place the generic cartoon avatar is used). */
export const GUEST_AVATAR = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="%23f1f5f9"/><rect x="22" y="24" width="22" height="18" rx="2" fill="%23cbd5e1" opacity="0.6"/><path d="M26 30h14M26 34h10" stroke="%2394a3b8" stroke-width="1.5" stroke-linecap="round"/><circle cx="50" cy="38" r="15" fill="%23fcd34d"/><path d="M37 32c0-8 6-14 13-14s13 4 13 10c0 4-2 6-4 8-1 0-3-4-8-4s-8 3-9 4c-3-2-5-3-5-4z" fill="%231e293b"/><circle cx="45" cy="38" r="1.8" fill="%230f172a"/><circle cx="55" cy="38" r="1.8" fill="%230f172a"/><path d="M48 43c1 1 3 1 4 0" stroke="%23b45309" stroke-width="1.5" stroke-linecap="round"/><path d="M28 85c0-18 10-26 22-26s22 8 22 26z" fill="%232563eb"/><path d="M44 59l6 14 6-14" fill="%231d4ed8"/><rect x="34" y="68" width="32" height="20" rx="2.5" fill="%230f172a"/><circle cx="50" cy="77" r="1.8" fill="%23ffffff" opacity="0.9"/><path d="M30 88h40a2 2 0 0 1 2 2v1H28v-1a2 2 0 0 1 2-2z" fill="%2364748b"/></svg>`;

const initialsCache = new Map<string, string>();

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

function initialsOf(user: AuthUser): string {
  const name = (user.displayName || user.email || '').trim();
  const parts = name.split(/[\s._@+-]+/).filter(Boolean);
  const letters = parts.length >= 2
    ? (parts[0][0] + parts[1][0])
    : (parts[0] || 'U').slice(0, 2);
  return letters.toUpperCase().replace(/[^A-Z0-9]/g, '') || 'U';
}

/**
 * Deterministic per-account avatar. Supabase email accounts have no photoURL,
 * so sharing one hard-coded cartoon across all accounts made switching users
 * look like the wrong/stale avatar was being shown. Each account now gets a
 * distinct colour + initials identicon derived from its unique uid, while real
 * photoURLs (OAuth/custom metadata) are still honoured.
 */
export function getAvatarUrl(user: AuthUser | null | undefined): string {
  if (!user?.uid) return GUEST_AVATAR;
  if (user.photoURL && /^(https?:\/\/|data:image\/)/i.test(user.photoURL)) return user.photoURL;
  const key = `${user.uid}:${user.email || ''}:${user.displayName || ''}`;
  const cached = initialsCache.get(key);
  if (cached) return cached;
  const hue = hashString(user.uid + (user.email || '')) % 360;
  const hue2 = (hue + 42) % 360;
  const initials = initialsOf(user);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},68%,48%)"/><stop offset="1" stop-color="hsl(${hue2},72%,34%)"/></linearGradient></defs><rect width="100" height="100" rx="50" fill="url(%23g)"/><circle cx="50" cy="50" r="46" fill="none" stroke="%23ffffff" stroke-opacity="0.28" stroke-width="2"/><text x="50" y="60" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="36" font-weight="700" fill="%23ffffff">${initials.replace(/[<>&"']/g, '')}</text></svg>`;
  const url = `data:image/svg+xml;utf8,${svg}`;
  if (initialsCache.size > 100) initialsCache.clear();
  initialsCache.set(key, url);
  return url;
}
