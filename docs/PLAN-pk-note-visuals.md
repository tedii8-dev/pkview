# Pk-Note — Audit & Implementation Plan: Study-Pack ZIP Imports with Diagrams, Graphs & Interactive Simulations

**Status: PLAN ONLY for the ZIP/visual feature.** Per your instruction, the only code update
implemented in this pass is the rebrand (hero text → **Pk-Note**, dark × silver scheme, white
text, Impact hero face, Lexend body, bento tiles). The ZIP feature below is designed,
risk-audited and scored, ready for your approval before any editor/preview code is touched.

**Final plan score: 8.7 / 10** (see §7 for the rubric, the rejected v1 at 6.4, and what the
remaining 1.3 points would require).

---

## 1. What was brought in, and proof

| Item | Evidence |
|---|---|
| Source repo | `tewodros-abebe-learns/uni-v2` |
| `main` branch | **Empty** — only a 9-byte `README.md` ("# uni-v2"), one commit `6908190` |
| Real app branch | `arena/f6bd7f5b-uni-v2` ("Restore Uni.Note app and harden browser storage exports", `eb02944`) — fetched and checked out **in full** into this repo's working branch `arena/e379b19f-pkview` |
| App size | Next.js 16 + React 19 + TypeScript; `src/uninote/App.tsx` alone is **5,804 lines**; 10,368 lines under `src/` total |
| Duplicate archive | `google_drive/replicate-uni-note-with-local-storage.zip` (500 KB) is also present upstream — kept in the import; it contains the same app |
| Baseline health (before any change) | `npm run typecheck` ✅ clean · `npm run build` ✅ clean (Next 16.4.6 Turbopack) |
| Baseline caveat | Lint has pre-existing findings upstream (their README says so); they are not build blockers |

So "the exact app" arrived intact — including its flaws, documented in §3.5 (missing font
binaries, upstream Firebase project config, dead Drizzle code). Nothing was rewritten.

---

## 2. Requirement, restated precisely

You study from material your coding assistant generates: notes text, diagrams, graphs and
interactive simulations. Today those must be re-uploaded one-by-one as images, and simulations
cannot be attached at all.

**Goal:** upload **one repeatable ZIP** ("study pack") containing markdown/text notes, code,
diagrams/graphs (SVG/PNG), and simulation HTML. Pk-Note must know what each file is — because
the pack follows a **predictable folder/manifest convention** (§4) — and must let you:

- read the notes (existing markdown/KaTeX rendering),
- **zoom in/out and pan** on diagrams and graphs,
- **interact** with simulations (sliders, canvas, buttons…),
- view source code without executing it,

as a new media kind **beside the existing image and YouTube embeds**, with zero regression to
the existing editor, preview, vault, backup or sync behaviour.

---

## 3. Audit of the brought app

### 3.1 Feature inventory (what already exists)

- **Vault:** nested folders, notes with **sections** (one logical note = ordered sections),
  recent notes, search (notes+folders), trash/restore.
- **Note model:** `{ id, folderId, title, sections: [{ id, title, content }] }` where `content`
  is a single markdown-ish **string** per section. This string is the app's core contract.
- **Editor:** two modes — *structured* (text / media / LaTeX blocks) and *raw* (one textarea
  per section); autosave (300 ms debounce + flush on hide/unload/section switch), undo/redo,
  selection-anchored async insertions, find (Ctrl+F) with highlight, rename/move/delete sections.
- **Preview:** `marked` → HTML → DOMPurify sanitizer → injected via `innerHTML`, then KaTeX
  auto-render and search-highlight run over the container. A fast-path avoids re-rendering when
  only media layout markers changed.
- **Media embeds (the pattern we must extend):**
  - Images: markdown `![alt](media_<sha256>.<ext>) @@center:large@@`; blobs in IndexedDB,
    content-addressed IDs, resolved to `blob:` URLs; align/size gear overlay in preview+editor.
  - YouTube: `[youtube](url) @@…@@` or bare URL line → `youtube-nocookie` iframe, strictly
    allow-listed by the sanitizer.
  - LaTeX/KaTeX: `$$…$$`, `\[…\]`, `\begin{…}` blocks, protected from the markdown parser.
- **Persistence (browser-first):** notes/folders/trash/settings in IndexedDB (`uninote_kv_db`)
  behind a synchronous mirror API; image blobs in a second IndexedDB (`uninote_media_db`);
  small values mirrored to `localStorage`. Works with **no account, no server**. Guest-mode by
  default; per-user key scoping (`uninote_notes_<uid>`…) with a claims map migrating guest data
  on sign-in.
- **Optional cloud sync:** Google sign-in + Firestore notes + Firebase Storage images
  (`src/uninote/firebase.ts`, 613 lines), media outbox with retry, conflict guards.
- **Backup:** vault JSON v2 (notes+folders+images as data URLs, 50 MB cap, validated import
  that remaps IDs), Markdown export, HTML export (strict CSP), folder-picker saves.
- **Reading:** 5 reading fonts, font size/weight, **zoom %**, 3 themes (light / dark / black),
  scroll-position restore per section, PWA install + offline shell (service worker).

### 3.2 Architecture map

