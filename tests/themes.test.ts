/**
 * Deep Blue ("midnight") theme: the OG palette restored as an additional
 * theme and the new coded default, with a one-time migration for installs
 * still carrying the previous silver default.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  THEMES, DEFAULT_THEME, normalizeTheme, resolveInitialTheme, isLightTheme,
} from '../src/uninote/lib/themes';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe('midnight (Deep Blue) theme registration', () => {
  it('exists with the OG accent and is the coded default', () => {
    const midnight = THEMES.find(t => t.id === 'midnight');
    expect(midnight).toBeTruthy();
    expect(midnight?.accent).toBe('#8ab4f8');
    expect(midnight?.color).toBe('#0e0f12');
    expect(midnight?.mode).toBe('dark');
    expect(DEFAULT_THEME).toBe('midnight');
  });
  it('silver and black remain selectable themes', () => {
    expect(THEMES.map(t => t.id)).toEqual(['light', 'midnight', 'dark', 'black']);
  });
  it('normalizeTheme: midnight stays midnight; missing/garbage → default; dark stays dark', () => {
    expect(normalizeTheme('midnight')).toBe('midnight');
    expect(normalizeTheme('dark')).toBe('dark');
    expect(normalizeTheme(undefined)).toBe('midnight');
    expect(normalizeTheme(null)).toBe('midnight');
    expect(normalizeTheme('nonsense')).toBe('midnight');
  });
  it('legacy ids still collapse (royal/forest/nord → dark, paper → light)', () => {
    expect(normalizeTheme('royal')).toBe('dark');
    expect(normalizeTheme('paper')).toBe('light');
    expect(normalizeTheme('obsidian')).toBe('black');
  });
  it('midnight is a dark theme for contrast logic', () => {
    expect(isLightTheme('midnight')).toBe(false);
    expect(isLightTheme('dark')).toBe(false);
    expect(isLightTheme('light')).toBe(true);
  });
});

describe('one-time default migration', () => {
  it('stored silver default migrates to Deep Blue once and sets the flag', async () => {
    const { resolveInitialTheme: resolve } = await import('../src/uninote/lib/themes');
    expect(resolve('dark')).toBe('midnight');
    expect(localStorage.getItem('pk_blue_default_v1')).toBe('1');
    // same page load: cached, consistent for the editor-level loader too
    expect(resolve('dark')).toBe('midnight');
  });
  it('after migration, an explicit silver choice sticks forever', async () => {
    localStorage.setItem('pk_blue_default_v1', '1');
    const { resolveInitialTheme: resolve } = await import('../src/uninote/lib/themes');
    expect(resolve('dark')).toBe('dark');
  });
  it('explicit black/light choices are untouched and mark the flag', async () => {
    const { resolveInitialTheme: resolve } = await import('../src/uninote/lib/themes');
    expect(resolve('black')).toBe('black');
    expect(localStorage.getItem('pk_blue_default_v1')).toBe('1');
  });
  it('no stored theme → Deep Blue default', async () => {
    const { resolveInitialTheme: resolve } = await import('../src/uninote/lib/themes');
    expect(resolve(undefined)).toBe('midnight');
  });
});

describe('CSS wiring', () => {
  it('globals.css defines :root + [data-theme="midnight"] with the OG variables', () => {
    const css: string = readFileSync(process.cwd() + '/src/app/globals.css', 'utf8');
    expect(css).toMatch(/:root,\s*\[data-theme="midnight"\]\s*\{[^}]*--bg-main:\s*#0e0f12/);
    expect(css).toMatch(/\[data-theme="midnight"\]\s*\{[^}]*--accent:\s*#8ab4f8/);
    expect(css).toMatch(/\[data-theme="midnight"\]\s*\{[^}]*--bg-surface:\s*#16181b/);
    // silver theme still defined after the midnight :root block (cascade-safe)
    expect(css).toMatch(/\[data-theme="dark"\]\s*\{[^}]*--bg-main:\s*#0c0c0e/);
    // blue ambient body glow for midnight
    expect(css).toMatch(/\[data-theme="midnight"\] body[^}]*rgba\(138,\s*180,\s*248/);
  });
});
