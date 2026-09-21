---
tags: [codebase-map, testing, qa, verification, build]
updated: 2026-09-21
---

# Codebase Map — Testing And Gates

> What is actually verified, what is only configured, and where the two differ. Verified 2026-09-21 by reading all 93 web test files, 10 e2e specs, 29 server suites, and the CI workflow.

## 1 · Measured inventory

| layer | files | cases | measured by |
|---|---|---|---|
| web vitest | **93** | ~1,599 static `it(`/`test(` declarations, ~1,624 executed with loop expansion | `git ls-files`, grep |
| web e2e Playwright | **10** specs | **15** `test(` declarations | `git ls-files`, grep |
| server vitest | **29** | 347 assertions-run | `git ls-files`, prior green run |

Four transcripts committed in `src/web/` report four different web totals: **530 / 541 / 541 / 653**. None equals 93-file reality. Docs claim 373, 364, 86, 46 and "5 e2e" — see [[Codebase Map — Doc Accuracy Register]].

## 2 · CI actually enforces

`server` job: install → `tsc --noEmit` → `npm test` → `npm run build` → dist-parity grep.
`web` job: install → `tsc -b` → `vitest run` → campaign parity → `vite build` → preload-set gate → 700 KB bundle budget → GLB/ONNX asset budget.
Then `docker-smoke` (build both images, boot, health) and `ml-parity` (`sync_onnx_to_public.py --check`, then python setup with a dataset-absent skip).