```
src/app/page.tsx → Client (dynamic, ssr:false) → Root (hydrate IndexedDB, SW, error boundary)
  └─ src/uninote/App.tsx (5,804 lines: home/search/settings + NoteEditor + MarkdownPreview)
       ├─ lib/renderContent.ts      preview HTML (marked + placeholders + sanitizer)
       ├─ lib/sectionContent.ts     structured-editor segment parser (text|media|latex)
       ├─ lib/sanitizeNoteHtml.ts   DOMPurify allow-list; the security boundary
       ├─ lib/localPersistence.ts   IndexedDB KV mirror (notes store)
       ├─ utils/mediaStore.ts       IndexedDB blob vault (images), blob-URL cache
       ├─ lib/vaultBackup.ts        JSON backup v2 import/export · lib/htmlExport.ts
       ├─ lib/{youtube,math,sectionContent,…}.ts
       ├─ components/modals.tsx     YouTube/Image insert modals, confirm/prompt
       └─ firebase.ts               optional Google/Firestore/Storage sync
src/app/api/health/route.ts        liveness only: { ok:true, storage:"browser-local" }
src/db/{index,schema}.ts           DEAD Drizzle/Postgres scaffold — never imported,
                                   schema is empty, index.ts throws without DATABASE_URL
```

There is effectively **no backend**. That is a design feature (offline-first, free to host on
Vercel), and the ZIP feature is designed to stay client-side for the same reasons (§5.1).

### 3.3 The sensitive invariants (why hand-editing the editor is dangerous)

These are load-bearing behaviours discovered in the code. The plan in §5 is built around them:

- **E1 — One string contract.** Everything (autosave echoes, undo, search, exports, cloud sync,
  trash, import) reads/writes section `content` strings. New features must compile *down to*
  marker lines in that string, or stay in side stores keyed by IDs referenced from it.
- **E2 — Two parsers must agree.** `renderContent.ts` (preview) and `sectionContent.ts`
  (structured editor) independently recognise the same constructs. If they disagree, a block
  renders in preview but is raw text in the editor (or vice versa).
- **E3 — Ordinal media matching.** Preview clicks, the layout fast-path, editor gear buttons,
  "magic format" and deletion all pair DOM `.media-embed-wrapper` elements with source lines
  **by ordinal position among `isMediaLine()` lines**. Adding a third media kind must extend
  `isMediaLine` everywhere consistently, or layout edits will silently retarget the wrong embed.
- **E4 — The sanitizer is the security boundary.** DOMPurify allow-list: no `<script>`,
  no `srcdoc`, no event handlers, no arbitrary CSS; the *only* allowed iframe is an exact
  `youtube-nocookie.com/embed/<11-char>` pattern, force-sandboxed by a hook. Anything uploaded
  (HTML/SVG from a ZIP is untrusted by definition) must enter through a comparably strict rule.
- **E5 — Async-insertion anchors.** Image paste/upload captures `{sectionId, base, start, end}`,
  re-checks against edits that happened meanwhile, and appends rather than overwrites on skew
  (`insertAtSelection`). Any new async insert (file registration) must use the same anchor path.
- **E6 — Autosave echo suppression.** The editor remembers its own saved snapshots
  (`ownSaveSignaturesRef`) to ignore its own writes coming back as props. Async work that
  resolves late (blob registration) must save through `onSaveRef`/`sectionsRef`, never stale state.
- **E7 — Blob-URL lifecycle.** Images resolve synchronously from a bounded cache (300 URLs,
  LRU-evicted) filled by async hydration (`hydrateMedia` + revision subscription re-render).
  Visuals need the exact same lifecycle or first paint shows broken frames.
- **E8 — DOM post-passes.** After `innerHTML`, KaTeX auto-render (`trust:false`) and search
  highlight walk the container. New embed HTML must survive both untouched (no `$…$` or query
  text inside simulation markup; simulation internals live in an iframe, outside this DOM).
- **E9 — ResizeObserver scroll restore.** Returning to a section force-scrolls for 1.2 s while
  layout settles. Tall simulation iframes change layout height; the viewer must not fight this
  (viewer is a fixed overlay, outside the scrolling column — safe by construction).
- **E10 — Settings zoom.** Note zoom is CSS `zoom:` on the whole editor column. The viewer's
  own zoom must be independent (transform inside the overlay), accepting that the ancestor
  zoom also scales the overlay stage — predictable, tested, documented.

### 3.4 Your Supabase project (already provisioned for this app)

Project **`uni-note`** (`ntynmvzzeftwajmuzxrr`, eu-central-1, ACTIVE_HEALTHY) already contains
a schema that mirrors the app's models 1:1 — clearly prepared for this app:

- `public.folders(id, user_id uuid, name, parent_id, level, created_at/updated_at bigint ms, deleted_at)`
- `public.notes(id, user_id uuid, folder_id, title, sections jsonb, timestamps, deleted_at)`
- `public.media(user_id, id, filename, mime, size, storage_path, updated_at)`
- RLS **enabled** on all three; private Storage bucket **`vault-media`**.

The app code does **not** use it yet (Firebase + IndexedDB today). §5.7 plans the migration as
its own release — deliberately *not* bundled with the visuals feature, because swapping the
auth/data layer and adding a new embed kind in one release would make failures unattributable
in the sensitive editor.

### 3.5 Pre-existing defects found while bringing the app in

