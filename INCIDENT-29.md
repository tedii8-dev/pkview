# INCIDENT-29 — Production served the wrong (retired) app lineage

> Written 2026-12-29 by the recovery session (`arena/d4abe963-pkview`).
> **Read this before doing ANY deploy work on pk-note.**

## What the user saw

After asking an agent for a "deep dark blue theme", the live app at
https://pk-note.vercel.app reverted to a much older build: overlapping UI
components, a Google sign-in option the user had removed long before, and the
code-based visual (VS) input broken. A "rollback" by the same agent did **not**
fix it — because it restored a different old build, not the user's actual app.

## Root cause (verified via Vercel deployment history + GitHub API)

This repo contains **two independent app lineages**:

| Lineage | Branch tip | Auth | Visual pipeline |
|---|---|---|---|
| **A (retired, Firebase)** | `arena/e379b19f-pkview` → `999a3b1` | Firebase **Google sign-in** | old `visualMarker.ts` VS visuals |
| **D (current, Supabase)** | `arena/d58e7d37-pkview` → `02d4189` | Supabase **email/password** (`AuthModal`), **no Google sign-in** | hardened pipeline: `projectBundle`/`projectRuntime` (React/Vite simulations), `codeHygiene`, fixed overlays/zoom |

Actual production timeline (Vercel `pk-note` = `prj_Vin96fD715R8A4BC2IpuQY8H6Sje`):

| Date (2026) | Commit | Deployment | Target |
|---|---|---|---|
| Dec 24 | `d60ac45` | `dpl_AdUBNfWQHVJYUmtH9PaYwaVuEVS2` | production (Lineage A era) |
| Dec 25 | `9e45143`, then **`02d4189`** | `dpl_7zb8UUXdqkGXXoS73qCeWUP7Nhhz`, `dpl_GzrekxtpZH6Bg6dhfbgYrgEdEdYm` | **production — the user's app before the incident** |
| Dec 29 13:12 | `f65128a` (theme) | `dpl_pAtuTkSf7rgY3Esb1qBdCMakbGrE` | production — **Lineage A + theme clobbers production** |
| Dec 29 | `ba9a6d3` (SW bump), `802caa8` (sign-in removal hand-edit) | `dpl_7GmPDyJqGsKpwev4YsKcXkQeybJh`, `dpl_D1ZpbYbGE7jjT7DxsBYmZoAGwbBG` | production (still Lineage A) |
| Dec 29 13:36 | `999a3b1` "rollback" | `dpl_2aKnKeVBisXCbX7MiDX7CHBCwNEj` | production — **wrong lineage again, theme-less** |

The theme request was handled inside the **old `e379b19f` session**, whose
sandbox still had Lineage A checked out (its `PK-NOTE-HANDOFF.md` even ordered
"do ALL work on `arena/e379b19f-pkview`"). Its commit `f65128a` (parent
`999a3b1`) was deployed **straight to production**, overwriting the newer
Supabase app that had been live since Dec 25. The "git rollback" to `999a3b1`
restored the same wrong lineage minus the theme — which is why the user still
saw Google sign-in, old overlapping UI, and the pre-hardening visual input.

## Fix executed (2026-12-29)

1. **Production redeployed from the exact last pre-theme deployment**
   (`dpl_GzrekxtpZH6Bg6dhfbgYrgEdEdYm`, sha `02d4189`) → new deployment
   `dpl_2KTXoJ8bRWoHD747jE6qKyPkfsuH`, target production.
2. Branch `arena/d4abe963-pkview` fast-forwarded to `02d4189` and merged to
   `main` via PR — so **`main` tree == production build == `02d4189`** and the
   next session starts from the right baseline.
3. This file + a banner on `PK-NOTE-HANDOFF.md` added.

## Rules going forward

- `arena/e379b19f-pkview` is a **retired archive** of the old Firebase app.
  Never deploy it. Never follow its handoff doc for current work.
- Deploy production only from code that is on (or merged into) `main`.
- `main` must always equal what production serves. If they diverge, stop and reconcile first.
- The user's app = Supabase email/password auth (no Google sign-in — user removed it deliberately)
  + the hardened VS/code visual pipeline. Verify against `02d4189` features, not the old handoff.
