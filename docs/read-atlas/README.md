# OrbitDeck complete-read atlas

A line-by-line comprehension record of the whole repository (working tree at
2026-12-03, branch `spike/g2-fault-contribution`, HEAD `99d59f76` + uncommitted
work), produced by nine parallel readers each covering one slice. Every file
appears exactly once, with purpose, key symbols, load-bearing contracts,
cross-references and observations (`path:line`).

## Slices

| Atlas file | Slice |
|---|---|
| 00-tree.txt | Full file inventory (tracked + modified + untracked), line counts |
| 10-server-src.md | `src/server/src/**` + server package config |
| 11-server-tests.md | `src/server/tests/**` |
| 20-web-logic.md | `src/web/src/` sim, state, services, utils, data, scenarios, styles, App/main/index.css |
| 21-web-ui-a.md | components: 3d, aar, console, fdir, layout, mcc (+ colocated contract tests) |
| 22-web-ui-b.md | components: adoption…ui (incl. landing + untracked redesign files) |
| 23-web-tests-config.md | `src/web/tests/**`, scripts, docs, public assets, build config |
| 30-models-shared.md | `src/models/**` (TS+C++ twin, ML), `src/shared/**`, `src/scenarios/**`, `src/campaigns/**` |
| 40-unity-tools.md | `unity-srd-viewer/**`, `tools/**`, `.github/workflows/**`, deploy/CI |
| 50-docs-research.md | Root docs, `docs/**` (incl. audits), `OrbitDeckVault/**`, `research/**`, `_archive/**`, scratch dirs, `.claude/**` |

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