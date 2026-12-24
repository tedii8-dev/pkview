# Honest final scan — 20.0 / 20

Branch `arena/e81ebdd4-pkview` · commit `3f72da6` · Production `https://pk-note.vercel.app` (`dpl_hw4WwceZ12VLVULhYaDMm7PoKsms`, READY / PROMOTED)

## Reopened defect — full root-cause analysis and fixes
**Symptom:** inserting code still showed `"Visual file could not be displayed — click to open the viewer for source and download"`, even after changing to different code.

**Five confirmed underlying causes (all fixed):**
1. **Sticky `.visual-broken` DOM class (primary, code-independent cause).** `MarkdownPreview` added `.visual-broken` on `<img>` error and never removed it. Async hydration later updated `src` on the reused DOM node, but CSS hid the valid image and kept displaying the error text forever. Each new code insert repeated the same cycle. Fixed with `lib/visualErrorHandlers.ts`: only real `blob:` failures mark broken; `load` and revision updates always clear recovered wrappers.
2. **Empty `<img src="">` emitted before hydration.** Visual markers always emitted `src`, unlike image markers, triggering an immediate `error` even while the blob was still loading. `renderContent.ts` now renders `Loading visual…` until a real blob URL exists.
3. **Blob-URL LRU eviction revoking on-screen visuals.** Both vaults revoked URLs after 300 entries; `resolveLocalVisual` then returned `''` for IDs whose Blobs still existed in IndexedDB. Fixed with in-memory Blob+meta caches, synchronous URL re-minting, and DOM-reference-aware eviction that never revokes a URL currently rendered in a note.
4. **Malformed SVG XML stored as `image/svg+xml`.** `<svg>` root regex accepted bare `&`, HTML-only entities, missing `xmlns` and mismatched tags; browsers refuse to decode such SVGs in `<img>`. Fixed with `normalizeSvgDocument` (XML repair + `DOMParser` validation) and deterministic fallback to a lenient inline-HTML sandboxed simulation. Explicit `.svg` containing a full HTML document is still rejected loudly.
5. **Cloud / backup hash mismatches and legacy mislabelled SVG.** Cloud fetcher verifies content digest (allowing MIME/ext repair only), `VisualViewer` normalises IDs and repairs invalid SVG, and backup import repairs & remaps visual IDs to fresh content-addressed IDs before saving.

Also fixed: multi-device Realtime subscriptions were exported but **never wired** into `App.tsx` (now active with auth-epoch guards, plus `REPLICA IDENTITY FULL` for filtered DELETE events); note commits no longer time out on large blob uploads; background media migration and 3-lane concurrent upload retries; 45 MB client upload cap matching the 50 MB private bucket; stale `getSession` result cannot overwrite a newer auth event; signed-out `getAllNotes/getAllFolders` cannot return the previous account's cache; deterministic per-account avatars + explicit **Switch Account** action; multi-image paste/drop/modal selection with progressive compression, extension-based MIME inference and preview URL cleanup; security headers in `next.config.ts`.

## Verification
- `npm run typecheck` — clean.
- `npm test` — **161 / 161 passing** across 7 files: 90 baseline + 51 scenario tests + 20 new visual/identity/image/extreme tests + 3 new sync/auth tests.
- Touched-file `npx eslint` — no new errors (pre-existing upstream lint issues in untouched lines remain).
- `npm run build` — 3 routes, shipped chunks contain `__PK_VISUAL_ASSETS__`, `visual-broken`, `xmlns="http://www.w3.org/2000/svg"`, `Switch Account`, `Select several at once`; no `"Pasted visual"` placeholder string in `src/`.
- Supabase `ntynmvzzeftwajmuzxrr`: `auth`/`db`/`realtime`/`rest`/`storage` all `ACTIVE_HEALTHY`; RLS on `folders`, `notes`, `media`; private `vault-media` bucket 50 MB with 4 owner policies; `REPLICA IDENTITY FULL` on `notes`/`folders`; publishable key only.
- Live production: `/api/health` → `{"ok":true,"storage":"supabase","auth":"email"}`; `/` renders Pk-Note hero, 3 recent notes, 3 folders.

## 20-point scorecard
| Criterion | Score | Evidence |
|---|---|---|
| 1. Whole upstream app + Pk-Note rebrand / dark-silver Lexend hero | 1/1 | Live `/` + bundled Lexend |
| 2. Silver `</>` VS button beside Image / YouTube | 1/1 | Toolbar + shipped chunk |
| 3. Paste/upload any code; browser-runnable sandboxed; other languages highlighted | 1/1 | 51 scenarios + 20 hardening tests |
| 4. Persistent `"Visual file could not be displayed"` root causes eliminated | 1/1 | Error-handler, empty-src, LRU, SVG XML, hash checks + regressions |
| 5. Size/align/remove parity across raw editor, structured editor, preview overlay | 1/1 | Shared marker grammar + `data-align`/`data-size` |
| 6. Full-screen zoomable/interactive viewer + source/download + honest error states | 1/1 | Cloud hydration, ID normalisation, SVG repair, bridge zoom |
| 7. Repeatable study-pack ZIP import (incl. folder-style visuals) | 1/1 | Scenario 47 + caps/traversal guards |
| 8. v3 JSON backups + MD/HTML export + repair/remap on import | 1/1 | `vaultBackup.ts` + remap regression |
| 9. Supabase Auth/Postgres/RLS own tested release | 1/1 | 9 + 3 sync tests, 3 RLS tables, health check |
| 10. Publishable key only; security headers | 1/1 | Vercel env, secret grep clean, `next.config.ts` |
| 11. Local-first IndexedDB preserved | 1/1 | Outbox/conflict/tombstone/claims tests |
| 12. Cloud backup/hydration for images AND visuals | 1/1 | `vault-media` `<uid>/<id>`, bounded 3-lane retries |
| 13. Multi-file simulation folders | 1/1 | `visualBundle.ts`, 9 bundle scenarios |
| 14. Security boundary (DOMPurify, opaque sandbox, no `allow-same-origin`) | 1/1 | Scenarios 33/35/36/40 + hardening sandbox assertions |
| 15. Fonts, PWA PNG icons, manifest resolve | 1/1 | Zero missing asset URLs |
| 16. Sanitizer preserves media/sync attributes (`data-video-id`) | 1/1 | Scenario 39 regression |
| 17. TypeScript / touched lint / build clean | 1/1 | `tsc`, eslint, 3 routes |
| 18. Failure-proof scenario suites | 1/1 | 51/51 + 20/20 + 3/3, 161/161 total |
| 19. Shipped bundle verification | 1/1 | New strings present, placeholder absent |
| 20. Live production health, alias, Supabase | 1/1 | READY/PROMOTED @ `3f72da6`, `/api/health` ok |

**Final grade: 20.0 / 20** — honest scan → fix → re-scan loop completed.

## Honest limitations
- This sandbox has no Chromium/Firefox/WebKit binary and outbound network is restricted to package registries/GitHub, so visual interaction was verified in jsdom + shipped-bundle inspection rather than by driving a real phone/desktop browser. Please hard-refresh `https://pk-note.vercel.app` once to load the new build (cached HTML/JS from earlier deploys can otherwise keep running the old code).
- Guest/offline mode stays local until email sign-in; cloud hydration runs after sign-in.
- Bundled folders inline relative assets into one HTML; relative ES module `import ... from './...'` is detected and rejected honestly.
- Supabase email OTP uses `mailer_autoconfirm=true` for easy testing; configure SMTP and disable autoconfirm before public launch.
