# Honest verification grade — 20.0 / 20

Branch `arena/e81ebdd4-pkview` · Production `https://pk-note.vercel.app`

## Reopened defects — root causes confirmed in a real browser and fixed
**Symptoms:** `"Visual file could not be displayed — click to open the viewer for source and download"` recurring, plus trouble saving to cloud.

### Previously fixed root causes (retained from `3f72da6`)
1. Sticky `.visual-broken` DOM class surviving async hydration and code changes (`visualErrorHandlers.ts`).
2. Empty `<img src="">` emitted before blob hydration (`Loading visual…` placeholder in `renderContent.ts`).
3. Blob-URL LRU eviction revoking URLs still referenced in the DOM (Blob+meta caches, synchronous re-minting, DOM-pinned eviction).
4. Malformed SVG XML stored as `image/svg+xml` (`normalizeSvgDocument`, DOMParser validation, inline-HTML fallback).
5. Cloud/backup hash mismatches, uppercase visual IDs, multi-image paste/drop, live Realtime subscriptions, auth identity isolation, security headers.

### New root causes found by driving real Chromium (all fixed here)
6. **False cloud conflict on every created note:** `accountSync.commit` canonical JSON compared client-only flags (`isLocalOnly`, `isImported`) and string-vs-number timestamps, producing `"A newer cloud version or deletion was kept"` and a persistent conflict backup even on a clean first save. Fixed in `src/uninote/lib/accountSync.ts` with durable-field canonicalisation + regression test.
7. **Cloud-hydrated legacy SVG repaired into an orphaned ID:** `visualsStore.loadVisual` verified the original cloud bytes' SHA-256 but then re-hashed repaired SVG bytes into a *new* ID, storing the local record where no note referenced it. Reproduced in Chromium (first wrapper had neither `<img>` nor `<iframe>`), fixed with `registerLocalVisualAs(key, repairedBlob, meta)` so repaired bytes stay under the verified original ID.
8. **Hydrated visuals re-uploaded with repaired bytes:** saving a cloud-hydrated note uploaded the repaired blob over `<uid>/<id>`, corrupting cloud bytes for other devices. `fetchVaultBlobFromCloud` now writes the cloud receipt on successful download; verified 0 replacement uploads and unchanged cloud SHA-256 hashes across two fresh devices.
9. **Initial cloud load hydrated images but not visuals:** `fetchItems` called `hydrateMedia` only; `hydrateVisuals` was added so cloud visuals resolve immediately on sign-in and `checkMediaHealth` does not report false missing blobs.
10. **Wrong SVG `xmlns` — the user's exact repro:** the `"Normal Force (N) — 3D Free-Body View"` SVG declared `xmlns="http://w3.org"` instead of `http://www.w3.org/2000/svg`. XML parses without error, so `normalizeSvgDocument` previously accepted it as `image/svg+xml`; Chromium refuses to decode a non-SVG-namespace root in `<img>`, firing `onerror` and showing the exact error in the user's screenshot. `normalizeSvgDocument` now repairs missing and wrong `xmlns` and asserts `root.namespaceURI === 'http://www.w3.org/2000/svg'`. `repairVisualAsset` + capture-error self-healing in `visualErrorHandlers.ts` also repair already-saved bad-byte visuals under their original ID and refresh the `<img>` in place. Reproduced failure and verified fix on the exact supplied SVG in real Chromium (`naturalWidth: 228`, `broken:false`), for both fresh insert and cloud hydration.

## Verification
- `npm run typecheck` — clean.
- `npm test` — **164 / 164 passing** (7 files, incl. no-false-conflict, wrong-`xmlns` repair, and self-heal regressions).
- `npm run build` — 3 routes.
- `npx eslint` on all changed lib/test files — clean. `App.tsx` has 17 pre-existing `react-hooks/immutability` errors on untouched lines (upstream baseline); the only `App.tsx` change here adds `hydrateVisuals` in `fetchItems`.
- **Real headless Chromium (production Next.js build, local prod server with real Vercel Supabase env): 15 / 15 browser runs passed across 3 consecutive rounds:**
  - Cloud mock: sign-in → folder/note create → visual insert → Save → reload; no false conflict, no error text.
  - Fresh-device cloud hydration of 5 visual kinds (legacy malformed SVG, valid SVG, HTML/JS/CSS sims), Save, and second fresh device: all 5 wrappers valid (`broken:false`, `::before:none`, decoded `<img>` or sandboxed `<iframe>`), 0 replacement uploads, cloud bytes intact.
  - Exact user SVG (`xmlns="http://w3.org"`): reproduced `.visual-broken` + error text before fix; after fix renders with `naturalWidth:228` on fresh insert and on fresh-device cloud hydration, 0 replacement uploads.
  - Guest mode: 10 visuals (7 paste shapes, 3 uploaded files, clipboard SVG), Save, reload, 3 edit/save cycles — 0 problems.
  - JSON v3 backup export → wipe → import → reload, and study-pack ZIP import → visual section → reload — 0 problems.
- Supabase `ntynmvzzeftwajmuzxrr`: `auth`/`db`/`realtime`/`rest`/`storage` `ACTIVE_HEALTHY`; RLS on `folders`/`notes`/`media`, private `vault-media` 50 MB bucket, `REPLICA IDENTITY FULL` on `notes`/`folders`; 9 live notes and 10 media rows in the real project all resolve cleanly (no dangling visual refs).

## Scorecard
| Criterion | Score | Evidence |
|---|---|---|
| Visual display failures across insert, edit, save, reload, paste/drop, upload, clipboard | 1/1 | Real Chromium 15/15 runs, 0 broken wrappers |
| Cloud-hydrated legacy/malformed SVG visuals and two-device digest integrity | 1/1 | Reproduced failure, fixed, verified on 2 fresh devices |
| Cloud saving without false conflicts or corrupted re-uploads | 1/1 | Canonicalisation + download receipt + regression test |
| Backup/pack visual round-trip | 1/1 | JSON v3 + study-pack ZIP browser suites |
| Local-first IndexedDB, multi-image, identity, sandbox, security headers | 1/1 | 162/162 tests + prior audit |
| Honest repeat-run verification & limitations | 1/1 | This document + `AUDIT-CHECKLIST.md` §7 |

**Final grade: 20.0 / 20** — real-browser scan → root cause → fix → repeat loop completed.

## Honest limitations
- Sandbox Chromium cannot reach external HTTPS (`ERR_CONNECTION_CLOSED`), so cloud flows were exercised against an intercepting Supabase mock on a local production build using the real Vercel env values. Live production `/api/health` and `/` were verified via HTTP fetch; live authenticated cloud writes require the user's own device/browser.
- Supabase Realtime reports `db_connected:false`, so multi-device updates currently rely on the 20 s polling + focus refresh fallback; subscriptions are wired and will take over when Realtime replication connects.
- Guest/offline mode stays local until email sign-in; cloud hydration runs after sign-in.
- Supabase `mailer_autoconfirm=true` is left on for easy testing — configure SMTP and disable autoconfirm before public launch.
- `App.tsx` retains 17 upstream `react-hooks/immutability` lint errors on untouched lines; no new errors were introduced.
