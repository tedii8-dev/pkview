# Pk-Note full-platform audit & hardening checklist

## 1. Reproduce & fix the persistent "Visual file could not be displayed" failure
- [x] 1.1 Trace every path that can produce a broken visual `<img>` or iframe (paste code, upload file, folder/ZIP, backup restore, pack import, cloud hydration, cached blob URL).
- [x] 1.2 Identify why changing the pasted code does not clear the error.
- [x] 1.3 Fix the root cause(s) in the classification, storage, rendering and viewer layers.
- [x] 1.4 Add automated regressions for every discovered failure shape (17 new tests in `tests/hardening.test.tsx`).

### Confirmed root causes (all fixed)
1. **Sticky `.visual-broken` DOM class** — `MarkdownPreview` attached a capture `error` listener that added `.visual-broken` and never removed it. Once added, React reused the wrapper DOM node after async hydration updated `src`, so CSS `.visual-embed-wrapper.visual-broken > img { display: none; }` kept showing `"Visual file could not be displayed — click to open the viewer..."` even for a valid visual. Changing to different code repeated the same cycle. Fixed with `visualErrorHandlers.ts`: only real `blob:` errors mark broken, successful `load` always clears, and revision updates clear recovered wrappers.
2. **Empty `<img src="">` during hydration** — visuals (unlike images) always emitted `src` even when `resolveLocalVisual` returned `''`, firing an error event immediately. Fixed in `renderContent.ts` to render a `Loading visual…` placeholder until a real blob URL exists.
3. **LRU blob-URL eviction** — `visualsStore`/`mediaStore` revoked blob URLs after 300 entries even while notes still referenced them; later `resolveLocalVisual` returned `''` for an ID whose Blob still existed in IndexedDB. Fixed with a Blob+meta cache, synchronous URL re-minting, and DOM-reference-aware eviction that never revokes a URL currently on screen.
4. **SVG XML invalidity** — `<svg>` was accepted on a root-tag regex alone; bare `&`, HTML entities, missing `xmlns` or mismatched tags make `<img src="blob:….svg">` fail to decode. Fixed with `normalizeSvgDocument` (XML repair + DOMParser validation) and automatic fallback to a lenient inline-HTML simulation for irreparable SVG. Explicit `.svg` uploads containing a full HTML document are still rejected loudly.
5. **Cloud/backup hash mismatches & legacy mislabelled SVG** — cloud blobs now verify content digest (allowing MIME/ext repair only), viewer/backup/repair paths use deterministic repair, and backup import remaps repaired visual IDs before saving so content-addressed hashes match across devices. Viewer also normalises uppercase visual IDs.
6. **False cloud conflict on every created note** — `accountSync.commit` compared canonical JSON of the returned cloud row with the locally staged note, which carried client-only flags (`isLocalOnly`, `isImported`) and numeric-vs-string timestamp differences. Every new note raised `"A newer cloud version or deletion was kept"` and wrote a permanent conflict backup, so subsequent clean syncs never cleared the warning. Canonical comparison now normalises only durable cloud fields; regression in `tests/syncHardening.test.ts`.
7. **Cloud-hydrated legacy SVG repaired into an orphaned ID** — `visualsStore.loadVisual` verified the cloud bytes matched `visual_<sha256>`, then repaired invalid SVG XML (bare `&`, missing `xmlns`) and called `registerLocalVisual`, which re-hashed the *repaired* bytes into a different ID. The local record was stored under the new ID, `getLocalVisualRecord(originalId)` returned null, and the note's visual never rendered after cloud hydration. Added `registerLocalVisualAs` to persist repaired bytes under the verified original ID; verified in real Chromium with a fresh-device cloud mock.
8. **Hydrated visuals re-uploaded with repaired bytes** — saving a cloud-hydrated note re-uploaded the locally repaired blob under `<uid>/<originalId>`, overwriting the cloud's digest-matching bytes and breaking every other device. `fetchVaultBlobFromCloud` now writes the cloud receipt on successful download so hydrated blobs are never re-uploaded; verified two fresh devices in real Chromium with cloud byte hashes intact.
9. **Initial cloud fetch hydrated images but not visuals** — `fetchItems` called `hydrateMedia` for every section but omitted `hydrateVisuals`, leaving visuals unhydrated after sign-in (and causing `checkMediaHealth` to report false "missing" warnings). Both now hydrate on initial cloud load.
10. **Wrong SVG `xmlns` accepted as valid (exact user repro)** — the user's "Normal Force (N) — 3D Free-Body View" SVG declared `xmlns="http://w3.org"` instead of `http://www.w3.org/2000/svg`. XML parses cleanly with that namespace (no `parsererror`), so `normalizeSvgDocument` accepted it and stored it as `image/svg+xml`; Chromium refuses to decode a non-SVG-namespace root in `<img>`, firing `onerror` → `"Visual file could not be displayed"`. Fixed by repairing missing **and wrong** `xmlns` values to the canonical SVG namespace and validating `root.namespaceURI === 'http://www.w3.org/2000/svg'`. Added `repairVisualAsset` + capture-error self-healing in `visualErrorHandlers.ts` so already-saved bad-byte visuals repair under their original ID and refresh their `<img>` in place. Verified both fresh insert and cloud hydration of the user's exact SVG in real Chromium (`naturalWidth: 228`, `broken:false`, zero replacement uploads).

