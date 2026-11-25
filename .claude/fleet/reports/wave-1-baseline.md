# Wave 1 — Verified Gate Baselines (platform division)

- **Date**: 2026-11-25, 17:42–17:56 IST
- **Role**: platform-division-lead (wave 1: read-only baseline, no source changes)
- **Branch / HEAD at run end**: `chore/agent-fleet` @ `a8d3916b`
- **Tree state caveat**: the working tree moved under this run — two fleet commits
  (`8d75dddd`, `a8d3916b`) landed from a concurrent member while gates ran. The
  gate results below are valid for the working tree as it stood, not for a single
  pinned commit.

## 1. Hierarchy test — nested spawn

| Item | Result |
|---|---|
| `scout` subagent spawn | **Worked (yes)** — one spawn, typed `scout` resolved from the session registry, returned in 33 s |
| Report quality | 4 of 4 numbers cited to `path:line`, no shell `find` used (used Glob) |
| Spot-check | **Passed.** I re-read `docs/continuous-build/health.json` lines 8–13: `testFilesCollected: 316`, `tests: 5450`, `passed: 5397`, `failed: 52`, `pending: 1`, `success: false` — exactly the scout's web claim. Line 6 = `2e2f9c74`. |

Recorded baselines the scout found (all verified against the files by me):

| Source | Web | Server | Date |
|---|---|---|---|
| `docs/continuous-build/health.json:8-13,31-37` | 316 files / 5450 tests (5397 pass, 52 fail, 1 pending), `success:false` | 78 files / 857 tests (855 pass, 2 fail), `success:false` | generated 2026-11-04T09:12Z @ `2e2f9c74` |
| `FLEET_OPS.md:42-45` | 87 files / 1460 tests (checkpoint `1f056e7`); 100 files / 1730 tests (2026-09-21 floor) | 29 files / 347 tests (checkpoint); 31 files / 371 tests (floor) | 2026-09-21 |
| `docs/twin-srd-audit-2026-10-17.md:11-12,166` | 5479 pass / 1 skip / 0 fail (307 files); final 5482/0 (308 files) | 724 pass / 0 fail (73 files) | 2026-10-17 |
| `docs/audits/server-folder-audit-2026-10-15.md:155` | — | 73 files / 724 passed | 2026-10-15 |

## 2. Gate results (run sequentially, one at a time, from D:\OrbitDeck)

| # | Gate | Exit | Counts | Duration |
|---|---|---|---|---|
| a | `cd src/web && npx tsc -b` | **2 — FAIL** | 2 type errors (below) | 20 s |
| b | `cd src/server && npx tsc --noEmit` | **0 — PASS** | clean | 6 s |
| c | `cd src/web && npx vitest run` | **1 — FAIL** | **319 files**: 312 pass / 6 fail; **5479 tests**: 5448 pass / 16 fail / 1 skip; 1 unhandled error (worker OOM) | 143 s (retry 117 s) |
| d | `cd src/server && npx vitest run --no-file-parallelism` | **0 — PASS** | 78 files / 862 tests all pass | 76 s |
| e | `cd src/web && npm run build` | **2 — FAIL** | stops at `tsc -b` (same 2 errors as gate a); `vite build` never reached | 11 s |

All five gates attempted. Total wall time ≈ 6 min.

### Gate a / e type errors (identical in both)

- `src/components/3d/SatelliteModelGLTF.tsx:439` — `error TS2552: Cannot find name 'rw2Mat'. Did you mean 'rw4Mat'?`
- `src/components/layout/modalLayerRegistry.test.tsx:499` — `error TS2741: Property 'storeId' is missing in type ... but required in type 'ModalDef'` (vault modal def)

Both are real source defects, not gate-environment problems. Gate e's failure is
downstream of gate a by construction (`build` = `tsc -b && vite build`).

### Gate c failing tests (16, in 6 files)

| File | Test(s) | Failure signal |
|---|---|---|
| `src/scenarios/faultRouting.test.ts` | `NEW-FROUTE-1 … cites the current physicsEngine read line for every active key`; `… cites the line where injectFault is declared` | `friction_rate_per_sec must be read at cited line :1167: expected [1180] to include 1167`; `the block must cite injectFault at :555` |
| `src/utils/groundTrack.test.ts` | `zero or non-finite period propagates NaN (pinned)` | `TypeError: groundTrackLatitudeDeg: orbitalPeriodMin must be a non-zero period in minutes, got 0` |
| `tests/unit/gltfPipeline.test.ts` | `K4-26 … routes all six frame-loop thermal writes through one shared scratch ref` | `expected [ …(5) ] to have a length of 6 but got 5` |
| `tests/unit/proceduralTextures.test.ts` | 6 tests across `getEarthSpecularRoughness`, `getAntireflectiveSolarGlassNormalMap`, `getBrushedAluminumAnisotropicNormal` | `TypeError: getEarthSpecularRoughness is not a function` (and the two siblings) |
| `src/components/3d/satelliteModelMath.test.ts` | `W59 contract … each file imports from ./satelliteModelMath` | `SatelliteModel.tsx must use safeAttitudeRad` |
| `src/components/mcc/GoNoGoPoll.test.tsx` | 5 tests (`re-seeds the script…`, `fires once…`, `fires at most once…`, `reports the result once…`, `BUG-2 (FIXED)…`) | `expected 'POLLING' to be 'COMPLETE'`, `expected 'PENDING' to be 'GO'`, `expected '1/2' to be '2/2'`, `vi.fn()` called 0 times |

