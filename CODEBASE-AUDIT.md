# Pk-Note — Full Expert Codebase Audit (2026-12-24)

Scope: `tedii8-dev/pkview` @ branch `arena/e81ebdd4-pkview`, production `pk-note.vercel.app`
(Supabase project `ntynmvzzeftwajmuzxrr`, private bucket `vault-media`, 50 MB object limit).
This document records **current and future risks** for large notes, large images, several
visuals, offline use, security, and seamless dual on-device + Supabase storage, plus the
special-edition focus areas: image input, LaTeX/KaTeX (math/physics/chemistry), large-note
saving, and account login/out.

---

## 0. Executive summary

Pk-Note is a local-first next.js/PWA app: notes and folders live in an IndexedDB KV mirror
(`uninote_kv_db`), images in `uninote_media_db`, runnable visuals in `uninote_visuals_db`,
and a Supabase account adds cloud copies of all three via an outbox + per-blob receipt
pattern. The architecture is sound: no user content is lost when offline, cloud writes are
idempotent by content hash, and simulations run in opaque-origin iframes.

**Critical defects found and fixed during this audit:**

| # | Defect | Root cause | Fix |
|---|--------|-----------|-----|
| C1 | Simulation dot showed only a tiny white sliver; all SVG `<path>` icons/diagrams lost their outlines | DOMPurify v3 applies `ALLOWED_URI_REGEXP` to SVG geometry attributes; `<path d="M12.22 2h…">` failed the URI regex, leaving only `<circle r="3">` | `ADD_URI_SAFE_ATTR` for `d`, `viewBox`, `cx`, `cy`, `r`, `fill`, `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `width`, `height` in `sanitizeNoteHtml.ts` |
| C2 | Simulations invisible in note preview on mobile | Full-bleed absolutely-positioned iframe with no chrome or explicit min-height could collapse or show a blank canvas; circular gear dot had no distinguishing accent | `renderContent.ts` now emits a framed, titled live **thumbnail card** (`visual-simulation-card`, `aspect-ratio:16/10`, `min-height:220px`, `SIMULATION` label, white sliver, `Open` button); `globals.css` gives the gear dot a bright white sliver accent; MIME `text/html` forces `data-visual-kind="simulation"` |
| C3 | Code paste broke on harmless mistakes (trailing/CRLF/BOM/zero-width/chat prompt prefixes/trailing commas); valid JSON falsely reported a script error | Only chat-chatter + template-literal repair existed; JSON was parsed with `new Function`; slightly broken JSON was misclassified as CSS | `normalizePastedCode`, `stripChatPromptPrefixes`, `removeTrailingCommas`, `repairJsonSource` (syntax-gated); JSON-style detection accepts quoted keys; `cleanVisualSource` branches per source kind |
| C4 | Chemistry `\ce{...}` / `\pu{...}` rendered as unsupported control sequences | KaTeX's bundled `contrib/mhchem` extension was never imported | `import 'katex/contrib/mhchem/mhchem.js'` in `lib/math.ts`; 21 display environments registered with `autoRender` |
| C5 | Broken ordinary images had no user-facing notice | `attachVisualStatusHandlers` only matched `.visual-embed-wrapper` | Generalized to `.media-embed-wrapper` / `.image-embed-wrapper`; broken raster images show an actionable notice |

**Current verification:** `npm run typecheck` clean, `npm test` 187/187, `npm run build`
passes, Chromium production-build suites A1–A4/B1–B2/C1 all pass, mobile simulation-preview
suite passes (card 557×260 px, iframe 555×220 px, gear `<path d>` 565 chars, white sliver
`rgb(255,255,255)`, Pascal canvas 303600 painted pixels, zero script banners).

---

## 1. Large notes

**How it works now**
- Notes are arrays of sections; each section is a Markdown string (`src/uninote/supabase.ts:36-45`).
- Local writes use `writeLocalValue` → in-memory `Map` + coalesced IndexedDB flush, with a
  ≤16 KB `localStorage` mirror (`lib/localPersistence.ts:9-11,144-150`). No 5 MB localStorage cap.
- Cloud note commits go through `saveNoteDirect` / `accountSync` with a 15 s timeout
  (`supabase.ts:70-77,407-415`). Largest note observed in Supabase: 175 KB (`Math u3 v1`),
  comfortably inside that budget.
- Autosave: `flushPendingContent` every 300 ms plus `beforeunload` / `pagehide` / `visibilitychange`
  (`App.tsx:3256-3285`). History stack is capped at 40 snapshots (`App.tsx:4090-4094`).
- Preview `renderContent` runs `marked.parse` + DOMPurify + KaTeX over the **entire section**
  (`lib/renderContent.ts:36-245`, `App.tsx:3062-3200`).

**Current risks**
1. **No section-size or note-size limit.** A single pasted 20 MB text file (or a 5 MB table)
   creates a synchronous `marked.parse` + DOMPurify + KaTeX pass on the main thread, freezing
   phones. *Mitigation now:* plain-text paste into a section is capped at 2 MB with a clear
   toast error (`App.tsx` paste handler); runnable code visuals (>40 chars) go through the
   visual vault instead. *Remaining action:* virtualize/chunk preview rendering for very long
   sections.
2. **Cloud commit timeout (`supabase.ts`).** Slow mobile uplinks with a 175 KB+ note used to
   hit the 15 s `withTimeout` while the local mirror had already committed. *Mitigation now:*
   note commits allow 30 s; the outbox still keeps the write and `Retry cloud sync` replays
   it, so data stays safe on longer failures.
3. **O(n²) full-string serialization on every autosave.** `flushPendingContent` does
   `JSON.stringify(sectionsRef.current)` (`App.tsx:3257`) and `onSave` does it again for the
   signature (`App.tsx:3238-3244`). For a 1 MB note typed continuously, 300 ms debounce keeps
   this acceptable; for 10 MB it becomes janky. *Action:* hash/incremental dirty flag.
4. **`ownSaveSignaturesRef` bounded at 100 (`App.tsx:3242`).** Fine, but full-signature
   strings of huge notes consume memory; store a short hash instead.
5. **Structured editor re-parses the whole section on every cursor move**
   (`getEditorSelection` / `focusEditorSelection` call `parseContentIntoSegments` on demand,
   `App.tsx:3493-3513`). O(lines) but repeated; memoize per `textBuffer`.
6. **`renderContent` placeholder pass is O(n) per regex × 10 passes**, plus `html.replace`
   with `VISUALTOKENX{i}X` for each visual (O(visuals × html)). A section with 50 visuals
   is noticeably slower on phones. *Action:* single-pass token substitution.

**Future issues**
- Multi-MB notes with hundreds of KaTeX display equations will hit mobile memory limits in
  `katex/contrib/auto-render` (which walks all text nodes); render only the visible viewport
  or split sections.
- Conflict resolution (`mergeVersions`, `lib/cloudSync.ts:23-31`) is whole-note last-write-wins
  by `updatedAt`; two devices editing **different sections of the same huge note** will
  overwrite one another. *Action:* section-level versioning or CRDT if collaborative/multi-tab
  editing becomes a requirement.

---

## 2. Large images

**How it works now**
- `registerLocalBlob` (`utils/mediaStore.ts:158-190`) enforces a 100 MB local blob cap,
  infers MIME from filename when empty (phone pickers), normalizes Blob MIME, and derives a
  content-addressed `media_<sha256>.<ext>` ID (deterministic FNV fallback when `crypto.subtle`
  is unavailable).
- `compressImageFile` (`utils/mediaStore.ts:288-350`) skips small files ≤300 KB; for larger
  JPEG/PNG/WebP it decodes via `Image` and runs progressive canvas passes (1920 px/0.85,
  1600/0.75, 1280/0.6 when >40 MB) with an 8,000,000-pixel hard cap to avoid phone GPU
  crashes; keeps the smallest result.
- Cloud: `uploadVaultBlob` caps 45 MB (`supabase.ts:501,543`); Supabase `vault-media` bucket
  is private with a 50 MB object limit (verified against `storage.buckets`).
- Backups: `createVaultBackup` caps the whole portable JSON at 50 MB (`lib/vaultBackup.ts:102-125`),
  `planVaultImport` caps individual archived images at 25 MB (`vaultBackup.ts:53`).
- `sanitizeContentImages` promotes inline `data:image/...` URLs to durable local blobs before
  cloud commit (`supabase.ts:260`, `mediaStore.ts:367-373`).

**Current risks**
1. **HEIC/HEIF from iPhones cannot be decoded by Chromium.** `inferImageMime` accepts
   `image/heic`/`image/heif`, `compressImageFile` returns it unchanged, and `<img>` fails.
   Now mitigated by the broken-image notice (C5). *Action:* convert via browser-native
   image decoder where available or explicitly warn "Convert HEIC to JPEG/PNG".
2. **GIF/AVIF/SVG bypass compression** (`mediaStore.ts:292-295`) — animated GIFs or AVIF
   photos stay at full size and can exceed the 45 MB cloud upload limit. *Action:* warn early
   or transcode/limit animated formats.
3. **Canvas decode memory spike.** Even with the 8 MP output cap, `new Image()` decodes the
   *original* photo first; a 100 MP camera image can OOM a low-RAM phone before downscaling.
   *Action:* use `createImageBitmap(file, { resizeWidth, resizeHeight })` when available.
4. **No visual quota preflight.** IndexedDB failures surface via `reportStorageFailure`
   (`localPersistence.ts:31`) and toast, but the user isn't told which blob failed.
5. **Orphan blobs are never garbage-collected** (deliberate: content-addressed dedupe and
   backup safety). Over years this grows local storage; `StoragePanel` shows usage/quota
   (`localPersistence.ts:180-191`). *Action:* offer "clean unused blobs" with explicit export first.

**Future issues**
- Supabase free-tier storage quota (1 GB by default) will fill with 4 K photos; add a quota
  indicator before upload and an option to store originals only locally.
- `<img loading="lazy">` on every image is good, but a section with 50 × 10 MB images will
  still trigger 50 concurrent blob-URL resolutions on `hydrateMedia`; batch/throttle.

---

## 3. Several visuals (simulations / diagrams / graphs)

**How it works now**
- Separate IndexedDB `uninote_visuals_db` (`lib/visualsStore.ts:18-22`) keeps visuals isolated
  from images. Content-addressed `visual_<sha256>.<ext>` IDs.
- Simulation embeds are opaque-origin `<iframe sandbox="allow-scripts">` with a bridge script
  that injects an in-memory `localStorage`/`sessionStorage` shim, reports runtime errors via
  `postMessage` (VisualViewer), and forwards wheel/dblclick gestures (`visualMarker.ts:392-411`).
- Bundled ZIP/folder simulations inline local assets as data URLs plus a relative `fetch()` shim
  (`lib/visualBundle.ts:136-279`), capped at 100 files / 10 MB per entry / 25 MB total.
- Blob URL LRU (`MAX_RESOLVED_URLS = 300`) with DOM-pin protection in both stores
  (`visualsStore.ts:131-158`, `mediaStore.ts:195-221`).
- Preview now renders a **visible simulation thumbnail card** with white-sliver badge and gear
  accent (`renderContent.ts:90-103`, `globals.css`).

**Current risks**
1. **One live iframe per simulation in the preview.** 10–20 simulations on one page means
   10–20 independent JS runtimes + `requestAnimationFrame` loops running simultaneously,
   draining battery/CPU on phones. *Action:* lazy-mount iframes via `IntersectionObserver`
   and show the card header + sliver poster until visible.
2. **Every visual hydration bumps `visualRevision` → full `renderContent` of the open section.**
   With 20 visuals on a big note, that is 20 full marked+DOMPurify+KaTeX passes.
   *Action:* targeted in-place DOM upgrade of the resolved wrapper (like the layout fast-path
   in `App.tsx:3143-3196`).
3. **25 MB single-document cap** (`visualMarker.ts:525`): large WebGL/physics benchmark
   simulations with embedded textures are rejected. Bundle assets as data URLs in ZIP instead.
4. **Relative ES module imports in multi-file ZIPs cannot be statically inlined**
   (`visualBundle.ts:10-14`); such ZIPs are imported but modules may fail at runtime. The
   error banner (bridge script) reports this honestly; document the limitation.
5. **Storage shim is memory-only inside the iframe** (`BRIDGE_SCRIPT`), so simulations that
   expect persisted `localStorage` resets on reload. Intentional for isolation.
6. **No deletion of visual blobs** (same dedupe/backups rationale as images).

**Future issues**
- `postMessage` bridge uses `'*'` target origin from an opaque sandbox; harmless because no
  sensitive data is sent, but tighten to a random per-viewer nonce if bridge messages grow
  beyond wheel/error reporting.
- Running user-supplied JS always carries supply-chain risk; the opaque sandbox is the security
  boundary. Never add `allow-same-origin` to simulation iframes (see §5).

---

## 4. No internet / offline

**How it works now**
- `public/sw.js` caches the app shell: `/`, `/manifest.webmanifest`, `/icon*`, `/_next/static/*`,
  `/fonts/*` (network-first for navigation with cache fallback, cache-first for hashed assets).
- Fonts are bundled locally (`public/fonts/*`, 16 woff2 files) — KaTeX fonts too via package.
- Notes/folders/media/visuals live in IndexedDB; autosave never requires network.
- Cloud outboxes: `uninote_outbox_<uid>` for notes/folders (`lib/accountSync.ts:40-82`),
  `uninote_media_outbox_<uid>` for blobs (`supabase.ts:503-509`), plus
  `uninote_media_receipts_<uid>` to prevent duplicate uploads / corrupted re-uploads.
- `subscribeTable` falls back to 20 s polling when Realtime channels fail (`supabase.ts:457-490`).
- `beforeunload` guard warns when `getPendingMediaWrites() > 0` (`App.tsx:560`).

**Current risks**
1. **First visit still requires network** to load the shell; after that offline works. Good.
2. **Authenticated offline cold start:** `observeAuth` uses `getSession()` from Supabase's
   persisted local session; if expired and offline, the app falls back to guest/local vault
   (`App.tsx:717-718`). Notes staged under `<uid>` are not shown in guest mode until sign-in
   returns — safe (no cross-account leak), but the user may think data vanished.
   *Action:* show a clear "Offline — sign in again to see your cloud notes; local data is safe"
   banner.
3. **`uninote_guest_mode` / guest claims** (`App.tsx:739-742`) keep guest notes separate from
   account notes; guest → account migration happens once (`migrateGuestDataToUser`, `App.tsx:733`).
4. **SW cache is `pk-note-shell-v2`** and captures `/_next/static` lazily; an offline reload
   immediately after a deployment may miss newly hashed chunks until one online load.
5. **Sign-out while offline:** `logout()` calls `auth.signOut()` which is local in supabase-js v2
   and normally succeeds; if it throws, `handleSignOut` reports an error and keeps the session
   (`App.tsx:814-817`). Good.

**Future issues**
- No background sync (`ServiceWorkerRegistration.sync`) — pending outbox drains only when the
  tab is open; since the `online` listener now triggers `retryPendingWrites` and
  `retryAccountSync`, reconnecting in an open tab clears staged writes automatically.
- Supabase auth refresh tokens expire after inactivity; long offline periods require online
  re-authentication.

---

## 5. Security

**Verified controls**
- **Note HTML sanitizer** (`lib/sanitizeNoteHtml.ts`): narrow tag/attribute allowlist,
  forbids `script/style/base/form/input/object/embed/link/meta`, `srcdoc`, `id`, `name`,
  inline `style` restricted to `<mark>` highlight colors, `data-*` explicit allowlist.
  `ADD_URI_SAFE_ATTR` (new) protects SVG geometry from URI checks without widening URL handling.
- **URL policy:** `http(s)://`, relative paths, `media_`/`visual_` IDs, and `blob:` only when
  minted by this app (`isLocalMediaObjectUrl` / `isLocalVisualObjectUrl`); `data:` only
  `image/(png|jpeg|jpg|gif|webp);base64,...`. `blob:` hrefs are blocked in `data-raw-url`.
- **Simulation iframes:** `sandbox="allow-scripts"` **without** `allow-same-origin`,
  `referrerpolicy=no-referrer`, `allow="fullscreen; pointer-lock"`. Opaque origin cannot read
  parent DOM, cookies, storage, or IndexedDB. YouTube uses
  `allow-scripts allow-same-origin allow-presentation` on exact `youtube-nocookie.com/embed/<11 id>`.
- **No code execution during hygiene:** `checkJsSyntax` uses `new Function(code)` compile-only,
  never invokes it, and is skipped entirely if CSP forbids eval.
- **Supabase RLS:** `folders_owner_all`, `notes_owner_all`, `media_owner_all` plus four
  `vault_media_*` storage policies; bucket `vault-media` is `public=false`, 50 MB limit
  (verified live via Supabase connector).
- **`assertOwner(uid)`** in `supabase.ts` guards every cloud read/write against the active
  `currentUser.uid`; `getAllNotes` explicitly returns `[]` if the uid no longer matches after
  sign-out (`supabase.ts:387-390`).
- **Backup import** (`lib/vaultBackup.ts:18-95`) validates every ID, MIME, timestamp, size,
  folder cycle, and caps 2,000 notes/folders and 50 MB. Pack import (`lib/packImport.ts`)
  normalizes paths and rejects traversal.
- **Headers** (`next.config.ts`): `nosniff`, `strict-origin-when-cross-origin`, `SAMEORIGIN`,
  restrictive `Permissions-Policy`.

**Current risks / hardening opportunities**
1. **CSP is absent on the app itself.** A strict CSP (without `unsafe-eval`) would break
   `checkJsSyntax`; if CSP is added, fall back to a parser (Acorn) instead of `new Function`.
2. **`DOMPurify` hooks are global singletons** registered at module load; no duplicate-hook
   guard, but the module is evaluated once per realm. Fine.
3. **Simulation bridge `postMessage` in `VisualViewer` checks `e.source === iframeRef.contentWindow`
   but not `e.origin`** (`VisualViewer.tsx:72-90`). Because the iframe is opaque-origin
   (`"null"`), `origin` checking is not possible; `e.source` + `__pkVisualBridge === 1` is the
   correct validation for a sandboxed opaque origin. Do not switch the sandbox to
   `allow-same-origin` without also adding an origin/nonce check.
4. **`ALLOWED_URI_REGEXP` still contains `blob:` for `img src`** but `uponSanitizeAttribute`
   restricts `blob:` to app-minted URLs and `iframe` with a valid `data-visual-id`. Verified
   by `tests/incidents25.test.ts` (`blob:` href blocked, `allow-same-origin` stripped).
5. **Supabase anon key is a public client key** (by design); security relies entirely on RLS.
   Do not add a `service_role` key to client code or `.env` variables prefixed `NEXT_PUBLIC_`.
6. **HTML export** (`lib/htmlExport.ts`) replaces all visual iframes with an honest placeholder
   and sets a restrictive CSP in the exported file; no visual code can execute there.

**Future issues**
- Sandboxed simulations can still hang the CPU with an infinite `while(true)` loop; consider a
  watchdog that offers "Reload simulation" (already present in `VisualViewer`) for previews too.
- User-uploaded SVGs rendered as `<img>` cannot execute scripts, but if `repairVisualBlob`
  converts a malformed SVG into an HTML document it runs in the same opaque sandbox.

---

## 6. Seamless dual on-device + Supabase storage

**How it works now**
- **Local first, cloud async:** `saveNoteDirect` stages the write in `uninote_outbox_<uid>` and
  commits to IndexedDB synchronously before awaiting Supabase (`supabase.ts:407-415`).
  `accountSync.commit` merges cloud + outbox on reads (`lib/accountSync.ts:88-99`).
- **Blobs:** `uploadVaultBlob(uid, id, meta)` checks `uninote_media_receipts_<uid>[id]`,
  stages `uninote_media_outbox_<uid>`, uploads `<uid>/<id>` with `upsert:true`, writes the
  `media` index row, then records the receipt and clears the outbox entry (`supabase.ts:529-578`).
- **Hydration:** `resolveLocalImage` / `resolveLocalVisual` are synchronous from an LRU cache;
  misses trigger `loadObjectUrl` / `loadVisual`, which fall back to
  `fetchVaultBlobFromCloud(uid, id)` → download → verify SHA-256 matches the content-addressed
  ID → store under the **original ID** → notify revision (`mediaStore.ts:227-244`,
  `visualsStore.ts:320-385`, `supabase.ts:588-632`).
- **Repaired bytes never corrupt cloud:** `fetchVaultBlobFromCloud` writes the receipt for the
  exact cloud bytes; `cloud_verify.js` proved `AFTER SAVE UPLOADS 0` with 0 corrupted
  re-uploads.
- **Guest → account:** `migrateGuestDataToUser` remaps note/folder IDs once, claims ownership,
  then drains local media/visual uploads with concurrency 3 (`App.tsx:733-786`).
- **Account switch / sign-out:** `authEpochRef` + `accountUidRef` cancel stale async callbacks
  (`App.tsx:315-318,641-650`); per-uid guest caches prevent cross-account leakage.
- **Health check:** `checkMediaHealth` reports ready/missing/pending counts in the user drawer
  (`supabase.ts:650-663`, `App.tsx:370-373,1945-1954`).

**Current risks**
1. **Automatic retry of staged blob uploads on reconnect — implemented.** An `online` event
   listener in `App.tsx` calls `retryPendingWrites()` and `retryAccountSync(uid)`, draining
   local blobs and cloud outbox entries without requiring `Retry cloud sync`.
2. **`checkMediaHealth` runs sequentially over all media IDs** (`for (const id of ids)` at
   `supabase.ts:656`), each doing a cloud query when not local; on a 50-image note offline
   this is slow. *Action:* bounded parallel batch query on `media` table.
3. **Cloud warning text — fixed** to "image(s) or visual(s)" so missing simulations are
   described accurately.
4. **Receipt key is `localStorage`-mirrored (≤16 KB).** After hundreds of blobs, the receipts
   map exceeds 16 KB and is no longer mirrored to `localStorage`, but remains in IndexedDB
   (`localPersistence.ts:9-11,60-63`) — safe, just invisible to legacy direct readers.
5. **Guest demo notes** (`demoData.ts`) can be modified and claimed; migration logic uses
   `uninote_guest_claims` so a demo note is uploaded once per account.
6. **50 MB portable backup cap** (`vaultBackup.ts:112,120`): a vault with many large images
   cannot be exported as one JSON file, even though Supabase holds them. *Action:* incremental /
   split exports or File System Access directory export (already supported for single files).

**Future issues**
- Two devices offline editing the same account still rely on timestamp LWW; consider
  per-section conflict review UI.
- Supabase Realtime `postgres_changes` does not fire for storage object uploads; another
  device sees a new note marker before its blob arrives, shows "Loading visual…", and relies
  on `hydrateVisuals` retry on section open. Adding a `media` Realtime subscription would
  trigger immediate hydration.

---

## 7. Special-edition focus verification

### 7.1 Image input
- Paths: paste (`App.tsx:4122-4186`), ImageModal upload/link (`components/modals.tsx:455-710`),
  drag-and-drop (`App.tsx:5700-5750`), backup/pack import (`App.tsx:1450-1550`).
- Verified: MIME inference, compression passes, 100 MB local / 45 MB cloud / 50 MB backup
  caps, data-URL promotion to durable blobs, duplicate dedupe by SHA-256, broken-image notice.
- Regression guards: `tests/scenarios40.test.ts`, `tests/scenarios50.test.tsx`,
  `tests/hardening.test.tsx`, `tests/simulationPreview.test.ts`.

### 7.2 LaTeX / KaTeX (math, physics, chemistry)
- `lib/math.ts`: `autoRender` with `$$`, `\[`, `$`, `\(`, 21 display environments,
  `throwOnError:false`, `trust:false`, `strict:'ignore'`, `maxExpand:1000`;
  `katex/contrib/mhchem` gives `\ce`, `\pu`, `\tripledash`.
- `lib/renderContent.ts`: parks display math (`$$`, `\begin{}…\end{}`, `\[`) **before** media
  extraction so `[pk-visual]` examples inside math stay literal; `LatexBlockView` in the
  structured editor renders via `katex.render` with the same safety flags.
- Verified: Schrödinger TDSE/Hamiltonian screenshot math, `\ce{2H2 + O2 -> 2H2O}`,
  `\pu{9.81 m/s^2}`, `align`/`gathered` environments, zero `.katex-error` nodes
  (`tests/mathChemPhysics.test.ts`).
- Remaining limitation: `\require{...}` / `\def` / macros are disabled by `trust:false`
  (intentional security choice); KaTeX has no `\ce` inside `\text{}` nesting edge cases.

### 7.3 Large-note saving (images + code + Markdown)
- Autosave 300 ms + unload flush + `flushPendingContent` before modal/section changes;
  local IndexedDB mirror is always committed before cloud; outbox guarantees replay.
- Inline `data:image` URLs are promoted to local blobs before note commit
  (`supabase.ts:260`, `mediaStore.ts:367`), so notes never blow up the row size with base64.
- `[pk-visual]` markers are short content-addressed references, never embedded code.
- Verified live: 175 KB note in Supabase (`Math u3 v1`); Chromium A4 edit/save cycle preserves
  all visuals; `browser_verify.js` A1–A4 passes.
- Remaining risks: §1 items 1–6 (no hard section cap, 15 s cloud timeout, O(n²) history).

### 7.4 Account login / out
- `AuthModal` (`components/AuthModal.tsx`) → `handleAuthSubmit` (`App.tsx:788-812`):
  friendly errors for wrong credentials, unconfirmed email, duplicate account, short password.
- `observeAuth` (`supabase.ts:83-113`) owns transitions; `authTransitionGuard` + `authEpochRef`
  prevent stale-session flashes and cross-account data mixing; guest → account migration runs
  once per uid; `logout` + `handleSwitchAccount` flush pending edits first.
- Verified: `tests/uiSmoke.test.tsx` (sign-in errors, account creation), typecheck/build.
- Remaining risk: email confirmation must be enabled in Supabase Auth for signup verification;
  offline expired sessions fall back to guest mode (§4 item 2).

---

## 8. Prioritised roadmap

| Priority | Item | Effort | Why |
|----------|------|--------|-----|
| P0 | Lazy-mount preview simulation iframes via `IntersectionObserver` | M | Prevents CPU drain with multiple visuals |
| P0 | Online-event outbox drain | S | Seamless dual storage after reconnection |
| P1 | Section-size soft cap + chunked preview rendering | M | Protects phones from multi-MB pastes |
| P1 | Raise large-note cloud timeout / exponential retry | S | Avoids spurious sync warnings on 175 KB+ notes |
| P1 | CreateImageBitmap-based image downscale | M | Avoids OOM on 100 MP phone photos |
| P1 | HEIC/HEIF conversion or explicit unsupported-format message | M | iPhone photo input |
| P2 | Parallel `checkMediaHealth` + "images/visuals" copy | S | Faster large vault health checks |
| P2 | Targeted visual-hydration DOM patch instead of full `renderContent` | M | Large notes with many visuals |
| P2 | Garbage-collect unreferenced blobs behind explicit export | L | Long-term local quota control |
| P3 | Section-level conflict handling & media Realtime subscription | L | Multi-device simultaneous offline editing |

---

## 9. Files changed in this hardening round

- `src/uninote/lib/sanitizeNoteHtml.ts` — `ADD_URI_SAFE_ATTR` (restores `<path d>` / gear / SVG diagrams).
- `src/uninote/lib/renderContent.ts` — visible simulation thumbnail card + `Open` button + MIME-authoritative kind.
- `src/app/globals.css` — simulation card/sliver styles, white-sliver gear accent, broken-image notice.
- `src/uninote/App.tsx` — `onOpenVisual` wiring, structured-editor visual sliver.
- `src/uninote/lib/visualErrorHandlers.ts` — broken image/visual notice + simulation class on self-heal.
- `src/uninote/lib/codeHygiene.ts` — tolerant clipboard/code cleanup + per-kind JSON/CSS/JS handling.
- `src/uninote/lib/visualMarker.ts` — JSON-ish detection tolerant of trailing commas.
- `src/uninote/lib/math.ts` — mhchem + expanded display environments.
- `tests/simulationPreview.test.ts`, `tests/mathChemPhysics.test.ts` — new regression suites.
