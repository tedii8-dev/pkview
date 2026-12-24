export const THEMES = [
  { id: 'light', name: 'Light', desc: 'Clean bright workspace', mode: 'light', color: '#ffffff', accent: '#1a73e8' },
  { id: 'dark', name: 'Dark × Silver', desc: 'Near-black, silver accent, white text', mode: 'dark', color: '#0c0c0e', accent: '#d9dce1' },
  { id: 'black', name: 'Full Dark', desc: 'True black · OLED', mode: 'dark', color: '#000000', accent: '#d9dce1' },
] as const;
export type ThemeId = typeof THEMES[number]['id'];
export const DEFAULT_THEME: ThemeId = 'dark';
/** Every historical/custom palette collapses onto the three supported themes. */
const legacy: Record<string, ThemeId> = {
  // light family
  paper: 'light', alabaster: 'light', sunset: 'light', sepia: 'light',
  // dark family
  midnight: 'dark', royal: 'dark', forest: 'dark', nord: 'dark',
  // full-dark family
  obsidian: 'black',
};
export function normalizeTheme(value: unknown): ThemeId {
  if (typeof value !== 'string') return DEFAULT_THEME;
  return THEMES.some(theme => theme.id === value) ? value as ThemeId : legacy[value] || DEFAULT_THEME;
}
export const isLightTheme = (value: unknown): boolean => normalizeTheme(value) === 'light';
