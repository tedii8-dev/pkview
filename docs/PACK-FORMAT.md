# Pk-Note Study-Pack Format (v1)

One ZIP per study topic. Pk-Note imports it repeatably and deduplicates visuals by the hash of their stored bytes.
Normative plan: [PLAN-pk-note-visuals.md](./PLAN-pk-note-visuals.md) §4.
Worked example: [`pack-example/`](./pack-example) in this folder.

## Layout

```
topic.zip
├─ pack.json        (recommended — authoritative when present)
├─ notes/           *.md / *.txt → note sections, in manifest order (else natural sort)
├─ visuals/         standalone HTML/SVG/raster visuals, or simulation folders
├─ code/            source files → "Source code" section, shown never executed
└─ <project>/       optional folder containing an HTML entry and local assets
```

A folder containing an HTML entry is bundled into one sandboxed visual. Local CSS,
JavaScript, JSON, images, fonts, and other supported assets are inlined or exposed
through the bundler's relative-asset shim. A single HTML file is also supported.

## Limits and failure behavior

- The compressed ZIP must be **≤ 50 MB**.
- An archive may contain at most **300 non-directory files**.
- Each extracted file must be **≤ 25 MB**, and the extracted total must be **≤ 100 MB**.
- Extraction is sequential. Central-directory sizes are checked before inflation,
  and actual Blob sizes are checked again after extraction.
- Archive-level limit violations fail the import. Unsafe paths, duplicate entries,
  oversized individual files, and unsupported/unreferenced files are skipped and
  included in the import report when the rest of the pack is usable.
- `pack.json` must be valid JSON with `format: "pk-note-pack"` and `version: 1`.
  A malformed manifest fails loudly rather than being silently ignored.

## Manifest rules

1. Put `pack.json` at the ZIP root. Paths in the manifest are normalized ZIP paths;
   absolute paths, drive paths, NULs, and `..` traversal are rejected.
2. `notes` selects note files and their order. `visuals` selects standalone visuals
   or HTML project entries. `code` selects files to include as readable source.
3. A visual `title` is recommended; it becomes the card/viewer heading. Use `after`
   to place a visual under a specific note file. Without `after`, visuals go in a
   final **Visuals & Simulations** section.
4. Browser simulations run only in an opaque-origin sandbox. Non-browser code is
   displayed as text and is never executed. External CDN assets work only online.
5. Do not include executables, nested ZIPs, symlinks, or traversal paths. macOS
   metadata and other unknown entries are ignored rather than executed.

Example manifest:

```json
{
  "format": "pk-note-pack",
  "version": 1,
  "title": "Physics Unit 3",
  "folder": "Physics",
  "notes": [
    { "file": "notes/01-waves.md", "title": "Waves" },
    { "file": "notes/02-force.md", "title": "Forces" }
  ],
  "visuals": [
    { "file": "visuals/simulation/index.html", "kind": "simulation", "title": "Force lab", "after": "notes/02-force.md" },
    { "file": "visuals/waves.svg", "kind": "diagram", "title": "Wave diagram" }
  ],
  "code": [
    { "file": "code/derive.py", "language": "python", "title": "Derivation" }
  ]
}
```

## Without pack.json

Inference fallback: `notes/*.md|txt` → sections (title from front-matter `title:`,
else first `# H1`, else filename); `visuals/*` and HTML project directories →
visuals/simulations; `code/*` → source section. Other files are skipped and
reported. Re-importing the same pack reuses a same-name destination folder and
deduplicates identical visual bytes.

## Copy-paste prompt for your coding assistant

```
Create a Pk-Note study pack (ZIP) for <topic>. Contract:
- Keep pack.json at the root with format "pk-note-pack" and version 1.
- Use notes/*.md for teaching notes, with KaTeX ($$...$$) where maths appears.
- Put standalone diagrams in visuals/ as .svg, .png, .jpg, .webp, or .gif.
- Put a simulation in visuals/<name>/index.html with its local CSS/JS/assets,
  or as one self-contained HTML file. Avoid external CDNs when possible.
- Put generating source in code/ if useful. Non-browser code is display-only.
- Give visuals useful titles and use after to place them under the relevant note.
- Stay within 300 files, 25 MB per file, 100 MB extracted total, and 50 MB zipped.
- Do not use absolute paths, .. traversal, symlinks, executables, or nested ZIPs.
```
