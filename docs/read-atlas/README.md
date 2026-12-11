# OrbitDeck complete-read atlas

A line-by-line comprehension record of the whole repository (working tree at
2026-12-03, branch `spike/g2-fault-contribution`, HEAD `99d59f76` + uncommitted
work), produced by nine parallel readers each covering one slice. Every file
in the slices below appears exactly once within its slice, with purpose, key
symbols, load-bearing contracts,
cross-references and observations (`path:line`).

## Slices

| Atlas file | Slice |
|---|---|
| 00-tree.txt | Full file inventory (tracked + modified + untracked), line counts |
| 10-server-src.md | `src/server/src/**` + server package config |
| 11-server-tests.md | `src/server/tests/**` |
| 20-web-logic.md | `src/web/src/` sim, state, services, utils, data, scenarios, styles, App/main/index.css — 209 entered of 214 scoped (5 further scoped files unentered; `lib/` 2 + `types/` 6 also unentered, see note below) |
| 21-web-ui-a.md | components: 3d, aar, console, fdir, layout, mcc (+ colocated contract tests) |
| 22-web-ui-b.md | components: adoption…ui (incl. landing + untracked redesign files) |
| 23-web-tests-config.md | `src/web/tests/**`, scripts, docs, public assets, build config |
| 30-models-shared.md | `src/models/**` (TS+C++ twin, ML), `src/shared/**`, `src/scenarios/**`, `src/campaigns/**` |
| 40-unity-tools.md | `unity-srd-viewer/**`, `tools/**`, `.github/workflows/**`, deploy/CI |
| 50-docs-research.md | Root docs, `docs/**` (incl. audits), `OrbitDeckVault/**`, `research/**`, `_archive/**`, scratch dirs, `.claude/**` |

Note on `src/web/src/lib/` and `src/web/src/types/`: these 8 files
(`lib/cn.ts`, `lib/cn.test.ts`; `types/channels.ts`, `types/console.ts`,
`types/react-three-fiber-internal.d.ts`, `types/replay.ts`,
`types/satellite.ts`, `types/satelliteTypes.test.ts`) are unentered — they
have no `###` entry in Atlas 20, 21, 22, or any other slice. Read them at
`src/web/src/lib/` and `src/web/src/types/` directly; `types/satellite.ts`
is the shared type home for the web twin/transport state and is load-bearing
across slices 20 and 40. Do not read Atlas 20's 214-file scoped total as
full `src/web/src/` coverage (531 files on disk today: 214 in Atlas 20 scope
+ 309 under `components/` (slices 21/22) + 8 `lib/`+`types/` unentered). Slices 21/22 head 294 of the 309 in the original snapshot (2026-12-03; 24 on disk unheaded — `neighbourhoodBackdrop*`, `ErrorBoundary/`, `firstDrill/`, `ml/eventAwareScoring.*` among them; 9 headings for deleted files — `ConstellationFleetView.*`, `StripAnnotationLayer.*` among them — drift open, follow-up required). 2026-12-11 remeasure: slices 21/22 head all 309 `components/` files on disk (Atlas 21: 217 = 206 tracked + 11 untracked; Atlas 22: 92 = 85 tracked + 7 untracked; 187 `.tsx` + 119 `.ts` + 2 `.css` + 1 `.md`), with no unheaded files and no headings for deleted files.

## Conventions

- `[tracked|modified|untracked]` marks each file's git state at read time.
- "Contracts pinned" means a test or CI gate exists that goes red if broken.
- Findings are ranked most-severe-first in each slice's `## Findings` section.
- Nothing in this directory was generated from memory: every claim cites a file
  actually read. Binary artifacts (onnx, glb, textures, woff2, prefabs, scenes)
  are described structurally, not line-read.

## Synthesis

See [SYNTHESIS.md](SYNTHESIS.md) for the cross-slice synthesis: architecture in
one page, the contract registry, ranked open issues, and doc-truth conflicts.