The failing set is thematically coherent — satellite model modules
(`proceduralTextures`, `satelliteModelMath`, `gltfPipeline`), GoNoGoPoll, and two
comment/citation-contract tests. They look like fallout from recent edits in the
3D component area (consistent with the `rw2Mat` undefined name at
`SatelliteModelGLTF.tsx:439`), not independent flakes.

### Flake handling — gate c retried once, per mission rule

First run exited 1 with an **unhandled** `Error: Worker forks emitted error /
Worker exited unexpectedly`, caused by a V8 `FATAL ERROR: Ineffective
mark-compacts near heap limit — JavaScript heap out of memory` (≈4 GB ceiling) at
~28 s into the worker's life. Retried **once**, no options changed:

| Run | Exit | Files | Tests | OOM |
|---|---|---|---|---|
| 1 | 1 | 6F / 312P (319) | 16F / 5448P / 1S | yes, 1 worker |
| 2 (retry) | 1 | 6F / 312P (319) | 16F / 5448P / 1S | yes, 1 worker |

Failure sets byte-identical between runs (`diff` of sorted `FAIL` lines = empty).
**Verdict**: the 16 assertion failures are deterministic, not flaky. The worker
OOM *is* environment-flaky but does not change the counts — but see risk R1.

## 3. Drift vs baselines

| Baseline | Web files / tests | Server files / tests | vs today |
|---|---|---|---|
| `FLEET_OPS.md` checkpoint `1f056e7` | 87 / 1460 | 29 / 347 | Grown: web +232 files / +4019 tests; server +49 files / +515 tests. Gate status flipped: checkpoint was tsc-clean + build exit 0; today gate a/e RED with 2 type errors. |
| 2026-10-17 audit (`twin-srd-audit`) | 307 / 5479 pass (+1 skip) | 73 / 724 pass | Web: +12 files, total 5479 → 5479 (same total, but now **16 failing**, previously 0). Server: +5 files, +138 tests (862 vs 724), still 0 fail. |
| `health.json` (2026-11-04, `2e2f9c74`) | 316 / 5450 (52 fail / 1 pending) | 78 / 857 (2 fail) | Web: +3 files, +29 tests, failures improved 52 → 16 but not zero. Server: same 78 files, +5 tests, failures improved 2 → 0. |
| **Today (verified)** | **319 / 5479 (16F / 5448P / 1S)** | **78 / 862 (0F)** | — |

Interpretation:
- FLEET_OPS.md's `1f056e7` numbers are a stale **floor**, as the file itself says;
  the tree has grown ~3.7× since. They should not be used as a drift target.
- Against the newest recorded state (`health.json`), the tree **improved** on
  failures (web 52→16, server 2→0) but is **not green**: web tsc is red,
  web build is red, and 16 web tests fail. Server is fully green on both gates.
- Against the 2026-10-17 audit (last all-green web state), web regressed from
  0 failures to 16, and server improved from 724 to 862 tests with 0 failures.

## 4. Not verified / risks

- **R1 — web vitest runs near the 4 GB V8 heap ceiling.** A worker OOM'd in both
  runs (different worker each time, same 16F/5448P outcome). Counts were stable,
  but future runs on a machine with less free RAM may lose a *passing* worker and
  miscount. Not fixed here (read-only mission); `NODE_OPTIONS=--max-old-space-size`
  is the lever if it starts changing counts. Note the memory-file context: this
  machine has had 3 MB-free-RAM incidents on player builds.
- **R2 — the tree is moving.** A concurrent member committed `8d75dddd` +
  `a8d3916b` (fleet bootstrap) to branch `chore/agent-fleet` mid-run, and the
  pre-run `git status` snapshot (FLEET_OPS.md modified) no longer matches HEAD.
  The results are valid as a snapshot, but a re-run at a pinned commit is needed
  before anyone treats a delta as caused by a specific wave.
- **R3 — gate e's `prebuild` step writes tracked docs.** `npm run build` runs
  `node scripts/copy-vault-docs.mjs` which syncs `src/data/vault-snapshot/`
  (6 tracked files) *before* `tsc -b` fails. Contents were unchanged this run
  (`git status` on that path is empty), but a red `build` gate is not fully
  read-only on the tree.
- **R4 — `src/models/twin/parity_golden_ts.txt` is dirty (EOL only).** The web
  suite's `tests/unit/tsCppParity.test.ts` regenerates this generated file; git
  reports it modified but the content hash is identical after CRLF normalization
  (`sha256 ab2a9fb3…` both sides). No action taken (never `checkout --`). It will
  clear on the next commit that touches the file or on a fresh checkout.
- **Not verified**: e2e (`playwright test`, 16 specs / 43 declarations per
  health.json) — not in the five-gate contract; not run. Unity EditMode and C++
  gates — out of platform division scope. Coverage percentages not re-measured
  (health.json figures are from 2026-11-04).
- **Constraint honored**: nothing outside `.claude/fleet/` was written; no
  dependency installs (`npx` resolved to existing `node_modules/.bin` binaries —
  verified before the first gate); no git mutations.

## 5. Next step

Route the two tsc errors (`SatelliteModelGLTF.tsx:439` `rw2Mat`,
`modalLayerRegistry.test.tsx:499` `storeId`) and the 16 web test failures to the
web-console worker for wave 2 — the failing set is one coherent satellite-model /
GoNoGo cluster, so one owner should close both red web gates together.