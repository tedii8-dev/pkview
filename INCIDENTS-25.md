# Deep audit: 25 incident hypotheses and targeted fixes

Branch: `arena/e81ebdd4-pkview`. This document records the deeper audit triggered by the mobile Opera beta Pascal screenshots: a simulation whose canvas stayed blank while its controls / a lone button rendered, plus a previous `.visual-broken` on the Schrödinger note.

## Root causes actually reproduced

1. **Paste-as-text**: pasting a full HTML document into the note editor inserted raw markup into note content. `sanitizeNoteHtml` strips `<script>`, `<style>`, `<canvas>` and `<input>`, but keeps `<button>`, `<h1>`, `<p>` — producing literally *"the sitting button only appeared"*. Reproduced in headless Chromium against the production build.
2. **Chat-contaminated script**: even after routing to the visual vault, chat-copied HTML contained literal `Use code with caution.` inside `<script>`, bare `#0b1120` and `rgb(${r}, ${g}, ${b})` / `F₁ = ${p.F1} N` with lost backticks/quotes. Chromium reported a `SyntaxError`, so the static HTML sliders and readouts rendered but the canvas never drew — matching the full-screen viewer screenshot.
3. **Latent ZIP/folder bundler bug**: the `fetch()` shim prelude ended with `<\/script>` in the generated HTML, which never closed its `<script>` tag, so bundled multi-file simulations swallowed the following `<style>` / `<script>` and threw `Unexpected token '<'`. The new runtime error reporter exposed this immediately; fixed.
4. **Wrong `xmlns` SVG (Schrödinger)**: `xmlns="http://w3.org"` parses as XML but Chromium refuses `<img>` decode. `normalizeSvgDocument`, `registerLocalVisualAs`, `repairVisualAsset` and the error-handler iframe swap now repair it under the original content-addressed ID, both locally and on cloud hydration.

## The 25 hypotheses, targets, fixes and verification

