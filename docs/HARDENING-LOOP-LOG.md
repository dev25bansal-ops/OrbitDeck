# OrbitDeck Hardening Loop — NASA/DRDO-grade increments

Cadence: every 5 minutes (session cron `289de0f7`, `*/5 * * * *`, team/commander mode). One increment per tick:
fix → prove with targeted tests → log here. Source of truth for the queue:
`docs/COMPLETE-CODEBASE-MAP-2026-12-10.md` §10 (ranked risks) + slice findings.

Rules: evidence before edits (deterministic signal names the file/route); smallest correct
change; no drive-by refactors; run the affected suite serially; never commit without the user.

## Team mode (from iteration 4, 2026-12-10)

The loop now runs on the repo's own 18-agent fleet (`.claude/agents/`, charter
`AGENT_FLEET.md`) instead of a single worker. Cron job `289de0f7` (every 5 min,
session-only) fires the tick; the principal session spawns ONE `fleet-commander`
per tick, which runs one queued increment end-to-end as a mission wave:

```
principal (this session, /loop tick)
└── fleet-commander            verifies diffs+gates itself, logs evidence here
    ├── twin-division-lead     sim/, models/twin/, parity
    │   ├── cpp-twin-worker · parity-worker · physics-worker (not physicsEngine.ts)
    ├── platform-division-lead web/, server/, shared/, ML
    │   ├── web-console-worker · server-worker (not server.ts) · qa-worker
    ├── unity-division-lead    unity-srd-viewer/, srd-protocol-check
    │   ├── unity-csharp-worker · unity-build-runner · scene-contract-worker
    ├── asset-release-lead     GLB/LOD1, ONNX sync, docs truth
    │   ├── asset-worker · docs-truth-worker
    └── helpers (borrowed 1-at-a-time): od-scout (haiku, read-only) · od-reviewer (findings only)
```

Binding budgets (charter): ≤10 live total, ≤3 leads/wave, ≤3 workers/lead, two writers
never share a file set, lead-only files (`server.ts`, `physicsEngine.ts`, `twinStore.ts`,
`ModalLayer.tsx`, `commandVocabulary.ts`, `index.css`) edited only by their lead. Gates run
sequentially. Never commit/push from the loop. Iterations 1–3 ran solo (pre-team);
iteration 4 is the first commander wave.

## Mission areas (user-defined, 2026-12-10) — the loop works these areas

Each tick's wave takes its increment from the next area in rotation (round-robin A1→A8;
the commander records the area in its log section). Fleet routing per area:

| # | Area | Scope | Fleet |
|---|---|---|---|
| A1 | 3D Twin & assets | `src/web/src/components/3d/`, `satellite.glb` + LOD1 pipeline, W104 scene contract, renderer tests | twin-division-lead, asset-release-lead, scene-contract-worker |
| A2 | Ground track & orbit visuals | `OrbitGroundTrackMap` + orbit models feeding it | twin-division-lead, web-console-worker |
| A3 | MCC console & telemetry | `src/web/src/components/console/` (telemetry dashboard, RW charts, FDIR checklist, command console) | platform-division-lead, web-console-worker, qa-worker |
| A4 | Simulation engine, scenarios, campaign, AAR | `src/web/src/sim/`, scenarios library, campaign runner, after-action review | twin-division-lead, physics-worker, parity-worker |
| A5 | Tools & workspaces | CCSDS inspector, FMECA/adoption workspace, AI co-pilot, qualification certificates, pricing/commercial modals | platform-division-lead, web-console-worker |
| A6 | Server, realtime & persistence | `src/server/` (Express/Socket.IO, telemetry proxy, journal, runs) | platform-division-lead, server-worker |
| A7 | Landing & public surfaces | flight-brief landing, adoption guide, console shell nav | platform-division-lead, od-reviewer |
| A8 | Unity SRD viewer | `unity-srd-viewer/` C# scripts and scenes | unity-division-lead, unity-csharp-worker, unity-build-runner |

Area-seeded increments (from `docs/COMPLETE-CODEBASE-MAP-2026-12-10.md` findings):
- **A1:** `disposeTextureCache` dead claim (no caller, `proceduralTextures.earth.ts:61`);
  procedural↔GLB parity drift (eclipse panels/ST-2/dish GLB-only); session-cached asset probes;
  `Math.random()` clouds determinism; RW exact-name discovery vs regex predicates (`satelliteGltfPipeline.ts:281`).
- **A2:** passLut independent elevation copy fenced by tests not construction (`orbitalGeometry.ts:13`);
  sine-fallback honesty at period≤0 already pinned — audit remaining orbit-model consumers for fabricated markers.
- **A3:** alarm CLEAR path dead live (engine FDIR latch debt, `alarmLogic.ts:282`); ACK correlation
  without wire nonce (command console); console-vs-recording resolver-seam bypass audit.
- **A4:** 13/23 inert fault parameters (`faultRouting.ts:92`) — surface per-pack inert-key reporting;
  mutation-log cap 500 failover completeness (`twinTransport.ts:796`).