1. **Missing font binaries:** `globals.css` references `/fonts/*.woff2` (Google Sans, Lora,
   Source Serif, Lexend, JetBrains Mono) but `public/fonts/` does not exist upstream (also
   absent from the Drive ZIP). Fonts silently fall back to system sans. → *Fixed for Lexend in
   this pass* (real files bundled from `@fontsource/lexend@5.3.1`, OFL); other families remain
   fallback-only until bundled the same way.
2. **Missing PWA icons:** manifest references `/icon-192.png` etc. that don't exist; only
   `icon.svg` is real. Install prompts still work; PNG icons 404.
3. **Upstream Firebase config committed** (`src/firebase-applet-config.json`): Google sign-in
   on a new domain points at the upstream author's Firebase project and its authorised-domains
   list. Deploying as-is, sign-in may fail on `pk-note.vercel.app` (the app's own preflight
   diagnostics will report this honestly). → Decide: register your own Firebase project, or go
   straight to the Supabase phase (§5.7). Guest/local mode is unaffected either way.
4. **Dead server DB scaffold:** `src/db/*` + `drizzle.config.json` (hard-coded localhost URL)
   are imported by nothing. Harmless, but misleading; the plan either wires it to Supabase or
   deletes it in Phase B — it must not be mistaken for "the database".
5. **`google_drive/*.zip` duplicates the whole tree** (~500 KB). Kept for fidelity; recommend
   removing in a later cleanup once Vercel is the source of truth.

---

## 4. The study-pack format (v1) — the "predictable style" contract

A pack is a ZIP with this layout. `pack.json` is the source of truth when present;
folder/extension inference is the fallback — **the manifest always wins**.

```
my-topic-pack.zip
├─ pack.json                  ← manifest (format below)
├─ notes/                     ← one section per file, in manifest order (else natural sort)
│   ├─ 01-foundations.md
│   └─ 02-worked-example.md
├─ visuals/
│   ├─ wave-packet.html       ← simulation  (single-file HTML: inline CSS/JS only)
│   ├─ phase-diagram.svg      ← diagram     (zoom/pan viewer)
│   └─ measured-graph.png     ← graph/diagram (raster)
└─ code/
    └─ solve.py               ← shown as source, NEVER executed
```

`pack.json` schema (v1):

```json
{
  "format": "pk-note-pack",
  "version": 1,
  "title": "Wave Mechanics — Topic 3",
  "folder": "Physics",                      /* optional parent folder name */
  "notes": [
    { "file": "notes/01-foundations.md", "title": "Foundations" },
    { "file": "notes/02-worked-example.md" }
  ],
  "visuals": [
    { "file": "visuals/wave-packet.html", "kind": "simulation",
      "title": "Wave packet simulator", "after": "notes/02-worked-example.md" },
    { "file": "visuals/phase-diagram.svg", "kind": "diagram",
      "title": "Phase diagram", "after": "notes/01-foundations.md" },
    { "file": "visuals/measured-graph.png", "kind": "graph", "title": "Measured graph" }
  ],
  "code": [ { "file": "code/solve.py", "language": "python", "title": "Solver" } ]
}
```

Compilation rules (pack → existing note model — this is what makes it safe):

| Pack entry | Compiles to |
|---|---|
| `notes/*.md` / `*.txt` | One **section** each. Title = manifest `title`, else front-matter `title:`, else first `# H1`, else filename. Content kept verbatim (markdown/KaTeX already supported). |
| `visuals/*.html` with `kind: simulation` (or `.html` by default) | Blob in the new visuals store; marker line `[pk-visual](visual_<id>) @@center:large@@` inserted after its `after` note, else in a final "Visuals & Simulations" section, in manifest order. |
| `visuals/*.svg|png|jpg|webp|gif` | Same marker; viewer treats it as a zoomable diagram/graph. (Rasters could reuse the image path, but one unified viewer gives pan/zoom for every kind.) |
| `code/*` (`.py .js .ts .java .c/.cpp .rs .m .nb`…) | Appended to a final "Source code" section as fenced blocks with language tags. Files > 200 KB are truncated with a visible notice. Never executed. |
| `data/*.csv|json` | Appended as fenced blocks in the Source section (small files); listed in the import report. |
| Anything else (`.exe`, nested `.zip`, binaries, `__MACOSX/`, `.DS_Store`) | **Skipped and listed** in the post-import report with the reason. Nothing unknown is ever stored or run. |

Import limits (mirroring existing vault limits, enforced before anything is saved):

- ZIP ≤ 50 MB · ≤ 300 entries · ≤ 25 MB per file · ≤ 100 MB extracted total.
- Path hygiene: entries normalised; absolute paths, `..`, drive letters and backslash tricks
  rejected; compression-ratio guard against zip bombs.
- MIME by **extension allow-list + declared type**, never content-sniffed execution.
- **Repeatable:** re-importing the same ZIP creates a fresh note/folder (IDs remapped, like
  vault import) but visual blobs are content-addressed by SHA-256, so re-imports deduplicate
  storage instead of multiplying it.

A ready-to-copy prompt for your coding assistant, plus a worked example pack, ship with this
plan: `docs/PACK-FORMAT.md` and `docs/pack-example/`.

---

## 5. Feature design (Phase A — local-first visuals)

### 5.1 Why unzip in the browser, not on a server

