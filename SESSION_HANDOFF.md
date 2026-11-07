# OrbitDeck — Session Handoff (2026-10-08)

**Supersedes** the 2026-10-05 handoff below (kept for the seam post-mortem and the
red-on-revert log).

---

## 2026-10-08 full-gate verification (all green) + E2E race fix

> **HISTORY, not current state — re-measured 2026-11-06.** The table below is the 2026-10-08 snapshot and is
> kept as a record. Today's measurement supersedes every number in it: web **322 files / 5,511 assertions,
> 5,496 passed / 0 failed** (the run still exits 1 on this box — a worker fork dies; see
> `docs/COMPREHENSIVE_ANALYSIS_2026-11-06.md` §2.6), server **78 files / 864 tests, 849 passed / 15 skipped**,
> `npm run lint` **31 warnings / 0 errors / exit 0** — and at the start of 2026-11-06 that same command exited
> **1** on 6 `react-hooks/rules-of-hooks` errors in `WindowFrame.tsx`, which is a live crash, not a lint nit
> (§2.1). "0 warnings, 0 errors" below was true on 2026-10-08 and stopped being true without anyone re-running
> it. Do not cite this table as evidence of today's state.

Every gate re-run with the corrected invocation (`npm run <script>` / direct
`npx <tool>` — never `npx run <script>`, per the lesson below). Logs: `.t10_*.log`.

| Gate | Result |
|------|--------|
| `tsc -b` (web app) | 0 errors |
| `tsc --noEmit -p tsconfig.tests.json` | 0 errors |
| `npx tsc --noEmit` (server) | 0 errors |
| web vitest | **4,957 passed / 0 failed**, 266 files (one load-flake in `twinStoreHooks.stability` during a concurrent-evidence run; passes in 2.1 s in isolation) |
| server vitest | **632 passed / 0 failed**, 57 files |
| `npm run lint` (oxlint) | 0 warnings, 0 errors — the 2026-10-05 "4 warnings" are gone |
| `npm run build` (web) | exit 0; entry 62.9 KB, three-vendor 1,108 KB, LineChart lazy-loaded at 351 KB |
| Playwright E2E (chromium, `--workers=1`) | **20/23 pass** |
| `python tools/validate_issue_catalog.py --facts` | pass |

### The 3 E2E non-passes, resolved honestly

1. **`fdir.spec.ts` — FIXED (test race, not an app bug).** Step 4 (verify)
   auto-completes when ADCS returns nominal: the AAR opens and the action button is
   removed. The walk's catch block only swallowed mid-click *detaches*, so a click
   that lost the race against the AAR opening (button legitimately gone, page
   correct, scenario scored 100/100 in the failure snapshot) rethrew as "checklist
   stuck". The catch now first re-checks the AAR modal — an opened AAR is success,
   and the post-loop CMD-ACK / RW-4 / AAR assertions still prove the recovery
   happened. Spec re-run: **3/3 pass**, G2 inject→alarm measured 162 ms.
2. **`perf.spec.ts` — environment, acknowledged.** This machine renders at
   fps≈1.9 (software GL). The spec's own degraded-regime branch ran as designed:
   honest skip with the hard 1,000 ms ceiling still asserted (p95 = 881.5 ms),
   failing only because `PERF_ALLOW_DEGRADED_SKIP=1` was unset. Set it and the
   spec passes with the gate status emitted (`acknowledged: true`). CI hardware
   unaffected.
3. **`remount-soak` — environment timeout.** 20 mount/unmount cycles completed
   with the heap SHRINKING 68→62.9 MB (no leak); the run only failed the 240 s
   test timeout because every cycle is ~2× slower under software GL. No code
   change.

### Live-stack smoke (same day)

- Gateway boots (`npx tsx src/server.ts`, port 4000): `/api/health` OPERATIONAL,
  `/api/telemetry/datasets` reports all three corpora available (OPSSAT 303,493
  rows), `/api/spaceweather` and `/api/tle/:id` answer, TLE stream refreshes 6 sats.
- Note: the local `.env` `PORT=4000` is silently overridden if the shell exports
  `PORT` (dotenv never overrides an existing var) — the agent harness exports
  `PORT=0`, which sent the gateway to a random port and the Vite proxy 502'd.
  If `/api/*` 502s in dev, check the shell's exported `PORT` first.
- Web dev server + MCC deep link render clean (zero console errors).

### Housekeeping

- Deleted `src/server/src/telemetryRoutes.tmp` — an earlier draft of the W59
  telemetry extraction left in the source tree; `routes/telemetry.ts` is the
  final version (diff-verified before deletion).
- `docs/continuous-build/health.json` regenerated from today's runs
  (`tools/generate_health.cjs`): web 4,958 collected / coverage 84.59/75.81,
  server 637, three-vendor 1,083 KB, e2e last run recorded.