- **A5:** literal-caption drift batch (queue #9); ML nominal-seed inputs (#13); CCSDS synthetic-payload
  labelling audit; certificate/AAR duplicate const (#5 lives here too).
- **A6:** `hasApplied` O(n) scan (#7); duplicate RS256 load (#8); BUG-4-class parser guards sweep.
- **A7:** dead UI surface (queue #10: SLX dead onClick, voided prop, zero-consumer ConsoleButton);
  sitemap/manifest placeholder completion; landing counts/computed-claims audit.
- **A8:** R1 double-fire toggles (9 unguarded visualizers vs `SrdKeyOwnership` registry);
  R2 fake-telemetry marking (torquer synthetic dipole, hardcoded guidance, synthetic constellation);
  R4 unused `SrdUrpMaterialUtility` vs hand-rolled `_Surface`.

## Queue (ordered)

1. **BUG-4** — `parseKpLatest` rejects legitimate single-sample Form-2 Kp payloads (`spaceWeatherParser.ts:122`). Tripwire at `streams.test.ts:110-116`.
2. **Stale twin hash** — `parity_golden.txt` + `verify_twin.cpp` still quote `8834ee2a…` as current C++ value; README measured `00fff8b8…` post-TWIN-01. Update both or drop quoted value.
3. **Scoring duplication** — `twinStore.ts:1107` inlines console formula instead of `scoring.ts:18-23` (documented divergence).
4. **Duplicated `lapCaption`** — component local (`StackedStripPanel.tsx:40`) vs leaf (`stackedStripPanelLogic.ts:73`), different wording, leaf untested. Delete one.
5. **Duplicated benchmark const** — `BENCHMARK_DISPLAY_SCALE_SECONDS=180` in `AfterActionReviewModal.tsx:35` and `aarEvaluatorObservations.ts:33`. Single-source.
6. **keys/README stale** — rotation/grace claims contradict `rotate-keys.sh:8-11` + `keys/.gitignore`. Rewrite to match script.
7. **`hasApplied` O(n) scan** — `billing.ts:408` full-scan per webhook. Index by dedupeKey.
8. **Duplicate RS256 load** — `auth.ts:72-131` + `server.ts:154-197` identical today. Single-source.
9. **Literal-caption drift batch** — "24 V redline" (`InstructorControlPanel.tsx:304` vs 24.5V), "seven fault models" (`FmecaMappingModal.tsx:207`), rulebook literal triggers, Simulink rows. Bind to shared constants.
10. **Dead handler** — disabled SLX button `onClick` (`SimulinkModelViewerModal.tsx:325`); `EsaFrameCard` voided `isLoading` prop; `ConsoleButton` zero-consumer decision.
11. **Committed binaries** — `verify_twin.exe`, `__pycache__/*.pyc`, `.w56_*` markers, `src/models/twin/shared` junk. Gitignore + untrack (needs user word on `git rm --cached`).
12. **Orphaned features decision** — ConstellationFleetView mount, spatialSeatModel consumer, annotation `annotations=[]` wiring, disposeTextureCache caller. Wire or delete (product decision; surface to user).
13. **ML nominal-seed inputs** — absent RW/cell/node fed nominal into inference (`MLAnomalyMonitorModal.tsx:334`); skip subsystem instead.
14. **Doc drift pack** — Node 20 vs 22 (installation.md, srd-protocol.yml), README vault-snapshot CI claim, command-count comment (9 vs 12).

## Log

### Iteration 1 — 2026-12-10 — BUG-4 single-sample Kp (Form 2) ✅
- Signal: tripwire test `streams.test.ts:110` documents the defect; `parseKpRows` already
  accepts single samples (BUG-3 fixed), `parseKpLatest` does not.
- Fix: `spaceWeatherParser.ts:121` — length guard becomes form-aware (Form 1 array header ⇒ need ≥2 rows; Form 2 ⇒ ≥1).
- Tests: tripwire rewritten to assert fixed semantics (3.67) + new Form-1 header+1-row case (4.33);
  history comment updated. Header-only `[['time_tag','Kp']]` still null (existing pin).
- Evidence: `npx vitest run tests/streams.test.ts tests/liveStreams.test.ts tests/spaceweatherFreshness.test.ts`
  → **3 files, 67 tests passed** (1.02s), serial per repo gate discipline.
- Next: iteration 2 — stale twin parity hash in `parity_golden.txt` + `verify_twin.cpp`.

### Iteration 2 — 2026-12-10 — stale twin parity hash ✅
- Signal: `parity_golden.txt:12,25` labelled `8834ee2acbb4375e` "current" and
  `verify_twin.cpp:721-724` quoted it as the README/golden value, while
  `README.md:122,138` records the post-TWIN-01 MSVC measurement `00fff8b8c443fbd3`
  (2026-11-25). Two operational files contradicted the measurement log.
- Fix (comments only — golden VALUE line `d9fc6b24cd4adac0` untouched, G6 semantics unchanged):
  golden header now records current MSVC value + dated supersession history (both values kept
  so the truth test's membership check stays meaningful); PARITY NOTE in `verify_twin.cpp`
  updated; `parityHashTruth.test.ts` now pins BOTH hashes; stale comment in `tsCppParity.test.ts:357` corrected.
- Evidence: `npx vitest run tests/unit/parityHashTruth.test.ts tests/unit/tsCppParity.test.ts`
  → **2 files, 7 tests passed**.
- Next: iteration 3 — scoring duplication (`twinStore.ts:1107` inlines console formula).

### Iteration 3 — 2026-12-10 — scoring formula single-sourced ✅
- Signal: `scoring.ts:18-23` documented the residual divergence itself — twinStore inlined
  the 'console' formula. Equivalence audit: inline copy arithmetically identical for finite
  inputs, but lacked `clampScore`'s non-finite guard (`Math.max(0,Math.min(100,NaN))` = NaN →
  un-signable certificate score).
- Fix: `twinStore.handleScenarioComplete` delegates to `computeFdirScore('console', …)`;
  scoring.ts header updated (divergence closed). The Mission-Impaired 99-cap (status logic,
  deliberately NOT in the formula) stays in twinStore untouched.
- Evidence: scoring + twinStore family → **9 files, 80 tests passed** (26 targeted + 54 family);
  `tsc -p tsconfig.tests.json` exit 0. Finite-input scores byte-identical; non-finite now maps to 0.
- Next: iteration 4 — duplicated `lapCaption` (component vs leaf).

### Iteration 4 — 2026-12-10 — `lapCaption` single-sourced in the logic leaf ✅
- Signal: two divergent definitions — `StackedStripPanel.tsx:40` (local, shipped
  wording: `'Mixed sweep durations'` / `'… s sweep'`) vs `stackedStripPanelLogic.ts:73`
  (exported, `'MIXED LAP'` / `'…s LAP'`). Repo-wide consumer grep: zero importers of the
  leaf copy; the leaf wording was dead code while the component copy was shipped
  and test-pinned (`StackedStripPanel.test.tsx` expects `'3 channels · Mixed sweep
  durations'`, `'1 channel · 0 s sweep'`).
- Fix: leaf now holds the single `lapCaption` carrying the shipped wording exactly
  (empty → `` `${windowS} s sweep` ``, mixed → `'Mixed sweep durations'`, single →
  `` `${lap} s sweep` ``); component imports it from `./stackedStripPanelLogic`
  (house pattern: pure helpers in `*Logic.ts` leaves), local copy + comment deleted,
  header JSX unchanged. The `mccReactHygiene` F6 source-scan assertions relocated to
  the leaf (same assertions, plus one pinning the header call in the `.tsx`); stale
  location comment + `MIXED LAP` prose in `StackedStripPanel.test.tsx` corrected.
  No expectation string changed.
- Evidence (commander re-ran, sequential in `src/web`): `npx tsc -p tsconfig.tests.json --noEmit` exit 0;
  `npx vitest run src/components/mcc/StackedStripPanel.test.tsx src/components/mcc/stripChartLapBreak.test.ts src/components/mcc/mccReactHygiene.test.tsx`
  → **3 files, 350 tests passed**, exit 0. Post-change grep: exactly one `lapCaption`
  definition repo-wide in `src/web/src` (`stackedStripPanelLogic.ts:76`); `MIXED LAP` gone.
- Unverified: full web suite + `tsc -b` not run (scoped gates per iteration brief).
- Next: iteration 5 — duplicated `BENCHMARK_DISPLAY_SCALE_SECONDS` const
  (`AfterActionReviewModal.tsx:35` vs `aarEvaluatorObservations.ts:33`).

### Rotation tick 1 — 2026-12-10 — A1: `getEarthClouds` seeded determinism ✅
- Rotation: **now at A1 (3D Twin & assets), tick 1 — next tick → A2.**
- Signal (commander-verified by reading the cited lines before spawning): `Math.random()`
  at `proceduralTextures.earth.ts:639-657` — 9 call sites, 600 draws per cold generation
  (40 polar wisps/pole × 3 draws + 60 scattered cells × 6 draws), so the cloud field
  re-rolled on every cache miss. Same file already seeds the albedo grade via
  `mulberry32(EARTH_NOISE_SEED)` (`:43-52,263`); K4-31/NEW-PTX-2 precedent in
  `proceduralTextures.test.ts`. Worker mirror ruled out: `proceduralTextures.worker.ts`
  handles only Kapton + `earth_albedo_grade` — no cloud job (read in full).
- Increment choice: **(c) clouds determinism** over (a) and (b). (a) `disposeTextureCache`
  (`proceduralTextures.earth.ts:61`, header claims a `handleContextRestore` caller;
  repo grep: zero callers) needs a `Satellite3DViewerR3F.tsx` edit to wire into
  `handleContextLost/handleContextRestore` (`:1088-1107`) — wire-or-delete is queue #12,
  an explicit product decision excluded this wave. (b) RW exact-name discovery
  (`satelliteGltfPipeline.ts:281-284,351-354`) vs the exported `isRw*Node` regex
  predicates (`:50-61`, test-only today) deferred: `gltfPipeline.test.ts:301` pins
  `RW_2_HOUSING` as non-stateful, so broadening discovery changes shipped behavior
  (a housing node could win the traverse) and needs a precedence design first.
- Fix (`twin-division-lead`, commander-verified diff):
  - `src/web/src/components/3d/proceduralTextures.earth.ts` — new `EARTH_CLOUD_SEED =
    0x1f2e3d4c` (`:64`, deliberately distinct from parity-pinned `EARTH_NOISE_SEED`),
    one `mulberry32(EARTH_CLOUD_SEED)` stream (`:650`) feeding all 9 former
    `Math.random()` sites (`:654-657,666-672`) with identical arithmetic, draw order,
    ranges and counts. Cache key `earth_clouds_v2` unchanged (module-scoped in-memory
    cache; smallest change). Post-fix grep: `Math.random` hits in this file are
    comments only (`:33,55,649`).
  - `src/web/src/components/3d/proceduralTextures.test.ts` — 5 new cases in the house
    Proxy-recorder style: anti-vacuity (>0 ellipses), exact count 140 (80 polar + 60
    scattered), two cold generations identical, invariance under `Math.random` stubs
    0.5 vs 0.999, range preservation (polar rx [30,80)/ry [8,20), scattered alpha
    [0.18,0.33)). RED pre-fix per lead run (2 failed | 8 passed — the determinism and
    stub-invariance cases); commander re-verified GREEN post-fix (below).
- Evidence (commander re-ran, sequential in `src/web`):
  - `npx vitest run src/components/3d/proceduralTextures.test.ts` → **1 file, 10 tests passed**, exit 0.
  - `npx vitest run src/components/3d/earthNoiseSeedParity.test.ts src/components/3d/RealisticSpaceEnvironment.lvlhRoll.test.tsx src/components/3d/RealisticSpaceEnvironment.ringTilt.test.tsx`
    → **3 files, 13 tests passed**, exit 0.
  - Scoped typecheck of the two touched files (`npx tsc --ignoreConfig --noEmit --strict
    --skipLibCheck --module esnext --moduleResolution bundler --target es2022 …`) → exit 0, no diagnostics.
  - `npx tsc -p tsconfig.tests.json --noEmit` → **exit 2, pre-existing and unrelated**:
    5 errors all in `src/scenarios/faultRouting.test.ts` (TS2305 ×3 for
    `INERT_FAULT_PARAMETERS`/`inertFaultParameterKeys`/`inertFaultParameterProblem`,
    TS18046, TS7006). Both `faultRouting` files carry unrelated uncommitted
    modifications in the dirty tree; this tick did not touch them. Recorded here so the
    red is attributed, not hidden — full-project typecheck is NOT clean until that
    backlog edit lands or is reverted by its owner.
  - Diff scope: exactly 2 files (`git diff --stat`: +159/−11 across the pair); no
    `.glb`/`.onnx` touched, so no asset-budget gate applies.
- Verdict: increment landed; shipped cloud distribution preserved by construction
  (same ranges/order/counts, range-pinned by test) and now deterministic across loads.
- Unverified: full web suite not run (scoped gates per brief); no browser-rendered
  visual check (range test + construction argument instead); RED run observed by the
  division lead, GREEN re-run by the commander. Pre-existing doc drift noted, untouched:
  `src/components/3d/README.md:139` lists the clouds cache key as `earth_clouds_v1`.
- Next: rotation tick 2 → **A2** (Ground track & orbit visuals).

### Iteration 5 — 2026-12-10 — area A5 — `BENCHMARK_DISPLAY_SCALE_SECONDS` single-sourced ✅
- Signal: repo-wide grep found two definitions of `= 180` with word-identical doc
  comments — local copy at `AfterActionReviewModal.tsx:35` (used once by `barWidth`
  at :88) and the exported copy at `aarEvaluatorObservations.ts:33` (the shared home
  for the AAR/cert/campaign surfaces). Consumer grep: no other file imports the const;
  all five `aarEvaluatorObservations` importers take only `baselineQualifier` /
  `buildEvaluatorObservations`.
- Change (fleet wave: platform-division-lead → web-console-worker; commander verified
  diff + gates itself): the modal's local const + duplicated doc comment deleted; the
  existing import extended to `import { baselineQualifier, buildEvaluatorObservations,
  BENCHMARK_DISPLAY_SCALE_SECONDS } from './aarEvaluatorObservations';` (now :31, use
  at :73). Leaf file untouched (`git diff` = 0 bytes): export + doc comment intact,
  value 180 preserved. Rendered behavior byte-identical — the const flows into the
  same `barWidth` formula.
- Evidence (commander re-ran, sequential in `src/web`): `npx tsc -p tsconfig.tests.json --noEmit`
  exit 0; `npx vitest run src/components/aar/AfterActionReviewModal.test.tsx
  src/components/aar/QualificationCertificateModal.test.tsx
  src/components/aar/aarHonestyParity.test.tsx src/components/campaign/CampaignRunner.test.tsx`
  → **4 files, 93 tests passed**, exit 0. Post-change grep: exactly one definition
  remains in `src/web/src` (`aarEvaluatorObservations.ts:33`).
- Provenance note: the modal file also carries a large pre-existing uncommitted
  restyle (evidence-report/dialog restyle, confetti `useEffect` + `CheckCircle2`
  removal; file diff 78 insertions / 168 deletions vs HEAD). It was present before
  this wave (lead flagged it; the brief's "both files clean" premise did not hold
  for the modal) and is untouched by this change — attribute it to its own wave.
  `git status` at wave start showed the tree heavily dirty from other waves; this
  increment layered only its two specified hunks on the modal and none elsewhere.
- Unverified: full web suite + `tsc -b` + build not run (scoped gates per iteration brief).
- Next: iteration 6 — keys/README stale (queue #6, area A5-adjacent docs).

### AREA A6 — queue #7 — `hasApplied` O(n) scan indexed ✅
- Signal: `billing.ts:408-413` — `hasApplied` called `list(Number.MAX_SAFE_INTEGER)`
  (full trail read + parse + reverse + slice) then `.some()` on every webhook,
  invoked per event at `billing.ts:464` inside `applyBillingEvent`.
- Change: `D:\OrbitDeck\src\server\src\commercial\billing.ts` only (+74/-4,
  `createBillingEventSink` internals). Per-instance `Set<string>` of applied
  providerEventIds, lazily loaded once from the trail (malformed lines skipped
  as `list()` does; `ENOENT` → empty set), concurrent first calls share one
  in-flight load, a failed load is not cached (identity-guarded clear,
  `:437`), and `record(outcome==='applied')` updates the index after the
  append succeeds inside the serialized trail task (pre-warm records merge
  via `pendingApplied`). `BillingEventSink` interface, `list()`, HMAC
  raw-body verify (route), and the `applyBillingEvent` audit order
  (receipt → duplicate check → account mutation → outcome) are unchanged.
  `accounts.ts:829` store scan is a separate concern, out of scope.
- Evidence (fleet-commander re-ran, sequential in `D:\OrbitDeck\src\server`):
  `npx vitest run tests/commercialRoutes.test.ts tests/commercialAccounts.test.ts tests/commercialEntitlements.test.ts tests/commercialAuditPagination.test.ts`
  → **4 files, 98 tests passed**, exit 0; `npx tsc --noEmit` → exit 0.
  `MAX_SAFE_INTEGER` no longer present in `billing.ts`.
- Unverified: performance not benchmarked (no timing harness); the index
  assumes the existing single-writer trail (module-level serialized queue,
  one production sink). Full server suite not run (scoped gates per brief).
- Next: queue #8 — duplicate RS256 load (`auth.ts:72-131` vs `server.ts:154-197`).

### Iteration 5 (area A8) — 2026-12-10 — R1 double-fire toggles router-guarded (9 visualizers) ⚠ compile unverified
- Signal: seeded area-A8 increment (R1). Nine visualizers read router-owned keys without the
  `IsOwnedByRouter` guard that `SrdAudioManager.cs:68`, `SrdCinematicDirector.cs:81`,
  `SrdStreamHealthMonitor.cs:148`, `SrdTelemetryReplayRecorder.cs:253/268` already use;
  `SrdInspectionController.cs` handles the same keys (C:109, E:127, L:134, W:148, B:155,
  X:176, O:183, U:197, I:204), so each toggle double-fired (net no-change) and [X] re-triggered
  burns. Commander re-read every site + `SrdKeyOwnership.cs:44-64` (all nine keys present in
  `RouterOwned`) before spawning.
- Change (9 one-line guard appends, router untouched): each site is now
  `if (Input.GetKeyDown(KeyCode.<k>) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.<k>))` —
  `SrdSubsystemCallouts.cs:148` (C), `SrdExplodedViewController.cs:116` (E),
  `SrdFlightGauges.cs:154` (I), `SrdGuidanceVectors.cs:127` (U),
  `SrdMagneticTorquerVisualizer.cs:101` (B), `SrdPropulsionPlumeVisualizer.cs:152` (X),
  `SrdSpaceWeatherEnvironment.cs:189` (W), `SrdSunIlluminationController.cs:71` (L),
  `SrdConstellationFleetVisualizer.cs:138` (O). Commander-verified via `git diff` (exactly
  9 lines changed, exit 0) + repo-wide grep (all nine guards present, keys matching);
  `SrdKeyOwnership.cs` / `SrdInspectionController.cs` / `SrdTelemetrySimulator.cs` diff-clean.
- Simulator [1]-[4] vs Inspection focus [1]-[4] (`SrdTelemetrySimulator.cs:108-127` Alpha1-4
  fault toggles vs `SrdInspectionController.cs:225-245` Alpha1-4 view focus): LEFT UNTOUCHED.
  Alpha1-4 are not in `RouterOwned`, and both sides are distinct features (fault injection vs
  view focus) — the one-line guard cannot resolve it without silencing one feature; needs a
  separate design decision (e.g. registry extension + focus gating).
- Evidence (batchmode compile via unity-build-runner, D: install only, never C:):
  `"D:/Unity/Editor/6000.6.5f1/Editor/Unity.exe" -batchmode -nographics -projectPath
  "D:/OrbitDeck/unity-srd-viewer" -quit -logFile
  "D:/OrbitDeck/tmp-unity/compile-isownedbyrouter-2026-12-10.log"` → **exit 198** —
  "No valid Unity Editor license found" (`com.unity.editor.headless` not found) fired at
  licensing/startup, before any script compiled. Commander re-read the log directly (lines
  86-97). This is NOT a pass: zero CS errors because zero compilation happened.
- Unverified: C# compile (blocked on the D: install's Editor license — needs an
  activate/refresh, then re-run the exact command above); runtime single-toggle behavior
  (no play mode run; pattern is byte-identical to the six pre-existing guarded siblings).
  No player build run (out of scope). Nothing committed or pushed.
- Next: reactivate the D: Unity license and re-run the batchmode command for compile evidence;
  simulator/Inspection [1]-[4] collision needs its own design decision.

### AREA A7 — 2026-12-10 — placeholder made honest; landing claims audit clean ✅ (blockers noted)
- Signal (commander-verified before spawning): `src/web/public/sitemap.xml:3` shipped a sole
  `<url>` entry at `https://orbitdeck.example.com/` with no in-file caveat;
  `src/web/public/manifest.webmanifest` had `"icons": []`; `robots.txt` had no launch note.
  Landing counts already computed — `LandingView.tsx:26-27` derives `faultCount` from
  `SUPPORTED_FAULT_TYPES.length` and `scenarioCount` from `SCENARIO_LIBRARY.length`, rendered
  at `:65,66,86,90`; commander grep of non-test landing files for ₹/INR/certified/compliant/
  guarantee/price literals returned 0 hits.
- Change (fleet wave: platform-division-lead → 1× web-console-worker; commander verified diff
  on disk via mtime + `git diff`, landing files carry Dec 2–4 mtimes = untouched by this wave;
  the large landing diffs vs HEAD pre-date it):
  - `D:\OrbitDeck\src\web\public\sitemap.xml` (+8 lines): XML comment above `<urlset>`
    stating PLACEHOLDER for local/pre-launch builds only, no production domain configured,
    the example.com entry is non-routable and NOT canonical/production, and the file MUST be
    replaced with the real origin before any public deployment or search submission. Single
    placeholder entry kept; no domain invented.
  - `D:\OrbitDeck\src\web\public\manifest.webmanifest` (+6/−1 this wave): `"icons": []` →
    one honest entry `{"src": "/favicon.svg", "sizes": "any", "type": "image/svg+xml"}`
    pointing at the on-disk 411-byte OrbitDeck mark (also referenced by `index.html:5`);
    `icons.svg` (5031 B, Vite-starter social-symbol sprite, no root viewBox) rejected as not
    an app icon. The `background_color`/`theme_color` `#0b1220`→`#f3f6f9` hunk in the same
    file's diff pre-dates this wave (manifest already modified at session start) and is
    attributed there, not to A7. No JSON comments added (would break parsing).
  - `D:\OrbitDeck\src\web\public\robots.txt` (+3 comment lines): notes no production
    domain/sitemap URL configured yet; at launch add `Sitemap: <real-origin>/sitemap.xml`;
    warns against pointing it at the placeholder. `Allow: /` unchanged; no `Sitemap:` line added.
  - Landing code: **no changes** — audit below found zero real-literal marketing claims.
- Audit evidence: grep terms (lead re-run + commander spot-check) `₹|INR|certified|compliant|
  compliance|guarantee` → 0 hits in non-test landing files (one test-comment hit at
  `LandingView.test.tsx:468`); `\$|%` → code syntax/template literals only, rendered copy clean
  (negative pins at `LandingView.test.tsx:221`, `FaultRehearsalPreview.test.tsx:50`); numeric
  fault/scenario counts → 0 in non-test files (test fixtures at `:158,179-180` only);
  `FaultRehearsalPreview.tsx` readings (`0.84 A`, `22.9 V`, `0 stars`) are labelled synthetic
  demo telemetry → disposition: demo-telemetry, left alone. **Real-literal-to-fix count: 0.**
- Evidence (commander re-ran, sequential in `D:\OrbitDeck\src\web`):
  - `python -c "import xml.etree.ElementTree as ET; ET.parse(r'D:\OrbitDeck\src\web\public\sitemap.xml')"`
    → exit 0; `python -c "import json; json.load(...manifest.webmanifest...)"` → exit 0.
  - `npx tsc -b` → **exit 0**, no diagnostics.
  - `npx vitest run src/components/landing/LandingView.test.tsx src/components/landing/viewRouting.test.ts
    src/components/landing/FaultRehearsalPreview.test.tsx src/components/landing/LandingViewActTwoLazy.src.test.tsx`
    → **4 files, 57 tests passed**, exit 0.
- Verdict: no placeholder domain presented as production; no literal marketing claim in
  landing scope; suites green. Honest blockers remaining (owner inputs, not invention):
  real production origin for the sitemap entry + robots `Sitemap:` line; 192/512 raster PWA
  icons for full installability (SVG entry is the honest interim).
- Unverified: manifest `<link rel="manifest">` wiring in `index.html` (out of scope this
  wave, currently absent — launch decision); full web suite + build not run (scoped gates
  per brief); no commit/push made (never-commit rule).
- Next: A7 launch-pack when owner supplies domain + icon assets; otherwise next rotation area.

### AREA A2 — 2026-12-10 — passLut elevation/azimuth now delegate to canonical lookAngles ✅
- Signal (commander-verified before spawning): `src/web/src/utils/orbitalGeometry.ts:9-25`
  documented that `passLut.ts` keeps its OWN elevation implementation
  (`computeElevationDeg`) instead of delegating to canonical `lookAngles`,
  fenced only by 1e-9 tests — elevation fence at `src/web/tests/unit/orbitalGeometry.test.ts:33`,
  azimuth fence at `src/web/src/utils/orbitalGeometry.test.ts:234` (52,920-cell sweep).
  Same independent-copy pattern held for `computeAzimuthDeg` (passLut.ts:104).
  Baseline pre-change: 4 scoped suites → **4 files, 44 tests passed**, exit 0.
- Change (fleet wave: twin-division-lead → 1× web-console-worker — utils sit outside
  `sim/`, so the web worker is the charter-correct pick under the twin lead; commander
  verified the diff on disk and re-ran both gates):
  - `D:\OrbitDeck\src\web\src\utils\passLut.ts`: `computeElevationDeg` now returns
    `lookAngles(...).elevationDeg` and `computeAzimuthDeg` returns
    `lookAngles(..., 0, ..., 0).azimuthDeg` (azimuth is altitude-independent in
    `lookAngles` — `atan2(y,x)` on the NE projection — so a fixed 0 km altitude is
    honest and exact). Exported signatures UNCHANGED; unused `DEG` const removed;
    `EARTH_RADIUS_KM` re-export kept. Headers updated to delegation-by-construction.
  - `D:\OrbitDeck\src\web\src\utils\orbitalGeometry.ts`: header comment only — the
    "passLut keeps an INDEPENDENT copy" prose replaced; no code change.
  - `D:\OrbitDeck\src\web\src\utils\orbitalGeometry.test.ts` and
    `D:\OrbitDeck\src\web\tests\unit\orbitalGeometry.test.ts`: comment/test-name
    wording only. Assertions, both 1e-9 tolerances, the 4 elevation vectors, the
    NE-projection exclusion predicate, and the 52,920-cell sweep UNCHANGED
    (commander grep-verified `toBeLessThan(1e-9)` still present in both files).
  - Not changed: `passLut.test.ts`, `groundTrack.test.ts` (no stale claims).
- Equivalence evidence (worker measured BEFORE editing): 4 fenced elevation vectors
  max |Δel| = 1.42e-14°; full 52,920-cell azimuth-fence grid (52,893 checked,
  27 NE-excluded) sweep max |Δel| = 1.10e-12°, max |Δaz| (mod-360 aware) = 3.41e-13°
  — three orders below the 1e-9 fence on every axis, so the delegation edit proceeded
  per protocol. Post-change grep: the law-of-cosines elevation formula (`cosCentral`/
  `sinEl`) exists ONLY in `orbitalGeometry.ts:64-71`; zero hits in `passLut.ts` —
  exactly one implementation remains.
- Evidence (commander re-ran, sequential in `D:\OrbitDeck\src\web`):
  - `npx vitest run src/utils/passLut.test.ts src/utils/orbitalGeometry.test.ts
    src/utils/groundTrack.test.ts tests/unit/orbitalGeometry.test.ts`
    → **4 files, 44 tests passed**, exit 0 (identical count to baseline).
  - `npx tsc -p tsconfig.tests.json --noEmit` → **exit 0**, no diagnostics.
- Verdict: single elevation/azimuth implementation consumed by passLut; all fenced
  tests green at the same 1e-9 tolerance. Honest caveat (documented in the updated
  headers): the two fences now compare a call against itself (diff identically 0),
  so they pin the delegation signatures rather than independently verifying the math —
  a future re-fork reintroducing the ~8.7e-12° op-order divergence would still be
  caught only if it exceeded 1e-9; the geometric invariant pins in
  `orbitalGeometry.test.ts` (overhead/antipode/station-altitude/wrap) remain the
  independent check on the canonical math itself.
- Unverified: broader web suites + `npm run build` not run (scoped gates per brief);
  no commit/push made (never-commit rule).
- Next: A2's remaining seeded item — sine-fallback honesty at period≤0 is already
  pinned; audit remaining orbit-model consumers for fabricated markers.

### Area A4 — 13/23 inert fault parameters surfaced in code ✅
- Signal: `faultRouting.ts:92-106` documents only 10 of 23 allow-listed inject
  parameters are read by any engine arm; the other 13 clear the loader gate and
  silently do nothing. Commander grep-verified against
  `src/web/src/sim/physicsEngine.ts` before spawning: `fault.params.<key>` reads
  exist only at :1338 friction_rate_per_sec, :1440 tracked_stars_drop_to,
  :1461-62 pressure_ramp_rate_bar_per_sec/terminal_pressure_bar, :1490-91
  drop_rate_db_per_sec/link_down_to_db, :1530-31
  rail_drop_rate_v_per_sec/bus_voltage_floor_v, :1569-70
  sensor_temp_drop_c_per_sec/sensor_temp_floor_c.
- Change (additive only, 3 files in `src/web/src/scenarios/` + `tests/unit/`):
  `INERT_FAULT_PARAMETERS` table (RW2 6, BATTERY 4, STAR_TRACKER 2,
  PROPULSION 1 `burst_threshold_bar`, G2 faults empty),
  `inertFaultParameterKeys(faultType, params)` mirroring
  `unknownFaultParameterKeys`, and `inertFaultParameterProblem` →
  `{code: 'fault/inert-parameter', message, fault, keys}` / null. Tests pin the
  partition invariant (SUPPORTED == live + inert, 23 = 10 + 13, agreeing with
  engine text via the existing NEW-FROUTE-1 scraper), the diagnostic shape, and
  byte-identical compile/resolve outputs carrying inert keys verbatim.
  `SUPPORTED_FAULT_PARAMETERS`, `normalizeInjectParams`, `compileInjectBlock`,
  `resolveScenarioFault`, `physicsEngine.ts`, and `loader.ts` untouched.
- Evidence (commander re-ran, sequential in `src/web`): `npx vitest run
  src/scenarios/faultRouting.test.ts tests/unit/faultRouting.test.ts
  src/scenarios/loader.test.ts tests/unit/scenarioLibrary.test.ts
  tests/unit/faultParameterContract.test.ts` → **5 files, 155 tests passed**,
  exit 0; `npx tsc -b` → exit 0. Commander read the full diff (331 insertions,
  1 deletion across the 3 scoped files).
- Follow-up ticket (deferred by scope guard): wire
  `inertFaultParameterProblem` into `loader.ts` after the K2-04 rejection at
  :479 as a WARNING via `recordDiagnostic` (not rejection — shipped packs
  declare inert keys by design; rejection would break them).
- Unverified: full web suite + `npm run build` not run (scoped gates per
  brief); loader wiring intentionally absent, so pack authors see no new
  warning until the follow-up lands. No commit/push (never-commit rule).
- Verdict: PASS — inert parameters are visibly reportable and test-pinned,
  zero change to compiled scenario behavior.

### Rotation tick — 2026-12-10 — A3: alarm CLEAR path — engine ticket + pinned characterization ✅ (ticket-only)
- Rotation: **A3 (MCC console & telemetry)** — alarm CLEAR path dead live (A04 MAJOR-M6 debt, `alarmLogic.ts:282-296` verified verbatim pre-dispatch).
- Signal: debt comment names the latch gap in `src/web/src/sim/physicsEngine.ts`; worker trace (read-only) confirmed: the only `cleared` writers initialise `false` (`triggerAlarmIfNotExists :1723-1739`, `addAlarm :1783-1796`); `clearFault :605-640` never touches `this.alarms`; `clearAllFaults :648-666` only wipes (`:665`); `acknowledgeAlarm :1798-1801` sets `acknowledged` only; `activeFaults` is engine-private (`:207`, no getter) so alarmLogic cannot observe recovery. Sole store-side signal `twinStore.getActiveFaults()` (`:247`) is fed by inject/clearAll only and misses command-handler `clearFault` calls (engine `:924,952,1022,1035,1046,1053,1061,1089`) — no existing signal alarm-side can correctly consume.
- Change (alarm-side groundwork only, NO behaviour change; `physicsEngine.ts` untouched per lead-only rule):
  - `src/web/src/components/mcc/alarmLogic.ts` — debt note completed (:282-353) with the latch trace and the precise A4 engine ticket: fault→alarm-id map for the 8 `triggerAlarmIfNotExists` ids; set `cleared=true` in `clearFault` beside `activeFaults.delete :621`; scoped retention (not wipe) in `clearAllFaults` so run boundaries still start empty; set `cleared` only (never force `acknowledged`); pair with releasing the spoken id in `voiceIOService.observeAlarms :203-212` or same-run re-raises go unannounced.
  - `src/web/src/components/mcc/alarmLogic.test.ts` — pinned-characterization block `A04 MAJOR-M6 engine clear ticket`: (1) a `cleared:true` alarm drives STEADY→OFF, NOMINAL lit, epoch release on natural drain with NO module change; (2) PINNED live bug — acked-but-never-cleared stays STEADY forever (must be rewritten to assert the live transition when A4 lands the engine change).
  - `alarmHistory.ts`/`alarmHistory.test.ts` NOT used (not needed); `MasterAlarmPanel.test.tsx`/`AlarmHistoryModal.test.tsx` run-only, untouched.
- Evidence (commander re-ran, sequential in `src/web`): `npx vitest run src/components/mcc/alarmLogic.test.ts src/components/mcc/alarmHistory.test.ts src/components/mcc/MasterAlarmPanel.test.tsx src/components/mcc/AlarmHistoryModal.test.tsx` → **4 files, 87 tests passed**, exit 0; `npx tsc -p tsconfig.tests.json --noEmit` → exit 0. Commander read the full diff (2 files, 132 insertions, 10 deletions); scoped status confirms no other A3-path edits (console/ modifications in tree belong to parallel teams, not A3).
- Unverified: live browser behaviour (comment+test-only change; cleared-path behaviour covered by existing FLASH→STEADY→OFF chain tests, green above); engine-side effects of the ticket (voice re-announce, reset-choke-point scoping, retained-list growth) need A4 verification when landed; cited line numbers as of this working tree — A4 should re-grep before patching. No commit/push (never-commit rule).
- Verdict: PASS (ticket-only outcome) — honest engine ticket for A4 + alarm-side groundwork pinned by tests; no behaviour change beyond the clear path. Next: A4 team lands `clearFault`/`clearAllFaults` cleared writes, then rewrite the pinned test to assert the live STEADY→OFF transition.

### A5 queue #6 — keys README rotation/grace truth (2026-12-10)
- Area: A5 (Tools & workspaces / docs-truth). Queue #6 (docs/HARDENING-LOOP-LOG.md line 79).
- Signal: D:\OrbitDeck\src\server\keys\README.md:9 claimed rotate-keys.sh "generates orbitdeck-2 ... with dual-kid for 48h grace, then orbitdeck-1 removed", contradicting authority D:\OrbitDeck\src\server\keys\rotate-keys.sh:4-6 (monotonic orbitdeck-{N+1}, never reused, publishes new + immediately previous kid, next run prunes older), :8-12 (NO overlapping-acceptance grace period; server verifies via single jwt_public.pem key getJwtVerifyKey(), never JWKS lookup; previous-kid tokens stop validating at restart), :98-99 (previous kid kept in jwks.json for cache hygiene only; no grace window). D:\OrbitDeck\src\server\keys\.gitignore:1-13 already truthful (private/public/jwks gitignored; README + rotate script kept) — comments needed no edit.
- Fix: edited D:\OrbitDeck\src\server\keys\README.md line 9 only (1 insertion, 1 deletion): replaced hard-coded orbitdeck-2 / 48h dual-kid grace claim with monotonic-kid + immediately-previous-kid publication, next-run pruning, NO grace period / single-key verification / restart-in-same-window wording matching rotate-keys.sh:4-12 and :98-99. No code touched; .gitignore untouched.
- Queue #14 fragment disposition: LEFT UNTOUCHED. The 9-vs-12 comment lives in D:\OrbitDeck\src\shared\commandVocabulary.ts:33-36 ("vocabulary is now 9 commands"; count pinned at 9), a lead-only forbidden file in this wave, not in the keys/docs surface. FLIGHT_COMMANDS (lines 38-77) indeed holds 12 entries, but editing that file/comment is out of A5 scope; routed to its lead owner.
- Evidence: git -C D:/OrbitDeck diff --stat -- src/server/keys/README.md src/server/keys/.gitignore -> "src/server/keys/README.md | 2 +-  1 file changed, 1 insertion(+), 1 deletion(-)", exit 0 (.gitignore absent = unedited). git -C D:/OrbitDeck diff -- src/server/keys/README.md src/server/keys/.gitignore -> single @@ -6,7 +6,7 @@ hunk on README line 9, exit 0. Grep on D:\OrbitDeck\src\server\keys\README.md for old stale phrases "48h grace|dual-kid|generates orbitdeck-2|then orbitdeck-1 removed" (pattern: 48h grace|dual-kid|generates `orbitdeck-2`|then `orbitdeck-1` removed) -> No matches found (0 hits). Pre-edit git status/diff for README+.gitignore were clean (no pre-existing dirty hunks in target files).
- Tests: no tests apply — docs-only .md edit, no code path touched; full web/server gate sequence intentionally not run per brief.
- Unverified: rotation script behaviour itself not executed (read-only authority comparison only, as briefed).
- Next: lead to fold queue #14 command-count comment (commandVocabulary.ts:33-36, 9 -> 12) into its owners wave; no follow-up needed for #6.

### Loop tick — 2026-12-10 — no launches (fleet saturated)
- 13 live subagents (A5-keys, A6-RS256, A4-loader, A2-audit, A1-RW commanders + their leads/workers) exceed the ≤10 charter budget; zero waves launched this tick per the no-double-assign rule. A3's engine-clear ticket queues for A4 after the loader-warning wave lands (physicsEngine.ts is twin-lead-owned; A4-loader already holds the twin lead). A8 remains license-blocked.

### AREA A1(b) — 2026-12-10 — RW discovery: exact-name first, housing-excluded regex fallback, shipped behaviour byte-identical ✅
- Signal: exact-name RW discovery at `satelliteGltfPipeline.ts:281-284` (mesh) and `:351-354` (material); `isRw*Node` regexes at `:50-61` test-only; `gltfPipeline.test.ts:301` pins `RW_2_HOUSING` non-stateful while `:49` pins `isRw1Node('RW_1_HOUSING') === true` — so naive regex discovery would let a housing win the traverse and change shipped behaviour (log tick-1 (b), lines 162-166).
- Design (precedence): (1) exact `RW_1..RW_4` assignment unchanged at both sites — shipped asset unaffected because every slot has its exact node; (2) per slot, regex (`isRw*Node`) matches are HELD ASIDE during traversal and resolve ONLY when that slot has no exact node anywhere in the scene; (3) fallback predicate `isRwFallbackNode` = raw `isRw*Node` match AND name (uppercased) does NOT end `_HOUSING`, so a housing/sub-part can never become the stateful rotor — worst case is "slot undiscovered" = today's behaviour; (4) `hasPerMeshMaterialState` gains a fallback arm so a fallback-discovered rotor keeps its private clone (fault shader binds correctly); the :301 pin still passes because `_HOUSING` is excluded.
- Change (2 files):
  - `D:\OrbitDeck\src\web\src\components\3d\satelliteGltfPipeline.ts` — `isRwFallbackNode` + `isStatefulRwNode` helpers after :61; fallback arm in `hasPerMeshMaterialState`; held-aside fallback records + else-if arms at both discovery sites; post-traversal per-slot resolution before return. Exact-name lines untouched.
  - `D:\OrbitDeck\src\web\tests\unit\gltfPipeline.test.ts` — new `A1(b)` describe (5 cases): exact-wins-over-earlier-sibling, regex-only variants discovered (`RW1`/`RW-2`/`RW 3`/`RW#4`, private clones), per-slot independence, housing-never-stateful with exact present, housing-only undiscovered. Note: the briefed path `src/components/3d/gltfPipeline.test.ts` does not exist; the suite lives at `tests/unit/gltfPipeline.test.ts`.
- RED (tests-first, pipeline unchanged): `npx vitest run tests/unit/gltfPipeline.test.ts` → exit 1, **2 failed | 29 passed (31)** — the two fallback cases (`regex-only rotor variants…`, `fallback is per-slot…`); all pre-existing tests + the three green-pin new cases passed. (An initial 4-failure run was a test-side bug — material identity read from the source scene instead of the cloned root; fixed to the house `findMesh` pattern, assertions unchanged, re-run gave the clean 2-failure RED above.)
- GREEN/gates (sequential in `D:\OrbitDeck\src\web`):
  - `npx vitest run tests/unit/gltfPipeline.test.ts` → **1 file, 31 tests passed**, exit 0.
  - `npx vitest run src/components/3d/satelliteModelFrameContract.test.ts` → **1 file, 34 tests passed**, exit 0 (only other suite importing `satelliteGltfPipeline`).
  - `npx vitest run tests/unit/w104ContractParity.test.ts` → **1 file, 3 tests passed**, exit 0.
  - `npx tsc -p tsconfig.tests.json --noEmit` → exit 0, no diagnostics (the tick-1 faultRouting errors are absent in this tree).
  - Scoped `npx tsc --ignoreConfig --noEmit --strict --skipLibCheck … satelliteGltfPipeline.ts` → exit 0. (Scoped run including the test file exits 2 on 13 pre-existing `__dirname`/`node:fs`/`node:path` type-config errors in old GLB-reading blocks — none in the new block or the pipeline; attributed, not introduced.)
- W104 other copies (READ ONLY, untouched): `tests/unit/w104ContractParity.test.ts:47-50`, `unity-srd-viewer/Assets/Import/w104-manifest.json:11-14`, `unity-srd-viewer/Assets/Editor/GlbImport/SatelliteGlbImporter.cs:81-84`, `unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdSatelliteRenderer.cs:192-195`.
- Verdict: PASS — shipped behaviour byte-identical (exact-name pins green unchanged, :301 housing pin green), regex fallback works for assets lacking exact names, housing can never be selected. No forbidden files touched; no commit/push.
- Unverified: full web suite + browser render not run (scoped gates per brief); fallback on a real non-exact GLB not exercised (no such asset in tree — synthetic scenes only).
- Next: none for (b); A1 remaining seeds are (a) `disposeTextureCache` (product decision, ticketed) and procedural↔GLB parity drift.

### Loop tick — 2026-12-10b — no launches (fleet still saturated)
- 11 live subagents across A6-RS256, A4-loader, A2-audit, A1-RW waves; still over the ≤10 budget, zero launches. A5 queue #6 verified by principal (single-hunk diff, stale-phrase grep clean); the queue #14 command-count comment rides the platform lead's next wave. A3 engine-clear ticket still queued behind A4-loader.

### A6 queue #8 — duplicate RS256 key load single-sourced (2026-12-10)
- Area: A6 (Server, realtime & persistence). Queue #8 (line 81): "Duplicate RS256 load — auth.ts:72-131 + server.ts:154-197 identical today. Single-source."
- Equivalence verdict (worker read both blocks in full; lead re-read both blocks and the pinning test, and re-ran the load-bearing grep personally before editing): the file-load core is character-identical (paths via SERVER_PKG_DIR/keys/jwt_{private,public}.pem, existsSync pair logic, half-pair fatal string, env-fill precedence, test-mode orphan clear, catch-all). ONE code divergence: auth.ts:82-88 has an env XOR half-key guard (`!!JWT_PRIVATE_KEY !== !!JWT_PUBLIC_KEY && !isTest` → exit 1) with no server.ts counterpart. The surviving copy in a merge is auth.ts, so the stricter guard becomes the only one; server.ts adds no unique protection. Timing: auth.ts runs at hoisted import (before dotenv.config() at server.ts:110); the server.ts copy ran after dotenv but only mutated process.env while every consumer uses auth's frozen exported consts (auth.ts:135-137). Lead grep of src/server/src for `process.env.JWT_(PRIVATE|PUBLIC)_KEY` + `jwt_private.pem|jwt_public.pem`: only the two blocks match; no other reader exists under src/ (tests set env themselves before import), so the second run was inert and deletion preserves observable behavior. Verdict: DIVERGENT-BENIGN (merge direction loses nothing) — proceeded with lead judgment instead of stopping, since the divergence is additive in the surviving copy only.
- Change (server.ts is lead-owned — edited by the platform lead personally; auth.ts + test by lead/worker):
  - `src/server/src/server.ts` — deleted the duplicate RS256 try/catch block (former lines 146-197, 52 lines incl. header comment); replaced with a 6-line single-source note. No import change needed (existing './auth.js' import at 85-92 already brings JWT_PRIVATE_KEY/JWT_PUBLIC_KEY/JWT_ALGO/JWT_SECRET); no call-site rewiring (no reader of the copy's env mutations).
  - `src/server/src/auth.ts` — +3 lines: single-source note above the unchanged loader (behavior byte-identical).
  - `src/server/tests/rs256HalfPairGuard.test.ts` — repointed the source-contract test from server.ts to auth.ts (SERVER_SRC→AUTH_SRC, header doc updated), same 5 assertions; +1 non-vacuous assertion pinning the auth-only env XOR guard (exit within 700 chars). No assertion weakened or deleted.
- Diff stat: 3 files, 22 insertions(+), 61 deletions(-) — auth.ts +3; server.ts 58 changed (52-line block → 6-line note); rs256HalfPairGuard.test.ts 22 changed. Pre-edit `git status --porcelain` for auth.ts/server.ts/HARDENING-LOOP-LOG.md: auth.ts+server.ts clean (empty), log untracked (??); no pre-existing unrelated hunks in either target.
- Post-change grep (`jwt_private\.pem|jwt_public\.pem|Failed to read RS256 keys|only one half of the RS256 pair` over src/server/src): exactly ONE loader implementation remains (auth.ts:93-94,113-114,132); the sole server.ts hit (line 3276) is a pre-existing prose comment, not code.
- Evidence (sequential in D:\OrbitDeck\src\server): `npx tsc --noEmit` → exit 0. `npx vitest run --no-file-parallelism tests/auth.test.ts tests/jwt.test.ts tests/rs256HalfPairGuard.test.ts tests/jwtSecretFailClosed.test.ts` → 4 files, 64 passed, exit 0 (identical to pre-change baseline). Contract suite after +1 assertion → 6 passed. Full suite `npx vitest run --no-file-parallelism` → 102 files, 975 passed | 1 skipped (976), exit 0.
- Unverified: no live boot probe of either fail-closed guard (both end in process.exit(1) at module load; verdict rests on source diff + the source-contract test + full-suite green). Known accepted semantics: after deletion the env XOR guard sees only the pre-dotenv process env on the server-boot path (orchestrator/exported vars), matching today's exported-constant behavior; catching a half-key that exists solely in .env would need dotenv loaded before the auth import — out of scope for this dedupe. rotate-keys.sh / non-src consumers not inspected (grep scoped to src/server/src + tests). No commit/push.
- Verdict: PASS — one RS256 loader implementation in src/server/src (auth.ts), behavior identical (same env vars, same errors, same exported key objects), suites + tsc green, no test weakened. Next: A6 continues with remaining queue items (BUG-4-class parser guards sweep).

### Loop tick — 2026-12-10c — no launches (at budget ceiling); A1(b) + A6#8 principal-verified
- 10 live subagents = charter ceiling; zero launches. Principal verified on disk (commander reports still pending at read time): A1(b) RW fallback — exact-name-first, `_HOUSING`-excluded `isRwFallbackNode` at both discovery sites ([satelliteGltfPipeline.ts](src/web/src/components/3d/satelliteGltfPipeline.ts)); re-run 3 files/68 tests + `tsc -p tsconfig.tests.json` exit 0. A6#8 RS256 dedupe — exactly one loader remains (auth.ts); commander report then arrived accepting the DIVERGENT-BENIGN verdict (auth-only env XOR guard survives; deleted copy's post-dotenv env mutations had no readers). Principal re-ran the FULL server suite the commander had only lead-reported: `tsc --noEmit` exit 0; 102 files, 975 passed | 1 skipped. A4-loader and A2-audit still airborne; A3 engine ticket queued behind A4.

### A4 loader wiring — inert-fault-parameter WARNING diagnostic (2026-12-10)
- Area: A4 (loader). Follow-up ticket from lines 421-424: wire inertFaultParameterProblem into loader.ts after the K2-04 rejection as a WARNING via recordDiagnostic (not rejection).
- Wiring point: D:\OrbitDeck\src\web\src\scenarios\loader.ts:506-519 (after the K2-04 unknownFaultParameterKeys rejection at :496-504, before flight-data template handling). Imports inertFaultParameterProblem from ./faultRouting (read-only, untouched).
- Mechanism: ScenarioDiagnostic gained an optional warnings field (ScenarioDiagnosticWarning = {code: fault/inert-parameter, message, fault, keys}, structurally the InertFaultParameterProblem); recordDiagnostic logs warnings as `[scenarioLoader] <source> warning (fault/inert-parameter): <message>` and only prints failed-validation text for error records. The warning record carries errors: [] and never returns null / never excludes the pack; compiled scenario output is byte-identical (inert keys cross verbatim).
- Tests: D:\OrbitDeck\src\web\src\scenarios\loader.test.ts new describe A4 (3 cases): inert key -> warning recorded AND load succeeds (inert key present in injectParams, warning code/fault/keys/message pinned, record errors empty); live-only params -> no warning; no params -> no warning. The W59 shipped-packs assertion was narrowed (not weakened in intent): it now asserts no error-bearing diagnostics for shipped packs, because shipped packs legitimately record inert warnings while loading.
- Evidence (sequential in D:\OrbitDeck\src\web): baseline loader.test.ts 64 passed. After wiring, loader.test.ts 67 passed (64 + 3 new; one intermediate failure was the shipped-packs assertion above, fixed by the narrowing). faultRouting.test.ts + scenarioLibrary.test.ts + faultParameterContract.test.ts passed within a 4-file run (77 tests: 76 passed, 1 failed). npx tsc -b -> exit 0.
- BLOCKER for lead (out-of-scope file, needs owner wave): D:\OrbitDeck\src\web	ests\unit\scenarioLoader.test.ts:42-47 asserts the module-load snapshot SHIPPED_LIBRARY_DIAGNOSTICS equals [] (and length 0). With the warning wired, scenarioLibrary eager import now records inert-warning diagnostics for shipped packs that declare inert keys by design, so that exact assertion fails (1 test). It cannot be fixed inside this wave scope (tests/unit/scenarioLoader.test.ts is outside EDIT scope and editing it would need to preserve its no-validation-failure intent). Suggested owner fix: snapshot-filter to error-bearing records (d.errors.length > 0) and assert that filtered list equals [], mirroring the loader.test.ts narrowing; keep the length-0 probe on the filtered list. No other scoped suite failed.
- Unverified: full web suite not run (scoped gates per brief); scenarioLoader.test.ts suite red for the reason above (pre-existing assertion incompatible with the intended warning visibility, not a load-outcome change: all 10 shipped scenarios still compile and appear in SCENARIO_LIBRARY).
- Verdict: PARTIAL PASS — in-scope gates green (loader 67/67, faultRouting + scenarioLibrary + faultParameterContract green, tsc exit 0); one out-of-scope test needs its owner to apply the one-line snapshot filter. No pack load outcome changed. No commit/push.

### A4 snapshot follow-up — scenarioLoader shipped-library assertion narrowed to validation errors (2026-12-10)
- Area: A4 follow-up (owner fix for the BLOCKER recorded in the "A4 loader wiring" section above): narrow the module-load snapshot assertion in D:\OrbitDeck\src\web\tests\unit\scenarioLoader.test.ts from "no diagnostics at all" to "no shipped pack has validation ERRORS", preserving intent. Loader warnings are NOT suppressed; D:\OrbitDeck\src\web\src\scenarios\loader.ts untouched.
- Pre-check 1 (STOP condition): read scenarioLoader.test.ts lines 1-90 — snapshot assertion was as documented (`expect(SHIPPED_LIBRARY_DIAGNOSTICS).toEqual([])` + length 0 at former :45-47). Pre-check 2 (STOP condition): ran the suite pre-edit — 1 failed / 10 passed (exit 1); the 5 snapshot records were ./library/01_ADCS-RW-001.yaml, 02_EPS-BAT-002.yaml, 03_ADCS-ST-003.yaml, 05_EPS-SHED-005.yaml, 09_EPS-CELL-009.yaml, every one with errors: [] and a single fault/inert-parameter warning. Filtered (d.errors.length > 0) list is empty; no shipped record carries errors, so no real finding was filtered away.
- Change (only file): D:\OrbitDeck\src\web\tests\unit\scenarioLoader.test.ts. Added a local `shippedErrorDiagnostics` helper (filter d.errors.length > 0) with a comment recording why warnings are excluded and where warning visibility is pinned (src/scenarios/loader.test.ts A4 describe block; mirrors its W59 narrowing). The shipped-library case now asserts the filtered list equals [] / length 0 (test renamed to "no validation errors"). Added +1 executable sanity case: a synthetic error-bearing ScenarioDiagnostic appended to the snapshot makes the filtered [] / length-0 assertions throw, and the filtered list equals [synthetic] — the narrowed assertion cannot pass vacuously. No assertion deleted; the [] and length-0 probes survive on the filtered list.
- Evidence (sequential in D:\OrbitDeck\src\web): pre-edit `npx vitest run tests/unit/scenarioLoader.test.ts` -> 1 file, 1 failed | 10 passed (11), exit 1. Post-edit gates in order: (a) `npx vitest run tests/unit/scenarioLoader.test.ts src/scenarios/loader.test.ts` -> 2 files, 79 passed (scenarioLoader 12 = 11 + 1 new sanity case; loader 67), exit 0. (b) `npx tsc -b` -> exit 0.
- Unverified: full web suite not run (scoped gates per brief). Scoped git status/diff touches only this test file + this log append; loader.ts / faultRouting.ts untouched (no warning suppressed).
- Verdict: PASS — scenarioLoader suite green with the error-filtered assertion; a pack with a real validation error still fails it (synthetic case); loader wiring untouched; tsc -b exit 0. No commit/push.

### A4 loader wiring — commander verification (2026-12-10)
- Commander re-read the full diff (loader.ts + loader.test.ts, 113 insertions / 8 deletions) and re-ran gates sequentially in D:\OrbitDeck\src\web: `npx vitest run src/scenarios/loader.test.ts src/scenarios/faultRouting.test.ts tests/unit/scenarioLibrary.test.ts tests/unit/faultParameterContract.test.ts tests/unit/scenarioLoader.test.ts --no-file-parallelism` -> 5 files, 145 tests passed, exit 0; `npx tsc -b` -> exit 0.
- Wiring point: D:\OrbitDeck\src\web\src\scenarios\loader.ts:506-519, after K2-04 rejection (:496-504); warning recorded via recordDiagnostic with errors: [] + warnings: [inertProblem], code fault/inert-parameter; new exported ScenarioDiagnosticWarning (loader.ts:40-45) exposed as optional warnings? on ScenarioDiagnostic (:51). No return/exclusion — inert keys cross verbatim; load outcomes byte-identical.
- recordDiagnostic stop-condition check: ring cap 200 (drop-oldest) applies to retained records as for all diagnostics, but each warning is console-warned at emission (`[scenarioLoader] <source> warning (fault/inert-parameter): <message>`), so never dropped silently at record time.
- Out-of-scope blocker closed by a separate concurrent wave editing D:\OrbitDeck\src\web\tests\unit\scenarioLoader.test.ts (error-filtered snapshot + synthetic non-vacuous case, +36/-4); commander verified its diff and included it in the 145-test re-run above. No assertion weakened: []/length-0 probes survive on the error-filtered list, with a synthetic error record proving non-vacuity.
- Read-only respected: physicsEngine.ts untouched this wave (no diff); faultRouting.ts M is prior-wave uncommitted work, not edited here.
- Verdict: PASS — inert-key pack loads AND records fault/inert-parameter warning; no pack load outcome changed; suites + tsc green. No commit/push.

### AREA A1(b) CORRECTION — 2026-12-10 — whole-segment fallback tightening (commander-caught) ✅
- Gap (commander, verified against shipped GLB node tables): the original A1(b) section above (line 455) accepted an `isRwFallbackNode` that excluded only `*_HOUSING`. Both shipped GLBs (`satellite.glb` 436 nodes, `satellite-lod1.glb` 458 nodes) carry per slot `RW_N_HOUSING`, `RW_N_FIN`, `RW_N_FIN_SPOKE_1..8`, `RW_N_HUB`, `RW_N_HUB_BOLT_1..6`, `RW_N_CONNECTOR`, `RW_N_ISOLATOR_1..3` around the rotor. The `_HOUSING`-only predicate returned fallback=true for `RW_1_FIN`/`RW_1_HUB`/`RW_1_CONNECTOR`/`RW_1_ISOLATOR_1` etc., so `hasPerMeshMaterialState` returned TRUE for every shipped sub-part — private material clones instead of shared static ones. Discovery itself never fired (exact `RW_N` exists), but the clone/resource profile on the current asset changed, violating the byte-identical success condition. The 31-test green run did not catch it because the :301 pin lists only `RW_2_HOUSING`/`RW_20` — a coverage gap, not a run error (lead spot-check missed it too). The prior section is left unrewritten; this addendum records the correction.
- Corrected design: `isRwFallbackNode` is now WHOLE-SEGMENT (modelled on `dishReflectorNodeRank`): split the name on `/`, `\`, `.`; a segment qualifies only if it is EXACTLY `RW[_\-# ]?<slot>` (`RW1`, `RW-1`, `RW 1`, `RW#1`, `RW_1`, or that token as one path segment of `Bus/RW_1` / `RW_1.001`). ANY extra `_SEGMENT` after the slot token disqualifies the name, so no shipped sub-part family (`_HOUSING`/`_FIN`/`_SPOKE`/`_HUB`/`_BOLT`/`_CONNECTOR`/`_ISOLATOR`, or any `*_…` suffix) can qualify — no suffix denylist. Exact-name-first per-slot precedence unchanged; the five original fallback tests (`RW1`, `RW-2`, `RW 3`, `RW#4`, `Bus/RW_2`) pass unmodified in assertion.
- Tests-first RED (on the `_HOUSING`-only diff, before the predicate fix): added 3 pins — (a) `hasPerMeshMaterialState === false` for all shipped sub-part families across all four slots plus `RW_20` and `Bus/RW_1_HUB` (27 names); (b) sub-parts keep the shared static clone while exact `RW_2` wins; (c) sub-parts-only scene (`RW_2_FIN`, `RW_2_HUB`) leaves the slot undiscovered (null/null). Command (cwd `D:\OrbitDeck\src\web`): `npx vitest run tests/unit/gltfPipeline.test.ts` → exit 1, **3 failed | 31 passed (34)** — exactly the 3 new pins failed; all 31 prior tests stayed green unmodified.
- GREEN/gates (sequential in `D:\OrbitDeck\src\web`, post-tightening):
  - `npx vitest run tests/unit/gltfPipeline.test.ts` → **1 file, 34 tests passed**, exit 0 (31 prior + 3 new; original five fallback cases unmodified in assertion).
  - `npx vitest run src/components/3d/satelliteModelFrameContract.test.ts` → **1 file, 34 tests passed**, exit 0.
  - `npx vitest run tests/unit/w104ContractParity.test.ts` → **1 file, 3 tests passed**, exit 0.
  - `npx tsc -p tsconfig.tests.json --noEmit` → exit 0, no diagnostics.
  - Adjacent importers re-verified by grep for `satelliteGltfPipeline` in `src/` + `tests/`: only `tests/unit/gltfPipeline.test.ts`, `src/components/3d/satelliteModelFrameContract.test.ts`, and the non-test `SatelliteModelGLTF.tsx` (read-only).
- Change (2 code files, additive): `D:\OrbitDeck\src\web\src\components\3d\satelliteGltfPipeline.ts` — whole-segment `isRwFallbackNode` rewrite + corrected doc comments (helper header and `hasPerMeshMaterialState` arm; no remaining `_HOUSING`-only claim, `Bus/RW_1_HUB` now genuinely excluded); `D:\OrbitDeck\src\web\tests\unit\gltfPipeline.test.ts` — 3 new pins appended in the `A1(b)` describe. Exact-name discovery lines unchanged.
- Verdict: PASS — shipped behaviour byte-identical by construction AND by pin (every shipped sub-part family now asserted non-stateful; sub-parts-only scenes leave slots undiscovered); fallback still works for whole-segment rotor variants. No forbidden files touched (no `.glb`/`.onnx`, no `Satellite3DViewerR3F.tsx`, no proceduralTextures, no `SatelliteModelGLTF.tsx`, no A2–A6 files); no commit/push; the 31 prior tests green unmodified in assertion.
- Unverified: full web suite + browser render not run (scoped gates per brief); fallback on a real non-exact GLB not exercised (no such asset in tree — synthetic scenes only).
- Next: none for (b); A1 remaining seeds are (a) `disposeTextureCache` (product decision, ticketed) and procedural↔GLB parity drift.

### AREA A2 — 2026-12-10 — orbit-model consumer audit: clean, zero edits ✅ (2 tickets)
- Signal: seeded item after passLut delegation — "audit remaining orbit-model
  consumers for fabricated markers". Enumerated by grep: every importer of
  orbitalGeometry/passLut/groundTrack/mccTrack/groundPassPlanner and every
  renderer of PassRow/nextPassInSeconds/isInPass (20 consumers adjudicated:
  OrbitGroundTrackMap dot/footprint/polyline/badge/table, GroundTrackWall
  crosshair/track/footprint/projection, PassLutTable + its 4 feeders
  (ConsoleLayout/VideoWall/MissionTimeline/panelSampling), timelineMath bars,
  MissionHeader countdown, CampaignRunner log line, groundPassPlanner,
  saraswatiToolUseService future_position/next_gs_pass, and read-only 3D
  consumers GroundStationCones/Beams + OrbitalMotionRig + fleet view).
- Precedent (pattern any fix must match): period≤0 invented-track honesty —
  `src/web/src/components/console/groundTrackPolyline.ts:81-95` returns ''
  instead of substituting 95.2 min; mirror `src/web/src/utils/mccTrack.ts:101-115`;
  pinned `groundTrackProjection.test.ts:215-234`, `mccTrack.test.ts:127-135`.
  Commander spot-read both precedent and map guards (`OrbitGroundTrackMap.tsx:43-52`
  hasPositionFix both-finite, else literal NO POSITION FIX).
- Verdicts: 18 honest/unreachable (marker suppressed, NO DATA/AWAITING TRACK
  faces, or `??`-only altitude so NaN yields zero passes — all pass-LUT feeders
  pass raw altitudeKm since F1). Zero edits this wave: no fabricated marker
  in an editable file. Two tickets, both in forbidden/lead-only files:
  (1) Compact GroundTrackWall footprint from substituted altitude —
  `GroundTrackWall.tsx:137-138` (`hasAltitude ? altitudeKm :
  WALL_DEFAULT_ALTITUDE_KM` = DEFAULT_LEO 550, `groundWallMath.ts:340`);
  non-compact header honestly says "Reference altitude" (`:255`, commander
  spot-read), but BOTH live compact callers render compact and drop it:
  `ConsoleLayout.tsx:391-399` and `panelRegistry.ts:200` (compact:true, raw
  `state.altitudeKm`). Scenario: any frame with altitudeKm non-finite/≤0
  draws a 550 km footprint ring and lights stations "in view" with no
  on-screen signal. UNREACHABLE live today (models seed 505–630 km,
  `physicsEngine.ts:479`; SGP4 altitude finiteness-gated
  `orbitPropagator.ts:116-121`; only degenerate feed is
  `twinStore.overrideState`, no live caller) but contractually fabricated;
  currently blessed by pinned `GroundTrackWall.test.tsx:129-145` — needs a
  lead decision to suppress footprint/lighting in compact mode when
  `!hasAltitude`, matching the row-2 empty-polyline precedent.
  (2) Countdown-driven "in pass" markers disagree with geometry (commander
  spot-read `physicsEngine.ts:1220-1292`): `isInPass` is a pure elapsed-time
  rehearsal clock (`groundStationSeed.ts:54-80` seed +
  `physicsEngine.ts:1244-1250` countdown expiry; engine admits at `:1267-1269`
  "isInPass stays countdown-driven on purpose… never overrides the pass
  model"), while elevation is recomputed honestly each tick (`:1255-1266`)
  and RF `linkUp` already ANDs `elevationDeg >= minElevationDeg` (`:1284`).
  Renderers trusting the countdown: station ring lit "in pass"
  (`OrbitGroundTrackMap.tsx:227-236`), table IN PASS/Pass in ~Xm (`:346-368`),
  header `(AOS Ns)`/`PASS Ns LEFT`/LINK LIVE (`MissionHeader.tsx:191-200`).
  Scenario t≈700 s: Santiago countdown expires → ring lit, IN PASS (AOS),
  PASS 590s LEFT while recomputed elevation is negative (far side of Earth).
  Ticketed to twin lead (lead-only `physicsEngine.ts`): derive display pass
  state from elevation, or label "scheduled window". Fold-in: `MissionHeader.tsx:200`
  would print `AOS NaNs` on a NaN countdown (only via overrideState).
- Evidence (fleet-commander re-ran, sequential in `D:\OrbitDeck\src\web`):
  `npx vitest run src/utils/passLut.test.ts src/utils/orbitalGeometry.test.ts
  src/utils/groundTrack.test.ts tests/unit/orbitalGeometry.test.ts` →
  **4 files, 44 tests passed**, exit 0 (identical to A2 passLut baseline);
  broader scoped set `npx vitest run OrbitGroundTrackMap.test.tsx/.ts
  groundTrackProjection GroundTrackWall PassLutTable panelSampling
  ConsoleLayoutAltitude mccTrack groundPassPlanner` →
  **9 files, 163 tests passed**, exit 0; `npx tsc -b` → exit 0.
  Math diffstat unchanged vs wave-start baseline (orbitalGeometry 22,
  passLut 56 — prior-wave dirt from the passLut delegation wave, untouched):
  `git diff --stat` = 2 files, 36 insertions, 42 deletions, identical to the
  pre-audit reading. Zero files edited by this wave; no commit/push.
- Unverified: full web suite + `npm run build` not run (scoped gates per
  brief); 3D-folder consumers adjudicated read-only under A1 live-wave and
  not re-proved against A1 in-flight changes; remaining table rows rest on
  worker citations + the green pinned suites above (commander spot-read the
  precedent, Ticket-1 mechanism + both compact callers, and Ticket-2 engine
  block directly).
- Next: twin lead dispositions Ticket-2 (geometry-derived display pass
  state); lead decides Ticket-1 wall altitude contract (suppress vs label
  in compact mode, reversing the `GroundTrackWall.test.tsx:129-145` pin).

### Loop tick — 2026-12-10d — no launches (9 live)
- A6 parser sweep, A4 engine-clear, A5 caption drift airborne (+ A4 snapshot commander wrapping; fixes already principal-verified). A1(b) correction + A2 audit principal-verified. Queued for next free slots: A2 Ticket-1 compact-wall altitude contract (platform lead), A2 Ticket-2 isInPass geometry (twin lead, after engine-clear wave), queue #14 commandVocabulary 9→12 comment (platform lead), queue #10 dead-handler batch, queue #13 ML nominal seeds.

### A6 BUG-4-class parser-guard sweep — 2026-12-10 — one defect fixed, rest clean
- Scope: every parser under `D:\OrbitDeck\src\server\src\streams\` (exactly 2 files: `spaceWeatherParser.ts`, `liveStreams.ts`) plus their suites. Pre-existing dirty hunks distinguished: Iteration-1 BUG-4 `parseKpLatest` guard (`spaceWeatherParser.ts:121-131` vs HEAD) + its `streams.test.ts` tripwire rewrite were already in the tree and were NOT re-touched; this wave adds only the `parseXrayLatest` fallback below. `liveStreams.ts` + the five other suites were clean vs HEAD before and after.
- FIXED (1): `parseXrayLatest` (`spaceWeatherParser.ts:160`) used `toFiniteNumber(obj.flux ?? obj.observed_flux)` — `??` falls back only on null/undefined, so a present-but-unusable primary (`flux:'n/a'`, a shape the suite documents at `streams.test.ts:193` and `liveStreams.test.ts:120` feeds the pollers) shadowed a measured `observed_flux` and answered null. The sibling pollers select `typeof r.flux === 'number' ? r.flux : r.observed_flux` (`liveStreams.ts:195,247`), so the two readers disagreed on the same feed. Fix: `primary = toFiniteNumber(obj.flux); val = primary ?? toFiniteNumber(obj.observed_flux)` — fallback fires on any non-numeric primary; genuinely-unusable still null (honest, no fabrication).
- RED-first: new `streams.test.ts` case "A6 sweep: falls back to observed_flux when flux is present but non-numeric" — pre-fix `npx vitest run --no-file-parallelism tests/streams.test.ts` exit 1, 1 failed | 46 passed: `AssertionError: expected null to deeply equal { fluxClass: 'C', fluxMagnitude: 0.000005 }` at `streams.test.ts:198`.
- GREEN/gates (sequential in `D:\OrbitDeck\src\server`): baseline 6 suites = 82 passed; post-fix `npx vitest run --no-file-parallelism tests/streams.test.ts tests/liveStreams.test.ts tests/liveStreamsHardening.test.ts tests/streamsTleMergeDefect.test.ts tests/streamsTleFleetDrift.test.ts tests/spaceweatherFreshness.test.ts` -> 6 files, 83 passed (82 + 1 new), exit 0. `npx tsc --noEmit` -> exit 0.
- Clean (evidence in sweep table of worker report): `parseKpLatest` (form-aware, untouched), `parseKpRows`, `classifyXray`, `toFiniteNumber`/`toKpNumber`/`readKpCell`/`readTimeTag`, `classifyStreamError`, `finiteNumberOrNull`, `pollKp`/`pollXray`/`pollF107` (length guards `>0` + post-filter `>0` are honest empties, single-sample accepted), `pollSolarWind` (never drops rows; null preserved), `pollTles` triplet stride (`i+2 < lines.length+1` + optional startsWith; bare 2-line form accepted), `toTleEntry`, `pollSatnogsTle` envelope, `pollIssPosition`, `pollN2yoTle`, `getStreamData`/`withFreshness` (cache only set non-empty). needs-data (not loosened): `pollTles` stride assumes exactly 3 lines per TLE — a 3LE / comment / blank-line interleaving would misalign, but no feed/doc/test evidence for such a body exists (CelesTrak FORMAT=TLE documented triplet at `liveStreams.ts:282`; siblings `pollN2yoTle`/`toTleEntry` need only the pair).
- Verdict: PASS — one proven BUG-4-class defect fixed form-aware with RED->GREEN; all other parsers adjudicated clean or needs-data with path:line evidence; no test weakened/deleted; no commit/push.
- Correction to the A6 bullet above (same wave, append-only): `pollTles` (`liveStreams.ts:283-286`) does NOT accept a bare 2-line body — at `lines.length===2` the loop is entered but `line2=lines[2]` is `undefined`, so nothing is pushed. That is the documented CelesTrak FORMAT=TLE triplet expectation (`liveStreams.ts:282`; corroborated read-only by `server.ts:1583` requiring `lines.length>=3`), so it is not a proven defect; the needs-data verdict stands (no evidence any polled CelesTrak body omits the name line, and pair-only feeds use `toTleEntry`/`pollN2yoTle` find-parsing instead).

### Principal note — 2026-12-10 — boot fallback shows stock Vite template artwork (ticketed)
- User screenshot of the preview pane at `http://localhost:5173/?view=3d` showed the stock Vite "Get started" hero. Verified live by principal: page title is OrbitDeck's, DOM contains zero template text (`viteText: false`), the full Mission Console renders with live telemetry, and the entry files (index.html, main.tsx) are OrbitDeck's. Root cause is the pre-mount/boot-fallback surface rendering Vite-starter artwork (no app-code or public/ matches for the template strings — locate the fallback component; the 502 stream retries show the boot window is long when the session server is down, making the fallback frame likely to be seen). Ticket: replace the boot fallback artwork with an OrbitDeck-branded loading state (small platform wave; entry surface only). Related: the session server behind the Vite proxy is currently down (ECONNREFUSED on /api/streams/live + /api/spaceweather → 502 storm); console works offline-first regardless.

### A5/#9 literal-caption drift batch — 2026-12-10 — 2 bound, 1 authority conflict ticketed, rest already correct / no constant
- Scope: `InstructorControlPanel.tsx`, `FmecaMappingModal.tsx` (+ `src/web/src/data/fmecaMapping.ts`), `FlightOpsRulebookModal.tsx`, `SimulinkModelViewerModal.tsx`. Pre-existing dirty hunks captured before editing (`git diff` per file): InstructorControlPanel 128 lines restyle, FmecaMappingModal 373 lines brief-restyled rewrite (test untracked-new), FlightOpsRulebookModal 238 lines restyle (+test 4), SimulinkModelViewerModal 233 lines restyle (+test 10), fmecaMapping.ts 41 lines (header reword + `formatFmecaCoverageNotes`). This wave added only the two one-line hunks below on top; verified isolated via post-edit `git diff` grep.
- BOUND (2):
  1. `FmecaMappingModal.tsx:207` "The seven fault models the twin implements today." (value-correct today: `SUPPORTED_FAULT_TYPES`/`SHIPPED_FAULTS` = 7 entries, `src/shared/faultNames.ts:26-34`, `src/web/src/data/fmecaMapping.ts:179`) -> `The {SHIPPED_FAULTS.length} fault models the twin implements today.` Renders "7" today (unchanged value), auto-tracks the vocabulary. New test pins it: `FmecaMappingModal.test.tsx` "states the shipped fault count from the shared vocabulary, not a hardcoded word" (RED pre-fix: expected '7 fault models', received 'seven').
  2. `SimulinkModelViewerModal.tsx:224` hardcoded nominal "0.38 - 0.45 A" -> `{FOD_THRESHOLDS.adcs.rwCurrent.nominalMinAmps.toFixed(2)} - {nominalMaxAmps.toFixed(2)} A` (`src/shared/fodThresholds.ts:23-24` = 0.35/0.45). The 0.38 low end is the RW-2 seed current (`physicsEngine.ts:504,1341`), not the published nominal band — corrected to the shared band. New test pins it: `SimulinkModelViewerModal.test.tsx` "states the RW motor nominal band from the shared FOD constants" (RED pre-fix: expected 0.35, received 0.38).
- AUTHORITY CONFLICT — NOT EDITED, ticketed for platform/twin leads: `InstructorControlPanel.tsx:304` "Drags the regulated bus below its 24 V redline" matches the channel strip + engine alarm gate (`channelCatalog.ts:39` eps-bus-v redlineLow 24; `physicsEngine.ts:1535-1539` `busVoltageV < 24` comment "24 V is the eps-bus-v channel's published redlineLow") but contradicts the shared FOD constant `FOD_THRESHOLDS.eps.bus.criticalV = 24.5` (`src/shared/fodThresholds.ts:45`) which the rulebook (`FlightOpsRulebookModal.tsx:70`) and Simulink table (`SimulinkModelViewerModal.tsx:246`) render, and which no engine code reads (grep: persistenceSec/criticalV consumers are tests + those two captions only). Binding the caption to 24.5 would make it lie about the alarm the injection actually raises; binding to the channel 24 would bless the rulebook's 24.5 as wrong. Leads must pick one authority (shared 24.5 vs engine/channel 24) and rewire the loser; caption left byte-identical meanwhile.
- Already correct / no constant (no edit): Rulebook triggers — FOD-ADCS-01 (`FlightOpsRulebookModal.tsx:40`), FOD-EPS-01 (`:58`), FOD-EPS-02 (`:70`), FOD-PROP-01 (`:81`) all read shared constants; FOD-ADCS-02 (`:49` Tracked_Stars<3/>3s), FOD-THERMAL-01/02 (`:93,:102`), FOD-COMMS-01/02 (`:111,:120`) have NO shared/engine constant (grep `src/shared/*` + `physicsEngine.ts`: no payload-thermal, Eb/N0, boresight, or star-count gate) -> verdict 'no constant exists -> ticketed' (do not invent one here). Simulink rows — anomaly tiers already read `THRESHOLDS.rw2Current.critAmps` (`:225`), `eps.batteryCell` (`:238-239`), `eps.bus.criticalV` (`:246`); literals `0.011` (`:231`, = `rw2Friction.baseline` `fodThresholds.ts:16`, value-correct, left: no test pins it and binding is optional churn), `> 0.050 (Stall)` (`:232`), `28.0 ± 0.5 V` (`:245`, = bus nominalMinV 27.5/nominalMaxV 28.5 `fodThresholds.ts:43-44` expressed as 28.0±0.5, value-correct), `30.0 dBm (1.0 W)` / `< 20.0 dBm` (`:252-253`) have no shared counterpart — the file's own W60 comment (`:203-208`) + its test (`SimulinkModelViewerModal.test.tsx:24-30`) record 0.050/20.0 dBm deliberately illustrative -> verdict 'deliberate product string' per brief rule (c). Instructor `24 V` see conflict above; its EPS cell-temp caption (`:234`) already reads `EPS_CELL.emergencyTempC`. `fmecaMapping.ts:9` "seven fault models" is a code comment, not rendered copy — left, noted.
- ROUTED #14 (report-only, ticket for its lead owner `platform-division-lead`): exact path `D:\OrbitDeck\src\shared\commandVocabulary.ts` (NOT under web/src — `@shared/commandVocabulary`, imported as `@shared/commandVocabulary` by web+server). Verbatim at `:32-36`: "The vocabulary / is now 9 commands — this B06 entry plus the S7 (W56) promotion of / EPS_ENABLE_EMERGENCY_SHEDDING below; every promoted entry carries a voice / phrase so the keyboard, voice and terminal surfaces stay in lockstep. / (commandVocabularyDepth.test.ts pins the count at 9.)" — FLIGHT_COMMANDS at `:38-77` actually lists 12 entries (incl. COMMS_REACQUIRE_SIGNAL `:67`, EPS_RESTORE_BUS_SEGMENT `:71`, EPS_CYCLE_SENSOR_RAIL `:76`, added after the comment). Suggested fix for owner: update comment + pin to 12 (or drop the count). DO NOT edit from this wave.
- Gates (sequential in `D:\OrbitDeck\src\web`): RED-first pair above (2 failed | 17 skipped, expected) -> `npx vitest run src/components/adoption/FmecaMappingModal.test.tsx src/components/mathworks/SimulinkModelViewerModal.test.tsx src/components/fod/FlightOpsRulebookModal.test.tsx src/components/fod/FlightOpsRulebookModal.w68.test.tsx src/components/instructor/InstructorControlPanel.test.tsx` -> 5 files, 52 passed, exit 0; `npx tsc -b` -> exit 0. No full-suite run (per brief). Post-change grep: `seven` gone from FmecaMappingModal.tsx (only `{SHIPPED_FAULTS.length}` remains, `:207`); `0.38` gone from SimulinkModelViewerModal.tsx (test-file header comment still quotes the old bytes); `24 V redline` remains only as the ticketed conflict (unchanged by design).
- Verdict: PASS for the two proven bindings; #9 voltage item BLOCKED on lead authority decision (conflict ticketed, caption untouched). No shared constant, physicsEngine, lead-only, or other-wave file edited; no test weakened/deleted; no commit/push.

### Rotation tick — A4 — 2026-12-10 — engine-clear ticket landed: alarms reach `cleared` live ✅ (voice half ticketed)
- Landed A3's A04 MAJOR-M6 engine ticket (alarmLogic.ts:282-353). Ticket's 8-id fault→alarm map re-grepped FRESH in the current tree before patching: all triggerAlarmIfNotExists sites matched the ticket exactly (RW-2 warn/critical :1384/:1349, cell-2 warn/critical :1428/:1420, st1_loss :1445, prop_overpressure_warn :1475, comms_link_critical :1516, eps_bus_undervoltage :1542, eps_sensor_rail_dropout :1584); the only addAlarm sites are the two faultless spare-switch events (:932-933, ids alarm_<n>_<seq>) — NO missed trigger site; map covers every id.
- Change (lead-owned engine edited personally by twin-division-lead; one physics-worker drafted the RED sim suite):
  - `D:\OrbitDeck\src\web\src\sim\physicsEngine.ts` (+46/-1): `FAULT_ALARM_IDS` map beside the alarms field (~:207) documenting the faultless policy (never auto-clear: operator-action events, not fault symptoms); `clearFault` sets cleared=true on the fault's mapped alarms beside activeFaults.delete (cleared ONLY, acknowledged never forced); `clearAllFaults` marks the same and NO LONGER wipes `this.alarms = []`.
  - Retention seam = ENGINE-SIDE, no twinStore edit needed: run boundaries still start empty because they never route through clearAllFaults — setSpacecraftModel (:431-433) and restoreCheckpoint (:1961) reset this.alarms=[] themselves; twinStore handleSelectSpacecraft commits alarms:[] (:770), and the scenario switch calls transport.clearAllFaults (:831) then resetSpokenAlarms (:838) with the next snapshot carrying the engine's retained-but-cleared list while the panel already reads OFF/NOMINAL and history emits CLEAR. transport failover reseed (twinTransport.ts:705-710) already feeds alarms back via setAlarms after restoreCheckpoint — unaffected.
  - `D:\OrbitDeck\src\web\src\sim\alarmClearOnFaultClear.test.ts` (NEW, worker-written, lead-verified): 14 tests — per-fault clear ×7 (cleared=true, ack untouched, retained), clearAll retention ×2, run-reset emptiness ×2 (passes pre+post by design), re-raise-after-clear, command-handler clear (ADCS_SWITCH_WHEEL_SPARE), faultless-never-clear. RED pre-fix: 12 failed | 2 passed/14, exit 1 (cleared stayed false; wipe erased entries) → GREEN post-fix 14/14, exit 0.
  - `D:\OrbitDeck\src\web\src\components\mcc\alarmLogic.test.ts` — PINNED case rewritten (REQUIRED, strictly stronger): synthetic panel-contract case retained verbatim; PINNED-bug case replaced by a LIVE case driving a REAL SatelliteDigitalTwin (inject STAR_TRACKER_LOCK_LOSS → st1_loss raises FLASH → acknowledge → STEADY → clearFault → engine-set cleared=true → OFF/NOMINAL; then re-raise + ADCS_RESET_STAR_TRACKER command-handler clear → both entries cleared, panel OFF). No assertion deleted; the old pin's STEADY/OFF/epoch probes survive in live form. RED evidence: the worker's same-behaviour sim suite above (12F/2P pre-fix) + the live case asserts engine-written cleared which pre-fix was always false.
  - `alarmLogic.ts` debt note: LEFT for a docs pass (read-only this wave; the note's ticket text is now historical — its "Pinned by..." pointer at :352 should be updated by the docs owner to name the landed engine hunks; not edited here to keep this wave's engine+test scope clean).
  - VOICE HALF — TICKETED (not landed): `D:\OrbitDeck\src\web\src\services\voiceIOService.ts` observeAlarms (:203-212) is NOT twin-owned (platform division); a same-run re-raise after clear would stay in spokenAlarmIds and never re-announce. Precise patch for the platform lead: in the loop at :208-212, before the has() check, release ids sighted cleared — e.g. `for (const alarm of alarms) if (alarm.cleared) this.spokenAlarmIds.delete(alarm.id);` (2-3 lines at :207 area) so a later uncleared sighting of the same stable id is spoken again; run boundaries already reset via resetSpokenAlarms (:238). Engine half is live, so this is now a one-spot consumer fix, not a blocker for STEADY → OFF.
- Gates (sequential in `D:\OrbitDeck\src\web`): alarmClearOnFaultClear 14/14 exit 0; alarmLogic 23/23 exit 0; sibling sim (physicsEngine/healthPenaltyTruth/recoveryTailRestore/rw2DebounceWindow/starTrackerRecovery/propulsionRecovery/checkpointContract) 59/59 exit 0; MCC siblings (alarmHistory/MasterAlarmPanel/AlarmHistoryModal) 64/64 exit 0; `npx tsc -b` exit 0. Pre-edit dirty check: physicsEngine.ts clean; twinStore.ts dirty only in a disjoint scoring hunk (~:1104, untouched — NO twinStore edit made); alarmLogic.ts/.test.ts dirt is the A3 ticket itself.
- Unverified: full web suite not run (scoped gates per brief); live browser STEADY → OFF not eyeballed (covered by the live-engine characterization case); voice re-announce until the ticketed consumer patch lands; retained-list growth is bounded by fault episodes (cleared entries retained mid-run; reset wipes at boundaries).
- Verdict: PASS — inject → raise → clearFault (incl. via command handler) → cleared=true live, panel STEADY → OFF, run reset still empty, re-raise creates a fresh uncleared entry; voice half ticketed precisely; no test weakened. No commit/push.

### Loop tick — 2026-12-10e — no launches (12 live, productization surge)
- Six waves airborne: boot-fallback brand fix, A2 compact-wall suppression, product hero clarity, guided first drill, explainer/README, voice-release ticket. Over the ≤10 budget; zero launches. Verified banked this session: A4 engine-clear (principal re-run 101/101 + tsc -b 0; wipes only at reset paths :451/:2005), A5 captions (52/52), A6 parser sweep (83/83), A1 RW correction (71/71). Queued: A2 Ticket-2 isInPass (twin lead), queue #14 commandVocabulary 9→12 (platform lead), 24 V vs 24.5 V authority decision, queue #10 dead handlers, #13 ML seeds, alarmLogic.ts:352 debt-note pointer refresh.

### Voice half landed — 2026-12-10 — observeAlarms releases a cleared alarm id so same-run re-raise re-announces
- Scope: the consumer-side ticket from the engine-clear entry above (`HARDENING-LOOP-LOG.md:640`, VOICE HALF — TICKETED). Edited only `D:\OrbitDeck\src\web\src\services\voiceIOService.ts` (observeAlarms seam) and the existing observeAlarms suite; the service's other suites were run-only. No lead-owned file touched (physicsEngine/alarmLogic read-only, alarm suites run-only).
- Shape verified before patching (no divergence): `voiceIOService.ts:203-212` was `has() continue → add() → if (acknowledged || cleared) continue → speakAlarm`. The naive pre-loop release was therefore insufficient (the cleared tick re-added the id); the patch puts the cleared branch inside the loop BEFORE has/add.
- Change `D:\OrbitDeck\src\web\src\services\voiceIOService.ts:208-216`: a cleared sighting now `spokenAlarmIds.delete(alarm.id)` and `continue`s (never re-added, never spoken); the `|| alarm.cleared` term leaves the later guard, which now reads `if (alarm.acknowledged) continue;` — acked uncleared add-and-skip semantics unchanged, >400 bounding block and `resetSpokenAlarms()` untouched.
- Tests `D:\OrbitDeck\src\web\tests\unit\voiceIO.test.ts` (the suite that already owns observeAlarms; `makeAlarm` gained an explicit `cleared` param, existing cases byte-unchanged): 3 added — (1) cleared sighting releases the id → same-run re-raise spoken again; (2) a cleared sighting itself never spoken; (3) an ack-first sighting still mutes a later uncleared sighting of the same id (ack semantics pinned). Cases 2-3 pass pre- and post-patch by design; case 2 follows existing convention and is not claimed as a RED proof, and case 3 pins pre-existing ack behaviour (not new evidence for the release).
- RED → GREEN: RED `npx vitest run tests/unit/voiceIO.test.ts` pre-patch -> 1 failed | 25 passed (26), exit 1 — "a cleared sighting releases the id…" (`speak` called 1 time, expected 2). GREEN post-patch `npx vitest run tests/unit/voiceIO.test.ts src/services/voiceIOService.test.ts src/services/voiceIOOwnedUtterances.test.ts` -> 3 files, 43 passed (43), exit 0; `npx vitest run src/components/mcc/alarmLogic.test.ts src/sim/alarmClearOnFaultClear.test.ts` -> 2 files, 37 passed (37), exit 0; `npx tsc -b` -> exit 0. All gates sequential in `D:\OrbitDeck\src\web`. Diff verified directly via `git diff` on both edited files (scoped hunks only).
- Unverified: full web suite not run (scoped gates per brief); no real browser speechSynthesis eyeball (jsdom stub harness, matching the existing suite). Note: the existing stub's utterance lacks `addEventListener`, so speakAlarm logs one caught "utterance failed" console warning on stderr — pre-existing harness noise, not a failure.
- Verdict: PASS — clear → re-raise in the same run announces again; repeated uncleared sightings still spoken once; run-boundary reset unchanged. No commit/push.


### Boot fallback — 2026-12-10 — STOP: no template artwork in current app code (commander-verified, zero edits)
- Wave: platform-division-lead → 1 web-console-worker, briefed to find the Vite-starter artwork by evidence before editing. Worker hit the STOP condition; lead independently confirmed and reported zero edits. Commander re-verified personally (reads/greps below) before accepting.
- Where it lived: NOWHERE reachable in current source. `D:\OrbitDeck\src\web\index.html:12` is `<div id="root"></div>` — empty on disk, in HEAD, and in the dirty working copy (dirty hunk is only title/description/theme-color lines 7-9, other-wave landing copy). `D:\OrbitDeck\src\web\src\main.tsx:18` top-level-awaits `loadSpacecraftProfile()` before `createRoot` at `:20` — so the slow-boot window paints a blank body, not artwork. Commander grep `vite\.svg|react\.svg|hero\.png|Get started|Vite \+ React` over `D:\OrbitDeck\src\web` → only hit is prose `D:\OrbitDeck\src\web\README.md:4` ("Vite + React 19 + …"). `D:\OrbitDeck\src\web\src\App.tsx:103` `ViewLoading` + Suspense fallbacks at `:433,447,455,463` all render OrbitDeck copy ("Opening mission control…"); `D:\OrbitDeck\src\web\src\components\ErrorBoundary.tsx:49,54` renders the OrbitDeck wordmark + "The workspace stopped" (no dedicated ErrorBoundary test file exists — glob empty).
- Only template artwork on disk: three unreferenced orphans `D:\OrbitDeck\src\web\src\assets\vite.svg` (8709 B), `react.svg` (4126 B), `hero.png` (13057 B) — zero references in `src/`, and `git log --all -S "hero.png"` / `-S "Get started"` over `src/web` both empty (commander re-ran). Worker live network log (486 requests) showed zero template-asset requests, session-server 502s only.
- Mechanism conclusion: the screenshot frame cannot have been painted by current source, `dist`, or the current dev server on 5173 — most plausibly a stale preview-pane frame from outside editable app code. Per the binding STOP condition, NO edit was made, and per that same instruction no log-awaited fix was invented. Gates not run: no code changed, so `tsc -b`/vitest would only measure other waves' in-flight dirt (index.html/App.tsx/ErrorBoundary.tsx dirty from concurrent waves, untouched here).
- Residual gap (honest, needs principal word — NEW micro-wave, index.html IS in scope for it): clause "slow boot shows OrbitDeck loading state" is NOT met — slow boot shows a BLANK page because there is no `#root` fallback at all. Follow-up option (a): add a defensive OrbitDeck `#root` loading state in `D:\OrbitDeck\src\web\index.html` (React replaces on mount; zero boot-semantics impact). Option (b): accept STOP as closure. Deleting the 3 orphan assets is safe cleanup but outside this wave's scope.
- Verdict: STOP accepted — zero files edited, zero commits/pushes, tree dirt unchanged (pre-existing other-wave hunks only). Next: principal picks (a) or (b).

### Docs truth — 2026-12-10 — README opening + builder one-pager plain-English explainer (docs only, no tests)
- Scope: README.md opening only (title through the gateway paragraph, before ## The problem); docs/builder-one-pager.md top sections only (new Who / What-you-do / differentiator blocks before ## What you can try). No other file edited. No docs/WHAT-IS-ORBITDECK.md created: the builder one-pager already carried the explainer skeleton, so the two-minute explainer lives there (one home). README.md below the opening is byte-unchanged by this wave; docs/startup-strategy.md read-only.
- Baseline (before edits, captured): git -C D:/OrbitDeck status --porcelain -- README.md docs/builder-one-pager.md docs/startup-strategy.md docs/COMPLETE-CODEBASE-MAP-2026-12-10.md AGENT_FLEET.md FLEET_OPS.md GRAND_FLEET.md docs/HARDENING-LOOP-LOG.md -> M README.md, M docs/builder-one-pager.md, M docs/startup-strategy.md, ?? docs/COMPLETE-CODEBASE-MAP-2026-12-10.md, ?? docs/HARDENING-LOOP-LOG.md. git -C D:/OrbitDeck diff --stat -- README.md docs/builder-one-pager.md docs/startup-strategy.md -> README.md 49 lines changed, builder-one-pager 142, startup-strategy 549 (275 insertions, 465 deletions total across three). docs/WHAT-IS-ORBITDECK.md did not exist before this wave and still does not (explainer home = fixed builder one-pager).
- What it is (one sentence): CubeSat/small-satellite teams rehearse fault recovery before launch in a browser; run a simulated failure, work the recovery procedure, review the scored debrief; nothing commanded on a real spacecraft. Sources: README.md before-opening lines 3-6; builder-one-pager.md before lines 5-8; startup-strategy.md:14-16; map COMPLETE-CODEBASE-MAP-2026-12-10.md:16-20 (four surfaces, one physics truth) + lines 23-26 (C++ twin reference).
- Who (three audiences, one line each): university CubeSat lab; pre-launch smallsat startup; mission integrator/institution (later discovery, not current pipeline). Sources: startup-strategy.md:52-62; builder-one-pager.md before lines 10-12.
- How (3-step loop): pick a modeled fault/scenario, then work the procedure at the console, then review the scored debrief. Sources: startup-strategy.md:14-16,31-32,64-65,202-204; builder-one-pager.md before lines 18-20 (Run and debrief row).
- Different (one line, no hype): one physics model behind web console, server, C++ twin and Unity viewer; C++ is a reference re-implementation, full JS/C++ parity not claimed. Sources: map lines 16-26; README.md before lines 159-170 + 259-262 + 340 (parity descoped/red-by-design). Seven fault models: src/shared/faultNames.ts:26-34 via map line 41; names startup-strategy.md:29.
- Not: not flight software, not a mission control system, not a flatsat/hardware/V and V substitute; training/rehearsal only. Sources: builder-one-pager.md before lines 22-24; startup-strategy.md:17-19,202-204; README.md before lines 52-54.
- Where to start: two-minute explainer = docs/builder-one-pager.md; run = Quickstart (dev) README.md before line 274 (terminal commands lines 279-290) then Run a sample drill (before lines 8-10); pilot scope = /#pilot Check fault coverage (before lines 11-14) plus docs/startup-launch.md and docs/startup-demo.md (both exist on disk). Instructor rooms need gateway; local debrief is not a stored record; signed export verifies hash/issuance not flight readiness (before lines 16-18; startup-strategy.md:36-48).
- Grep proof (new hunks, no invented specifics): grep over the new README opening and one-pager additions for dollar amounts, percentages, SOC/ISO/FedRAMP/CE compliance claims and customer names returned no matches in the added text (existing below-opening references untouched and not part of this wave). No prices, percentages, compliance claims, or customer names added; pricing left exactly as already written in the one-pager Records and pricing section.
- Gate: no tests apply to docs — gate is diff scope + claims trace only. No tsc/vitest/build run (per brief). Post-edit proof: git -C D:/OrbitDeck diff -- README.md docs/builder-one-pager.md docs/WHAT-IS-ORBITDECK.md docs/HARDENING-LOOP-LOG.md (untracked WHAT-IS/HARDENING files do not show in diff; status + content reported instead) plus scoped status/diffstat re-captured in the worker report. No commit/push.
- Verdict: stranger reading README top + builder one-pager can answer what/who/how/different/not/where-to-start without code; zero untraceable claims; README below-opening untouched.

### Loop tick — 2026-12-10f — no launches (9 live)
- Hero clarity, guided first drill, voice-release, root-loading waves airborne. A2 Ticket-1 fix complete in worktree (agent-a3add977c31a99912), port blocked on GroundTrackWall restyle dirt — re-dispatch when that file frees. Explainer commander PASS matches principal verification; queued follow-up: re-check one-pager ₹ lines vs src/shared/commercial.ts. Other queued: A2 Ticket-2 isInPass (twin lead), queue #14 commandVocabulary 9→12 (platform lead), 24 V vs 24.5 V authority, #10 dead handlers, #13 ML seeds, alarmLogic.ts:352 pointer refresh.

### Commander verification — 2026-12-10 — voice half of engine-clear (ticket at :640, landed :648)
- Diff read directly by commander (not relayed): `D:\OrbitDeck\src\web\src\services\voiceIOService.ts` +8/-1 in the observeAlarms seam only (cleared sighting deletes the id and continues before has/add; later guard now `if (alarm.acknowledged) continue;`); `D:\OrbitDeck\src\web\tests\unit\voiceIO.test.ts` +33/-2 (makeAlarm gained an explicit cleared param, existing cases byte-unchanged; 3 new cases: cleared→same-run re-raise re-announces, cleared sighting never spoken, ack-first still mutes later uncleared sighting). Scoped status: only those two modified + this untracked log. Test-home note: brief named `src/services/voiceIOService.test.ts`, but every observeAlarms case lives in `tests/unit/voiceIO.test.ts` (describe :267) — accepted; brief cases 2-3 (uncleared spoken once; reset re-enables) were already pinned pre-existing and left in place, not duplicated.
- Gates re-run by commander, sequential in `D:\OrbitDeck\src\web`: `npx tsc -b` exit 0; `npx vitest run tests/unit/voiceIO.test.ts src/services/voiceIOService.test.ts src/services/voiceIOOwnedUtterances.test.ts` → 3 files, 43 passed, exit 0; `npx vitest run src/components/mcc/alarmLogic.test.ts src/sim/alarmClearOnFaultClear.test.ts` → 2 files, 37 passed, exit 0. RED evidence is worker-captured in the :648 entry (1 failed | 25 passed, exit 1, pre-patch); not re-run post-hoc since the patch is applied.
- Unverified: full web suite not run (scoped gates per brief); no real-browser speechSynthesis check (jsdom stub harness). No commit/push (fleet-commander brief: never-commit; tree holds concurrent waves' work).
- Verdict: PASS — clear → re-raise in the same run announces again; no double-announce on repeated uncleared sightings; run-boundary reset unchanged; suites + tsc green. No test weakened or deleted.

### Landing first-screen micro-fix — 2026-12-10 (platform division, one web-console worker + od-reviewer claims pass)
- Changed ONLY: D:\OrbitDeck\src\web\src\components\landing\LandingView.tsx (hero H1 + lede gloss + one who-line + flow step 01 gloss; overline, CTAs, conditional RS256, disclaimer, NASA credits, computed counts untouched) and D:\OrbitDeck\src\web\src\components\landing\LandingView.test.tsx (+1 test pinning exact H1/who-line/lede/gloss + absence of "spacecraft twin"). No other landing file touched; index.css not edited (who-line reuses existing od-lede class). No 3-step hero strip added — the existing below-fold flow (LandingView.tsx :83-96) already teaches inject → procedure → debrief with computed counts; a second strip would duplicate it.
- Before/after hero copy (verbatim): H1 "Rehearse satellite faults before launch." → "Practice satellite faults safely, before launch." Lede → "Run a simulated fault in a physics-based model of the satellite, work the recovery checklist, and review how the team responded. No flight hardware or headset required." New who-line: "For university CubeSat labs and teams building small satellites." Flow step 01: "…in the spacecraft twin." → "…in a physics-based model of the satellite." Overline "Mission rehearsal for small-satellite teams", primary CTA "Run a sample drill" → onStartSampleDrill(SCN-ADCS-01), secondary "Scope a pilot" → #pilot, text link "Open the console" all unchanged.
- Claims trace: who-line ← D:\OrbitDeck\docs\startup-strategy.md:14-16 ("fault-response rehearsal console for university CubeSat labs and smallsat builders, India-first"; §3 buyers :52-62) — names intended audience only, claims no customers/pilots exist. "physics-based model" ← D:\OrbitDeck\src\web\src\sim\physicsEngine.ts:9-12 ("JS propagation below is the only physics path"). "Safely" in H1 ← existing pinned lede sentence "No flight hardware or headset required." Counts still computed at LandingView.tsx:26-27 from @shared/faultNames / SCENARIO_LIBRARY. No $/%/₹/INR/price/compliance literals added; conditional RS256 ("RS256-signed when a key pair is configured"), disclaimer, NASA credits verified verbatim on disk.
- Gates (lead re-run sequentially in D:\OrbitDeck\src\web after worker report, not relayed): `npx vitest run src/components/landing/LandingView.test.tsx src/components/landing/viewRouting.test.ts src/components/landing/FaultRehearsalPreview.test.tsx src/components/landing/LandingViewActTwoLazy.src.test.tsx` → Test Files 4 passed (4), Tests 58 passed (58), exit 0 (baseline 4/57 + 1 new pin). `npx tsc -b` → exit 0.
- Reviewer spillover (verified by lead on disk, OUT OF SCOPE for this wave, ticketed not edited): D:\OrbitDeck\src\web\tests\e2e\startup-pilot.spec.ts:18 and D:\OrbitDeck\src\web\tests\e2e\web-redesign.spec.ts:34 still assert the old H1 "Rehearse satellite faults before launch." — both e2e specs will go red at the hero-heading assertion until updated to "Practice satellite faults safely, before launch." D:\OrbitDeck\src\web\index.html:7 <title> still carries the old slogan; index.html:12 boot shell still reads "Initializing the spacecraft twin…". index.html edits belong to the boot-fallback wave (forbidden in this brief).
- Pre-existing dirt note: landing dir was already dirty vs HEAD at wave start (2026-12-02..04 timestamps, 7 files, +PilotSection/SpacecraftFilm untracked) — that state matches the commander-read copy verbatim; this wave added only the two files above on top.
- Verdict: first-time visitor can say what OrbitDeck is (simulated-fault rehearsal in a physics-based model), who it is for (university CubeSat labs and small-sat builders), and what to click first (Run a sample drill) within the first screen; zero invented numbers/claims; honesty pins green; landing suites + tsc green. No commit/push.

### Guided first drill — 2026-12-10 (platform division, one web-console worker)
- Collision verdict: hero wave owns D:\OrbitDeck\src\web\src\components\landing\LandingView.tsx:36-55 (hero actions incl. "Run a sample drill" :45-49). Untouched by this wave; drill entry already existed there, so this wave landed only the console-side first-run hint at a disjoint seam.
- Journey: LandingView.tsx:28,46-48 (find SCN-ADCS-01, click "Run a sample drill") -> App.tsx startSampleDrill (resolveScenarioFault gate, handleSelectSpacecraft[0], handleSelectScenario, setViewMode groundtrack) -> twinStore handleSelectScenario timer trigger_time_s=5 (01_ADCS-RW-001.yaml:13, twinStore.ts:859,869) injectFault :864 -> App.tsx focus effect #fdir-checklist (WorkspaceGrid.tsx:213) -> FirstDrillHint (new) tells the user the fault/checklist next step.
- Changed ONLY: D:\OrbitDeck\src\web\src\components\firstDrill\FirstDrillHint.tsx (new controlled dismissible hint), D:\OrbitDeck\src\web\src\components\firstDrill\FirstDrillHint.test.tsx (new, 6 tests), D:\OrbitDeck\src\web\src\App.tsx (seam only: import, session dismiss state, render after ColdEntryBanner block gated isConsoleView && activeScenario && !dismissed).
- Gates (lead re-run sequentially in D:\OrbitDeck\src\web): npx vitest run src/components/firstDrill/FirstDrillHint.test.tsx -> 1 file, 6 passed, exit 0 (worker RED first: import-resolution failure, 0 run, exit 1). npx tsc -b -> exit 0. Full suite not run (scoped per brief); browser not verified.
- Known limits: activeScenario defaults truthy, so the hint shows on first console entry until dismissed (session only, no persistence), not solely after the sample-drill click; drill-only gating would need state inside startSampleDrill (out of scoped seam). App composition is tsc-verified only, not mounted in tests. No commit/push.

### Boot fallback loading state — 2026-12-10 (web-console worker; owner option (a))
- Changed: `D:\OrbitDeck\src\web\index.html` — `#root` (line 12) gained OrbitDeck-branded loading content (wordmark + "Initializing the spacecraft twin…", inline styles only, no scripts/assets/deps). Pre-existing other-wave hunks on lines 7-9 (title/description/theme-color) preserved byte-for-byte; `git diff` shows only the added `#root` line on top of them.
- Deleted (zero-reference proven first, see below): `D:\OrbitDeck\src\web\src\assets\vite.svg`, `react.svg`, `hero.png` (plain `rm`, no git rm).
- Grep evidence (BEFORE deletion): Grep over `D:\OrbitDeck\src\web` (covers src + index.html + public) — patterns `vite\.svg`, `react\.svg`, `hero\.png` each returned "No matches found". AFTER deletion: pattern `vite\.svg|react\.svg|hero\.png|Get started|Vite \+ React` over `D:\OrbitDeck\src\web` → only `D:\OrbitDeck\src\web\README.md:4` ("Vite + React 19 + …" prose); zero template markers in src/.
- createRoot proof: `D:\OrbitDeck\src\web\src\main.tsx:20` `createRoot(document.getElementById('root')!).render(...)` (read-only, diff empty); React DOM 19.2.8 (`node_modules/react-dom/cjs/react-dom-client.development.js:13905-13911`) clears a non-document DIV container on HostRoot commit (`root.textContent = ""`), with `clearContainerSparingly` (:22321) removing children — pre-mount `#root` children are replaced wholesale, not hydrated (no `hydrateRoot` in main.tsx).
- Gates (sequential in `D:\OrbitDeck\src\web`): index.html-adjacent test search (glob `*.test.*` under src, patterns `index\.html|#root|id=.root.`) → no matches, nothing to run. `npx tsc -b` run 1 exit 2 — single error in other-wave file `src/components/firstDrill/FirstDrillHint.test.tsx:33` (module mid-write by concurrent first-drill wave; the .tsx landed immediately after); run 2 exit 0. No vitest suite touched (HTML asset change only).
- Browser proof: preview server `orbitdeck-web` already running on 5173; navigated to `http://localhost:5173/?view=3d`. First-paint screenshot attempt: mount completed before capture (screenshot shows mounted console, "Recovery checklist"), so pre-mount frame was NOT catchable. Fallback proof via JS evaluation: `fetch('/?view=3d')` served HTML contains the new `#root` loading markup (`hasLoading: true`, `hasOrbitDeckWordmarkInRoot: true`); post-mount DOM read shows `#root` text starts "Skip to contentOrbitDeck Adoption guide…" and loading copy absent (`hasLoadingCopyInDom: false`) — React replaced the fallback on mount.
- Verdict: slow boot now shows the OrbitDeck loading state instead of a blank page; orphans deleted with zero-ref proof; boot semantics unchanged (`git diff src/web/src/main.tsx` empty). No commit/push.

### Hero slogan spillover sync — 2026-12-10 (qa-worker; expected-value updates only)
- Ticket: line 693 above (e2e specs + `<title>` still carried old H1 "Rehearse satellite faults before launch."). Pins re-verified cheaply before editing: `D:\OrbitDeck\src\web\src\components\landing\LandingView.tsx:39` is `<h1>Practice satellite faults safely, before launch.</h1>` and `LandingView.test.tsx:198` pins exactly `'Practice satellite faults safely, before launch.'` — both matched, edits proceeded.
- Changed ONLY (expected value / title text, no assertion weakened): `D:\OrbitDeck\src\web\tests\e2e\startup-pilot.spec.ts:18` name `'Rehearse satellite faults before launch.'` → `'Practice satellite faults safely, before launch.'`; `D:\OrbitDeck\src\web\tests\e2e\web-redesign.spec.ts:34` same update; `D:\OrbitDeck\src\web\index.html:7` `<title>OrbitDeck — Rehearse satellite faults before launch</title>` → `<title>OrbitDeck — Practice satellite faults safely before launch</title>`. Title adaptation: trailing period dropped as title convention, comma dropped for title readability, `OrbitDeck —` brand prefix kept. Lines 8-9 and line 12 `#root` content untouched (boot-fallback wave owns line 12).
- Coordination guard (index.html): two `stat` readings ~8s apart both `mtime 2026-12-10 11:27:56.851751700 +0530, size 1172` — stable, no collision; line-7 edit proceeded.
- Grep proof: `grep -rn "Practice satellite faults safely, before launch\."` over both e2e specs + LandingView.tsx → 3 hits (startup-pilot.spec.ts:18, web-redesign.spec.ts:34, LandingView.tsx:39), exit 0. `grep -rn "Rehearse satellite faults before launch"` over both e2e specs + index.html → no output, exit 1 (zero remaining). Title grep `grep -n "Practice satellite faults safely before launch" index.html` → line 7, exit 0.
- Gates (sequential in `D:\OrbitDeck\src\web`): `npx tsc -b` → exit 0. `npx vitest run src/components/landing/LandingView.test.tsx src/components/landing/viewRouting.test.ts src/components/landing/FaultRehearsalPreview.test.tsx src/components/landing/LandingViewActTwoLazy.src.test.tsx` → Test Files 4 passed (4), Tests 58 passed (58), exit 0.
- E2E: attempted `npx playwright test tests/e2e/startup-pilot.spec.ts tests/e2e/web-redesign.spec.ts --reporter=list` → exit 1, all 6 tests failed at browser launch: Playwright 1.62.1 expects `chromium_headless_shell-1234` but only 1200/1217/1223 are installed; no assertion ran. Browsers not installed per brief — e2e pass NOT claimed; grep + unit gates carry the evidence.
- Verdict: no scoped surface asserts/displays the old slogan; e2e expected values byte-match the LandingView pin. No commit/push.

### Builder one-pager ₹ pricing re-check — 2026-12-10 (docs-truth worker; docs-only, zero edits to the one-pager)
- Scope: `D:\OrbitDeck\docs\builder-one-pager.md` "Records and pricing" section (lines 73-78) vs catalogue authority `D:\OrbitDeck\src\shared\commercial.ts`; cross-check second surface `D:\OrbitDeck\src\web\src\components\commercial\PricingModal.tsx` (read-only). No code edited. No tests apply (docs-only); gate = figure trace + diff scope.
- Pre-existing dirt captured before any edit: `git -C D:/OrbitDeck status --porcelain -- docs/builder-one-pager.md docs/HARDENING-LOOP-LOG.md` → ` M docs/builder-one-pager.md` + `?? docs/HARDENING-LOOP-LOG.md` (matches lead snapshot). `git diff -- docs/builder-one-pager.md` = full-file explainer rewrite (87 old lines → 78-line version); tail carries the pricing lines. That whole diff is pre-existing explainer-wave dirt, preserved byte-for-byte; this mission added no hunks to the one-pager.
- Figure trace (one-pager → catalogue): Community free → commercial.ts:368 `name: 'Community'`, :370 `priceBasis: 'free'`, :371 `priceInrYear: 0` — MATCH. University ₹2,00,000/year → :386 name University, :388 `annual`, :389 `priceInrYear: 200_000`, :391 `priceIsIndicative: false` — MATCH. Starter ₹6,00,000/year → :410, :412, :413 `600_000`, :415 false — MATCH. Pro ₹18,00,000/year → :434, :436, :437 `1_800_000`, :439 false — MATCH. Enterprise quote-only (no figure stated) → :458 name Enterprise, :460 `priceBasis: 'contact'`, :463 `priceIsIndicative: true`, :467 `indicativeRangeInrYear: { min: 1_000_000, max: 2_000_000 }`, :483 `selfServe: false` — MATCH as characterised (no false figure; omission of the band is ticketed below, not drift). Unverified hint confirmed against code: `USD_PLANNING_RATE_INR = 83` at commercial.ts:337.
- PricingModal cross-check: AGREE, no authority conflict. PricingModal.tsx:48 imports `PLANS` from `@shared/commercial`; priceView (:131-157) renders `plan.priceInrYear` directly with `en-IN` grouping (:94-100), "from" prefix only when `priceIsIndicative` (:152), band from `indicativeRangeInrYear` (:147-150), basis caption "per organisation per year" / "Talk to sales" (:155). It carries no hard-coded tier figures — its only literal price mention is the doc-comment example at :21 (`from ₹10,00,000/yr`), which equals catalogue Enterprise :461 `1_000_000`. Users therefore see exactly the catalogue figures the one-pager states.
- Grep proof (after trace): `grep -n "₹" docs/builder-one-pager.md` → line 74 (University/Starter/Pro figures); catalogue grep shows `200_000` :389, `600_000` :413, `1_800_000` :437, Enterprise band :467 — Indian-grouped literals in the one-pager equal the catalogue integers.
- Ticketed (catalogue-internal anomaly; both readings cited, neither rewritten): Enterprise's indicative from-figure `1_000_000` (commercial.ts:461) sits BELOW Pro's published `1_800_000` (:437), while its band max `2_000_000` (:467) sits above Pro. Reading A (code as-is): the from-price is a quoted starting point per the :464-466 comment ("Enterprise ₹1–2 cr custom" concept-note band; `priceIsIndicative` forces "from …"), so a low from-figure is intentional. Reading B (surface surprise): a reader comparing list figures sees the top tier cheaper than Pro, which PricingModal will render verbatim as "from ₹10,00,000/yr" beside Pro's flat "₹18,00,000/yr". Also ticketed as completeness (not drift): the one-pager omits the Enterprise band entirely; adding "from ₹10,00,000/yr (band ₹10,00,000–₹20,00,000)" would be more complete but is an editorial change to pre-existing explainer prose, beyond this mission's fix-proven-drift-only scope — left for the lead.
- Verdict: zero edits to `D:\OrbitDeck\docs\builder-one-pager.md` — correct as-is (STOP condition b). This entry is the only change (append at end of this untracked log). No commit/push.

### Loop tick — 2026-12-10g — no launches (12 live)
- Queue14, A2 Ticket-2, queue10, alarm-note-refresh waves airborne (12 subagents). Zero launches over budget. First-drill commander interim: scoped gates green (principal-verified earlier: 6/6 + tsc -b 0); full-suite reds (11) attributed preliminarily to concurrent sim-lane work (untracked attitudeModes.test.ts, Ticket-2 engine edits) — formal report pending its JSON naming run. ₹ catalogue anomaly (commercial.ts:461 band vs :465 "₹1–2 cr" comment, 10×) ticketed to catalogue owner. Next free slot: queue #13 ML nominal seeds; then A2 Ticket-1 port when GroundTrackWall frees.

### Alarm note refresh — 2026-12-10 (platform division, docs-truth worker; comment-only)
- Scope: comment block `D:\OrbitDeck\src\web\src\components\mcc\alarmLogic.ts:282-353` rewritten from documented-debt ticket to landed history; zero code lines changed (every `/*`/` *` line only, verified by `git diff -U2` hunk).
- Landed engine half cited: `FAULT_ALARM_IDS` at physicsEngine.ts:216; `cleared=true` writes in clearFault :647-649 and clearAllFaults :687-689; clearAllFaults no longer wipes (comment :700-709); run-reset wipes setSpacecraftModel :451, restoreCheckpoint :2005; raise entry points triggerAlarmIfNotExists :1767 (dedupe guard :1768), addAlarm :1827.
- Landed consumer half cited: voiceIOService.ts observeAlarms :203 — cleared sighting deletes id from spokenAlarmIds at :210-212 and continues, so same-run re-raise re-announces.
- Pins named: `src/web/src/sim/alarmClearOnFaultClear.test.ts`; `src/web/tests/unit/voiceIO.test.ts:346-373` (cleared-sighting release cases); live MAJOR-M6 case in `src/web/src/components/mcc/alarmLogic.test.ts:275-288` ("ENGINE-TICKET LANDED — LIVE TRANSITION").
- Pre-edit note: pre-existing other-wave dirt in alarmLogic.ts was exactly the expansion from the committed short note to the long BEFORE block this wave replaced; my hunk subsumes it and touches nothing outside lines 282-353.
- Gates (sequential in `D:\OrbitDeck\src\web`): pre-edit baseline per lead `npx vitest run src/components/mcc/alarmLogic.test.ts` → 1 file / 23 tests passed, exit 0 → post-edit identical `npx vitest run src/components/mcc/alarmLogic.test.ts; echo EXIT=$?` → Test Files 1 passed (1), Tests 23 passed (23), EXIT=0. `npx tsc -b; echo EXIT=$?` → EXIT=0.
- Diff proof: `git -C D:/OrbitDeck diff --stat -- src/web/src/components/mcc/alarmLogic.ts` → 1 file changed, 47 insertions(+), 13 deletions(-) vs HEAD; vs the pre-edit working tree the change is the single comment-block hunk, `*`-lines only.
- Verdict: PASS — note reads as landed history pointing at the three real pins, latch-trace rationale retained compressed; suite counts identical; no commit/push.

### Principal ticket — 2026-12-10 — faultRouting consumption-citation refresh owed
- First-drill commander's full-suite attribution (named via JSON re-run): 11 web failures = faultRouting.test.ts (2), attitudeModes.test.ts (5, untracked, sim lane), telemetrySignaturesContract.test.ts (4); 2 server failures = w59CommandVocabulary + wave1SharedContractGuards (server lane, pre-queue14 state — queue14's own scoped re-runs green 34/34). Principal reproduced the faultRouting pair: `faultRouting.test.ts:174` regex expects the consumption comment in faultRouting.ts to cite `injectFault`'s signature at its OLD engine line; engine-clear wave's edits moved it. Owed: one-line citation refresh in the faultRouting consumption comment (twin lane, next free slot) — do NOT weaken the scraper assertion. attitudeModes (5) + telemetrySignatures (4) belong to their in-flight sim waves; re-check after Ticket-2 lands.

### Queue #14 fragment — commandVocabulary stale "9 commands" comment (2026-12-10)
- Area: Platform (shared contract). Routed from A5 queue #6 disposition (line 446-450): comment at D:\OrbitDeck\src\shared\commandVocabulary.ts:33-36 said "vocabulary is now 9 commands … (commandVocabularyDepth.test.ts pins the count at 9.)" while FLIGHT_COMMANDS holds 12.
- Count verified by lead enumeration of FLIGHT_COMMANDS (D:\OrbitDeck\src\shared\commandVocabulary.ts:39-46 eight base entries, :61 EPS_ENABLE_EMERGENCY_SHEDDING (S7), :67 COMMS_REACQUIRE_SIGNAL, :71 EPS_RESTORE_BUS_SEGMENT, :76 EPS_CYCLE_SENSOR_RAIL (G2 x3)) = 12. Grep sweep for other "9" pins over src/server/tests, src/web, src/shared found NO other assertion pinning 9: the depth assertion already expected toBe(12) (only its title said 9); MultiplayerRoomModal.w68.test.tsx:6,17 "9 entries"/"listing 9 commands" is a dated historical defect narrative with dynamic FLIGHT_COMMANDS.length assertions (history, not a pin — left untouched); adoptionContentDrift.test.ts:147-181 measures counts dynamically and already documents the stale-9 era.
- Change (lead-owned file edited by platform-division-lead personally; test title by spawned web-console-worker, diff verified by lead — single hunk, line 14 only):
  - D:\OrbitDeck\src\shared\commandVocabulary.ts:33-36 — dropped the bare numeral ("is now 9 commands … pins the count at 9." -> "is the flight-qualified set below … (commandVocabularyDepth.test.ts pins the count.)"). Justification: a hand-maintained prose count is the drift source (9 -> 12 across three G2 additions); the depth test keeps the single numeric pin, titles and assertion strengths unchanged. The B06/S7 history sentence stays true as written — no history improvised.
  - D:\OrbitDeck\src\server\tests\commandVocabularyDepth.test.ts:14 — test title 'contains exactly 9 flight-qualified commands' -> 'contains exactly 12 flight-qualified commands'; assertion toBe(12) byte-identical.
- Zero command entries, names or behavior changed (diff = 2 hunks, comment + test title only).
- Gates (sequential): worker `npx vitest run --no-file-parallelism tests/commandVocabularyDepth.test.ts` (D:\OrbitDeck\src\server) -> exit 0, 17 passed; lead rerun `npx vitest run --no-file-parallelism tests/commandVocabularyDepth.test.ts tests/commandVocabularyValidation.test.ts tests/w59CommandVocabulary.test.ts` -> 3 files / 34 tests passed, exit 0; web `npx vitest run tests/unit/commandVocabulary.test.ts src/state/twinStore.commandVocabulary.test.ts` -> 2 files / 12 tests passed, exit 0; `npx tsc -b` (D:\OrbitDeck\src\web) -> exit 0; `npx tsc --noEmit` (D:\OrbitDeck\src\server) -> exit 0.
- Verdict: PASS — comment and pin both state the true count (12); no test weakened; no commit/push.

### Loop tick — 2026-12-10h — no launches (12 live)
- Ticket-2, queue10, faultRouting-citation, queue13-ML waves airborne. Zero launches over budget. Queue status: #1-9, #14 landed+verified; #10/#13 in flight; #11 (binaries untrack) + #12 (orphan features) remain product decisions for the owner; A2 Ticket-1 port blocked on GroundTrackWall restyle; 24 V vs 24.5 V + Enterprise ₹ band anomalies ticketed to leads/owner; Playwright browser install pending for real e2e.

### Queue #10 — dead-handler batch (2026-12-10)
- Item 1 (REMOVE): D:\OrbitDeck\src\web\src\components\mathworks\SimulinkModelViewerModal.tsx — SLX button at :300-332 carries bare unconditional `disabled` (:325) + `onClick={showToast(...)}` (:328); a natively disabled button never dispatches click, so the handler was unreachable dead code implying a live path. Removed the onClick and the now-orphaned `showToast` import (:6); disabled state, aria-disabled, title and "SLX Bundle (unavailable...)" label kept honest. Proof across all render paths: `disabled` is a bare attribute (no expression), the only JSX site is the codegen tab panel, and no state/prop gates it — there is no enabled state. Tests unchanged in strength: SimulinkModelViewerModal.download.test.tsx (2 tests: button disabled + no download claim; label+title state unavailable) and w59SmallFolders.test.tsx simulink block (:774-798: no window.alert; label+title) passed before and after with no edits needed — they never asserted the toast fires.
- Item 2 (REMOVE): D:\OrbitDeck\src\web\src\components\live\RealDataStreamingModal.tsx — EsaFrameCard accepted `isLoading: boolean` (props interface :225, destructured :227) then `void isLoading;` (:228); body never reads it. Removed the prop from the interface, the destructuring, the void line, and the sole caller (:798 `isLoading={isLoading}`); the parent's own `isLoading` state is untouched (still drives header :624 and presence gate :695). Reason for removal over wiring: the card already renders ingest status crossing frames/presence (`dataset absent` at :234) and a loading spinner would duplicate the modal-level Connecting state without new information; no caller passes it believing it works after this change. Tests: RealDataStreamingModal.test.tsx + .w59.test.tsx passed before and after, no edits needed.
- Item 3 (REMOVE): D:\OrbitDeck\src\web\src\components\ui\ConsoleButton.tsx deleted. Grep evidence: pattern `\bConsoleButton\b` repo-wide (D:\OrbitDeck) hits = own definition (:2,:13,:30,:52), components/ui/uiPrimitives.test.tsx (import :17 + 14 tests), lib/cn.test.ts comments (:3,:48), and docs/audits only (.sweep-extract, OrbitDeckVault Codebase Map:64 "has zero importers repo-wide", docs/ARCHITECTURE_REDESIGN.md:30,39, docs/COMPLETE-CODEBASE-MAP-2026-12-10.md:119,236, docs/HARDENING-LOOP-LOG.md:66,83, docs/read-atlas/*). Zero non-test importers in src/web/src; no server/Unity/docs-snippet consumer. Deleted the `ui/ConsoleButton` describe block (14 tests) from uiPrimitives.test.tsx with its import and unused vi/fireEvent, and scrubbed the two cn.test.ts comment mentions (assertions byte-identical). SeverityChip suite (4 tests) kept at full strength. Stale docs (ARCHITECTURE_REDESIGN, COMPLETE-CODEBASE-MAP) still name ConsoleButton as live — doc-truth ticket, not edited here (docs lane).
- Same-class sweep (od-scout, tag-accurate parse + AST destructured-param scan + 330-export cross-reference over D:\OrbitDeck\src\web\src): (a) 50 same-element disabled+handler tags; ONLY the SLX button above is unconditional — 49 are state-dependent `disabled={<expr>}` (full list in worker report; e.g. Satellite3DViewerR3F XR buttons, CommandConsole readOnly) = keep; MissionDebriefModal :381/:387 bare-disabled placeholder `<option>`s carry no same-element handler (parent select owns onChange) = keep; AICoPilotModal :620 disabled submit-button is form-onSubmit driven = keep. No `disabled={true}` literal anywhere. (b) 5 production `void <id>;` discards; only EsaFrameCard isLoading was a prop-void — others void a useState counter (TeletypeWindow :106), a reserved local (WindowManagerShell :608), a module type-check const (CampaignRunner :21), a setter param (telemetryStore :253) = keep; AST scan of 146 destructured params found 0 silently-unused. 9 test-file voids excluded by scope. (c) ConsoleButton was the ONLY exported PascalCase component with zero non-test importers; 79 further zero-importer exports are SCREAMING_SNAKE constants used internally in their own file = keep (list in worker report).
- Gates (sequential, D:\OrbitDeck\src\web): baseline `npx vitest run` (download.test + uiPrimitives + RealDataStreamingModal.test + .w59 + w59SmallFolders + cn.test) → 6 files / 118 tests passed, EXIT=0. Post-edit same command → 6 files / 104 tests passed (= 118 − 14 ConsoleButton tests), EXIT=0. `npx tsc -b` → EXIT=0. Post-edit greps: `ConsoleButton` in src/web/src → 1 hit (removal-history comment in uiPrimitives.test.tsx:10); `void isLoading` in components/live → 0 hits. Pre-existing dirty hunks in all edited files preserved (new edits are additive on top; Simulink diff vs HEAD includes prior waves' dialog restyle).
- Verdict: PASS — no disabled control carries a misleading live handler; no caller passes a voided prop; ConsoleButton dispositioned with grep evidence; suites + tsc green; no commit/push.

### faultRouting consumption-citation refresh — 2026-12-10 (physics-worker; comment-only, scraper untouched)
- Reproduction (pre-fix, from D:\OrbitDeck\src\web): `npx vitest run src/scenarios/faultRouting.test.ts tests/unit/faultRouting.test.ts` → 1 file failed / 1 passed, Tests 2 failed | 44 passed (46). Failures: `cites the current physicsEngine read line for every active key` — "friction_rate_per_sec must be read at cited line :1338: expected [ 1382 ] to include 1338" (faultRouting.test.ts:131); `cites the line where injectFault is declared, wherever it has moved to` — "the block must cite injectFault at :605: expected false to be true" (faultRouting.test.ts:174). Engine signature moved 587 -> 605 (+18, A4 FAULT_ALARM_IDS block at physicsEngine.ts:207-224, inside the uncommitted +45/-1 engine diff).
- Ticket-2 status at edit time: NOT LANDED (in-flight per log tail :758 "Ticket-2 ... airborne"). Evidence: physicsEngine.ts isInPass is still the countdown model — pass block :1264-1295 (countdown -> isInPass at :1291) and comment :1311-1313 "isInPass stays countdown-driven on purpose"; no geometry derivation present. The full uncommitted engine diff (46 lines: +45/-1) is the A4 engine-clear wave only (FAULT_ALARM_IDS :207-224, clearFault alarm-clear hunk, clearAllFaults no-wipe hunk) — no Ticket-2 hunk. Refresh strategy: refresh-to-current + RE-REFRESH NOTE — Ticket-2 edits physicsEngine.ts (single-owner twin lane) and will shift lines again; re-run both faultRouting suites after Ticket-2 lands and re-cite if red. Do not weaken the scraper.
- Stale -> current (grep proof, physicsEngine.ts): injectFault declaration `public injectFault(` at :605 (comment cited :587); params copy `params: { ...params }` at :612 (cited :562); friction_rate_per_sec :1382 (was :1338), tracked_stars_drop_to :1484 (was :1440), pressure_ramp_rate_bar_per_sec :1505 (was :1461), terminal_pressure_bar :1506 (was :1462), drop_rate_db_per_sec :1534 (was :1490), link_down_to_db :1535 (was :1491), rail_drop_rate_v_per_sec :1574 (was :1530), bus_voltage_floor_v :1575 (was :1531), sensor_temp_drop_c_per_sec :1613 (was :1569), sensor_temp_floor_c :1614 (was :1570). Uniform +44 shift on the ten key reads. Pre-gate re-grep confirmed injectFault still at :605 (no drift between first grep and gate).
- Changed: D:\OrbitDeck\src\web\src\scenarios\faultRouting.ts consumption comment only (12 citation numbers: :587->:605, :562->:612, and the ten key lines); no code lines touched. This log append. Scraper untouched: D:\OrbitDeck\src\web\src\scenarios\faultRouting.test.ts and D:\OrbitDeck\src\web\tests\unit\faultRouting.test.ts carry pre-existing other-wave dirt (` M` vs HEAD at wave start) but zero hunks from this wave (sole edited path is faultRouting.ts; no Edit issued against either test file).
- Gates (sequential, D:\OrbitDeck\src\web): `npx vitest run src/scenarios/faultRouting.test.ts tests/unit/faultRouting.test.ts` → Test Files 2 passed (2), Tests 46 passed (46), exit 0 (pre-fix: 2 failed | 44 passed). `npx tsc -b` → exit 0.
- Verdict: both faultRouting failures green with scraper untouched; citation matches engine at edit/gate time. RE-REFRESH REQUIRED after Ticket-2 lands (in-flight; will shift physicsEngine.ts lines again). No commit/push.

### Principal correction — 2026-12-10 — Ticket-2 landed renderer-only; citation re-refresh mostly moot
- Ticket-2 (principal-verified: helper `isStationInPassByGeometry` satellite.ts:199, wired OrbitGroundTrackMap:220/358, MissionHeader:179, saraswatiToolUseService:275-276; zero raw `.isInPass` left in touched renderers; engine diff still exactly the A4 46-line hunk; re-run 4 files/104 tests + tsc -b 0) did NOT edit physicsEngine.ts — so the 12 refreshed faultRouting citations stand. Remaining owed: the one unpinned stale citation (faultRouting.ts:99-101 `:1212` → engine :1383) — fold into next twin-lane touch. Queue10 commander PASS matches principal verification (104-test delta = exactly the 14 ConsoleButton tests).

### Queue #13 — ML nominal-seed withholding (2026-12-10)
- Signal: new Q13 suite in `MLAnomalyMonitorModal.test.tsx` — 6 of 7 new pins RED pre-fix (absent RW-2/cell-2/PAYLOAD/TX_S_BAND still reached `evaluateTelemetryVectorsBatch` carrying nominal seeds; stale ADCS verdict persisted; all-absent tick still called inference once); all-present byte-identical pin GREEN pre- and post-fix.
- Substitution sites (all in the modal tick; service/worker/protocol clean — `git diff` on the three service files empty at wave start): ADCS slots fed `0.38 A / 24.1 C / 1800 rpm` when RW-2 absent, EPS `4.12 V / 21.8 C` when cell 2 absent, THERMAL five `??` seeds (OBC 28.5, BAT 21.6, PAYLOAD 18.2, RW_BOX 23.5, TX_S_BAND 34.2) — each producing a live verdict from invented inputs.
- Fix (`D:\OrbitDeck\src\web\src\components\ml\MLAnomalyMonitorModal.tsx` only): per-subsystem skip in the 400 ms tick — absent subsystems are omitted from the batch (present ones byte-identical, same order/values; service per-item batch contract and 26-slot ONNX featurization untouched), results for withheld subsystems cleared to null (no stale verdict), and each card shows `INSUFFICIENT DATA — <input> absent` with em-dash score/confidence and an empty bar track, in the file's existing ABSENT_READING style. solarArrays[0] whole-tick skip (D-44) unchanged.
- Fixture correction (`MLAnomalyMonitorModal.test.tsx` BASE): thermalNodes held OBC ×3 and omitted PAYLOAD/TX_S_BAND, so every prior tick silently fed two nominal seeds — the Q13 fabrication itself. Replaced with the engine's complete seeded node set at seed values (physicsEngine.ts:574-579); no assertion weakened (the K4-46 pins assert ADCS/EPS vectors only; the one Q13 all-present pin uses its own distinct-valued state).
- Consumer trace: `evaluateTelemetryVectorsBatch`/`MLInferenceResult`/`mlAnomalyDetectorService` grep across `src/web/src` — sole display consumer is this modal; zero hits under `components/aar` (no AAR/certificate/scored artifact reads ML output). Reachability: types model all three collections as variable arrays (`satellite.ts:253,260,272`); the modal receives store state verbatim (`modalRegistry.tsx:342` ← `ctx.state`, twinStore override `:922` write-through, server checkpoint seeds applied via `restoreCheckpoint` `structuredClone` at `physicsEngine.ts:1999` with no array validation) — a partial state reaches the tick unfiltered. The engine's own seed and spare-switch (`ADCS_SWITCH_WHEEL_SPARE`, physicsEngine.ts:959-980) never remove entries, so normal flight never triggers it; the defect fires exactly on partial-state boundaries, and the modal's own test fixture was one.
- Gates (sequential, D:\OrbitDeck\src\web): RED `npx vitest run src/components/ml/MLAnomalyMonitorModal.test.tsx --no-file-parallelism` → exit 1, 6 failed | 32 passed (38). GREEN `npx vitest run src/components/ml/MLAnomalyMonitorModal.test.tsx tests/unit/mlAnomalyDetectorService.test.ts tests/unit/mlWorkerProtocol.test.ts tests/unit/mlWorkerHandler.test.ts --no-file-parallelism` → 4 files / 115 tests passed, exit 0. `npx tsc -b` → exit 0. Full web suite not run (scoped gates green; no shared-surface edit).
- Verdict: PASS — absent subsystems withheld with honest labels, present-subsystem vectors byte-identical, 26-slot contract untouched; pre-existing modal/test dirt preserved (Q13 hunks additive on top); no commit/push.

### Loop tick — 2026-12-10 (principal) — Q13 commander verdict in; citation+docs wave launched
- Queue13 wave's commander evidence is in the section above (verdict PASS, modal-only fix). Principal diff-read + gate re-run still owed before relaying verdict-complete — scheduled on the commander's report, not this tick note.
- Launched: citation+docs comment pass (fleet-commander → one lead → one worker). Scope: faultRouting.ts:99-101 citation `:1212` → engine :1383 (principal grep proof: `Math.min(0.085` matched ONLY physicsEngine.ts:1383; comment cites :1212); MultiplayerRoomModal.w68.test.tsx:6 "9 entries" prose (verify true count from commandVocabulary source at edit time — Queue14 pinned 12; STOP sub-item if not 12); ARCHITECTURE_REDESIGN.md:30 live ConsoleButton listing (deleted in queue10); COMPLETE-CODEBASE-MAP erratum one-liner (dated snapshot — erratum, no rewrite). Comment-only proof required (.ts diffs zero non-comment lines); gates: faultRouting suites + w68 + `tsc -b`, sequential.
- Not launched, by ledger state: A2 Ticket-1 port (blocked — GroundTrackWall.tsx restyle unlanded); #11/#12, 24V authority, ₹ band, Unity license, Playwright browser (owner decisions); drill-only hint gating (needs explicit authorization — seam contention). Live after this launch: 6 subagents (Q13 trio draining + new trio) ≤ 10 charter budget.

### Principal verification — 2026-12-10 — Queue13 ML nominal-seed withholding CONFIRMED
- Principal re-run (D:\OrbitDeck\src\web): `npx vitest run MLAnomalyMonitorModal.test.tsx mlAnomalyDetectorService.test.ts mlWorkerProtocol.test.ts mlWorkerHandler.test.ts --no-file-parallelism` → 4 files / 115 tests passed (matches commander count); `npx tsc -b` exit 0.
- Seam greps: zero nominal-seed literals (0.38/24.1/1800/4.12/21.8/28.5/21.6/18.2/23.5/34.2) anywhere in MLAnomalyMonitorModal.tsx; `git diff` on mlAnomalyDetectorService/mlWorkerProtocol/mlWorkerHandler EMPTY — 26-slot ONNX contract and worker parity seam untouched. Tick-side withholding read directly (:362-365 presence checks, :367-407 conditional pushes, :413-424 all-absent clears to null without inference); view seam :547 `insufficientDataFor` → "INSUFFICIENT DATA" label + empty bar (:553-563, 566-567). Present-subsystem vectors byte-identical per commander pin (all-present GREEN pre- and post-fix). Verdict: CONFIRMED — no fabricated verdict can be produced from absent inputs; no commit/push.

### Loop tick — 2026-12-10 (principal) — zero-launch (waves airborne; queue blocked)
- Live at tick: 4 subagents (Q13 commander draining; citation+docs commander+lead+worker airborne). Nothing launched: citation+docs owns its scope already; A2 Ticket-1 port re-checked and still blocked — GroundTrackWall.tsx (components/mcc/) still carries the other wave's uncommitted 49-line restyle (24+/25− vs HEAD) and `suppressAltitudeDerived` is 0 hits in main tree, so layering the worktree fix remains a STOP. Remaining queue = owner decisions (#11/#12, 24V authority, ₹ band, Unity license, Playwright) or seam-contended (drill-only hint gating). Next tick: verify citation+docs report on arrival (comment-only diff proof + scoped gates re-run); re-check Ticket-1 port only after the wall restyle lands.

### Loop tick — 2026-12-10 (principal) — zero-launch (citation wave draining; blocker unchanged)
- Live at tick: 1 subagent (citation+docs commander only — lead+worker finished; Q13 wave fully drained). Ticket-1 blocker re-checked this tick: GroundTrackWall.tsx still ` M` with the same 24+/25− restyle vs HEAD — port remains a STOP. Nothing launched: no unblocked item exists (remaining = owner decisions or seam-contended). Next tick: verify citation+docs report on arrival by my own diff read + gate re-run, then Ticket-1 re-check.

### Citation+docs comment truth pass — 2026-12-10 (fleet-commander; one lead → one worker; comment/docs only)
- Scope executed exactly (4 files; principal-verified diffs + greps AFTER lead report; log tail re-read immediately before this append — principal ticks :788-801 untouched):
  1. `D:\OrbitDeck\src\web\src\scenarios\faultRouting.ts:99` — comment citation `:1212` → `:1383` (the `Math.min(0.085, ...)` trap note). Commander re-grep: `Math.min(0.085` in `D:\OrbitDeck\src\web\src\sim\physicsEngine.ts` matches ONLY :1383 (`rw2.frictionCoeff = Math.min(0.085, 0.011 + elapsedSec * frictionRate * fault.intensity);`); grep `1212|1383` over faultRouting.ts → only :1383 at :99. The other 12 citations (injectFault :605, params :612, ten key lines per :771) untouched; pre-existing 118+/12− dirt vs HEAD preserved (wave hunk = 1 comment line).
  2. `D:\OrbitDeck\src\web\src\components\multiplayer\MultiplayerRoomModal.w68.test.tsx:7` — header comment numeral `9 entries` → `12 entries` (single-line diff `-`/`+` pair, comment only). Commander enumeration of `FLIGHT_COMMANDS` in `D:\OrbitDeck\src\shared\commandVocabulary.ts`: 8 base (:39-46) + :61 EPS_ENABLE_EMERGENCY_SHEDDING + :67 COMMS_REACQUIRE_SIGNAL + :71 EPS_RESTORE_BUS_SEGMENT + :76 EPS_CYCLE_SENSOR_RAIL = 12 — STOP condition (count ≠ 12) not triggered; dynamic length assertions byte-identical.
  3. `D:\OrbitDeck\docs\ARCHITECTURE_REDESIGN.md:30` — `ConsoleButton` removed from the live `components/ui/` primitives list (single-line diff). Commander grep: only remaining hit is :39 (`ui/ConsoleButton.tsx` (was 4 copies...)), the historical changes-table row — left untouched per brief ("leave it" option; historical claim not rewritten).
  4. `D:\OrbitDeck\docs\COMPLETE-CODEBASE-MAP-2026-12-10.md:2` — one-line erratum directly under the title: `> Erratum (2026-12-10): \`ConsoleButton\` was deleted by the queue10 wave; mentions of it below are a dated snapshot and no longer describe live files.` Only insertion (untracked file); snapshot body (:119/:236 mentions) not rewritten.
- Comment-only proof: faultRouting diff filtered for `1212|1383` shows exactly one `-`/`+` comment pair; w68 diff is one header-comment line; ARCH diff is one line; COMPLETE map gains only line 2. Zero non-comment lines changed in either .ts file.
- Gates (commander-run, sequential, D:\OrbitDeck\src\web): `npx vitest run src/scenarios/faultRouting.test.ts tests/unit/faultRouting.test.ts src/components/multiplayer/MultiplayerRoomModal.w68.test.tsx` → Test Files 3 passed (3), Tests 54 passed (54), EXIT=0. `npx tsc -b` → EXIT=0. Full web/server suites + build NOT run (comment/docs-only; scoped gates per brief).
- Verdict: PASS — all four sub-items done, no STOPs, no files outside scope touched (`git status --porcelain` on scope paths: 3 tracked `M`, COMPLETE map `??`, this log `??`); no test weakened; no commit/push.

### Loop tick — 2026-12-10 (principal) — zero-launch (citation commander still running)
- Live at tick: 1 subagent (citation+docs commander, 17m; log tail unchanged — no wave section yet). Nothing launched: its scope is owned; every other queued item remains blocked (#11/#12, 24V, ₹ band, Unity license, Playwright = owner decisions; Ticket-1 port = restyle unlanded at last check 5 min ago; drill-only hint gating = seam-contended). Valid hold tick — verify the commander's report on arrival.

### Principal verification — 2026-12-10 — citation+docs truth pass CONFIRMED (4/4)
- Own greps: faultRouting.ts `1212|1383` → only :1383 at :99 (zero :1212); w68.test.tsx:6 reads "12 entries"; ARCHITECTURE_REDESIGN.md ConsoleButton → sole hit :39 historical row (live :30 listing gone); COMPLETE-CODEBASE-MAP erratum confirmed at :2. Own diff-filter: w68 = one header-comment line (9→12); ARCH = one line (ConsoleButton removed from live list); faultRouting wave hunk = the `:1212`→`:1383` comment line atop the prior wave's 12 refreshed citations (all comment lines).
- Own gate re-runs (D:\OrbitDeck\src\web): `npx vitest run src/scenarios/faultRouting.test.ts tests/unit/faultRouting.test.ts src/components/multiplayer/MultiplayerRoomModal.w68.test.tsx` → 3 files / 54 tests passed (matches commander); `npx tsc -b` exit 0. Full suites + build not run by either (comment/docs-only scope). Verdict: CONFIRMED — citation/docs debt from Queue10/Queue14 cleared with zero code change; no commit/push.

### Loop tick — 2026-12-10 (principal) — zero-launch (fleet drained; queue exhausted to owner decisions)
- Live at tick: 0 subagents. Ticket-1 blocker re-checked: GroundTrackWall.tsx still ` M`, identical 24+/25− restyle — port remains STOP. Autonomous queue now exhausted: remaining = owner decisions (#11/#12, 24V authority, ₹ band, Unity license, Playwright) or seam-contended (drill-only hint gating). Loop holds with per-tick log lines until an owner unblock lands; no commit/push.

### User-directed web work — 2026-12-10 (principal) — two red-suite waves launched
- User directive: "work on the orbitdeck-web part". Principal signal first (D:\OrbitDeck\src\web): `npx vitest run attitudeModes telemetrySignaturesContract` → 2 files failed, 9 failed | 13 passed (22). These are the suites the first-drill full-suite attribution left owed by the sim lane.
- attitudeModes.test.ts (untracked, 5F/2P): golden trajectory drift at :168 (expected [0.072,-0.027,0.136] rows, received [0.092,-0.003,0.127]) + RED-FIRST refusal pins at :187/:202 failing — SET_ATTITUDE_MODE returns success:true for unknown/non-string modes where the tests demand honest refusal.
- telemetrySignaturesContract.test.ts (4F, K2-03): expectExcluded:102 `added.length` expected 1, received 2 — pack still excluded (toBeNull passes) but two diagnostic records now emitted; prime suspect = landed A4 inert-parameter warning record (loader.ts:506-519). Same interaction class as the fixed scenarioLoader snapshot.
- Launched: (1) attitudeModes wave — fleet-commander → twin-division-lead (physicsEngine.ts lead-owned if diagnosis lands there) → worker; scope attitudeModes.test.ts + sim seam only; golden re-baseline ONLY with landed-change evidence; refusal contract implemented or STOP-with-evidence. (2) telemetrySignatures wave — fleet-commander → platform-division-lead → worker; scope the contract test (+ loader.ts only on quoted defect); error-bearing-count narrowing with synthetic non-vacuity pin if the warning record is legitimate. Disjoint file sets; ≤10 live respected; gates sequential; no commit/push. Principal verification owed on each report (own diff read + gate re-runs).

### Loop tick — 2026-12-10 (principal) — zero-launch (both user-directed web waves airborne)
- Live at tick: 2 subagents (attitudeModes commander + telemetrySignatures commander, both just started). Nothing launched: both scopes owned; rest of queue unchanged (Ticket-1 blocked on wall restyle; #11/#12, 24V, ₹ band, Unity license, Playwright = owner decisions; drill gating seam-contended). Next tick: check wave progress in log tail; verify reports on arrival by own diff read + gate re-runs.

### User-directed web work (cont.) — 2026-12-10 (principal) — full-suite baseline wave launched
- User directive: "continue working on orbitdeck-web with all teams". Live at launch: 4 subagents (both fix-wave commanders + their division leads). Ticket-1 blocker re-checked: GroundTrackWall.tsx still ` M` 24+/25− — port remains STOP.
- Launched third wave: full web-suite baseline (fleet-commander → lead → qa-worker, READ-ONLY — no product edits). Purpose: current full count + per-file attribution to choose next increments from evidence. Last full run (first-drill era): 6111P | 11F | 1S; 9 of those failures now owned by the two airborne waves, faultRouting pair since fixed. Sibling suites may move mid-run — attribution timestamped. Principal verification owed (spot-check counts vs own targeted re-runs, not a second full run).

### Orchestration note — 2026-12-10 (principal) — ai-team-orchestration skill adopted as role mapping
- User invoked /ai-team-orchestration (producer/dev/QA). Mapping onto the fleet: commander = producer (scope/acceptance/verification) + independent QA re-run by principal; division lead+worker = dev; baseline wave = dedicated QA. Repo policy overrides kept: charter budgets (≤10 live, ≤3 leads, ≤3 workers/lead), sequential gates, NEVER commit/push without user's word (branch has no remote copy) — skill defers git policy to the repository. Live at note: 6 subagents across the 3 web waves; no reports yet, nothing launched this turn (no unblocked item; producer picks wait for baseline QA evidence).

### Loop tick — 2026-12-10 (principal) — zero-launch (3 web waves airborne, no reports yet)
- Live at tick: 6 subagents (2 fix commanders + leads; baseline commander + lead just started). Log tail unchanged since launch notes. Nothing launched: scopes owned; producer picks wait for baseline QA attribution. Next tick: verify reports on arrival (own diff read + gate re-runs); then pick next increments from baseline evidence.

### K2-03 telemetrySignatures pins fix — 2026-12-10 (fleet-commander → platform-division-lead; test-only narrowing)
- Signal: `npx vitest run telemetrySignaturesContract` → 4 K2-03 EXCLUDED cases fail at `expectExcluded` (:102) `added.length` expected 1, received 2; `toBeNull` (pack excluded) passed throughout.
- Root-cause evidence (temporary `console.log` inside `expectExcluded`, run once, removed before gates; first case `test://k2-03-not-an-array.yaml`): record 1 = `{"source":"test://k2-03-not-an-array.yaml","errors":[],"warnings":[{"code":"fault/inert-parameter","message":"Inject parameters friction_coeff_initial, friction_coeff_terminal, motor_torque_constant_kt, thermal_coupling_c_per_amp are not read by the twin for RW2_BEARING_DEGRADATION; the fault will run without them.","fault":"RW2_BEARING_DEGRADATION","keys":["friction_coeff_initial","friction_coeff_terminal","motor_torque_constant_kt","thermal_coupling_c_per_amp"]}]}` (the A4 inert-parameter WARNING, loader.ts:512-518); record 2 = `{"source":"test://k2-03-not-an-array.yaml","errors":["/telemetry_signatures: must be an array when present"]}`. Other three cases identical shape with their respective errors. No double-emitted error, no spurious record — decision rule (a): the TEST was untruthful; loader untouched (its 40-line diff vs HEAD is the pre-existing landed A4 wave, preserved).
- Change (`D:\OrbitDeck\src\web\tests\unit\telemetrySignaturesContract.test.ts` only): `errorRecords` filter (`r.errors.length > 0`, mirroring `shippedErrorDiagnostics` at scenarioLoader.test.ts:51); `expectExcluded` asserts exactly one error-bearing record with the source and expected-error containment assertions preserved verbatim against it (not a 1→2 bump); new synthetic non-vacuity pin proves the filter keeps exactly the error-bearing record and that an inverted predicate would not. Commander diff-read: two intended hunks only, no `console.log` residue (grep-verified).
- RED (pre-fix, lead-run): `npx vitest run telemetrySignaturesContract` → exit 1, 4 failed | 11 passed (15). GREEN (commander-run, sequential, `D:\OrbitDeck\src\web`): `npx vitest run tests/unit/telemetrySignaturesContract.test.ts src/scenarios/loader.test.ts tests/unit/scenarioLoader.test.ts` → 3 files / 95 tests passed, exit 0; `npx tsc -b` → exit 0. NOTE: the brief named `tests/unit/loader.test.ts`, which does not exist (lead caught it by `ls`); the loader suite is `src/scenarios/loader.test.ts` — vitest silently drops nonexistent path args, so the brief's literal command ran only 2 files / 28 tests. Corrected-paths command above is the gate of record. Contract file alone: 16 passed (15 baseline + 1 new pin).
- Verdict: PASS — exclusion claim is "exactly one ERROR-bearing record naming the reason", still proven by every EXCLUDED case; no assertion weakened in substance; full web suite not run (scoped gates per brief; baseline wave owns full attribution). No commit/push. Principal verification owed (own diff read + gate re-runs).