| # | Incident hypothesis | Target / fix | Verification |
|---|---|---|---|
| 1 | Full HTML simulation pasted into editor becomes inert note HTML (only a button survives) | `detectRunnableCodePaste` + `handlePasteIntercept` route runnable code to `prepareVisualBlob` / visual vault with a `[pk-visual]` marker | `tests/incidents25.test.ts` #6; Chromium `browser_verify.js` A1–A4 |
| 2 | Chat line `Use code with caution.` inside `<script>` kills the simulation | `stripChatArtifacts` removes known AI chatter lines inside scripts, styles and around the document | `tests/incidents25.test.ts` #1, #8+9 |
| 3 | Lost backticks around `${...}` template literals cause `SyntaxError` | `repairTemplateLiterals` converts quoted/unquoted `${...}` expressions and bare display labels into template literals, gated by `checkJsSyntax` | `tests/incidents25.test.ts` #1; Chromium A2 (303600 painted canvas pixels) |
| 4 | Bare CSS hex colours (`ctx.fillStyle = #0b1120`), smart quotes and HTML-escaped `<`/`>` from chat | Syntax-verified candidates in `repairScriptSource` normalize these only when they parse cleanly | `tests/incidents25.test.ts` #1; Chromium A2 |
| 5 | Fenced code with chat preamble or trailing fence confuses classification | `extractCodeFence` locates an outer fence even with surrounding prose | `tests/incidents25.test.ts` #5 |
| 6 | Clipboard supplies only a `text/html` flavor of a runnable document (no `text/plain`) | `handlePasteIntercept` falls back to the HTML flavor when `plain` is empty | `tests/incidents25.test.ts` #6 |
| 7 | Clipboard/drop ZIP has an empty filename or generic MIME, so `/\.zip$/` misses it | `isZipBlob` checks ZIP magic bytes (`PK\x03\x04`) on paste, drop and modal upload; nameless clipboard ZIPs get `.zip` name | `tests/incidents25.test.ts` #7; Chromium `browser_verify.js` B1–B2 |
| 8 | Multi-file folder/ZIP relative references (`style.css`, `app.js`, media, `fetch('./data.json')`) break in the sandbox | `bundleVisualFolder` inlines scripts/styles/media and installs an asset map + `fetch()` shim | `tests/incidents25.test.ts` #8+9; Chromium B2 |
| 9 | Bundled ZIP/folder with contamination or broken prelude closing tag silently fails | `cleanVisualSource` cleans inlined/external text assets; prelude closing tag fixed; every inline script syntax-checked | `tests/incidents25.test.ts` #8+9; Chromium B2 (`[12,88,140,255]` pixel) |
| 10 | JS runtime error inside opaque-origin iframe leaves an unexplained blank canvas | Injected prelude shows a dismissible in-iframe error banner and posts `runtime-error` to `VisualViewer` diagnostic bar with View source | `tests/incidents25.test.ts` #10+11; Chromium error-banner assertion |
| 11 | Simulations calling `localStorage` / `sessionStorage` throw `SecurityError` in `allow-scripts` (opaque origin) | In-memory storage shim installed before any user script in the prelude | `tests/incidents25.test.ts` #10+11 |
| 12 | SVG with wrong/missing `xmlns` (`http://w3.org`) triggers `.visual-broken` | `normalizeSvgDocument` validates `namespaceURI`; cloud/local hydration repairs under original ID | `tests/hardening.test.tsx`, `tests/incidents25.test.ts` #12; Chromium A1, C1, cloud |
| 13 | Malformed / HTML-flavoured SVG stored as `.svg` can never decode in `<img>` | `repairVisualBlob` falls back to a sandboxed HTML document; error handler swaps `<img>` → `<iframe>` in the same wrapper | `tests/incidents25.test.ts` #13+14 |
| 14 | One-shot self-heal guard permanently blocks recovery after a later cloud hydration | Guard keyed by `${id}:${src}`, `.visual-broken` cleared on successful load or iframe swap | `tests/hardening.test.tsx`, `tests/incidents25.test.ts` #13+14 |
| 15 | Uppercase visual IDs or suffix inside marker parentheses fail lookup | IDs normalized case-insensitively in markers, storage and renderer | `tests/hardening.test.tsx`, `tests/incidents25.test.ts` #15+16 |
| 16 | LRU blob-URL eviction while a visual is on screen leaves `<img src="">` | DOM-pinned URL pinning + synchronous `blobCache` URL recreation | `tests/hardening.test.tsx`, `tests/incidents25.test.ts` #15+16 |
| 17 | `<a href="blob:...">` or arbitrary `<img src="blob:...">` in note HTML enables same-origin blob navigation / visual spoofing | `sanitizeNoteHtml` only permits blob src for vault-minted URLs or vetted visual iframes; never `href` | `tests/incidents25.test.ts` #17 |
| 18 | SVG `<script>` / `onload` or crafted `allow-same-origin` iframe tries to escape the sandbox | SVG outside `<img>` is inert; visual iframes force `sandbox="allow-scripts"` only and remove `allow-same-origin` | `tests/incidents25.test.ts` #18, `tests/scenarios50.test.tsx` #36 |
| 19 | False cloud conflicts from UI-only flags (`isLocalOnly`, `isImported`) or string↔number timestamps | `accountSync.ts` canonicalizes durable fields before comparison | `tests/syncHardening.test.ts` |
| 20 | Repaired visual re-uploaded under its original content-addressed ID corrupts other devices | Cloud receipts + `registerLocalVisualAs` keep original cloud bytes intact | `tests/supabaseSync.test.ts`; Chromium `cloud_verify.js` (0 uploads after saving hydrated note) |
| 21 | Large blob upload inside the 15 s note commit lane makes saves appear to fail | `supabase.ts` `prepare` stages concurrent blob uploads; outbox replays via `retryAccountSync` | `tests/syncHardening.test.ts` |
| 22 | Fresh-device hydration loads notes before blobs, leaving `Loading visual…` stuck | `hydrateVisuals` on `fetchItems` + `loadVisual` cloud fallback + revision notifications | `tests/supabaseSync.test.ts`; Chromium `cloud_verify.js` |
| 23 | Backup JSON/v3 exports or re-imports broken SVG bytes | `repairVisualBlob` on import under original ID; content-address validation | `tests/hardening.test.tsx`, `tests/incidents25.test.ts` #23; Chromium C1 |
| 24 | Study pack visual spec contains contaminated code | `planPackImport` routes through `prepareVisualBlob` / `bundleVisualFolder` hygiene | `tests/incidents25.test.ts` #24+25, `tests/scenarios50.test.tsx` |
| 25 | Oversized pastes/ZIPs (>25 MB, >100 files, decompression bomb) or non-runnable code freeze or produce dead visuals | Explicit caps and honest errors / code-block fallback | `tests/incidents25.test.ts` #24+25, `tests/scenarios40.test.ts` #17–22 |

## Verification performed

- `npm run typecheck` clean.
- `npm test`: 178/178 across 8 test files.
- ESLint clean on all touched library/viewer/test files (`App.tsx` and `modals.tsx` retain only pre-existing `react-hooks` errors on untouched lines).
- `npm run build` (3 routes) + real headless Chromium against the production build:
  - `repro_pascal.js`: clean and contaminated Pascal pastes both render iframes with painted 660×460 canvases, zero error banners, zero `.visual-broken`.
  - `browser_verify.js`: 7/7 checks (exact wrong-`xmlns` SVG + 2 Pascal sims + prose, reload + edit/save, nameless ZIP clipboard paste with painted pixel, backup v3 import).
  - `cloud_verify.js`: fresh-device cloud hydration of wrong-`xmlns` SVG, legacy contaminated Pascal HTML and a PNG; 2/2 visuals + image valid, 0 broken, 0 corrupted re-uploads after saving the hydrated note.

## Known limits

- The Chromium harness reaches `http://127.0.0.1:3000` with an intercepting Supabase mock because the sandbox has no outbound access to the Supabase host; live authenticated writes from a phone/browser still need a real user check.
- Syntax repair is deliberately conservative and validation-gated; genuinely broken user code is inserted with an inline error banner plus a View source / Download path rather than silently discarded.