- The `r3fHostConfig` blocker from the 2026-10-05 handoff is RESOLVED: all three
  seam test files pass in today's full web run. No decision needed.

---

## Historical: 2026-10-05 handoff

---

## The previous session (2026-10-04/05) died the same way the one before it did

Session `local_2227ec4e` ("Effort ultracode", 8,741 messages) ended in a loop of
`502 请求转发失败` and `no_events / StreamNoEventsError` from the inference gateway
at `127.0.0.1:15721` — the same failure that killed the Aug 25 – Sep 3 session.
**Its own verification was never trustworthy**, which is why it left the tree red:

`.w56_gates.ps1` invoked `npx run lint` and `npx run build`. `npx` cannot run npm
scripts — it searched for a package named `run` and printed *"could not determine
executable to run"*. So **lint and build never ran**, and their `exit=1` markers
meant "harness bug", not "code broken". The `web_tsc` `exit=0` was recorded while
half-written files were in flight. The `.w56_*.log` files are all that error text;
they contain no real compiler or linter output.

**Lesson carried forward: run the gates with `npm run <script>`, not `npx run`.**

---

## State now

| Gate | Before this session | Now |
|------|--------------------|-----|
| `npm run build` (web) | **exit 2, 37 type errors** | **exit 0** |
| `tsc -b` (app) | 37 errors | **0** |
| `tsc --noEmit -p tsconfig.tests.json` | 12 errors | **0** |
| web unit tests | 4,766 pass / 41 fail | 4,777 pass / **30 fail** |
| server tests | 600 pass | **625 pass / 0 fail** |
| `npm run lint` | never ran | exit 0, 4 warnings |

The 30 remaining failures are **all one root cause** — see below.

---

## THE BLOCKER — `r3fHostConfig.ts` cannot work as designed

The untracked `src/web/src/components/3d/r3fHostConfig.ts` (398 lines) is a test
seam meant to give R3F component suites a real React renderer so `<group ref>`s
actually receive a `THREE.Object3D` in jsdom (no WebGL, no R3F renderer).

It discovers the bundled `react-reconciler` factory **by behaviour**: call every
export of `@react-three/fiber/dist/events-156d8d12.esm.js`, keep the one that
builds a reconciler. **That premise is false, and I verified it directly:**

- No **named** export yields an object with `createContainer` — probed all 34.
- No **default** export exists (`typeof m.default === 'function'` → `false`).
- The real factory *is* in the chunk (`react-three-fiber.esm.js` line 15020,
  `const r0 = Xb(t0)`), but it is built in a **module-scope closure** and never
  exported. `reconciler` and `createReconciler` are both `undefined` exports.
- Export `c` is the `createRoot` API (`configure`/`render`/`unmount`), not a
  factory. `d`/`e` are memoised callers that return `undefined` on a bare call.
- `react-reconciler` is **not** installed as a package — R3F 9.7.0 inlines it.

So the seam's error is correct and unfixable as written:
*"no export of @react-three/fiber yields a React reconciler."*

**Options, none chosen — this is an owner decision:**
1. Add `react-reconciler` as a devDependency and build the host config against it
   directly. Cleanest, and npm was reachable when I checked
   (`npm view react-reconciler@0.32.0` → `0.32.0`).
2. Drop the seam and the 3 test files that need it
   (`r3fHostConfig.test.ts`, `OrbitalMotionRig.frame.test.tsx`,
   `GroundStationCones.test.tsx` — 30 failures, 3 files).
3. Keep it but mark it `describe.skip` with the reason.

**Do not** try to widen the probe to more keys — it has already been shown to
fail on all 34.

