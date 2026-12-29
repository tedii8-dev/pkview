export const THEMES = [
  { id: 'light', name: 'Light', desc: 'Clean bright workspace', mode: 'light', color: '#ffffff', accent: '#1a73e8' },
  { id: 'midnight', name: 'Deep Blue', desc: 'Original deep blue · OG palette', mode: 'dark', color: '#0e0f12', accent: '#8ab4f8' },
  { id: 'dark', name: 'Dark × Silver', desc: 'Near-black, silver accent, white text', mode: 'dark', color: '#0c0c0e', accent: '#d9dce1' },
  { id: 'black', name: 'Full Dark', desc: 'True black · OLED', mode: 'dark', color: '#000000', accent: '#d9dce1' },
] as const;
export type ThemeId = typeof THEMES[number]['id'];
export const DEFAULT_THEME: ThemeId = 'midnight';
/** Every historical/custom palette collapses onto the supported themes. */
const legacy: Record<string, ThemeId> = {
  // light family
  paper: 'light', alabaster: 'light', sunset: 'light', sepia: 'light',
  // dark family
  royal: 'dark', forest: 'dark', nord: 'dark',
  // full-dark family
  obsidian: 'black',
};
export function normalizeTheme(value: unknown): ThemeId {
  if (typeof value !== 'string') return DEFAULT_THEME;
  return THEMES.some(theme => theme.id === value) ? value as ThemeId : legacy[value] || DEFAULT_THEME;
}
export const isLightTheme = (value: unknown): boolean => normalizeTheme(value) === 'light';

/**
 * One-time default migration. Installs that still carry the previous coded
 * default ('dark' / Dark × Silver — including the legacy ids that collapse
 * onto it) move to the new default (Deep Blue) on first load of this build.
 * Any explicit choice made afterwards (including picking Dark × Silver
 * again) is preserved forever via a separate localStorage flag. The result
 * is module-cached so the app-level and editor-level settings loaders agree
 * within the same page load.
 */
let cachedInitialTheme: ThemeId | null = null;
const BLUE_DEFAULT_KEY = 'pk_blue_default_v1';
export function resolveInitialTheme(savedTheme: unknown): ThemeId {
  if (cachedInitialTheme) return cachedInitialTheme;
  const normalized = normalizeTheme(savedTheme);
  let flagSet = false;
  try { flagSet = localStorage.getItem(BLUE_DEFAULT_KEY) === '1'; } catch { /* private mode */ }
  if (normalized === 'dark' && !flagSet) {
    try { localStorage.setItem(BLUE_DEFAULT_KEY, '1'); } catch { /* noop */ }
    cachedInitialTheme = DEFAULT_THEME;
    return cachedInitialTheme;
  }
  if (!flagSet && savedTheme !== undefined && savedTheme !== null && savedTheme !== '') {
    try { localStorage.setItem(BLUE_DEFAULT_KEY, '1'); } catch { /* noop */ }
  }
  cachedInitialTheme = normalized;
  return cachedInitialTheme;
}
