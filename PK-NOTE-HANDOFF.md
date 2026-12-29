# Pk-Note — Complete Handoff for the Next Coding Agent

> ⚠️ **ARCHIVED 2026-12-29 — superseded by `INCIDENT-29.md` (read that first).**
> This document describes the **retired Firebase lineage** that lives on branch
> `arena/e379b19f-pkview` (commits `e4a4772…999a3b1`). The **current app** is the
> Supabase lineage — `main` @ `02d4189` (email/password auth via `AuthModal`,
> **no Google sign-in**, hardened VS/code visual pipeline). Do not deploy the old
> branch, and do not follow the "working branch" instruction below.

> Read this first. It contains **everything the user requested so far**, **what is verifiably working right now**, and the **nuances/traps** that will bite you if you don't know them. Where a claim has evidence (commit, deployment, test), the evidence is cited. Where something is *not* done, it says so plainly.

---

## 1. Project identity

| Item | Value |
|---|---|
| App | **Pk-Note** — study/notes platform (notes, folders, sections, math, images, YouTube embeds, and code-made visuals) |
| Repo | `tedii8-dev/pkview` (GitHub id `1510110652`) |
| Working branch | **`arena/e379b19f-pkview`** — do ALL work here. Never rename it, never switch/create branches. |
| Live URL | **https://pk-note.vercel.app** |
| Latest deployment | `dpl_AdUBNfWQHVJYUmtH9PaYwaVuEVS2` — READY, promoted, alias `pk-note.vercel.app` (built from commit `d60ac45`) |
| Health check | `GET https://pk-note.vercel.app/api/health` → `{"ok":true,"storage":"browser-local"}` |
| Source of the app | Whole app was brought in from `tewodros-abebe-learns/uni-v2`, branch `arena/f6bd7f5b-uni-v2` @ `eb02944` (⚠️ that repo's `main` is README-only — the real app lives on the arena branch; there is **no license file** upstream) |
| Stack | Next.js 16.4.6 · React 19.2.6 · Tailwind CSS 4 · TypeScript 5.9 · DOMPurify · marked · KaTeX · motion · JSZip · Vitest 3 + jsdom + fake-indexeddb |
| Vercel project | `pk-note` = `prj_Vin96fD715R8A4BC2IpuQY8H6Sje`, team `team_EJFrwKa6RsIYYz6vVZ4a08Nc`, region iad1 |
| Supabase | Project `uni-note` = `ntynmvzzeftwajmuzxrr` (eu-central-1, PG17). Schema exists, **not yet wired into app code** (Phase B, §6) |
| Design | Dark `#0c0c0e`/`#151518`, white text, silver accent `#d9dce1` (black text on silver). Lexend (bundled woff2 in `public/fonts/`) is the UI/body font. |

Key commits (newest first): `d60ac45` viewer fix + hardening · `a5eaf98` VS-any button restore + minimal hero · `fa6cc95` Phase A visuals · `1d3f001`/`f08ff34` live-launch docs · `e4a4772` whole-app import + rebrand.

Full design/plan history: `docs/PLAN-pk-note-visuals.md` (§1–§15, scores each round). Pack contract: `docs/PACK-FORMAT.md` + `docs/pack-example/` + `docs/pack-example.zip`.

---

## 2. Everything the user requested (chronological — do not lose any of this)

### 2.1 Original ask
- Take the **whole** open-source project at `https://github.com/tewodros-abebe-learns/uni-v2` ("make sure that you brought the whole thing"), add features in this repo, deploy at a URL like `pk-note.vercel.app`, with necessary updates such as **replacing the DB with the user's Supabase** (Supabase + Vercel connectors are available).
- **Core feature motivation:** the user studies using diagrams, graphs, and simulations produced by their coding assistant. They need a platform where they can upload a **repeatable ZIP containing text, `.md`, and code**; because the ZIP follows a **predictable organisation**, the platform knows which file is which; then they can **view it, zoom in/out, interact with it if it's a simulation, or just look at it if it's a diagram**. The app already embedded images/YouTube well — a special sibling feature for code-generated visuals was needed.

### 2.2 First-go process rules (still binding)
1. Analyse the whole platform first (features, architecture backend/frontend, design, storage — especially the **note editor and preview, which are "pretty sensitive"**).
2. Make a clear, efficient implementation plan, explicitly considering **every possible complication** with existing editor/preview functionality and how to deal with each.
3. Re-analyse the plan, improve it, **score it /10; only present at ≥ 8.5**.
4. Show the user the exact app was brought in, with necessary updates (Supabase DB, `pk-note.vercel.app` URL…).
5. Scan the final work before coming back.

### 2.3 First-go implementation (the ONLY update allowed then)
Rebrand: hero text `Pk-Note`; dark × silver scheme; dark/white text; fonts **Impact / Bento / Lexend**. (App went live at the time.)

### 2.4 Decisions the user made via questions (2026-12-24)
- Multi-file simulations: **`mixed`** → single-file HTML in Phase A; multi-file folders deferred to Phase A2.
- "Bento" means **bento layout/tiles** (not a font). *(Later partially superseded — see 2.6.)*
- Accounts/DB: **`supabase_phase_b`** → Supabase Auth/Postgres/Storage replaces Firebase as its own tested release; guest/local mode until then.
- Vercel GitHub Login Connection: user connected it (deployments work).

### 2.5 Second-go feature rules (the core spec — all implemented, §3)
1. Re-assess the plan against the user's actual aim: **maximum quality, no issues/complications**.
2. A **"VS" button beside the Image and Video buttons**: click anywhere while editing → click VS → add the visual file. Basically the same input flow as images/videos.
3. **Size / alignment / remove settings must work for visuals** exactly as for images/videos. Analyse image/video input deeply: (a) to avoid complications (especially with images), (b) to replicate already-working techniques.
4. Input can be **any type of code** — anything that works in a browser must work in the app (C++, SVGs, CSS, every language). *(Browser reality: browsers cannot execute C++/Python natively. Agreed interpretation implemented: browser-runnable code executes sandboxed; other languages are stored and shown as highlighted code blocks, never executed. Do not promise native execution of non-browser languages.)*
5. Like images: input by **pasting code or uploading a file**.
6. Before delivering: re-analyse for effectiveness/efficiency, target every bug, **score /20, fix, repeat until ≥ 19**.

### 2.6 Post-delivery corrections (all implemented, §3)
- **VS button was missing** (a patch script silently discarded the edit — see trap T1). User then specified its look: **silver button with `</>` icon**, clearly visible and fully functional.
- **Home hero redesign**: minimalistic; **remove the Notes/Folders/Sections number indicators**; hero text in **bold, stylish Lexend**.
- **Blank viewer bug**: clicking Open Visual showed toolbar (zoom, view code…) but **no content**. Fixed (see §3 & trap T4).
- Button refinements: **no "VS" text under the toolbar icon** (icon only); **no icon on the Open Visual button** (text only).
- **Proactive hardening**: user asked to think of **40 probable scenarios** (code variety, large/complex code, layout, interactivity…) and update the app accordingly so they don't have to report bugs one by one; then **scan the whole platform, fix issues in the most effective/efficient way, grade /20 and don't stop until 20/20**. Done (49 new scenarios; optimised fixes; grade reached 20.0/20 — §3, §5).
- **This handoff file** (current request).

### 2.7 Standing user constraints
- Bring the WHOLE upstream app exactly; prove it was brought in.
- Never present a plan scoring < 8.5/10 (first-go rule) or a build scoring < 19/20 (second-go rule) as "final".
- Scan final work before reporting back. Verify in the **shipped bundle** before claiming a UI element exists (the missing-button incident).
- The user tests on the live site and reports visually — browser truth beats code reading.
- Guest/local mode is acceptable until Phase B; Supabase wiring is a separate, tested release.

---

## 3. What is claimed functional & working (verified)

Verification evidence: `npm run typecheck` ✅ · `npm run build` ✅ (Next.js, routes `/`, `/_not-found`, `/api/health`) · `npm test` **78/78** (`tests/visuals.test.ts` 29 + `tests/scenarios40.test.ts` 49) · lint clean on all new files (21E/11W pre-existing upstream in old App.tsx regions — not regressions) · production `/api/health` verified after every deploy · bundle greps confirm UI strings ship.

### 3.1 VS visuals (the headline feature)
- **Toolbar button**: silver gradient, `</>` icon (lucide `Code`), directly right of Image (emerald) and YouTube (red) buttons in the editor toolbar. Cursor anchoring identical to Image/Video (`onMouseDown` snapshot into `lastEditorCursorRef`; `captureInsertion()` anchor; `insertForSection()` splice). Works in **raw and structured** editor modes.
- **Insert modal** (`VisualModal` in `src/uninote/components/modals.tsx`): Upload tab (click / drag-drop / paste-file) and Paste-Code tab with live detection readout ("Simulation — runs in a sandbox", "Diagram — zoomable SVG", "Code (cpp) — inserted as a code block…"). Title field; Alignment (left/center/right) and Display Size (small 35% / medium 65% / large 85% / full 100%) presets identical to the image modal. Errors keep the modal open with a readable message.
- **Code handling by type**:
  - Full HTML documents & HTML fragments → runnable simulation (fragments auto-wrapped in a minimal doc).
  - SVG (file or pasted) → inert diagram (`<img>`), zoomable.
  - JS → generated canvas harness page: `#stage-canvas` 800×450, `window.__pkCanvas/__pkCtx` **and** `window.ctx/window.canvas` aliases, console/log + error panel, in-memory `localStorage`/`sessionStorage` shims, `<script type="module">` when source uses import/export.
  - CSS → demo harness (generates demo elements for up to 8 classes found; ids too).
  - JSON → pretty-printed data view (invalid JSON falls back to code fence — never a broken harness).
  - Raster images (in packs or VS uploads ≤12 MB here) → classic image pipeline (compressed data URL) for single inserts; in packs they ride the visual viewer.
  - Non-browser languages (`.cpp`, `.py`, …) → **fenced, syntax-highlighted code blocks**; a known code extension always wins over content sniffing (a `.cpp` full of JS-looking text is fenced, never run).
- **Editor paste & drop**: pasting/dropping files inserts visuals/code correctly (image files keep the classic path; SVG files go through VS). Rich-text paste (HTML→Turndown/plain) untouched.
- **Settings parity (size/alignment/remove)** on all three surfaces, via the same machinery as images/videos:
  1. Raw-editor layout bar (cursor on the visual line → badge + S/M/L/Full + align + trash).
  2. Structured-editor segment box (violet `</>` tile showing kind, opens viewer; align/size pills; trash).
  3. Preview overlay (gear → layout popover with visual-aware header, Remove, and text-only **Open Visual**).
- **Renderer**: preview embeds simulations in sandboxed iframes and diagrams as inert images, sized by the shared CSS rules (`.media-embed-wrapper[data-align]/[data-size]` in `globals.css` — the sanitizer strips inline styles, for visuals exactly as for upstream images). Loading placeholder until the vault hydrates. Fence-aware: markers inside ``` code fences stay literal examples.
- **Full-screen viewer** (`VisualViewer.tsx`): zoom via buttons / wheel / pinch / `+`/`-`/`0` keys / double-click 200% / **wheel-bridge from inside the simulation**; drag-pan; fit/reset; fullscreen; simulation reload; **Source view** (original code); **Download** (original file); Loading / Error / Not-found states (never a silent blank).

### 3.2 Study-pack ZIP import
- Entry points: header **Import** (accepts `.zip` too) and user-drawer **Import Study Pack (.zip)**.
- Contract (`docs/PACK-FORMAT.md`): `pack.json` at root is authoritative — `notes[]` (order + titles), `visuals[]` (`file`, `kind`, `title`, `after` = place under that note), `code[]` (fenced source section). Without a manifest, inference applies: `notes/*.md|txt` → sections (frontmatter/H1 titles), `visuals/*` → simulations/diagrams, `code/*` → Source code section. Root-level `.md` also works.
- Safety: path normalisation + traversal rejection, duplicate handling, caps (50 MB zip, 100 MB extracted total, 300 entries, 25 MB/file) **including a pre-decompression zip-bomb guard**, junk-file (.DS_Store/__MACOSX) skipping, per-file imported/skipped report in the toast.
- **Two-phase commit**: planning computes content-addressed IDs only; blobs are persisted **after** the folder+note save succeeds (no orphans). Re-importing reuses a same-name sibling folder and dedupes identical visuals by SHA-256.

### 3.3 Backups & export
- JSON backup **v3** carries visuals (`visuals: {id → {mime, kind, title, dataUrl}}`); exported as v2 when a backup contains no visuals. **v2 files remain readable.** Import validates visuals strictly (id pattern, MIME allow-list `text/html|image/svg+xml|raster`, kind enum, ≤25 MB) and restores them into the vault.
- Markdown export replaces visual IDs with `[visual: <title>]`. HTML export leaves honest dashed placeholders (blob visuals can't survive a downloaded file) — the full visual travels in the JSON backup.

### 3.4 Platform basics (upstream, rebranded)
- Hero: minimal hairline card, **bold Lexend "Pk-Note"** headline (silver hyphen), eyebrow + one-liner + New Folder/New Note. **Count tiles removed.**
- Guest/local-first notes app: folders/sections, Markdown + KaTeX math, images (IndexedDB media vault, compression), YouTube embeds, structured/raw editor modes, search, themes/reading fonts, PWA shell, JSON/MD/HTML export-import. Internal storage keys deliberately unchanged (`uninote_*`) — renaming breaks existing user data.
- Supabase env vars are set on the Vercel project (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — publishable key only, never the secret key).

---

## 4. Architecture map (where things live)

| Path | What it is |
|---|---|
| `src/app/page.tsx`, `layout.tsx`, `globals.css` | Next shell, metadata/theme, all CSS incl. `.media-embed-wrapper[data-align]/[data-size]` sizing rules |
| `src/uninote/App.tsx` (~5,900 lines) | The whole app UI: Home (inbox/hero at ~L2080), `MarkdownPreview`, `NoteEditor` (toolbar ~L4950, paste handler, layout bars, structured editor, media overlay), import/export handlers. **Everything visual touches this file.** |
| `src/uninote/components/modals.tsx` | `ConfirmModal`, `PromptModal`, `YouTubeModal`, `ImageModal`, **`VisualModal`** (appended at end) |
| `src/uninote/components/VisualViewer.tsx` | Full-screen visual viewer (keyed inner component; blob URL in state) |
| `src/uninote/lib/visualMarker.ts` | Marker grammar, classification, text detection, harnesses (JS/CSS/JSON), bridge injector, fragment wrapper, fences |
| `src/uninote/lib/visualsStore.ts` | Visuals IndexedDB vault (`uninote_visuals_db`), content-addressed IDs, hydration/revision lifecycle mirroring mediaStore |
| `src/uninote/lib/packImport.ts` | Study-pack planner (manifest + inference, caps, two-phase `pendingVisuals`) |
| `src/uninote/lib/renderContent.ts` | Markdown → HTML pipeline (visual extraction step **before** sanitize; fence parking) |
| `src/uninote/lib/sectionContent.ts` | Structured-editor segment parser (`isMediaLine`, `parseContentIntoSegments`, `updateMediaMarker`) |
| `src/uninote/lib/sanitizeNoteHtml.ts` | DOMPurify + iframe hook (YouTube pattern; visual blob iframes forced `sandbox="allow-scripts"`) |
| `src/uninote/lib/vaultBackup.ts` | Backup create/plan (v2/v3), Markdown/HTML export helpers |
| `src/uninote/lib/htmlExport.ts` | Standalone HTML export (visual placeholders) |
| `src/uninote/utils/mediaStore.ts` | **Images** IndexedDB vault (`uninote_media_db`) — proven machinery; do not disturb for visuals |
| `src/uninote/hooks/useVisualRevision.ts` | `useVisualRevision` (mirrors `useMediaRevision`) |
| `src/uninote/firebase.ts` | `Folder`/`Note` types + (legacy) Firebase surface — Phase B replaces behind this |
| `src/uninote/lib/localPersistence.ts`, `demoData.ts` | KV storage + guest load/save (`loadGuestFolders/Notes`, `saveGuest*`) used by import commits |
| `tests/visuals.test.ts`, `tests/scenarios40.test.ts`, `tests/setup.ts`, `vitest.config.ts` | 78 tests; jsdom Blob/FileReader realm bridges live in setup.ts |
| `docs/PLAN-pk-note-visuals.md`, `docs/PACK-FORMAT.md` | Scored plan history (§1–§15) and pack contract |

**The one invariant that governs everything:** a section's `content` is a single Markdown-like string, and media (image/video/visual) are matched **by ordinal among `isMediaLine()` lines** plus substring candidate matching (`getMediaCandidates`). Any new embed type must register in *all* of: `sectionContent` (isMediaLine + parser), `renderContent` (extraction), `sanitizeNoteHtml` (attrs + iframe hook), `App.tsx` type unions + cursor detection + magic-format + `cleanSnippet` + structured box + overlay, and backup/export. Miss one and it breaks silently — this exact class of miss caused the missing-button and blank-viewer bugs.

---

## 5. Nuances & traps (read before touching code)

**T1 — The assert-then-write patch trap (caused both user-visible bugs).**
Multi-replace Python scripts that mutate a string in memory and `write_text` only at the end lose **everything** if a later assertion throws. This silently discarded the VS toolbar button (first delivery) and the preview "Open Visual" button. Rules: after every patch, **grep-verify each insertion landed** (expected occurrence counts); before claiming a UI element ships, grep the built bundle (`.next/static/chunks`) for its title/string. Never parallel-edit the same file (edits clobber each other).

**T2 — `git stash` corruption incident (already happened once).**
A stash/pop round-trip duplicated and truncated the tail of `globals.css`; production build passed but dev 500'd. After any stash operation, check file tails. Prefer commits over stashes on this tree.

**T3 — Vercel connector argument quirks.**
Pass args **directly** (no `{"input": …}` wrapper for deploy). `create_deployment` requires `name` + `project` strings; `git_source` needs **`repoId`** (camelCase) + `ref` + `type:"github"`; `project_settings` must be `null` (an object fails) or omitted. Then poll `get_deployment` until `ready_state: READY` and alias contains `pk-note.vercel.app`; finally verify `https://pk-note.vercel.app/api/health`. Deploy command shape that works:
`{git_source:{ref:"arena/e379b19f-pkview", repoId:"1510110652", type:"github"}, name:"pk-note", project:"pk-note", project_settings:null, target:"production"}`.

**T4 — Object URLs: never mint during render.**
`URL.createObjectURL` in `useMemo`/render + a cleanup effect can revoke the URL the DOM is using → blank iframe (the "Open Visual shows nothing" bug). Create in state/effects, revoke on unmount. (Inline preview safely uses the store's cached URLs.)

**T5 — Sandbox security model (do not weaken).**
Simulations run as blob documents in **opaque-origin** iframes: `sandbox="allow-scripts"` **only** — never `allow-same-origin` (the DOMPurify hook in `sanitizeNoteHtml.ts` forces this and strips anything else; a test guards it). `allow="fullscreen; pointer-lock"` is permitted (gesture-gated; harmless if denied). Consequences to respect: sims get no real `localStorage` (harness shims it in-memory), cross-origin `fetch` will fail — **simulations must be self-contained single files** until Phase A2. Multi-file sim folders are **not** supported yet.

**T6 — The bridge contract.**
Every simulation document gets `BRIDGE_SCRIPT` injected (wheel/dblclick → `postMessage({__pkVisualBridge:1,…})`). The viewer only honours messages whose `e.source === iframe.contentWindow`. If you regenerate harnesses, keep the `__pkVisualBridge` payload shape.

**T7 — Two separate IndexedDB vaults by design.**
Images: `uninote_media_db` (`media_<hash>.<ext>`). Visuals: `uninote_visuals_db` (`visual_<sha256>.<ext>`). Backup/cloud code regex-matches `media_` — a `visual_` id must never enter that pipeline (`registerLocalBlob` hard-rejects non-images). Keep the vaults separate; mirror lifecycles (hydrate → revision bump → re-render) rather than sharing storage.

**T8 — Sizing is CSS-driven, not inline-style-driven.**
DOMPurify strips inline `style` (upstream images too). Preview media sizing comes from `globals.css` rules `.media-embed-wrapper[data-align="…"]` / `[data-size="…"]` (small 35% · medium 65% · large 85% · full 100%). Visual wrappers must keep the `media-embed-wrapper` class + `data-align`/`data-size`/`data-raw-url`/`data-media-type="visual"` attributes — the preview overlay reads them back.

**T9 — Marker grammar has several regex homes; keep them in sync.**
Canonical form: `[pk-visual](visual_<64 lowercase hex>.<ext>) @@align:size@@`. Accept legacy `@@align-size@@` and `@@@…@@@` padding where existing regexes allow (`visualMarker.MARKER_RE`, `renderContent` extraction + stray-marker cleanup, `sectionContent.updateMediaMarker`, App.tsx cursor/magic regexes `visual_[a-f0-9]{64}\.[a-z0-9]+`). IDs are stored lowercase; lookups lowercase. Parsing is intentionally unanchored (trailing text on the line is tolerated) but the parenthesised part must be a bare valid id.

**T10 — Classification precedence.**
`prepareVisualBlob`: a known programming-language **extension wins** over content sniffing (except `.txt`/extensionless, which sniff). Order in `detectVisualFromText`: SVG → HTML → JSON (must actually parse) → CSS → JS keywords → code/text fence. `looksLikeJs` false-positives on prose containing `const`/`return` are possible — the keyword guard exists; keep it.

**T11 — Pack import is two-phase; keep it that way.**
`planPackImport` must not persist blobs (it computes IDs via `computeVisualId` and returns `pendingVisuals`). `App.tsx handleImportZip` registers them only after `saveGuestFolders` + `saveGuestNotes` both succeed. Caps: zip ≤50 MB, extracted ≤100 MB, ≤300 entries, ≤25 MB/file, plus the JSZip `_data.uncompressedSize` pre-check **before** inflating anything. Manifest `format:"pk-note-pack", version:1` is authoritative; bad manifest JSON = hard error (no silent fallback).

**T12 — Backup format discipline.**
`uninote-vault` v2 = no visuals field; v3 adds `visuals{}` and is emitted only when visuals exist. Import validation (in `planVaultImport`) is strict: id pattern, MIME allow-list, kind ∈ {simulation, diagram, graph}, ≤25 MB — forged entries throw. `blobDataUrl` in `vaultBackup.ts` is deliberately MIME-faithful with multi-strategy byte reads — do not simplify it back to `blob.arrayBuffer()` alone (realm-dependent; broke tests/production parity once).

**T13 — Known inherited quirk (leave unless asked).**
Visual (and upstream YouTube/image) extraction runs pre-marked, so a marker inside `$$…$$` math would extract as an embed. Fenced-code examples **are** protected (fence parking in `renderContent`), math is not — same as upstream behaviour for the other media types.

**T14 — Tests run in a hostile little realm; don't "fix" the shims.**
jsdom's `Blob` lacks reliable `arrayBuffer()` and its `FileReader` rejects Node-realm blobs. `tests/setup.ts` bridges both (byte-reader via Response/FileReader + FileReader prototype patch) and stubs `URL.createObjectURL`. If tests suddenly fail with Blob type errors, look there first. `npm test` = vitest run (78 tests). Fake-indexeddb backs store tests — IDB blob fidelity under jsdom is imperfect (bytes may not round-trip), so a couple of assertions intentionally check decodability/mime rather than exact bytes; production browsers are unaffected.

**T15 — Local servers lie stale.**
A `next start` process keeps serving the build it started with. Rebuild → restart the server (ports 3000/3100 have been used in this sandbox) before smoke-testing. Production truth = the Vercel deployment, verified via `/api/health`.

**T16 — Lint/typecheck baselines.**
Upstream ships with 21 lint errors / 11 warnings in old `App.tsx` regions (display-name, no-img-element, exhaustive-deps…) — pre-existing, not regressions. New files must stay lint-clean. `npm run typecheck` must stay green. Dead-but-harmless leftovers: `.font-hero` and `.pk-bento-tile` CSS (no longer referenced by App.tsx after the hero redesign), `src/db/*` Drizzle scaffold (imported nowhere), `google_drive/*.zip` (upstream duplicate).

**T17 — Pre-existing upstream gaps (documented, mostly harmless).**
`/fonts/*.woff2` exist only for Lexend (other font stacks fall back gracefully); PWA PNG icons (192/512/maskable) missing from `public/`; upstream Firebase config (`src/firebase-applet-config.json`) is committed — Google sign-in may fail on the Vercel domain, guest/local mode is unaffected. Phase B (§6) replaces Firebase with Supabase, which retires this.

---

## 6. Not done yet (deferred roadmap — user's own decisions)

1. **Phase A2 — multi-file simulation folders** (user chose `mixed`): single-file HTML works today; folders (HTML + sibling JS/CSS/assets) do not. Needs a design (bundle/inline assets or virtual serving) — do not improvise silently; agree the approach first.
2. **Phase B — Supabase accounts** (user chose `supabase_phase_b`): Supabase project `uni-note` already has tables `folders(id,user_id,name,parent_id,level,created_at,updated_at,deleted_at)`, `notes(…,sections jsonb,…)`, `media(user_id,id,filename,mime,size,storage_path,updated_at)` and a private `vault-media` bucket, RLS enabled. **First step: inspect `pg_policies`** (never done). Then wire Auth/Postgres/Storage behind the `src/uninote/firebase.ts` surface (`Folder`/`Note` types there). Visual blobs would move to `vault-media` in this phase (today: local-only — a visual created on one device shows a graceful placeholder elsewhere until a v3 backup/pack is imported there). **Never** put the Supabase secret/service key in client code or envs visible to the browser; publishable key only.
3. Polish candidates already identified: PWA PNG icons, non-Lexend font files, upstream lint debt, `.font-hero`/`.pk-bento-tile` CSS cleanup.

---

## 7. How to work in this repo (commands & flow)

```bash
npm ci --ignore-scripts     # install (or npm install)
npm run dev                 # dev server
npm run build && npm run start
npm run typecheck           # tsc --noEmit
npm test                    # vitest run (78 tests)
npx eslint <files>          # lint (new files must be clean)
```

**Ship flow:** implement on `arena/e379b19f-pkview` → typecheck + tests + build → local smoke (restart server!) → commit → push → Vercel `create_deployment` (shape in T3) → poll READY → verify `https://pk-note.vercel.app/api/health` → grep the shipped bundle for any claim about new UI.

**Working style the user expects:** analyse deeply before editing (editor/preview are sensitive), anticipate complications between features, verify every edit actually landed (T1), test on the live deployment mindset (browser truth > code reading), score/verify before declaring done, and never claim a capability browsers don't have (e.g. executing C++).

---

## 8. Suggested first moves for the new agent

1. `git log --oneline -5` + open the live site; click the silver `</>` button and run one paste (full HTML sim), one upload (`.svg`), one pack import (`docs/pack-example.zip`) end-to-end.
2. Skim `docs/PLAN-pk-note-visuals.md` §13–§15 for the scored history, then `visualMarker.ts` + `visualsStore.ts` (the feature's core, ~1,100 lines combined) before touching anything.
3. Ask the user which deferred item they want next (A2 multi-file vs Phase B Supabase vs polish) — both were explicitly deferred by their own earlier choices.
4. Whatever you change: re-run the §7 ship flow and update §3 of this document if behaviour changes.

*Document generated at the user's request (2026-12-24). If anything above disagrees with the code, trust the code + `/api/health` + the test suite — and fix this file.*