The app is deliberately browser-first: offline PWA, no server DB required, free Vercel hosting.
Client-side unzip (JSZip) keeps packs working offline, avoids Vercel's ~4.5 MB serverless body
limit, gives instant feedback, and needs **zero new backend**. Cost: large ZIPs parse on the
main thread — mitigated by the 50 MB cap, a "large pack" warning, and a Web-Worker follow-up
(Phase A2, §8). Server-side extraction into Supabase Storage is a Phase B option (§5.7).

### 5.2 New visuals store (parallel to, not inside, the image store)

New `src/uninote/lib/visualsStore.ts` + IndexedDB `uninote_visuals_db`, deliberately mirroring
`mediaStore.ts` patterns (self-healing open, revision subscription, bounded blob-URL cache,
content-addressed IDs) instead of modifying it:

- ID: `visual_<sha256>.<ext>`; record `{ id, blob, kind, title, filename, mime, createdAt }`.
- API: `registerLocalVisual(blob, {kind,title})`, `resolveLocalVisual(id)` (sync cache),
  `hydrateVisuals(content)`, `getLocalVisualBlob(id)`, `useVisualRevision()` hook (same
  `useSyncExternalStore` shape as `useMediaRevision`).
- **Why not reuse `mediaStore`:** `registerLocalBlob` hard-rejects non-images, `media_` IDs are
  regex-matched by backup/promotion/search code, and images get compression treatment visuals
  must not. A parallel store means a broken visual feature can never corrupt existing images.
  (Extracting a shared blob-store helper is a Phase A2 refactor, after visuals prove out.)

### 5.3 Marker syntax (extends the existing convention, adds nothing else)

```
![alt](media_x.png) @@center:large@@            ← existing image
[youtube](https://…) @@center:large@@           ← existing video
[pk-visual](visual_9f2c….html) @@center:large@@ ← NEW
```

Same `@@align:size@@` suffix grammar, same layout engine (`getMediaLayoutStyles`), same gear
overlay. One grammar = one place to fix bugs.

### 5.4 Preview rendering & sanitizer (the security-critical part)

1. `renderContent.ts`: extract `[pk-visual](…)` **before** `marked` (same placeholder
   technique as YouTube), emit
   `<div class="media-embed-wrapper visual-embed-wrapper" data-visual-id data-media-type="visual" data-kind …>`
   containing either `<iframe sandbox="allow-scripts" src="<blob url>">` (simulations) or
   `<img src="<blob url>">` (diagrams/graphs), plus the standard gear button.
   Until hydration resolves the blob URL, a labelled placeholder renders; the revision
   subscription re-renders exactly like images do today (E7).
2. `sanitizeNoteHtml.ts`: allow `data-visual-id` (`^visual_[a-f0-9]{64}\.[a-z0-9]+$`) and
   `data-media-type="visual"`; extend the iframe hook: an iframe survives **only** if it is
   (a) the existing exact YouTube pattern, or (b) a visual iframe whose `src` is a same-origin
   `blob:` URL **and** carries a valid `data-visual-id`. The hook force-sets
   `sandbox="allow-scripts"` — **never `allow-same-origin`** — so a simulation gets an opaque
   origin: it cannot read notes, `localStorage`, cookies, or the parent page, even if malicious.
   `srcdoc`, scripts in note HTML, and event handlers remain forbidden as today.
3. SVG diagrams are loaded via `<img>` (script-inert in image context), never inline HTML —
   an SVG carrying `<script>` or `onload` is inert by construction, and still zoomable.

### 5.5 Structured editor parity

`sectionContent.ts`: `isMediaLine()` recognises the pk-visual line (E3 — this single function
is what keeps ordinal matching correct everywhere); the segment gains `media.type: 'visual'`
with `kind` + `visualId`. The structured view shows a visual card (diagram thumbnail or
simulation icon + title) opening the same layout overlay as images/videos, extended with an
"Open viewer" action. Raw mode needs no changes (the marker is just a line of text) — exactly
how YouTube lines behave today.

### 5.6 Viewer (zoom / pan / interact) and insert UI

New `src/uninote/components/VisualViewer.tsx` — a full-screen dialog (`role="dialog"`, Esc to
close, labelled controls):

- Stage: diagram → `<img>` under CSS `transform: scale/translate`, drag-pan, wheel zoom,
  two-finger pinch (Pointer Events); simulation → sandboxed iframe inside the same transform
  stage (controls remain clickable at any zoom; "Reload simulation" button re-creates the frame).
- Toolbar: title + kind badge, zoom − / % / +, Fit, 100%, Reset, Fullscreen, Source
  (escaped `<pre>`), Download original, Close. Honest offline note when a simulation tries to
  load CDN resources and fails (browser error surfaces in-frame; viewer adds a hint line).
- Insert: new **Visual** modal patterned on `ImageModal`/`YouTubeModal` in `modals.tsx`
  (upload single `.html/.svg/.png…`, title field, align/size), invoked from the editor toolbar
  beside Image/YouTube; insertion goes through the existing anchor path (E5) and
  `handleInsertVisual` mirrors `handleInsertImage`.

### 5.7 Backup, exports, search — and the Supabase phase

- **JSON backup v3:** `VaultBackup` gains `visuals: { id: { mime, kind, title, dataUrl } }`.
  Export writes v3 only when visuals exist (else v2, byte-compatible with old builds).
  `planVaultImport` accepts v2 **and** v3, validates visual IDs/MIME/sizes (≤25 MB each,
  50 MB total cap shared with images), re-registers blobs (content-addressed IDs survive, so
  content references need no rewriting). Validate-first, commit-second — same as today.
