# Pk-Note

> Rebranded from **Uni.Note** (brought in whole from
> [`tewodros-abebe-learns/uni-v2`](https://github.com/tewodros-abebe-learns/uni-v2),
> branch `arena/f6bd7f5b-uni-v2` — that repo's `main` contains only an initial-commit README).
> Hero: **Pk-Note** in Impact, dark × silver theme with white text, Lexend body font,
> bento vault-summary tiles. Internal storage keys (`uninote_*`) are intentionally unchanged
> so existing browser vaults keep working.

**Next feature (planned, not yet built):** import a repeatable study-pack ZIP
(notes + code + diagrams/graphs + interactive simulations) as a new embed kind beside
images/YouTube. Full audit, pack-format spec, risk register and scored plan:
[`docs/PLAN-pk-note-visuals.md`](docs/PLAN-pk-note-visuals.md) ·
[`docs/PACK-FORMAT.md`](docs/PACK-FORMAT.md) · example pack: `docs/pack-example.zip`.

**Production target:** Vercel project `pk-note` → https://pk-note.vercel.app (project + Supabase env vars created; first deploy pending a one-time GitHub connection in the Vercel dashboard — see plan §9) ·
Supabase project `uni-note` (schema-ready; sync migration is Phase B of the plan).

---

## Upstream app (Uni.Note)

A browser-first academic notes vault built with Next.js. The app works without an account: notes and image blobs are stored in the browser using IndexedDB, with a local export/import backup for moving data between devices. Optional Google/Firebase sync remains available in the existing UI.

## Local development

```bash
npm install
npm run dev
```

No `DATABASE_URL` is required for the app or its health check. The health endpoint reports app liveness; the note store is client-side.

## Storage and backup

- Keep this app on the same site origin and browser profile to access its local vault.
- IndexedDB and the browser's persistent-storage request reduce eviction risk, but no website can guarantee browser data will survive device resets, browser data clearing, or storage pressure. Export backups regularly, especially before changing phones or browsers.
- Local image blobs are stored separately from note text in IndexedDB. Use **Export → JSON** for a self-contained backup that includes local images. Where the browser supports the File System Access API, **Choose a folder & save full backup** writes directly to a selected folder; otherwise the browser downloads the file and the OS/browser controls where it is saved.
- Portable JSON backups are limited to 50 MB by the app. For very large vaults, export smaller groups of notes.

## Checks

```bash
npm run typecheck
npm run build
npm run lint
```

The imported app currently has existing lint findings; these are not build blockers. Review before treating a clean lint run as a release gate.
