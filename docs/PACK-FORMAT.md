# Pk-Note Study-Pack Format (v1)

One ZIP per study topic. Your coding assistant generates it; Pk-Note imports it repeatably.
Normative plan: [PLAN-pk-note-visuals.md](./PLAN-pk-note-visuals.md) §4.
Worked example: [`pack-example/`](./pack-example) in this folder.

## Layout

```
topic.zip
├─ pack.json        (recommended — always wins over inference)
├─ notes/           *.md / *.txt → note sections, in manifest order (else natural sort)
├─ visuals/         *.html → simulation · *.svg/*.png/*.jpg/*.webp/*.gif → diagram/graph
└─ code/            source files → "Source code" section, shown never executed
```

## Rules that matter

1. **Simulations must be single-file HTML** (inline `<style>`/`<script>`, no sibling assets).
   A simulation that needs the internet (CDN) will only work online.
2. Every visual needs a human `title` in the manifest — it becomes the card/viewer heading.
3. Use `after` to pin a visual under a specific note file; without it, visuals land in a
   final "Visuals & Simulations" section in manifest order.
4. Keep the whole ZIP ≤ 50 MB, any single file ≤ 25 MB. Re-importing the same ZIP is safe:
   visuals are deduplicated by content hash.
5. No executables, nested ZIPs, symlinks, or `../` paths — anything unrecognised is skipped
   and listed in the import report, never run.

## Copy-paste prompt for your coding assistant

```
Create a Pk-Note study pack (ZIP) for <topic>. Contract:
- pack.json at the root: {"format":"pk-note-pack","version":1,"title":"...","folder":"...",
  "notes":[{"file":"notes/01-....md","title":"..."}],
  "visuals":[{"file":"visuals/<name>.html","kind":"simulation","title":"...",
              "after":"notes/01-....md"},
             {"file":"visuals/<name>.svg","kind":"diagram","title":"..."}],
  "code":[{"file":"code/<name>.py","language":"python","title":"..."}]}
- notes/*.md: real teaching notes in Markdown with KaTeX ($$...$$) where maths appears.
- Every simulation is ONE self-contained .html file (inline CSS+JS, canvas or SVG inside,
  no external files, no CDN if you can avoid it) with sliders/buttons the student can play with.
- Diagrams go in visuals/ as .svg (preferred) or .png; graphs the same.
- Put the generating code in code/ if useful. maths/code never executes in Pk-Note except
  inside the sandboxed simulation frame.
- Zip it with pack.json at the ROOT of the archive (not inside a wrapper folder).
```

## Without pack.json

Inference fallback: `notes/*.md|txt` → sections (title from front-matter `title:`, else
first `# H1`, else filename); `visuals/*.html` → simulation, `visuals/*.svg|png|jpg|webp|gif`
→ diagram/graph; `code/*` → source section. Anything else is skipped and reported.