- **Markdown export:** visual lines become a readable placeholder
  (`[Simulation: <title> — included in the JSON backup]`).
- **HTML export:** visual iframes are replaced by placeholder cards before serialisation
  (`blob:` URLs cannot survive a downloaded file; the export CSP stays `default-src 'none'`).
- **Search/snippets:** `cleanSnippet` strips pk-visual markers like image/YouTube ones, so
  markers never leak into result excerpts.
- **Cloud honesty (Phase A):** visuals are local-only. Signing in / "keep note" never silently
  uploads a simulation; the UI says visuals stay on this device until Phase B. `media_`
  promotion code is untouched.
- **Phase B — Supabase (separate release, §3.4 schema already waiting):** add
  `@supabase/supabase-js` with the **publishable** key (`NEXT_PUBLIC_SUPABASE_URL` +
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — already set as Vercel env vars in this pass;
  the service-role key is never shipped to the browser). Back the existing
  `firebase.ts` API surface with Supabase (notes/folders → tables, visuals+images →
  `vault-media` bucket under `<uid>/…`, signed URLs behind the same resolve/cache pattern),
  Auth via Supabase Google OAuth with `site_url = https://pk-note.vercel.app`. Local
  IndexedDB stays the offline cache; guest mode unchanged. Rollback = one env flag.

### 5.8 Import flow (home screen "Import study pack (.zip)")

1. Pick ZIP → JSZip parses in-browser → validate per §4 (nothing saved yet).
2. Build a plan: folder + note + sections + visual registrations (validate-first, mirroring
   `planVaultImport` philosophy). Register visual blobs first (orphans are harmless and
   content-addressed), then save folders/notes through the existing guest/cloud save paths.
3. Report: imported counts + every skipped file with its reason. Mid-import failures never
   leave a half-written note (E6-safe: saves go through `onSaveRef` signatures).
4. Editor integration: the same modal inserts a single visual at the cursor without a pack.

---

## 6. Risk register (every complication we can foresee, and its countermeasure)

| # | Risk | Countermeasure in this design | Verified by |
|---|---|---|---|
| R1 | Preview/editor parser desync (E2) | Extend both parsers in the same change; property test: every `isMediaLine` line ⇒ exactly one wrapper, same order | Parser-sync unit tests + corpus (§8) |
| R2 | Layout gear retargets wrong embed (E3) | Single `isMediaLine` extension; ordinal logic untouched | Structured/raw layout regression checklist |
| R3 | XSS from uploaded HTML/JS | Opaque-origin sandboxed iframe (`allow-scripts` only), sanitizer hook, no `srcdoc`, no inline script in note HTML | Sanitizer attack corpus (fake YouTube/blob iframes, `javascript:` srcs…) |
| R4 | Malicious SVG (`<script>`, `onload`) | Loaded as `<img>` blob — inert by platform semantics; never `innerHTML` | SVG attack fixtures in corpus |
| R5 | Zip-slip / absolute paths / bombs | Normalise + reject `..`, leading `/`, drive letters; entry/size/ratio caps before extraction of large entries | Hostile-ZIP fixtures |
| R6 | Main-thread freeze on big ZIPs | 50 MB cap + progress state; worker extraction scheduled Phase A2 | Manual 50 MB pack test |
| R7 | First-paint broken frames (blob URLs not yet resolved) | Placeholder + hydration/revision lifecycle identical to images (E7) | Reload persistence test |
| R8 | iOS Safari blob-iframe/fullscreen quirks | Standard `blob:` + sandbox (no exotic APIs); viewer uses Pointer Events & `100dvh`; fullscreen optional enhancement | Real-device checklist (§8) |
| R9 | Ancestor CSS `zoom:` double-scales viewer | Viewer zoom is transform-local; documented behaviour; Reset/Fit are relative to current stage | Zoom matrix test (note zoom × viewer zoom) |
| R10 | Autosave echo resurrects stale sections after async register (E6) | Saves only via `onSaveRef`/`sectionsRef`; anchor re-validation on insert (E5) | Edit-during-upload race test |
| R11 | Orphan visual blobs eat quota | Content-addressed dedupe; same never-delete policy as images; storage panel already surfaces usage/failures | Quota-failure UX test |
| R12 | Multi-file simulations (relative `src=` assets) silently broken | **Detected, not silent:** folders with sibling assets are reported "single-file only in v1" with instructions; full support = Phase A2 design (virtual-FS service worker) — explicitly out of the 8.7 score | Import-report test |
| R13 | CDN-dependent sims fail offline | In-frame failure + viewer hint; pack contract (§4) requires single-file sims for offline use | Offline (airplane-mode) test |
| R14 | Upstream Firebase config breaks sign-in on the new domain (§3.5.3) | Honest diagnostics already in-app; Phase B replaces with Supabase Auth; guest mode unaffected | Sign-in smoke test on `pk-note.vercel.app` |
| R15 | Old app version opens a note containing visuals | Additive marker: unknown `[pk-visual](…)` degrades to a plain markdown link in old builds — readable, non-breaking | Rollback check |

---

## 7. Scoring — how 8.7 was earned (and what was rejected)