Real and load-bearing: the ONNX digest gate (`ci.yml:291`, verified passing), the preload-set gate (`:128-169`, BFSes the entry's static-import closure and greps `dist/index.html` for six heavy chunk families — accurate), and the 700 KB entry budget (`:178`, largest index chunk 308,863 B).

## 3 · Gates that can be green while their subject is broken

| gate | problem |
|---|---|
| **Typecheck** | `tsc -b` resolves to `tsconfig.app.json` (`include: ["src"]`, `:33`) plus `tsconfig.node.json` (`include: ["vite.config.ts"]`, `:22`). **61 unit files, 10 e2e specs, `tests/setup.ts`, `playwright.config.ts` and `scripts/*.mjs` are in no project and are never typechecked.** vitest and Playwright both transpile without checking, so a renamed prop or removed export passes the gate and fails at runtime. `src/server/tsconfig.json:13` has the identical shape, which is why `body: any` annotations and extensionless imports survive in server tests. |
| **Coverage** | `vite.config.ts:112` sets thresholds `{lines: 70, branches: 60}`; CI runs plain `vitest run`. **Coverage is never measured, so the thresholds are never evaluated.** |
| **Campaign parity** | `ci.yml:109` is `cmp -s ../campaigns/pslv-c59.json src/data/pslv-c59.json` — JSON against JSON. The canonical YAML is never compiled or compared, so YAML edits are invisible to CI. |
| **dist parity** | `ci.yml:62` greps the bundle for the literal string `TOKEN_REGISTRATION_SECRET`. A comment or log line containing it passes even if the fail-closed check is deleted. |
| **Preload-set** | `ci.yml:140` does `files.find(/^index-…/)` while **two** `index-*.js` chunks exist; it walks whichever `readdirSync` returns first, and its regex misses `export … from` and `__vitePreload` arrays. |
| **Lint** | `npm run lint` (oxlint) appears **nowhere** in `ci.yml`. Only 3 rules are active; `set-state-in-effect`, `purity` and `exhaustive-deps` are all `off` (`.oxlintrc.json:7-9`). With `noUnusedLocals: false` for app code (`tsconfig.app.json:25-26`), nothing anywhere checks dead code in `src/`. |
| **E2E** | `ci.yml:5` states outright that Playwright specs "are NOT part of this gate wave". **15 written tests, 0 executed by CI.** |
| **C++ harness** | 33 `CHECK(` invocations in `verify_twin.cpp`, never built — CI has no CMake job and there is no JS↔C++ parity gate. |
| **Asset budget** | Passing on thin margin: `satellite.glb` 289,656 B vs 307,200 cap; largest ONNX 730,199 B vs 819,200. No budget at all covers the **27,797,172 B** `ort-wasm` chunk. |

## 4 · Web config

`npm run build` → npm fires `prebuild` = `node scripts/copy-vault-docs.mjs` (`package.json:8`), which `cpSync`s 5 markdowns from `OrbitDeckVault/{10 Research,30 Competitors}/` into `src/web/src/data/vault-snapshot/`. **A missing source sets `process.exitCode = 0` explicitly (`copy-vault-docs.mjs:36`)** — the build stays green on stale snapshot content with a one-line warning.

CI's web job runs `npx tsc -b` (`:93`) and `npx vite build` (`:116`) directly, **never `npm run build`**, so the prebuild hook never runs in CI. Only the Dockerfile executes the copy step (`Dockerfile:54`). A fresh vault edit therefore reaches Docker but not CI.

Chunking names only two vendor groups (`vite.config.ts:79-80`): `react-vendor` and `three-vendor`. recharts, jspdf, html2canvas and onnxruntime are deliberately unnamed (`:62-70`) because naming them swallowed the dynamic-import preload helper and made the entry statically import ~600 KB of PDF code. No `chunkSizeWarningLimit` is set, so rolldown's 500 KB default fires on every build. The whole config object is cast `as any` (`:115`) under a `@ts-ignore` (`:99`), so a typo in `setupFiles` or `include` fails silently.

Dev-server exposure: `host: true` (`:26`) plus `fs.allow` reaching five parents (`:29`) resolves above the drive root, making any file on the machine readable by URL. This was the M-11 vault fix that `copy-vault-docs.mjs` has since obviated.

## 5 · Serialisation settings encode real bugs

- **Playwright `workers: 1` + `fullyParallel: false`** (`playwright.config.ts:5,10`), with the reason written inline: *"app has global audio/socket state — one worker only."* The audio manager and the socket room client are process-global singletons, so two parallel browsers fight over one dev server's room membership.
- **`strictPort: true`** (`vite.config.ts:25`) exists because silent drift to 5174 made Playwright drive the wrong server.
- **Server `--no-file-parallelism`** (`src/server/package.json:12`). Server suites mint rooms into a shared module store and leave them; only `pool: 'forks'` + `fileParallelism: false` (`vitest.config.ts:17-18`) keeps them from failing.
- **Web has no such setting**, so web runs default multi-worker — `gate_vitest.txt:160` reports `environment 403.47s` and `setup 154.45s` against a 30.79 s wall clock (≈13× overlap).
- `tests/setup.ts` is 2 lines: `import '@testing-library/jest-dom'`. Nothing mocks `Worker`, so `inference worker unavailable` appears in every transcript, and nothing dedupes three.js, hence `THREE.WARNING: Multiple instances of Three.js`.

## 6 · Test quality audit — what the suite guarantees vs appears to

**No component is ever mounted in `tests/unit/`.** `@testing-library/react`, `createRoot` and `render(` appear nowhere in the 61 unit files (verified by grep), despite six colocated MCC suites using them. "Component" suites target exported pure helpers only.

Tautological or self-referential assertions: `twinStoreRoom.test.ts:110` is literally `expect(true).toBe(true)` gating the whole host_command-intents case; `twinStore.test.ts:110` asserts `alarms.length >= 0`; `twinTransport.test.ts:177,363` assert `>= 0` and "mode is one of the two modes"; `spacecraftModels.test.ts:102-105` re-asserts the predicate used to build its own filter at `:100`; `qualityTiers.test.ts:93-108` computes a quantile inside the test and compares it to itself without importing `FrameBudgetOverlay`; `scenarioYamlCompiler.test.ts` imports only the `yaml` package and exercises **zero** project code; `certificateHash.test.ts:48-51` compares a call to itself.

Suites that never touch what their header promises: `socketService.test.ts:3-5` promises "event subscription handlers" and at `:104-134` only asserts `typeof unsub === 'function'` — no handler is ever fired. `branchSimulator.test.ts:10-11` promises a store-journal group that does not exist, and imports `twinStore` unused at `:17`.

Duplicated invariants across suites: `frameCoalescedSubscribe` ×2, GPU probe ×2, audioManager mute ×3, apiAuth retry ×2, `WorkerCallBookkeeper` ×2, `SCENARIO_LIBRARY` id list ×3, and `liveTelemetryService.test.ts:50-57` vs `:72-81` are a byte-identical fixture.

Pinned known defects that are live, not closed: `telemetryRingBuffer.test.ts:92-110` (a short `push()` leaves stale high-channel values), `scoring.test.ts:6,58` (the twinStore inline-formula divergence "while that file is frozen"), `mlAnomalyDetectorService.test.ts:172-179` (window σ≈0 makes a constant off-nominal series read nominal). Order dependence: `campaignOrchestrator.test.ts:119` expects a null timing bridge with no clear in its describe, green only by declaration order.

## 7 · Coverage holes

Never imported by any vitest suite: `App.tsx`, `main.tsx`, `lib/cn.ts`, all five hooks (`useMissionClock`, `usePollSequencer`, `useSatelliteState`, `useSeatOccupancy`, `useTrendRecorder`), `state/modalStore.ts`, `types/channels.ts`, `types/console.ts`, `data/channelCatalog.ts`, `sim/groundStationSeed.ts`, all three worker entrypoints, and ~40 components including `TelemetryDashboard`, `CommandConsole`, `ScenarioAuthoringModal`, `MultiplayerRoomModal`, `MLAnomalyMonitorModal`, `VideoWall`, `WindowManagerShell`, `MccWorkspace` and all of `components/layout/*`.

Zero e2e for: multiplayer room join and host handoff (`MultiplayerRoomModal.tsx` has no `data-testid` at all), telecommand free-text uplink routing, alarm acknowledge and lamp FLASH⇄STEADY, scenario publish (the spec only asserts the save button is *disabled*), telemetry replay scrubbing, the ML monitor, and deployment — `playwright.config.ts:24-31` starts only Vite, never the :4000 gateway, so the RBAC and seat path is **structurally untestable as configured**.

## 8 · E2E brittleness

Hard sleeps at `perf.spec.ts:70,81,89`. `launch-sequencer-e2e.spec.ts:40-63` monkey-patches the global `Date.now`, leaking into any library timing on the page. `perf.spec.ts:107-113` is a self-skipping gate whose headline assertion only applies when another threshold passes, and `:61-66` is an empty `if` block. Conditional pass paths at `fdir.spec.ts:63-64` (`break` then `.catch(() => {})`) and `trend-recorder.spec.ts:77-89`. Positional selectors: `scenario-authoring.spec.ts:67` uses `textarea.nth(1)` while `:50` scopes the same editor as `.last()` — a third textarea silently desynchronises them. `fdir.spec.ts:82-86` scrapes `innerText` with a regex instead of a testid. Four specs key on em-dash copy. **No spec registers a `console` or `requestfailed` listener, and no spec mocks the network** (`page.route` appears zero times). `launch-sequencer-e2e.spec.ts:22-29` documents a real product bug — DEV render-backlog starving timers, `page.evaluate` RTT 2 s→17 s→52 s — and works around it with raw `element.click()`, skipping actionability, visibility and `aria-disabled` checks, so a disabled-button regression would pass.

Related: [[Codebase Map — Governance And Fleet]] §4, [[Codebase Map — Defect Register]] D-39 … D-47.
