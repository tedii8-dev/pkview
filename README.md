# Pk-Note

**Pk-Note** is a browser-first study notes platform: nested folders, sectioned Markdown notes, KaTeX math, images, YouTube embeds, and **VS visuals** — interactive simulations, graphs and diagrams made from code.

- **Live app:** https://pk-note.vercel.app
- **Design:** dark `#0c0c0e`/`#151518` theme, silver accent, bold Lexend headline and body font, minimal hero.
- **Local-first:** notes, folders, settings, image blobs and visual blobs live in IndexedDB so the app works offline with no account.
- **Cloud sync (Supabase):** email/password auth, Postgres tables (`folders`, `notes`, `media`) and a private `vault-media` Storage bucket, all protected by owner-only Row Level Security. Only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are used in the browser — never a secret/service key.
- **VS visuals:** silver `</>` toolbar button beside Image/YouTube inserts pasted code or an uploaded file (HTML, SVG, JS, CSS, JSON, images, or any other source as a fenced code block). Markdown-fenced code copied from chat/IDEs is unwrapped and classified by language; HTML documents containing inline `<svg>` are always run as simulations, never broken SVG images. Runnable code executes in an opaque-origin `sandbox="allow-scripts"` iframe; diagrams are inert zoomable SVGs. Full-screen viewer supports zoom, pan, fullscreen, simulation reload, source view and original-file download, with cloud hydration fallback.
- **Multi-file simulation folders (Phase A2):** upload a folder or a ZIP of a folder (or drop it on the editor / include `visuals/<name>/index.html` + siblings in a study pack). Local scripts, stylesheets, media and `fetch()` assets are bundled into one self-contained HTML visual so they run identically in the opaque sandbox — no server or `allow-same-origin` needed. Relative ES module imports and unsafe paths are reported honestly instead of silently breaking.
- **Study-pack ZIP import:** a repeatable archive of `.md`/`.txt` notes, code and visuals; `pack.json` is authoritative when present, with folder inference as fallback. See [`docs/PACK-FORMAT.md`](docs/PACK-FORMAT.md) and `docs/pack-example.zip`.
- **Backup:** JSON v3 includes images and visuals (v2 backups remain readable); Markdown and HTML exports are also available.

Internal storage keys (`uninote_*`) are intentionally unchanged from the upstream app so existing browser vaults keep working. Full design history and scored plan: [`docs/PLAN-pk-note-visuals.md`](docs/PLAN-pk-note-visuals.md).

## Local development

```bash
npm ci
npm run dev
```

Copy `.env.example` to `.env.local` and fill in your Supabase publishable URL/key to enable cloud sign-in; without them the app runs in local/guest mode. `DATABASE_URL` is not required.

## Checks

```bash
npm run typecheck
npm test
npm run build
```

## Storage and backup

- Keep the same site origin and browser profile to access a local vault.
- IndexedDB and the browser's persistent-storage request reduce eviction risk, but no website can guarantee browser data survives device resets or data clearing. Export JSON backups regularly.
- Portable JSON backups are capped at 50 MB; export smaller groups for larger vaults.