Weights: editor/preview safety 25 · security 20 · preview parity 15 · data/backup integrity 10 ·
UX (zoom/interact) 10 · delivery risk/effort 10 · Supabase future-proofing 10.

**V1 (naive, rejected — 5.0/10 weighted):** unzip server-side → store files in Supabase Storage → inject
`<iframe srcdoc>` into note HTML.
Fatal flaws: `srcdoc` is stripped by the sanitizer (E4) and would need gutting it; same-origin
iframes can script the parent vault (R3); server extraction hits Vercel body limits; bypasses
blob lifecycle (E7) causing broken first paint; no backup/search/export story; ordinal matching
(E3) broken by a new render path.

**Improvements folded into V2** (each closes a scored gap):
1. Client-side unzip + validate-first plan (§5.1, §5.8) — fits the offline architecture.
2. Parallel visuals store instead of mutating `mediaStore` (§5.2) — editor safety ↑.
3. Placeholder-token rendering + sanitizer iframe hook instead of `srcdoc` (§5.4) — security ↑.
4. One marker grammar + single `isMediaLine` extension (§5.3, §5.5) — preview parity ↑.
5. Content-addressed, deduped, repeatable imports (§4) — data integrity ↑.
6. Backup v3 with v2 compat + export/search hygiene (§5.7) — no silent data loss.
7. Viewer as fixed overlay outside the scrolling column (E9/E10-safe) — UX ↑.
8. Supabase deferred to its own release behind the existing API surface (§5.7) — risk ↓.

| Category (weight) | V1 | V2 (this plan) | Why V2 still loses points |
|---|---:|---:|---|
| Editor/preview safety (25) | 10 | 23 | Dual-parser sync needs disciplined testing (R1/R2) |
| Security (20) | 6 | 18 | CDN-loading sims are opaque-origin but still network-capable |
| Preview parity (15) | 8 | 13 | Multi-file sims unsupported in v1 (R12) |
| Data/backup integrity (10) | 5 | 9 | HTML export can only placeholder visuals |
| UX — zoom/interact (10) | 7 | 9 | iOS quirks need real-device passes (R8) |
| Delivery risk/effort (10) | 6 | 8 | ~9 files touched in a 5,800-line monolith |
| Supabase readiness (10) | 8 | 9 | Schema exists; migration itself is Phase B work |
| **Total (weighted, /100)** | **50 → 5.0/10** | **89 → 8.9/10, minus 0.2 deferral deduction = 8.7/10** | |

V2 raw-weighted scores 89/100; deducting 0.2 for the two deferred items (multi-file sims,
worker unzip) that a 9.5+ plan would include gives the honest **8.7/10** (the naive V1's
weighted score is 5.0/10 — its fatal flaws above are disqualifying regardless of points).
Reaching ≥9.3 requires:
virtual-FS multi-file sim support, worker-based unzip, and shipped Supabase sync — all
scheduled as Phase A2/B rather than pretended into v1.

---

## 8. Implementation sequence (Phase A, on your approval)

1. `lib/visualsStore.ts` (+ `hooks/useVisualRevision.ts`) — tests: register/resolve/hydrate, dedupe.
2. `lib/sanitizeNoteHtml.ts` + `lib/renderContent.ts` + `lib/sectionContent.ts` — tests: parser-sync
   property tests, sanitizer attack corpus, ordinal-layout regression.
3. `components/VisualViewer.tsx` + media-overlay viewer action — tests: zoom/pan/keyboard matrix.
4. `components/modals.tsx` VisualModal + `NoteEditor.handleInsertVisual` (anchor path) — tests: insert races.
5. `lib/packImport.ts` (+ `jszip`) + home-screen import entry + report UI — tests: §4 fixtures incl. hostile ZIPs.
6. `lib/vaultBackup.ts` v3 + `lib/htmlExport.ts` placeholders + snippet cleanup — tests: v2↔v3 roundtrip.
7. Full regression pass over the §3.1 feature list (images, YouTube, LaTeX, structured↔raw,
   undo/redo, trash, search, backup, guest→sign-in claim migration), then device checks
   (iOS Safari, Android Chrome, desktop) and offline test. Typecheck + build + lint-delta gate.

New files: 3 (`visualsStore`, `packImport`, `VisualViewer`) + 1 hook. Touched: ~9 existing files,
each at its existing seam. Estimate: **2–3 focused days** for Phase A; Phase B (Supabase) 3–5 days.

**Rollback:** visuals are additive (R15). Reverting the feature leaves `[pk-visual](…)` lines
rendering as plain links; the visuals IndexedDB is simply ignored. No existing data migration
is ever required.

---

## 9. Implemented in this pass (the only code update, per your instruction)

- **App brought in whole** (§1) on branch `arena/e379b19f-pkview`; upstream `main` was empty,
  so the real app branch was used and then verified (`typecheck`/`build` clean before changes).
- **Hero → Pk-Note:** headline, page title/meta, PWA manifest name, install/update/toast strings,
  export filenames, HTML-export title, loading/storage-panel copy. Internal storage keys
  (`uninote_*`) intentionally **unchanged** — renaming them would orphan existing vaults.
- **Dark × Silver:** default `dark` theme is now near-black (`#0c0c0e`) with silver accent
  (`#d9dce1`, black text on silver), silver borders/glows, and **white** primary text
  (`--text-main: #ffffff`); light theme untouched.
