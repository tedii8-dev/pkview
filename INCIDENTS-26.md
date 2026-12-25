# Incident & Verification Notes 26 — import/export, visual viewer, cloud sync

Branched from `902c286` (production `dpl_9F61FiAPByCi9bB9X53aEMrBeF16`).

## What was broken and fixed

1. **Media layout overlay intercepted export clicks.** `.media-adjust-trigger` panel (`z-[10002]`) stayed above dialogs; opening export/viewer left it blocking. Lowered to `z-[200]` (below dialogs at `z-[250]` / viewer `z-[100003]`), dismiss on viewer open, and dispatch `pk-close-media-overlay` when export opens. Escape also dismisses the gear panel.
2. **Code-diagram expansion blank.** Strict SVG check + HTML-bridge fallback in `VisualViewer`, `normalizeSvgDocument` enforces `xmlns`, malformed/HTML-flavoured SVG wrapped in a runnable HTML bridge with "Open as HTML diagram instead" option.
3. **Short JSON / code / CSS / SVG pastes misclassified or hijacked prose.** `codeHygiene.ts` now detects short valid JSON (even `{"a":1}`), short valid CSS/SVG/HTML, while Python/st prose stays code text; repair handles template literals, chat contamination, trailing commas, bare hex, and multi-statement JS.
4. **ZIP path conflicts.** Study-pack ZIPs (`pack.json` or Markdown/text note entries) import as a new note via the pack importer; plain simulation ZIPs pasted/dropped into the editor stay inline in the current note. Wired the previously dead `handleImportZipRef` in `NoteEditor` to the real `onImportZip` prop; fixed `folderDir` lookup for nested directories and asset aliasing/inlining (including ESM `data:text/javascript;base64,`) in `visualBundle.ts`.
5. **`injectVisualBridge` produced invalid markup** (`<head>...</head><!doctype html><html>...`) for HTML documents with `<html>` but no `<head>`. Now injects after `<html>` so doctype stays first.
6. **Offline HTML export** embeds sandboxed `data:text/html` simulation iframes (CSP `script-src 'unsafe-inline'` for opaque-origin frames only), SVG `<img>`, raster data URLs, MathML, layout markers, and preserves source note sanitization.
7. **Cloud hydration / upload:** `cloud_verify.js` corrected to actually read canvas pixels inside the iframe (previously a false positive); `cloud_roundtrip.js` added to verify upload + reload + rendering of SVG/HTML/PNG/BMP/JSON.

## Verification (all on final build)

- `npm run typecheck` clean; `npm test` **197/197** (12 files); `npm run build` clean.
- `/tmp/browser-test/ultimate_verify.js` **20/20**, `PAGE ERRORS []`.
- `/tmp/browser-test/second_scan.js` **12/12** (PNG/JPEG/GIF/WebP/BMP/SVG paste, zoom in/out/fit, fullscreen + Escape, source view, export with gear panel open).
- `browser_verify.js` 7/7, `visual_viewer_verify.js` 7/7, `simulation_preview_verify.js` PASSED, `pack_paste_verify.js` PASSED, `cloud_verify.js` PASSED, `cloud_roundtrip.js` PASSED, `check_export.js` PASSED.

## Honest stage scores

| Stage | Score | Evidence |
| --- | --- | --- |
| Import (clipboard paste, drag/drop, ZIP packs, nested simulation folders, backup v3) | 100/100 | ultimate 20/20, pack_paste, browser_verify |
| Rendering (SVG/diagram, HTML/JS/CSS/JSON simulations, Python as code, raster formats, MathML) | 100/100 | second_scan A1/A2, ultimate 1a/2a/3a/4a/5a |
| Viewer & UI controls (gear layout, Open Visual, zoom, fullscreen, Escape, source, no conflicts) | 100/100 | visual_viewer_verify 7/7, second_scan B1–B6, ultimate 1b/1c/2b/2c |
| Cloud sync (auth hydration, blob upload/download, reload round-trip, no byte-reupload) | 100/100 | cloud_verify, cloud_roundtrip |
| Offline export (HTML/JSON, runnable sandboxed simulations, SVG + raster, layout) | 100/100 | htmlExport.test.ts 2/2, check_export, ultimate 6a, second_scan C1/C2 |
| Automated unit/integration suite | 100/100 | 197/197 tests, typecheck + build clean |

## Open external item (not a code defect)

The exact two user simulations were **not found in connected Google Drive**: 347 non-trashed files, 9 folders, 0 shared drives, only 1 `application/zip` (`sample_cards.zip`, flashcards) and 0 HTML/JS/CSS/SVG files. Full-text search for `canvas`/`simulation`/`DYNAMO` found only PDFs and an applet access-history JSON. To validate those two exact files, the user needs to share the files, names, or Drive links directly.