### I did fix the seam's 17 type errors
The module now compiles cleanly. A `ctorOf()` helper replaces ~20 hand-written
`as unknown as` casts; `BuiltObject.dispose` is optional (matching
`Object3D.dispose`); the deep r3f import is typed by a new
`src/types/react-three-fiber-internal.d.ts` wildcard (also added to
`tsconfig.tests.json`'s `include`, or the tests project reports TS7016).
**Those fixes are necessary but not sufficient — the module still cannot find a
reconciler at runtime.**

---

## Regressions I fixed (all were pre-existing failures, not caused by me)

Four tracked tests were red before I touched anything. Each was a **stale
assertion against a fix that had already shipped** — the pattern this repo keeps
producing:

- `StackedStripPanel.test.tsx` — asserted `3 CH · 60s LAP`; the code's `lapCaption`
  prints `MIXED LAP` (CORRECTNESS F6). The test's own comment called this an
  "OWNER DECISION"; it has since been decided. Also: a single channel on
  `windowS: 0` now correctly reads `0s LAP`.
- `ConsoleLayout.test.tsx` — asserted a zero altitude became `550`. CORRECTNESS F1
  removed the `|| 550`; the raw value now reaches `computePasses`, whose
  `?? DEFAULT_LEO_ALTITUDE_KM` (passLut.ts:137) owns the fallback. Note
  `GroundTrackWall` **keeps** its own `> 0` guard — 0 km is not a physical orbit.
- `ConsoleLayoutAltitude.test.tsx` — one case was `it('PINNED DEFECT (currently
  RED)')` that reproduced `Number.NaN || 550` **inside the test**, so it could
  never go green. Rewritten to assert the shipped call shape; the inline proof is
  kept separately.
- `scenarioThresholdConsistency.test.ts` — the YAML prose said `>55°C` while
  `src/shared/fodThresholds.ts` says `45`. The twin is unchanged from the last
  commit; only the YAML drifted. Reverted the YAML to `45`. That narrative guard
  is one of the best tests in the repo — it did its job.

## The stray diagnostic edit

`src/web/src/utils/webxrManager.ts` had `// PROBE: overlay not removed` where the
XR overlay teardown used to be, deleting real cleanup. **Restored the file to
byte-identical with `HEAD`** — it had no other uncommitted change. 52 WebXR tests
now pass.

## Red-on-revert verified

`sanitizeCsvCell`'s `\u0000-\u001f` range: I reverted the class to `\s` alone and
confirmed the suite goes red on exactly
`a leading NUL must not hide the formula`, then restored. The C0 range is
load-bearing — `\s` is `[ \t\n\r\f\v]` + Unicode spaces, so NUL/SOH/VT/FF would
pass unprefixed and a spreadsheet would evaluate the formula.

---

## Uncommitted state

**344 files** were uncommitted when I started; I have added to that and **changed
nothing I did not verify**. Nothing is committed — the last commit is still
`055b1fb feat(w56+1)`. The tree contains a large body of the dead session's work
that was never typechecked; `ISSUES_AND_REQUIRED_FIXES.md`, `PRIORITY_IMPLEMENTATION_PLAN.md`,
`COMPLETE_CODEBASE_INVENTORY.md` and `ax.md` are all **untracked**.

One stray file I did **not** create and did **not** delete:
`src/web/tests/unit/__vacuityProbe.mjs` (3.3 KB, 2026-10-05 14:54). It is a
read-only audit script that flags `vi.spyOn(...)` mocks never asserted as called.
It has a hardcoded absolute path (`D:/OrbitDeck/...`), sits in the tests dir where
it would be picked up by nothing but reads as scratch, and should probably move
to `scripts/` or be committed deliberately. Your call.

## Next session, in order

1. Decide the seam's fate (above). Everything else in `3d/` is blocked on it.
2. Re-run the gates **quietly** — mid-flight edits produce phantom errors. The
   repo's own W59 note records this biting twice.
3. `ISSUES_AND_REQUIRED_FIXES.md` claims "ISS-09: 142 lint warnings → 0 warnings".
   That is **wrong**: lint exits 0 with 4 warnings, and one of them is on a line
   I verified as security-relevant. Reconcile the doc with reality.
## 2026-10-10 — aarObservations RW-2 test stale-assertion carry-over

The honesty-a11y lead's W62 removal of fabricated RW-2 prose was correct per
`src/web/src/components/aar/aarEvaluatorObservations.ts` (the honest form
templates lines from actual record fields). However the STALE counterpart test
`tests/unit/aarObservations.test.ts:58-64` was left asserting the OLD behavior
(`cold spare RW-4` / `CCSDS S-Band downlink` MUST appear for the RW-2 run),
flipping the honesty contract backwards and failing the full web suite
(`1 failed | 267 passed`). Correcting a test that pins removed invented
evidence does NOT change what the product shows. The test now asserts the
prose is absent for EVERY record (including the RW-2 scenario) and that the
honest templated lines still render, red-on-revert against the pre-W62
hardcode.

Rule: when a feature removes fabricated content, sweep ALL tests for inverted
assertions of that content, not just the component's own new tests.

## 2026-10-10 — liveStreams pollTles failure semantics & partial-fleet merge

Closed backlog item 7 in `src/server/src/streams/liveStreams.ts` and `src/server/tests/streams.test.ts`:
1. `pollTles()` now tracks per-satellite failures and classifies errors via `classifyStreamError(firstError)`. Total TLE feed failure records `cache.tles.lastError: 'http'` (or timeout/network/parse) instead of leaving it null while dead.
2. Partial fleet fetches merge by `noradId` against previous `cache.tles.data`, preventing transient failures on a single CelesTrak endpoint from wiping the remaining cached fleet satellites from the mission console.
3. Fully successful polls clear `lastError` back to null and update all fleet records.
4. Red-on-revert proven with 3 targeted tests failing on revert and passing with fix. All 661 server tests, 4,996 web tests, 38 Python ML tests, and 4 archival scenario packs pass cleanly on quiet tree.

## 2026-10-10 — FDIR, Fleet & Campaign Runner Hardening + Full Suite Pass

Audited and hardened `src/web/src/components/{fdir, fleet, campaign}` via `lead-fdir-fleet` and `review-fdir-fleet`:
1. `subsystemHealth.ts`: Added nullish guards for missing telemetry states or absent arrays (`reactionWheels`, `battery.cells`, `thermalNodes`, `rf`). Propulsion falls back cleanly to global health scalar when propulsion telemetry is unpopulated. Verified with 6 reproducing tests.
2. `fleetSelectors.ts`: `fleetIntegrityPct` filters out non-finite/NaN health readings, preventing `NaN% Average` renders in the constellation view. Verified with reproducing test.
3. `ConstellationFleetView.tsx`: Mapped `'Safe Mode'` to amber warning status (previously fell through to nominal green), added fallback formatting for missing numeric metrics, pluralized conjunction watch counts, and added `ConstellationFleetView.test.tsx`.
4. Full quiet-tree test gates:
   - Web Vitest: **269 files passed (269/269)**, **5,005 tests passed, 1 skipped** (0 failures).
   - Server Vitest: **61 files passed (61/61)**, **661 tests passed** (0 failures).
   - Web TypeScript (`tsc -b` and test config): 0 errors.
   - Server TypeScript (`tsc`): 0 errors.
   - Web Linter (`oxlint`): 0 errors, 0 warnings.
   - Web Production Build (`npm run build`): clean bundle.
   - Python ML (`pytest`): 38 passed.
   - Scenario validation (`validate_archival_packs.ts`): 4 archival packs valid.

## 2026-10-10 — AI, Console & Multiplayer Components Hardening

Audited and hardened `src/web/src/components/{ai, console, multiplayer}` via `lead-ai-console` and `review-ai-console`:
1. `MultiplayerRoomModal.tsx`: Added form input `id`/`htmlFor` accessibility pairings for `ROOM ID` and `REGISTRATION SECRET`, accessible names on fault/command dropdowns (`aria-label`), and `aria-pressed` states on role and host/follow toggle buttons.
2. `OrbitGroundTrackMap.tsx`: Wrapped longitude coordinate badge to western hemisphere `[-180, 180)` (`NO DATA` fallback for non-finite), normalized ground station coordinates via `projectLongitudeX(gs.longitude)`, prevented `NaN` in SVG `cy` coordinates, and replaced spurious minus in countdown (`Pass in ~Nm`). Added `OrbitGroundTrackMap.test.tsx`.
3. `TelemetryDashboard.tsx`: Wrapped all numeric tiles and tabs (EPS bus voltage/SOC, Thermal node temperatures, RF SNR/BER, Propulsion tank pressure/propellant/temp) with `readTelemetry` / finite guards to prevent uncaught `TypeError` from escaping to root `ErrorBoundary` on missing telemetry fields.
4. `AICoPilotModal.tsx`: Added optional chaining on `state.reactionWheels?.find` and `state.battery?.cells?.find`, and added `mountedRef.current` guards to prevent state updates on unmounted modals.
5. Full quiet-tree test gates:
   - Web Vitest: **270 files passed (270/270)**, **5,019 tests passed, 1 skipped** (0 failures).
   - Server Vitest: **61 files passed (61/61)**, **661 tests passed** (0 failures).
   - Web TypeScript (`tsc -b` and test config): 0 errors.
   - Server TypeScript (`tsc`): 0 errors.
   - Web Linter (`oxlint`): 0 errors, 0 warnings.
   - Web Production Build (`npm run build`): clean bundle.
   - Python ML (`pytest`): 38 passed.
   - Scenario validation (`validate_archival_packs.ts`): 4 archival packs valid.

## 2026-10-10 — SpaceWeather X-ray magnitude non-finite crash (SW-NONFINITE carry-over)

`SpaceWeatherHUDModal.tsx:174` was the ONE reading in its top grid left ungated:
`sw.solarXrayMagnitude.toExponential(1)`. Every sibling in the same grid
(`kpIndex`, `protonFluxPfu`, `atmosphericDensityKgM3`, `solarWindSpeedKmS`,
`f107Flux`) already routed through `isReportable`. Two distinct failures:
  1. NaN rendered the literal "C-Class (NaN W/m²)" beside a REAL class letter.
  2. A null/undefined magnitude threw `TypeError: Cannot read properties of null
     (reading 'toExponential')` straight out of render, taking the whole modal to
     the root ErrorBoundary — `.toExponential` is a number method.
Fix: gate on `isReportable(...)` and render the file's existing `ABSENT_READING`
marker, preserving the class letter (a separate, real string field).
Reproducing tests added to `SpaceWeatherHUDModal.w59.test.tsx` (2 cases, both RED
pre-fix with the exact strings above); red-on-revert proven (revert → 2 fail,
restore → 19/19 pass).

Also audited the sibling `ccsds/`, `live/`, `replay/` folders for the same class:
CCSDS already routes through a guarded formatter; the live modal's sites are
null-guarded (`?.toFixed() ?? '—'`) AND the server gates non-finite values at
`finiteNumberOrNull` before they reach the cache, so those are not reachable
defects — not hardened speculatively.

## 2026-10-10 — C: drive is FULL (environment, not code)

`ENOSPC: no space left on device` failed `persistenceDurability.test.ts` in a
server run. Root cause is the HOST: `df` reports C: at 100% (6.7 MB free) and
D: at 96% (12 GB free). The test passes cleanly when temp is redirected to D:
(`TMPDIR=/d/... TEMP=/d/...` → 61/61 files, 661/661 tests green). This is NOT a
regression; re-verify with temp on D: until the host is cleaned. The session's
own temp area is only 99 MB and is not the cause.

## 2026-10-10 — NEW-SCENCRIT-1: runtime PROP pack shipped ungradeable criteria

A lead agent wrote `src/web/src/scenarios/propPackCriteria.test.ts` pinning a real
defect, then DIED (host C: at 0 bytes free → gateway 500) before landing the fix,
leaving the tree RED. Completed here; the agent's own last-message diagnosis of a
fixture bug was correct and is folded in.

THE DEFECT (measured on the real twin, not fixtures):
`src/web/src/scenarios/library/04_PROP-VALVE-004.yaml` — the pack the simulator
loads — shipped three success criteria, two of them unsound:
  - "Propellant loss < 0.15 kg" — UNEVALUABLE (twinStore.ts:1032 passes no
    `initialPropellantKg`) and UNFALSIFIABLE (`propellantMassKg` seeded 3.45,
    never written again → loss ≡ 0). An unevaluable verdict downgrades the whole
    mission to `indeterminate` (successCriteriaWiring.ts:30), so NO pilot could
    earn a verified certificate on this pack.
  - "No delta-V attitude perturbation" — UNFALSIFIABLE: this pack's own recovery,
    PROPULSION_PURGE_VALVE, never touches `attitude.ratesDegS`.
  - "Tank pressure stabilized under 18 Bar" — KEPT; it genuinely discriminates
    (17.78 bar purged → pass, 22.50 bar unpurged → fail).

Both siblings — the archival twin (K7-19) and the campaign — had ALREADY removed
the two unsound criteria. Only the shipped runtime pack kept them. Fix = remove
them there too, leaving 2 criteria.

DECLINED FIX, deliberately: the archival pack's replacement
"PROP_VALVE_STATE reports the purge valve Open (nominal Closed)" was measured to
FAIL even after a successful purge (valveState stays 'Closed'; physicsEngine.ts:1110).
Copying it in would have re-created the defect.

SEPARATE ROOT CAUSE FOUND (NOT fixed here — flagged): `PROPULSION_OVERPRESSURE`
has NO recovery tail, unlike RW2_BEARING_DEGRADATION and BATTERY_CELL2_THERMAL_RUNAWAY.
Missing on `recoveryTailKeyForFault()` and `scheduleRecoveryTailForFault()`. Measured
consequence: a purge drops the tank to 19.58 bar, clears the fault, and then the
pressure FREEZES there forever — above the 14–18 bar nominal — so the pack's step 3
("settles between 15.0 and 17.5 Bar") is unreachable. Adding the tail is a physics
change that needs its own repro + review; it is recorded, not silently bundled.

FIXTURE BUG corrected from the original draft: criterion windows are wall-clock
based (K6R-14), and a tight test loop spans ~0 s of `Date.now()`, so the draft's
history reported a FALSE `unevaluable` for the pressure criterion. `stampClock()`
re-stamps history onto a coherent 1 Hz clock matching production's snapshot cadence.

Red-on-revert proven: revert the pack → 2 tests fail; restore → 6/6 pass.
Out-of-boundary tail: `src/server/tests/successCriteria.test.ts` union count
28 → 26 (a criterion-count assertion, updated with the reason inline).

TEST CONVENTION (repo-wide, hit here): a test under `src/` is compiled by BOTH
tsconfigs, and only tsconfig.tests.json has Node types — so `import 'node:fs'`
fails `tsc -b` with TS2591 while the tests-only typecheck passes. Use Vite's
`import.meta.glob(..., { query: '?raw' })` instead (see geoDataIntegrity.test.ts:39).

GATES (quiet tree): web 271 files / 5,027 passed, 1 skipped; server 61 files /
661 passed; both tsc configs, oxlint, build clean; ML 38 passed; 4 packs valid.
NOTE: all runs need TMPDIR/TMP/TEMP pointed at D: — C: is at 0 bytes free.

## 2026-10-10 — runtime layer (hooks/state/services/utils) hardening

Lead + read-only reviewer over `src/web/src/{hooks,state,services,utils}`.
Two defects found, both with independent red-on-revert proofs (verified by the
orchestrator, not taken on the agents' word).

DEFECT A — trend recorder goes permanently silent at ring saturation
  `src/web/src/state/trendRecorder.ts`, ingestSnapshot's publish gate.
  The gate compared `totalSamples()` (sum of `TrendRing.count`) before/after
  ingest(). `count` SATURATES at TREND_RING_CAP (1800) while push() keeps
  overwriting, so after ~30 min every ring pins at cap, the total stops moving,
  `changed` stays false and the recorder NEVER publishes again. getVersion()
  freezes; TrendRecorder.tsx keys its series memo on `version`, so chart +
  legend min/max + REC readouts freeze while the live grid keeps moving — two
  different answers on one panel. Was a REGRESSION: HEAD had `changed = true`
  unconditionally. Fix: monotonic `TrendRing.writes` counter (never reset by
  clear()), gate compares `totalWrites`. Test: snapshotStability.test.ts
  "keeps publishing once the rings saturate". Independent revert → exactly 1
  test fails with `expected 1800 to be 1801`; 33 others pass.

DEFECT B — co-pilot asserted a thermal all-clear it never checked
  `src/web/src/services/saraswatiToolUseService.ts:368`, explain_physicsAnomaly
  NOMINAL branch. Claimed "thermal nodes within configured envelopes" as fact,
  but the branch's four gates only cover RW-2, battery cell 2, star tracker and
  tank pressure — `thermalNodes` was never read. Reachable from the engine:
  RW-2 degradation heats RW_BOX, and after the fault clears the bay cools on the
  2.5 s tail far slower than the wheel, so RW_BOX sits ~56 °C against its 50 °C
  limit while all four gates are false. Fix: claim computed from the same
  per-node limits the console renders; out-of-envelope nodes named with live
  reading; node-free state says so; healthy path carries the node count so it
  cannot pass over an empty list. Independent revert → both new assertions fail.

REVIEWER findings NOT fixed (recorded, not silently bundled):
  - `socketService.ts:412` cites `state/twinStore.anomalyDedupe.test.ts` as the
    pinning test — that file DOES NOT EXIST. The behaviour is covered elsewhere
    (socketService.test.ts:233,245,355-401), but the citation is fabricated.
  - `socketService.ts:382-412` claims a late-joining seat recovers faults via
    session_state_update `activeFaults`. The field is forwarded and spread, but
    its ONLY consumer is MultiplayerRoomModal.tsx:460, which renders it as text;
    nothing applies it to the twin or journal (twinStore.activeFaultLedger is
    written only by injectFault). So a seat joining late gets a string, not a
    fault. Recovery regressed from "fault applied" to "fault named in passing".
  - VACUOUS test: `src/utils/webxrManager.test.ts:114-119` — installs no
    navigator.xr, so `seen` is always [] and the assertion proves nothing.
  - `mlAnomalyDetectorService.degradedReasons` / `hasScoreSamples` are write-only
    (dead state; docstring claims a UI consumer that does not exist).

GATES (quiet tree): web 271 files / 5,030 passed, 1 skipped; server 61 files /
661 passed; both tsc configs + server tsc, oxlint, build clean; ML 38 passed;
4 packs valid.

## 2026-10-10 — Simulation, Shared Contracts & Failover Transport Hardening

Two multi-agent folder sweeps completed and verified:
1. `src/web/src/sim/` via `lead-sim-physics` and `review-sim-physics`:
   - **Propulsion recovery tail (`physicsEngine.ts`)**: Wired `PROPULSION_OVERPRESSURE` recovery tail in `recoveryTailKeyForFault`, `scheduleRecoveryTailForFault`, `restoreCheckpoint`, and `synthesizeRecoveryTail`. Decay target set to **16.5 bar** (the midpoint of SCN-PROP-04 Step 3's 15.0–17.5 bar range, safely inside the $[14.0, 18.0]$ bar nominal envelope). Previously, pressure froze permanently at 19.58 bar, failing the scenario and criteria.
   - Verified with `propulsionRecovery.test.ts` (4 passed) and `propPackCriteria.test.ts` (6 passed, both criteria passing on purged runs and failing on unpurged runs). Red-on-revert proven.
   - **Mutation queue eviction (`twinTransport.ts:696`)**: Fixed `this.mutations = this.mutations.slice(-AutoTwinTransport.MUTATIONS_CAP)` (was positive `slice(500)` which dropped 500 items and retained only the 1-5 overflow items upon crossing `MUTATIONS_CAP`). Verified red-on-revert with targeted test in `twinTransport.test.ts`.

2. `src/shared/`, `src/models/`, `src/scenarios/` via `lead-shared-models` and `review-shared-models`:
   - **`successCriteria.ts`**: `maxAbs` rejects empty or non-finite attitude rate arrays, returning `NaN` so criteria degrade to `unevaluable` instead of silently passing with fabricated `0.000 deg/s`.
   - **`federatedRounds.ts`**: `aggregateRound` validates `c.samples` (must be positive finite number >= 1), preventing `NaN` or negative sample weights from corrupting federated means.
   - **`mlMetadataHonesty.ts`**: Guarded `labeled > 0` before computing `detected / labeled` to prevent `NaN` or `Infinity` when labeled events count is 0.
   - **`faultRouting.ts`**: Updated engine line citations to match re-measured line numbers in `physicsEngine.ts` (1011, 1109, 1129, 1130).

3. Quiet-tree full verification gates:
   - Web Vitest: **272 files passed (272/272)**, **5,035 passed, 1 skipped** (0 failures).
   - Server Vitest: **61 files passed (61/61)**, **664 passed** (0 failures).
   - Web TypeScript (`tsc -b` and test config): 0 errors.
   - Server TypeScript (`tsc`): 0 errors.
   - Web Linter (`oxlint`): 0 errors, 0 warnings.
   - Web Production Build (`npm run build`): clean bundle.
   - Python ML (`pytest`): 38 passed.
   - Scenario validation (`validate_archival_packs.ts`): 4 archival packs valid.

## 2026-10-10 — 3D/R3F/Ground Track Subsystem Audit & Verification

Single-agent deep audit of `src/web/src/components/3d/` and `src/web/src/components/console/OrbitGroundTrackMap*` via `lead-3d-ground-track`:
1. `r3fHostConfig.ts` & reconciler: Audited synchronous `act()` commits, child insertion/removal, and added `SatelliteModel.seam.test.tsx` verifying mesh/group attachment semantics.
2. `SatelliteModel.tsx` & `SatelliteModelGLTF.tsx`: Audited asset loading null handling, fallback geometry mounting, and GLTF pipeline caching.
3. `FrameBudgetOverlay.tsx`: Verified perf reset event listeners and `__orbitdeckPerf` stats publishing on unmount.
4. Targeted 3D suite: 27 files passed, 451 tests passed.
5. Quiet-tree full verification gates:
   - Web Vitest: **274 files passed (274/274)**, **5,060 passed, 1 skipped** (0 failures).
   - Server Vitest: **61 files passed (61/61)**, **664 passed** (0 failures).
   - Web TypeScript (`tsc -b` and test config): 0 errors.
   - Server TypeScript (`tsc`): 0 errors.
   - Web Linter (`oxlint`): 0 errors, 0 warnings.
   - Web Production Build (`npm run build`): clean bundle.
   - Python ML (`pytest`): 38 passed.
   - Scenario validation (`validate_archival_packs.ts`): 4 archival packs valid.

## 2026-10-11 — Multi-agent recursive sweep of the whole src/ tree (lead+2 reviewers per folder group)

Several agents per folder, non-overlapping write boundaries, evidence-first (deterministic
repro + red-on-revert required). All writers finished before the full gates ran.

### Defects found AND fixed by writers (each RED->GREEN->RED-ON-REVERT, reviewer-verified):
- **3d** RealisticSpaceEnvironment.tsx:228 — W59 extraction silently changed the LVLH globe
  roll axis from world +Y to +X; sub-satellite texture point up to ~90° off the spacecraft axis
  (continents no longer match the 2D ground track). Behavioral test, red-on-revert.
- **server** SRV-SHUTDOWN-1 — shutdown() called closePersistenceResources() fire-and-forget then
  process.exit(0) before the checkpoint mkdir/writeFile/rename settled, so the save-on-shutdown /
  restore-on-boot round trip wrote nothing on the clean path. Now awaited; watchdog cleared.
- **shared** aarCanonicalization.ts — AAR cert-hash NaN<->null collision left live on startTime/
  endTime (only 7/9 numeric fields normalized; buildCertificateHashInput({startTime:NaN})===
  ({startTime:null}) = a re-issuable signed cert). Now fail-closed via normalizeHashField.
- **console** TelemetryDashboard cell#2 temp — hardcoded >40 trip + "Limit: 45°C" -> routed to
  isFodBatteryWarning + FOD warningTempC (35), trigger and label now single-sourced.
- **fleet** ConstellationFleetView "In -14m" -> "In 14m" for a future pass.
- **mathworks** "Download SLX Bundle" false "queued for download" toast -> honest "no artifact".
- **scenarios** "Copy YAML" toast fired before async clipboard write -> await + honest reject/absent msg.
- **sim** networkFor() unknown phase returned undefined (runtime fall-through) -> default: return [].
- **shared** commandVocabulary stale "8 commands" comment -> 9 (EPS_ENABLE_EMERGENCY_SHEDDING).

### Previously "NOT yet fixed" — re-verified item by item on 2026-11-06: every one is closed
Each entry below was re-checked against the current tree (not against this file's
own notes) by resolving the named code. All twelve are FIXED, or were never true.
The list is kept because "the reviewer said it was open" is exactly the kind of
claim that rots into a false defect backlog; the line numbers are the proof, and
`docs/` cites them where a gate owns the behaviour.

- console TelemetryDashboard RW-2 TEMP tile — FIXED. `TelemetryDashboard.tsx:397`
  compares against `FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC` (45, single-sourced
  from `src/shared/fodThresholds.ts:28`); the hardcoded 35 and the duplicated caption
  are both gone, and the tier is pinned by `fodThresholdPhysicsContract`.
- services apiAuth.ts getApiToken mint-per-call storm — FIXED. `apiAuth.ts:189` reads
  `if (cachedToken && (!expiringSoon || !refreshBudgetLeft))`: the `&& !expired` clause
  that collapsed the plateau was deleted, so an expired token against a down endpoint
  returns the cached value at the cap instead of falling through to `mintUncached()`.
- server `RedisSessionStore.walPending` dead Set — FIXED, and the claim's location was
  wrong: the class is `src/server/src/rooms/sessionStore.ts`, not `server.ts`, and the
  Set no longer exists there (`sessionStore.ts:262` records its removal as dead code).
  Phantom test citation and the instructor bypass were also closed: `server.ts:917`
  runs the `FLIGHT_COMMANDS` vocabulary check three lines BEFORE the instructor
  short-circuit at :924, so the role is no longer exempt.
- models mlMetadataHonesty "16-32 days old" / "16 of 17 healthy" — FIXED this session
  (task #3): the claims are generated from the metadata files instead of typed.
- 3d "10 Hz render loop" — FIXED: the phrase is gone from `src/` (0 hits). Render runs
  at display rate via R3F `useFrame`; 10 Hz is the telemetry tick
  (`physics.worker.ts:70` `TICK_MS = 100`). `OrbitalMotionRig.tsx:183` now gates
  `inclinationDeg` with `Number.isFinite` in the ECI path, `RealisticSpaceEnvironment.tsx:737`
  resets `sceneSunState.live` in the unmount cleanup, and `sceneSunState.test.ts:80`'s
  tautology is now a comment explaining why the cross-handle assertions at :98/:101
  replaced it.
- mcc GoNoGoPoll "ALL GO" over a STANDBY round — FIXED: `GoNoGoPoll.tsx:158` requires
  every response to be literally `'GO'`; a STANDBY round renders `COMPLETE` (:161),
  while round *progression* still accepts STANDBY as answered (`pollSequencer.ts:179-184`),
  which is the documented intent.
- mcc `missionClockFormat` census — FIXED TWICE, which is the finding. The "measured
  census (six)" this line complained about was replaced by a re-measurement claiming
  "eleven non-test sites across eight files"; that number was also wrong (measured:
  8 template lines in 7 non-test files, with four of its own line numbers pointing at
  prose and one named file holding no stamp). The census is now a gate —
  `src/web/tests/unit/missionClockCensus.test.ts` — which additionally scans the JSX
  `T+{…}` form the comment's grep could never see, and found an unguarded
  `T+{step.completedAt}s` at `FDIRChecklistPanel.tsx:403` that has been censused as a
  known-raw site rather than left invisible. Numbers no longer live in that comment.
- mcc defaultPollConsoles.test:72 tautology — FIXED (`defaultPollConsoles.test.ts:73-81`:
  two import handles + element identity, which fails if the export becomes a rebuilding
  getter). TrendRecorder legend dep — FIXED with a recorded revert proof
  (`TrendRecorderPanel.test.tsx:132-133`, mechanism present at `TrendRecorder.tsx:594`).
  K3-61 shell keydown `<select>` guard — FIXED this session (task #2).
- sim `physicsGolden` phantom refs — NOT A BUG as described. `src/web/tests/unit/physicsGolden.test.ts`
  exists, and the `sim/` citations that name it now say explicitly what it does NOT pin
  (`groundStationSeed.ts:21`: a station-coordinate edit would not be caught). The string
  this line quoted ("hashes pin that") is gone from the repo.

### Full quiet-tree gates (all writers done; scratch on C: to spare the 97%-full C:):
- web vitest: 278 files / 5,077 passed, 1 skipped, 0 failed
- server vitest: 65 files / 680 passed, 0 failed
- web tsc (app + tests) + server tsc: clean
- oxlint: clean
- ML pytest: 47 passed
- archival packs: 4/4 valid
NOTE: the whole working tree carries a uniform 03:43:21 mtime (a bulk-restore/checkout event), so
mtime is UNRELIABLE for author attribution here — git diff vs HEAD (last commit 055b1fb) is the only
clean signal for who changed what. ~452 files uncommitted.