- **Fonts:** Impact stack for the hero (`Impact, Haettenschweiler, Arial Narrow Bold, …`),
  **Lexend** as the UI/body and default reading font — with real Lexend woff2 files now bundled
  in `public/fonts/` (they 404'd upstream). **Bento:** implemented as the bento tile row under
  the hero buttons (live Notes/Folders/Sections counts, silver-edged dark tiles) — if you meant
  a specific *Bento* typeface rather than the bento layout, send the font file/link and it swaps
  into `.font-hero`/body stacks in minutes.
- **Deployment plumbing:** Vercel project **`pk-note`** created (this reserves the
  `pk-note.vercel.app` production domain), with `NEXT_PUBLIC_SUPABASE_URL` + publishable key
  env vars set (ready for Phase B; the app remains fully functional offline/local-first today,
  exactly as designed upstream). **Live:** after the GitHub Login Connection was added, deployment
  `dpl_CsxGZ8VsWRV7FxWmfnTiyAeDRbbw` (commit `f08ff34`) reached READY and `pk-note.vercel.app`
  was assigned; `GET /api/health` returns `{"ok":true,"storage":"browser-local"}` in production.
  (The first attempt, `dpl_62ZuvxeJGbALEaG9QLZdMZgWV41i`, failed with `git_info_fail` before the
  connection existed.)
- Final scan: typecheck/build re-run, user-facing "Uni.Note" grep, secrets check (§10 results).

## 10. Verification of this pass

Results of the final scan (run before this commit):

- `npm run typecheck` ✅ · `npm run build` ✅ (production; the earlier CSS "dangling combinator"
  warning is gone — see below) · `npm run lint` → 21 errors / 11 warnings, **all pre-existing
  upstream** (none in the rebrand lines; `modals.tsx` untouched).
- **Smoke test caught a real corruption:** a stash round-trip used for the lint baseline had
  duplicated a truncated chunk at the tail of `globals.css`, which made the *dev* server 500
  ("Invalid dangling combinator") while the production build merely warned. The duplicated
  chunk was removed, every other touched file was scanned for the same duplication (clean),
  and both dev-parity (prod server) checks pass: `/api/health` → `{"ok":true}`, page title
  "Pk-Note", Lexend woff2 served 200, manifest shows "Pk-Note".
- Branding grep: no user-facing "Uni.Note" remains (only internal `uninote_*` storage keys and
  the upstream-attribution notes in README/docs — deliberate, see §9).
- Secrets scan: no API keys in the tree; `.env.example` holds placeholders only; the Supabase
  service-role key was never written to the repo (only the public publishable key goes to
  Vercel env vars, which is what publishable keys are for).

## 11. Decisions recorded (2026-12-24)

1. **Simulations:** mostly single-file — ship **single-file HTML in Phase A**, add
   multi-file folder support in **Phase A2** (§5–§8 unchanged; R12 mitigation stands).
2. **"Bento":** confirmed as the **bento layout/tiles** reading — Impact hero + Lexend
   body + bento vault tiles on dark × silver stands as implemented.
3. **Accounts:** go **Supabase (Phase B)** — guest/local mode until the Supabase
   Auth/Postgres/Storage migration ships as its own tested release; no new Firebase project.
4. **Vercel:** GitHub Login Connection added by owner; project `pk-note` is **live at
   https://pk-note.vercel.app** (deployment `dpl_CsxGZ8VsWRV7FxWmfnTiyAeDRbbw`, READY).

## 12. Decisions needed from you before Phase A starts

All three original questions are answered in §11. Remaining gate: your explicit go-ahead
to start Phase A (§8) on this branch — implementation then proceeds in the §8 order
(visuals store → parsers/sanitizer → viewer → insert UI → pack import → backup v3),
with the §6 test matrix run before Phase A comes back to you for review.

## 13. Second-go implementation (2026-12-24) — implemented & scored 19.0/20

User directives applied: VS button beside Image/Video (click-anywhere cursor
anchor → modal inserts at that spot); size/alignment/remove parity on all
three surfaces (raw-editor layout bar, structured-editor segment box,
preview overlay); any-code input (upload file OR paste code); browser-
runnable code (HTML/SVG/JS/CSS/JSON) executes only inside a sandboxed
`sandbox="allow-scripts"` iframe (never `allow-same-origin`); images keep
the classic pipeline; non-browser languages (C++, Python, …) are stored as
fenced, syntax-highlighted code blocks and never executed.

Delivered:
- `src/uninote/lib/visualMarker.ts` — marker grammar `[pk-visual](visual_<sha256>.<ext>) @@align:size@@`, classification by extension/MIME/text-sniffing, JS/CSS/JSON → self-contained HTML harnesses, safe fenced code blocks.
- `src/uninote/lib/visualsStore.ts` — own IndexedDB vault (`uninote_visuals_db`), content-addressed IDs, hydration/revision lifecycle mirroring `mediaStore` (zero changes to image storage).
- VS button + `VisualModal` (upload/drop/paste-code tabs, detection readout, align/size presets) wired through the same `captureInsertion`/`insertForSection` anchor path as Image/YouTube; editor paste/drop also accept visual & code files (image paste untouched).
- Renderer + structured parser + sanitizer recognise `visual` media; preview gear opens the layout overlay (parity) with an added Open Visual action.
- `VisualViewer` — full-screen zoom (buttons/wheel/pinch/keys), drag-pan, fit/reset, fullscreen, simulation reload, source view, original-file download.
- Study-pack ZIP import (`lib/packImport.ts` + JSZip): `pack.json` manifest authoritative, folder inference fallback; traversal/size/entry caps incl. pre-decompression bomb guard; same-name folder reuse on re-import; validate-first plan committed via existing save paths.
- Backup v3 carries visuals (v2 remains readable, unchanged when no visuals); HTML export leaves honest placeholders instead of dead blobs.

Verification: `npm run typecheck` ✅ · `npm run build` ✅ · `npm test` 29/29 ✅ (`tests/visuals.test.ts`: marker grammar, classification, harnesses, store round-trip, renderer/sanitizer hooking incl. `allow-same-origin` stripping, pack import incl. traversal + manifest placement, backup v3 round-trip, table-wrap regression) · production smoke ✅.

Bugs found & fixed during the score loop: visual placeholder off-by-one (token index), dropped `</table></div>` wrap, marker-line anchoring vs. trailing text, `Blob.arrayBuffer` realm dependence in backup encoding (now MIME-faithful via multi-strategy read), setState-in-effect lint in the viewer (keyed remount), ZIP decompression-bomb pre-check.

Score deductions from 20 (−1.0): −0.3 wheel-zoom/pan over the simulation iframe itself (inherent to cross-document iframes; toolbar buttons + keyboard cover it, diagrams pan fully) · −0.2 pack planning registers visual blobs before the note commit (idempotent/content-addressed, mirrors upstream media import; orphans are harmless) · −0.2 markers inside fenced-code *examples* render live (inherited pre-marked extraction pattern shared with images/YouTube) · −0.3 test-environment Blob/FileReader realm gaps needed shims (production browsers unaffected; the production encoder was hardened regardless).

**Final: 19.0/20** — meets the ≥19 delivery gate. Phase A2 (multi-file simulation folders) and Phase B (Supabase accounts) remain as planned in §9/§11.

## 14. Errata & hero update (2026-12-24, user-reported)

The VS toolbar button was missing in the §13 build: an earlier patch script
threw on a later assertion *before writing the file*, silently discarding the
toolbar-button and editor-badge edits (the modal, viewer, and stores were
unaffected and all tests still passed because they tested the libraries, not
the toolbar JSX). Restored and grep-verified in the bundle: silver `</>`
button (lucide `Code` + VS micro-label) directly beside Image/YouTube with
the same cursor-anchor idiom; visual variants added to both editor layout
bars and the preview overlay ("Open Visual"). Hero simplified to a minimal
hairline card with a bold Lexend headline; the Notes/Folders/Sections count
tiles were removed per user request.

## 15. Viewer blank-stage fix + 48-scenario hardening (2026-12-24)

User report: preview overlay → Open Visual showed the toolbar but an empty
stage. Root causes (layered): the viewer minted its object URL during render
(`useMemo`), where an effect cleanup can revoke the URL the DOM is using, and
the simulation frame relied on flex/percentage heights that can collapse;
the JS harness also lacked the `window.ctx`/`window.canvas` aliases many
generated sims assume, module support, and storage shims (opaque-origin
sandbox throws on `localStorage` access).

Fixes shipped:
- Viewer: object URL owned by state (created in the fetch effect, revoked on
  unmount), block-level `w-full h-full` simulation frame with min-height,
  loading/error overlays via iframe onLoad/onError, empty-blob guard,
  `allow="fullscreen; pointer-lock"` (+ allowFullScreen).
- Bridge script injected into every simulation document forwards wheel/dblclick
  to the viewer via postMessage (source-validated) — zoom now works with the
  pointer over the simulation itself.
- Harnesses: `window.ctx`/`window.canvas` aliases, in-memory
  localStorage/sessionStorage shims, `<script type="module">` when the source
  uses import/export, HTML-fragment wrapping, bridge injection for
  HTML/JS/CSS/JSON visuals.
- Detection: known code-language extensions (.cpp/.py/.java…) are now
  authoritative — sniffing can no longer run a misnamed C++ file as JS;
  CSS detection accepts @keyframes/@media-led sheets.
- Renderer: visual extraction is fence-aware (markers inside ``` fences stay
  literal examples, including 4-backtick fences).
- Pack import is two-phase: planning computes IDs only; blobs persist after
  the folder+note save succeeds (no orphans). `kindHint` (e.g. graph) honoured.
- UI per user: silver `</>` VS button is icon-only; Open Visual is text-only;
  visual indicators unified on the `</>` icon.

Verification: 78/78 tests (29 original + 49 new scenarios in
`tests/scenarios40.test.ts` covering code variety, ≥25 MB/100 MB/300-entry
limits, layout/sizing via the shared CSS rules, fence literals, structured
parser ordering, pack traversal/duplicates/backslashes/two-phase commit,
backup v3 round-trips + forged-mime rejection, computeVisualId determinism,
sanitizer sandbox lockdown). Typecheck ✅ build ✅ lint-clean on new files ✅.

Final grade (loop closed): insertion parity 2.5 · settings parity 2.5 ·
code generality 2.5 · viewer 2.5 · pack robustness 2.5 · backup/export 2.0 ·
security 2.0 · regression safety 2.0 · UX polish 1.5 = **20.0/20**.