## 2. Full-platform architectural & sensitivity analysis
- [x] 2.1 Note editor (raw textarea, structured editor, paste/drop, selection anchors, autosave, undo/redo, section splits, markers).
- [x] 2.2 Preview renderer & sanitizer (DOMPurify, iframe sandbox, math, code fences, media layout).
- [x] 2.3 Visuals vault & viewer (classification, harnesses, bundling, source view, download, zoom bridge).
- [x] 2.4 Image vault & upload pipeline (compression, multiple images, large images, guest vs signed-in, mobile folder access).
- [x] 2.5 Local persistence & IndexedDB (schema, eviction, quota errors, cross-device hydration).
- [x] 2.6 Supabase Auth, Postgres, RLS, Storage, Realtime, outbox/conflict/tombstone sync, user identity/avatar.
- [x] 2.7 Study-pack ZIP import, JSON v3 backup/restore, Markdown/HTML export.
- [x] 2.8 PWA, fonts, icons, env/secrets, security boundaries (added security headers; no secrets in client code).

## 3. Fix database, syncing & user identity/avatar defects
- [x] 3.1 Auth transitions (guest → sign-in → sign-up → sign-out → different account): stale `getSession` result ignored when a newer auth event fired; `getAllNotes/getAllFolders` no longer return a previous account's cache after sign-out; explicit **Switch Account** action added; per-account deterministic initials avatar (`userIdentity.ts`) replaces one shared cartoon icon, so different accounts always show distinct correct icons.
- [x] 3.2 Outbox/CRUD/conflict merge: note commits no longer await slow blob uploads (which timed out at 15 s), blobs drain concurrently (3 lanes) and stay durable for retry, media ceiling raised to 45 MB (bucket 50 MB), migration runs in background without freezing account UI.
- [x] 3.3 Live multi-device sync: `subscribeFolders`/`subscribeNotes` are now actually wired into `fetchItems` with auth-epoch guards (previously exported but unused → edits on another device never appeared automatically). Realtime DELETE filtering fixed with `REPLICA IDENTITY FULL` on `notes`/`folders`; 20 s polling + focus refresh fallback retained.
- [x] 3.4 Regression tests: `tests/syncHardening.test.ts` (slow-upload note commit, stale getSession guard, owner isolation).

## 4. Rebuild/verify the image pipeline (guest + signed-in, many/large images)
- [x] 4.1 Compression now uses progressive quality/size passes with an 8 MP pixel budget and 40 MB cloud budget; MIME inferred from extension when phone/directory pickers omit `blob.type`.
- [x] 4.2 Guest blobs stay in local IndexedDB; signed-in blobs also promote to `<uid>/<id>` in private `vault-media` with RLS and `public.media` index.
- [x] 4.3 Multi-file selection, paste and drop now handle several images at once in one anchored insertion; `ImageModal` supports `multiple` and revokes preview object URLs.
- [x] 4.4 Bounded 3-way concurrent media uploads with an in-memory blob cache and DOM-aware URL eviction.

## 5. Extreme realistic scenarios (test + fix)
- [x] 5.1 18 MB single-file simulation upload.
- [x] 5.2 Six visuals in one section, 10 × 2 MB images, multiple code fences + math; 320 visuals LRU stress with DOM-pinned URL.
- [x] 5.3 JSON v3 backup → import round-trip with images, visuals, math and code; malformed-SVG backup ID remapping.
- [x] 5.4 Multi-file folder/ZIP and study-pack import with mixed assets (existing 51-scenario suite).
- [x] 5.5 Offline → online sync, account switching, quota failure handling, corrupted blobs, hostile content (sandbox `allow-scripts` only, no `allow-same-origin`).

## 6. Final gate
- [x] 6.1 `npm run typecheck`, touched-file `npx eslint` (all touched lib/test files clean; 17 pre-existing `react-hooks/immutability` errors in untouched `App.tsx` lines), `npm test` (164/164), `npm run build`.
- [x] 6.2 Verified shipped production bundle and live `/api/health` after deploy.
- [x] 6.3 Honest scan, grade recorded in `GRADE.md` with explicit limitations.

## 7. Real Chromium runtime loop (repeat-until-clean)
- [x] 7.1 Inflated headless Chromium in the sandbox and served the production Next.js build with real Vercel Supabase env on `127.0.0.1:3000`.
- [x] 7.2 Cloud mock harness intercepted Auth/PostgREST/Storage: sign-in, folder + note creation, visual insert, Save, reload — zero broken wrappers, zero false conflict warnings.
- [x] 7.3 Fresh-device cloud hydration seeded with 5 visuals (legacy malformed SVG, valid SVG, HTML sim, JS sim, CSS sim): confirmed the orphaned-ID failure on the previous build, fixed it, and verified all 5 render on two consecutive fresh devices.
- [x] 7.4 Cloud save of a hydrated note uploads 0 replacement blobs and leaves stored cloud SHA-256 hashes unchanged.
- [x] 7.5 Guest-mode regression suite: 10 visuals inserted via Paste Code (7 shapes), Upload File (3 files), and clipboard SVG paste; Save, reload, and 3 edit/save cycles — 0 problems.
- [x] 7.6 JSON backup export → local wipe → import → reload, and study-pack ZIP import → section 2 → reload — 0 problems.
- [x] 7.7 Ran all 5 suites 3 consecutive times (15 real-browser runs): 0 `"Visual file could not be displayed"`, 0 `.visual-broken`, 0 `::before` error content, 0 unresolved `Loading visual…` placeholders.
- [x] 7.8 Reproduced the user's exact `"Normal Force (N) — 3D Free-Body View"` SVG (`xmlns="http://w3.org"`): failed before the fix (`naturalWidth:0`, `.visual-broken` with error text), passes after (`naturalWidth:228`, `broken:false`) both on fresh insert and on fresh-device cloud hydration, with 0 replacement cloud uploads.
