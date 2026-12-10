# OrbitDeck — Issues & Required Fixes catalog

Date 2026-12-04. Branch `spike/g2-fault-contribution`, HEAD `99d59f76` plus an
uncommitted working tree (183 changed paths: 156 modified, 27 untracked).

**Evidence base.** Every row was established by (a) one of nine line-by-line
slice readers whose per-file evidence lives in `docs/read-atlas/`, and (b) my
own first-hand re-check of every Critical and High row plus a sample of the
Medium/Low rows at the working tree. Rows whose reader claim did not survive
re-check were corrected in `docs/read-atlas/corrections.md` and are stated here
in the corrected form. Rows marked **SUSPECTED** were not reproduced; all
others were.

**How to read the tables.** Severity = business impact × risk if shipped
as-is. Priority = order I would work them, considering blast radius and
dependencies. Effort is focused engineering time including tests. "Timeline"
is the window I recommend relative to now, not a deadline commitment.

**What is already accounted for.** The prior catalog
(`docs/senior-engineer-review-2026-12-01.md`) closed ~70 items. This catalog
only lists problems that are still true in the working tree; where an old row
was wrong or has since been fixed, the Notes column says so.

---

## 1. Critical

None. No row in the tree is a data-loss, RCE, or authentication-bypass defect.
The highest-risk item (the uncommitted redesign, C-1 below) is a process risk,
not a code defect, and is listed first because it is the one thing that could
destroy work irrecoverably — the repo has already lost ~95 uncommitted lines to
an overwrite once (`outputs/audit-2026-09-30/INCIDENT-physicsEngine-data-loss.md`).

| ID | Issue | Evidence | Sev | Pri | Effort | Deps | Timeline |
|---|---|---|---|---|---|---|---|
| C-1 | **The completed redesign is still uncommitted.** The user confirmed the design system (untracked `flight-brief.css` imported by `index.css`), landing components (`PilotSection.tsx`, `SpacecraftFilm.tsx`), Instrument Sans font, `viewer.css`/`evidence-report.css`, the four redesign e2e specs and the new startup docs are finished work awaiting a commit. Verified 2026-12-04: app typecheck, tests typecheck, lint, production build and the landing suites (57/57) all pass on the working tree — the remaining risk is only that it lives in one uncommitted tree. | `git status --porcelain`; gates run 2026-12-04 | Critical (process) | P0 | 0.5 d (commit in logical batches) | none | Immediately |

## 2. High

| ID | Issue | Evidence | Sev | Pri | Effort | Deps | Timeline |
|---|---|---|---|---|---|---|---|
| H-1 | **Commercial plan limits are never enforced.** `checkRoomLimit`/`checkTraineeLimit` have **zero call sites**; room creation enforces only the hardcoded per-operator cap of 8. A paid account gets free-tier limits; a downgrade never binds. Failure: enterprise customer cannot open the rooms they paid for — or, worse, a cancelled plan keeps working forever. | `src/server/src/commercial/entitlements.ts:439,486` (defs only); `src/server/src/server.ts:912,2928-2930` | High | P1 | 2 d | needs account→room linkage in the room-creation path (rooms are not account-owned today) | This sprint |
| H-2 | **FDIR checklist submits recovery commands to the local twin even on a follower seat.** `WorkspaceGrid` defines `routedExecuteCommand` and hands it to `TelemetryDashboard` (:247) but hands the RAW `onExecuteCommand` to `FDIRChecklistPanel` (:223). The dashboard path was fixed in `af4f9fd1` with a dedicated suite (`WorkspaceGridUplinkRouting.test.tsx`); the checklist path was not covered by that fix. Failure: follower answers a checklist step → UI prints ACK, host twin unchanged → the drill silently diverges. | `src/web/src/components/layout/WorkspaceGrid.tsx:202-204,223,247`; `af4f9fd1` | High | P1 | 2 h | none | This sprint |
| H-3 | **WebXR voice confirm accepts a negated reply.** `/^confirm|confirmed|execute|yes|yeah|yep$/i` — alternation binds left, so "confirm no" matches `^confirm` and **executes** the pending spacecraft command. This re-opens the exact tail-negation bypass `voiceIOService.isAffirmation` was hardened against (and which its suite pins). Voice is an untrusted channel per the module's own contract. | `src/web/src/utils/webxrManager.ts:228-237` | High (safety) | P1 | 1 h | none | This sprint |
| H-4 | **Billing replay check is O(trail) per webhook and the trail is uncapped.** `hasApplied()` loads and JSON-parses the *entire* `billing-events.jsonl` on every webhook (`list(Number.MAX_SAFE_INTEGER)`); unlike the AAR log, this trail has no retention cap. Failure: after a year of webhook traffic each event costs a full-file parse on the request path, and the file grows unbounded on the data volume. | `src/server/src/commercial/billing.ts:387-413` | High | P2 | 4 h | none | 2 weeks |
| H-5 | **Commercial signup is two non-atomic writes.** `createAccount` then `provisionSeat`: a failing seat provision (duplicate email 409, weak password, disk error) leaves an orphan account consuming an id and appearing in `listAccounts` with no owner; retrying creates a **second** account. | `src/server/src/routes/commercial.ts:380-387` | High | P2 | 4 h | none | 2 weeks |
| H-6 | **`/api/spaceweather` re-stamps cache freshness from stale feeds.** The composed-from-streams branch sets `spaceWeatherCache.ts = Date.now()` unconditionally, even when `kpStale`/`xrayStale` are true. Failure: `/metrics` `cache_age_seconds` reports "fresh" for hours-old data — silently defeating the staleness observability built for this exact purpose. | `src/server/src/server.ts:1794,1877` | High | P2 | 2 h | none | 2 weeks |
| H-7 | **A failed AAR index backfill is never retried in-process.** `backfillPromise` is assigned once and never cleared; its `.catch(() => {})` swallows the failure. Failure: one transient disk error at first read leaves the index permanently empty for the process lifetime — every AAR page falls back to a full-file scan with no signal, and no later read triggers a fresh attempt. | `src/server/src/persistence.ts:466-482` | High | P2 | 2 h | none | 2 weeks |
| H-8 | **The Unity player build cannot fail CI.** `SrdBuild.cs` logs `Debug.LogError` on a failed `BuildPlayer` but never calls `EditorApplication.Exit(1)`; under `-batchmode -quit` the process exits 0. Any CI wrapper keying on exit code accepts a broken player build. | `unity-srd-viewer/Assets/Editor/SrdBuild.cs:46-53`; `unity-srd-viewer/Assets/Scripts/SrdBuild.cs` (same flow) | High | P2 | 1 h | none | 2 weeks |
| H-9 | **The Unity scene smoke gate disagrees with the committed scene.** The gate demands a secondary FillLight, max directional intensity ≥ 3.0, and Bloom intensity ≥ 0.7. The committed `Main.unity` has exactly **one** directional light at intensity **1.2**, and the volume profile has Bloom intensity **0** (threshold 0.9). Either the gate fails on every run (nobody runs it) or the scene drifted after the gate was written. Both are silent-failure modes. | `SrdSceneSmokeGate.cs:108-139`; `Main.unity` (1 directional light, `m_Intensity: 1.2`); `DefaultVolumeProfile.asset` (Bloom `m_Value: 0`) | High | P2 | 4 h (decide which is authoritative, then reconcile) | product call on intended look | 2 weeks |
| H-10 | **T2-B1 is red in the tree and two suites contradict each other.** `SET_ATTITUDE_MODE` still ACKs any string as NadirPointing, so `SunPointing`/`TargetTracking` are no-ops while the command reports success. The untracked red-first test fails today (**I ran it: 5 failed, 2 passed**) and the tracked `physicsEngine.test.ts:56-73` pins the old ACK-always behaviour. One of the two suites must be red. | `src/web/src/sim/physicsEngine.ts:1065-1072`; `attitudeModes.test.ts` (untracked); `physicsEngine.test.ts:56-73` | High (honesty) | P1 | 1 d (implement the three modes or reject them; delete the pinned-ACK test) | none | This sprint |

## 3. Medium

### 3.1 Server / platform

| ID | Issue | Evidence | Sev | Pri | Effort | Deps | Timeline |
|---|---|---|---|---|---|---|---|
| M-1 | Deprecated, ownership-free `deleteScenarioPack` still exported; one new importer re-opens arbitrary pack deletion with no compile-time warning. Its own header says "DELETE THIS EXPORT" once three test call sites move. | `src/server/src/persistence.ts:833-845` | Medium | P2 | 2 h | migrate 3 test call sites | 2 weeks |
| M-2 | RS256 half-pair boot guard duplicated verbatim in `server.ts` and `auth.ts`; two fail-closed copies that can drift, and which runs first depends on import order. | `src/server/src/server.ts:154-197` vs `auth.ts:72-131` | Medium | P2 | 2 h | none | 2 weeks |
| M-3 | A "should be unreachable" branch can persist a **null-payload WAL entry**: `pendingWalEntry` returns `payload: null as never` while its comment claims a snapshot fallback, but `set()` only checks `appendWal`'s return value, so the null entry is RPUSHed. Recovery replay would then trust a WAL with a hole. | `src/server/src/rooms/sessionStore.ts:469-491` vs `455-467` | Medium | P2 | 1 h (return `null` from `pendingWalEntry` and snapshot instead) | none | 2 weeks |
| M-4 | `handover.revoked` grows without deduplication (`push` per revoke, linear scan per join). | `src/server/src/server.ts:3020` | Medium | P3 | 1 h | none | 1 month |
| M-5 | Five security-relevant env vars read but missing from `.env.example`: `BILLING_WEBHOOK_SECRET`, `ORBITDECK_BEHIND_PROXY`, `JWT_ISSUER`, `JWT_AUDIENCE`, `N2YO_API_KEY`. Following the example exactly ships a deployment with no billing webhook, unexpected JWT scope, and a silently disabled keyed TLE feed. | `src/server/src/server.ts:4416`; `auth.ts:217-218`; `streams/liveStreams.ts:442`; `.env.example` (17 keys) | Medium | P2 | 1 h | none | 2 weeks |
| M-6 | Two independent repo-root resolvers with different fallbacks (persistence throws on filesystem-root, telemetry returns the corrected relative path) — AAR and telemetry data can resolve to different trees after one anchor change. | `persistence.ts:72-106` vs `routes/telemetry.ts:66-88` | Medium | P3 | 2 h | none | 1 month |
| M-7 | `liveStreams` bypasses the shared logger (own pino instance; honours only `NODE_ENV=test`, not `ORBITDECK_TEST=1`) — noisy logs in suites that use the other var. | `src/server/src/streams/liveStreams.ts:25-28` vs `logger.ts:16` | Medium | P4 | 30 min | none | 1 month |
| M-8 | `k6-load.js` is outside the TypeScript project (not in any tsconfig include) so route renames rot it silently. | `src/server/tsconfig.json`; `src/server/k6-load.js` | Medium | P4 | 2 h (port to TS or add checkJs) | none | 1 month |
| M-9 | `parseKpLatest` refuses a legitimate single-sample NOAA Form 2 payload (pinned as BUG-4 tripwire, never fixed). The "latest Kp" surface can reject a valid one-row response. | `src/server/src/streams/spaceWeatherParser.ts`; `src/server/tests/streams.test.ts:110-116` | Medium | P3 | 3 h | none | 1 month |
| M-10 | Dist-parity is checked by grepping built output for two strings; a refactor that keeps behavior but changes wording silently disables the gate. | `.github/workflows/ci.yml` dist-parity step | Medium | P3 | 4 h (assert behavior via a boot test instead) | none | 1 month |

### 3.2 Web / frontend

| ID | Issue | Evidence | Sev | Pri | Effort | Deps | Timeline |
|---|---|---|---|---|---|---|---|
| M-11 | **Scenario authoring gates save on the stale debounced validation.** `handleSaveScenario` computes fresh `validationNow().compiled` but then checks `!yamlValidation.valid` (300 ms debounced) and quotes the stale error — a just-typed valid edit is refused with the previous error. | `src/web/src/components/scenarios/ScenarioAuthoringModal.tsx:189-192` | Medium | P2 | 1 h | none | 2 weeks |
| M-12 | **The G2 input-to-render gate is 10× looser than its own prose.** Comment says "<500 ms (10× margin over the 50 ms twin gate)"; assertion is `toBeLessThan(5000)`. A 9× regression passes. | `src/web/tests/e2e/fdir.spec.ts:9-11,124` | Medium | P2 | 2 h (first measure real headroom, then tighten) | flake budget | 2 weeks |
| M-13 | **AAR benchmark display constant defined twice** (`BENCHMARK_DISPLAY_SCALE_SECONDS = 180` in the modal and in the observations module) with nothing asserting agreement — the operator bar and the certificate path can disagree about the same run. | `AfterActionReviewModal.tsx:35`; `aarEvaluatorObservations.ts:33` | Medium | P2 | 30 min (import one from the other + pin) | none | 2 weeks |
| M-14 | **The console scoring model is documented as single-sourced but still inlined in `twinStore`** (including the 99-cap "Mission Impaired" rule) — a change applied only in `scoring.ts` would leave live AARs on the old formula. The residual is documented in `scoring.ts` as awaiting the store wave. | `src/web/src/scenarios/scoring.ts:16-26`; `src/web/src/state/twinStore.ts:1107-1137` | Medium | P2 | 3 h | store wave | 1 month |
| M-15 | **`getEarthClouds` is still non-deterministic** (`Math.random()` for polar wisps and ITCZ cells) — the lone survivor after the seeded-determinism sweep. Cloud cover re-rolls every cold load; no parity test can see it. | `src/web/src/components/3d/proceduralTextures.earth.ts:639-657` | Medium | P3 | 2 h (seed like the other generators) | none | 1 month |
| M-16 | **BUG-2 pinned as-is: the master-alarm sr-only announcer is never emptied.** After an alarm resolves, the region still reads "Critical alarm: …" at `role="alert"` — an AT user is told an emergency exists on a quiet board. The suite documents the defect instead of preventing it; product decision outstanding. | `MasterAlarmPanel.test.tsx:526-540` (pins it); `MasterAlarmPanel.tsx` effect sets only | Medium (a11y) | P2 | 1 h (clear on resolve + update the pin) | UX decision on what to announce | 2 weeks |
| M-17 | **Two scenario packs can never mint a verified certificate.** Criteria in `ADCS-ST-003` and `EPS-BAT-002` match rules hard-coded `unevaluable`, forcing `indeterminate` in `assessMissionSuccess`; the campaign that mirrors them does not surface the consequence. | `src/scenarios/adcs/ADCS-ST-003.yaml:85`; `eps/EPS-BAT-002.yaml:78`; `src/shared/successCriteria.ts:240-243,282-285`; `successCriteriaWiring.ts:147-156` | Medium | P3 | 3 h (implement the two criteria or mark the packs/propagate the limit) | evaluator work | 1 month |
| M-18 | **`useSeatOccupancy` race was hardened without a regression test.** The report (`stateHooksDefectReport.md`, HIGH) is now defended by generation guards in the code, but no test pins the fix — the leak can return silently. | `src/web/src/hooks/useSeatOccupancy.ts:140-185`; `src/web/tests/unit/stateHooksDefectReport.md` | Medium | P2 | 3 h (write the RED/GREEN generation-race test) | none | 2 weeks |
| M-19 | **`aarPersist` is the only service with no network deadline** — bare `fetch` on both POST and export, so a hung request leaves the fire-and-forget promise pending forever. House-pattern outlier; read side (`aarHistory`) already has the deadline. | `src/web/src/services/aarPersist.ts:145-149,227-229` vs `httpDeadline.ts` users | Medium | P3 | 1 h | none | 1 month |
| M-20 | **`socketService.getRoomToken` dead duplicate write** — `if (roomTokenExpiresAtMs === null) roomTokenCache = token;` immediately after an unconditional identical assignment. Harmless but misleading. | `src/web/src/services/socketService.ts:195-199` | Medium | P4 | 10 min | none | 1 month |
| M-21 | **FOD rulebook single-sourcing stops at THERMAL/COMMS** (thresholds still prose) and `InstructorControlPanel` hard-codes "24 V" against the shared 24.5 V bus tier — two surfaces can disagree with the physics. | `FlightOpsRulebookModal.tsx:93-124`; `InstructorControlPanel.tsx:304` | Medium | P3 | 3 h | none | 1 month |
| M-22 | **`Inclination` is silently ignored by the C++ twin** — `inc_deg` accepted by the constructor and facade, unused; latitude hard-codes 97.4°. A 53° GalaxEye caller gets an SSO ground track with no warning. | `src/models/twin/orbitdeck_twin_model.cpp:36-39,136` | Medium | P2 | 1 d (honour the parameter; re-measure hash) | parity work | 1 month |
| M-23 | **C++ twin header contradicts its own implementation on J2 precession** — header says unimplemented ("restore it with the integration step — not before"), `.cpp` and README implement it. Following the header's own "delete unbacked claims" rule would delete live physics and shift the G6 hash. | `orbitdeck_twin_model.h:190-199` vs `.cpp:116-129`; `README.md:234` | Medium | P2 | 1 h (correct the header) | none | 2 weeks |
| M-24 | **Parity documentation exists in four contradictory generations** (`369edbd…`, `d9fc6b24…`, `00fff8b8…`, `8834ee2a…`) with assertion counts both 49/50 and 61/62 across live docs. A reader can record the wrong baseline. | `parity_golden.txt:12,25,36`; `src/models/twin/README.md:122,138`; `verify_twin.cpp:704-732`; `docs/twin-srd-audit-2026-10-17.md:16-18`; `docs/senior-engineer-review-2026-12-01.md:94` | Medium | P2 | 3 h (one PARITY.md authority; mark old rows superseded) | agreement on which measurement is current | 2 weeks |
| M-25 | **Tracked build artifacts are stale/unreviewable**: `verify_twin.exe` (built 2026-10-20, predates TWIN-01), and tracked `__pycache__/*.pyc` whose own `.gitignore` records they were "tracked by accident". | `src/models/twin/verify_twin.exe`; `src/models/ml/__pycache__/`; `.gitignore:81-85` | Medium | P3 | 30 min (`git rm --cached`) | none | 2 weeks |
| M-26 | **Unity committed scene embeds the EULA-gated Sony prefab** — fresh checkouts open with a missing prefab instance, and the "no plugin needed" EditMode claim is false (a test reads the gitignored tree). | `Main.unity` prefab instance 871160685; `unity-srd-viewer/.gitignore:23-25`; `SrdProjectSettingsTests.cs:38-46`; `Assets/Tests/README.md:33-41` | Medium | P3 | 2 h (guard/skip + document plugin requirement) | Sony plugin availability | 1 month |
| M-27 | **URP-17 transparency recipe applied inconsistently** — "translucent" ring/gauge/cone materials use the documented no-op `_ALPHABLEND_ON` path and render opaque; the correct utility is called by no runtime script. | `SrdUrpMaterialUtility.cs:1-22`; `SrdViewerBootstrap.cs:200-227`; `SrdFlightGauges.cs:80-83` | Medium | P3 | 4 h | Unity visual review | 1 month |
| M-28 | **Ground-station contact can never fire in the committed scene** — stations sit on a 40 m Earth, contact is tested at <0.45 m from the dish; `coneHalfAngleDeg` unused (beams, not cones). | `SrdGroundTrackCones.cs:30-33,85-100,148` | Medium | P3 | 4 h (fix scale or contact test) | scene decision | 1 month |
| M-29 | **`FormatServerErr` drops `details`-only payloads** — the gateway's zod validation shape collapses to "server error"; the suite pins the generic default instead of the gap. | `SrdConnection.cs:466-483`; `SrdConnectionErrorFormatTests.cs:63-69` | Medium | P3 | 1 h | none | 1 month |
| M-30 | **Hotkey collisions in Unity viewer** — F1 handled by two components (one press toggles two help surfaces); W both orbits and toggles space weather. | `SrdVolumetricOnboarding.cs:163-170`; `SrdDesktopOverlay.cs:64-70`; `SrdInspectionController.cs:148-151,252-255` | Medium | P3 | 1 h | UX decision on bindings | 1 month |
| M-31 | **SRD CI workflow runs Node 20 while claiming it matches ci.yml "EXACTLY"** (ci.yml is Node 22 in every job). Silent toolchain split for the protocol-check tooling. | `.github/workflows/srd-protocol.yml:113-115,190` vs `ci.yml:37,117,464,515,753` | Medium | P2 | 15 min | verify tools on 22 | 2 weeks |

### 3.3 Tests / gates (test-integrity debt)

| ID | Issue | Evidence | Sev | Pri | Effort | Deps | Timeline |
|---|---|---|---|---|---|---|---|
| M-32 | **`__t2b1Capture.test.ts` ships in the suite** — a "TEMPORARY pre-fix capture" with zero assertions that runs on every `vitest run`. | `src/web/tests/unit/__t2b1Capture.test.ts:1,21-42` | Medium | P2 | 5 min (delete with H-10) | H-10 | 2 weeks |
| M-33 | **Test type-checking is unwired**: the `tsconfig.json` solution references only app+node projects and no npm script runs `tsc -p tsconfig.tests.json`, while `design-coverage.md:31` claims it passed. | `src/web/tsconfig.json`; `src/web/package.json` scripts; `src/web/docs/design-coverage.md:31` | Medium | P2 | 2 h (add to `build` or a `typecheck:tests` script + CI) | none | 2 weeks |
| M-34 | **Two suites pin opposite billing-webhook behaviour** — `commercialRoutes.test.ts:576-607` expects 401 under a pre-fix mount harness; `g4NamedTraineeSeats.test.ts:219-244` expects 200 on the real gateway. The stale one misdescribes the shipped system. | `src/server/tests/commercialRoutes.test.ts:576-607`; `g4NamedTraineeSeats.test.ts:219-244` | Medium | P2 | 3 h (delete/rewrite the minimal-harness case to the real mount) | none | 2 weeks |
| M-35 | **Vacuous pins**: `expect(seat.status).toBe(200)` on a local literal; `const text = ''` then `not.toContain`; an "no accumulation" test that never measures; a "pool reuse" test asserting only "doesn't throw"; two boot guards that pass silently with no `dist/`. | `missionJournal.test.ts:292-293`; `SimulinkModelViewerModal.download.test.tsx:52-55`; `GroundStationCones.test.tsx:480-501`; `s2Hygiene.test.ts:327-357`; `aarIndexBootGuard.test.ts:59-65`; `prodTestSurface.test.ts:165-170` | Medium | P3 | 1 d (make each assertion falsifiable) | none | 1 month |
| M-36 | **Source-text guards anchored on line numbers/comment text** will rot on any refactor (700-char windows, comment end anchors, line citations into a 4.6k-line file). | `rs256HalfPairGuard.test.ts:58`; `f5MintSignerDelegation.test.ts:172`; `w56MetricsAuth.test.ts:131`; `walBounding.test.ts:289` | Medium | P3 | 1 d (extract anchors into named constants or assert via behavior) | none | 1 month |
| M-37 | **`tsCppParity.test.ts` writes into `src/models/twin/` on first capture** — a test that mutates the repo on a fresh clone. | `tsCppParity.test.ts:313-316` | Medium | P3 | 1 h (fail with a capture instruction instead) | none | 1 month |
| M-38 | **`__vacuityProbe.mjs` hardcodes `D:/OrbitDeck`** and audits a frozen list of 30 files, exiting 0 regardless — cannot run in CI or on another checkout. | `src/web/tests/unit/__vacuityProbe.mjs:9`; `tools/vacuityProbe.mjs:11-68` | Medium | P4 | 2 h (repo-relative + exit non-zero) | none | 1 month |
| M-39 | **`check_vault_links.py` is not wired to any gate** — its docstring calls it "usable as a CI gate"; broken vault links ship green. | `tools/check_vault_links.py:14-16`; `.github/workflows/ci.yml` (no reference) | Medium | P3 | 1 h | none | 1 month |
| M-40 | **E2E timing gates ride on retries**: Playwright runs 1 worker with 1 retry in CI; wall-clock gates (G2 latency, p95 frame budget, remount soak) treat a retry as green. | `src/web/playwright.config.ts:14-15`; `fdir.spec.ts`, `perf.spec.ts`, `remount-soak.spec.ts` | Medium | P3 | 4 h (quarantine flakes explicitly instead of retrying) | M-12 | 1 month |
| M-41 | **`Spectacle`: the new untracked redesign specs are Playwright-only and add no unit coverage**; `SpacecraftFilm` has e2e coverage of autoplay/reduced-motion but zero unit pins, and coverage thresholds are global (68/58), so a large new untested area is masked by aggregate coverage. | `src/web/tests/e2e/spacecraft-film.spec.ts`; `vite.config.ts:157-168`; `SpacecraftFilm.tsx:23-90` | Medium | P3 | 4 h (unit-pin the film gating; add per-directory thresholds or a coverage floor for landing/) | none | 1 month |

## 4. Low

| ID | Issue | Evidence | Sev | Pri | Effort | Deps | Timeline |
|---|---|---|---|---|---|---|---|
| L-1 | `trimOwner` (per-owner AAR retention) implemented but has no call sites; one busy org can still evict another's records under global caps. | `src/server/src/aarIndex.ts:270-286` | Low | P3 | 2 h (wire into the retention sweep) | capacity decision | 1 month |
| L-2 | `k6-load.js`, `liveStreams` logger, unused server imports (`csvParse`, `MemoryStore`, `inspectToken`, `verifyToken`), `per-run` metrics fields never rendered, `RateLimiter.clear()` documented test-only but public. | `server.ts:21,54,87-90`; `routes/metrics.ts:55-56,82,98,168`; `rateLimiter.ts:174` | Low | P4 | 2 h | none | 1 quarter |
| L-3 | `stackedStripPanelLogic.ts` is dead (zero importers) while `StackedStripPanel` keeps a divergent local copy — deletion candidate. | `components/mcc/stackedStripPanelLogic.ts`; `grep` shows no importers | Low | P4 | 30 min | none | 1 quarter |
| L-4 | `commandVocabulary.ts:33-36` says the vocabulary is 9 commands and the depth test "pins the count at 9" — there are 12; the assertion was updated but the comment and the test **title** ("contains exactly 9 flight-qualified commands") were not. | `src/shared/commandVocabulary.ts:33-36`; `src/server/tests/commandVocabularyDepth.test.ts:14,34` | Low | P3 | 15 min | none | 1 month |
| L-5 | ~20 stale source-line citations across headers (`twinTransport.ts:148-149`, `liveTelemetryService.ts:58-62`, `faultModels.ts`, `useSatelliteState.ts:57-66`; `MissionDebriefModal.w59.test.tsx:57`; `ConstellationFleetView.test.tsx:108-117`; `PricingModal.tsx:12`; `SeverityChip.tsx:6-9`; `PilotReportModal.tsx:29-32`; `AdoptionWorkspace.tsx:81-82`) — one pair (`faultModels` vs contract-checked `faultRouting`) is worth fixing because the other half is scraped. | as listed | Low | P4 | 3 h | none | 1 quarter |
| L-6 | `physicsEngine.ts:1593-1597` comment scar starts mid-sentence ("— a 78 °C RW-2 bearing fault left the FLIR…") on the thermal-coupling rationale. | `src/web/src/sim/physicsEngine.ts:1593-1597` | Low | P4 | 10 min | none | 1 quarter |
| L-7 | `TelemetryRingBuffer.getFrame` returns a live `subarray` of internal storage with no read-only type; `CampaignOrchestrator.getProgress()` returns the live mutable progress object. | `telemetryRingBuffer.ts:53`; `campaignOrchestrator.ts:1334-1336` | Low | P4 | 1 h | none | 1 quarter |
| L-8 | `setSpacecraftModel` does not reset `tickIndex`/`alarmSequenceId` while resetting nearly every other per-vehicle field — alarm ids continue across a vehicle swap. | `physicsEngine.ts:431-452` | Low | P4 | 30 min | none | 1 quarter |
| L-9 | `mlMetadataHonesty.allPresentableAsCurrent` is structurally unreachable (requires zero evaluation-date spread; four models deliberately carry four dates) — any UI branching on it always takes the stale path. | `src/models/ml/mlMetadataHonesty.ts:404-421` | Low | P4 | 1 h (redefine or delete) | none | 1 quarter |
| L-10 | ONNX/joblib artifacts carry no producer version pin; export-time parity is not served-time parity. | `src/models/ml/onnx/*.onnx` header; `train_on_real_data.py:346-352` | Low | P4 | 4 h | retrain window | 1 quarter |
| L-11 | Hardcoded `D:/OrbitDeck` in tracked twin tooling and `vitest.parity-dump.config.ts:8` `server.fs.allow` — parity-dump pipeline fails on any other checkout layout. | `src/models/twin/tools/ts_parity_dump.test.ts:11`; `ts_parity_fallback.test.ts:40`; `vitest.parity-dump.config.ts:8` | Low | P4 | 1 h | none | 1 quarter |
| L-12 | `pilotReport` tiles computed from a 50-record page presented as full history (server `total` discarded) — the copy was fixed (`e3b3a62c`) but pagination awareness is still absent. | `PilotReport.tsx:194-231`; `aarHistory.ts` | Low | P4 | 2 h | none | 1 quarter |
| L-13 | `RecordingImportButton` has no direct test (25 MB guard, parse-throw, re-pick paths only reachable via whichever suite happens to render it). | `components/replay/RecordingImportButton.tsx` | Low | P4 | 2 h | none | 1 quarter |
| L-14 | `ScenarioAuthoringModal` first-publish toast grammar bug is **pinned** ("pack flight-tested (1 steps reachable)") — fixing it requires updating the pin. | `ScenarioAuthoringModal.tsx:239`; `ScenarioAuthoringModal.w59.test.tsx:239` | Low | P4 | 15 min | none | 1 quarter |
| L-15 | Root hygiene: `src/models/twin/shared` is a stray 27-byte text file (`[1/3] compile model - lib`) from a shell redirect; 8 dangling `worktree-agent-*` branches pinned to `055b1fbe`; 3 stashes; ~40 scratch logs at root. | `git branch -a`; repo root listing | Low | P4 | 1 h | confirm none wanted | 1 month |
| L-16 | Doc-truth conflicts (see §6): ESA-ADB licence CC-BY-3.0-IGO vs none-declared with `datasets/` gitignored; OpenC3 price $33k/$35k/$100–165k; adoption draft still says "Four drill scenarios"; the Doc Accuracy Register itself inverted two authors. | `LICENSE:31`; `README.md:395`; `datasets/LICENSE_NOTE.md:15`; `.adoption-drafts/sections/why-adopt.md:14`; `research/giec-evidence-audit/results/Bruno_et_al_citation.json` | Low (commercial risk) | P3 | 1 d (single licence authority + regenerate adoption) | legal confirmation | 1 month |

---

## 5. Architectural issues (scalability, reliability, extensibility)

| ID | Issue | Impact | Sev | Recommended direction | Effort |
|---|---|---|---|---|---|
| A-1 | **Commercial entitlements exist as a module but are not part of any request path** (same class as the pre-`bd654b1f` commercial routes: "existed in modules, not the build"). | Paid-plan value cannot be delivered or enforced; the pricing surface is ahead of the product. | High | Make rooms account-scoped, then route creation/admission through `checkRoomLimit`/`checkTraineeLimit`; add integration tests on the real mount. | 3 d |
| A-2 | **Uplink routing is per-call-site** — each surface must remember to use the routed path (`CommandConsole`, `voiceUplink`, dashboard fixed individually; checklist missed). | Every new uplink surface re-introduces the follower-seat divergence. | High | Route once at the store/transport boundary (a single `executeUplink` that internally decides local vs gateway) and make raw execution unexported. | 2 d |
| A-3 | **Two front doors**: `ColdEntryBanner` (on the console) and `LandingView` (public) duplicate the product statement with different copy and counts. | Maintenance drift; users meet inconsistent onboarding. The senior review already flagged it. | Medium | Pick one front door; retire the banner or fold it into the landing's first console visit. | 1 d |
| A-4 | **AAR evidence trail has two retention regimes** (AAR log capped, billing trail uncapped) and two index-retention paths (global trim live, per-owner unshipped). | Unbounded growth next to deliberately bounded growth; noisy-neighbour eviction. | Medium | One retention policy module applied to both trails. | 2 d |
| A-5 | **Determinism is a claim, not a gate**: parity is red-by-design, cloud generation uses `Math.random()`, inclination is ignored in C++, and parity docs disagree on what "current" means. | The product's core promise (deterministic replay) is only partially enforced. | Medium | Close G6 deliberately (one hash authority, one measurement date), then flip the gate to blocking. | 1 wk |
| A-6 | **The web package's type/lint/coverage gates are uneven**: test TS unwired, global coverage thresholds, e2e timing gates rely on retries. | Regressions in tests and new large areas can ship green. | Medium | Per-directory coverage floors, `typecheck:tests` in build, flake quarantine list instead of retries. | 3 d |
| A-7 | **Unity project state is machine-dependent** (EULA-gated prefab in the committed scene; smoke gate disagrees with the scene; build can't fail). | A second developer or CI cannot reproduce the SRD pipeline. | Medium | Split scene assets into "core" and "plugin" scenes; make gates authoritative; fix exit code. | 3 d |

## 6. Doc-truth conflicts (commercial / legal risk)

| # | Conflict | Sources | Risk | Action |
|---|---|---|---|---|
| D-1 | ESA-ADB licence: "CC BY 3.0 IGO" vs **no licence declared** ("never 'open data'") | `LICENSE:31`; `README.md:395`; `datasets/LICENSE_NOTE.md:15-21`; `docs/startup-operations.md:20` | Misrepresentation of data rights in a product that sells to builders | One authority (licence note), regenerate the other rows; get legal sign-off. 1 h edit + review |
| D-2 | OPSSAT-AD: local MIT vs Zenodo CC BY 4.0 | `datasets/LICENSE_NOTE.md`; `provenance.yaml` | Attribution wording | Attribute per Zenodo (the note already says so); make it non-optional in the docs |
| D-3 | Server coverage gate: "DONE 80/72/73/78" vs "no coverage gate" vs health.json field absent | `PRIORITY_IMPLEMENTATION_PLAN.md:13`; `README.md:346-350`; `docs/continuous-build/health.json` | False assurance | Decide the policy, wire it, regenerate health.json |
| D-4 | Parity hashes in four generations, counts 49/50 vs 61/62 | see M-24 | G6 unclosable | PARITY.md authority (M-24) |
| D-5 | FNV-1a is not FNV-1a (offset basis missing a digit); the old CTest gate compared the C++ lambda to itself | `outputs/audit-2026-09-30/MASTER-CATALOG.md`; `README.md:159-170`; `docs/technical-stack.md:58-59` | Credibility of the parity claim | Rename or fix the hash; state measurement method precisely |
| D-6 | OpenC3 pricing: $33k vs $35k vs inferred $100–165k | `docs/pricing.md:171-175`; `docs/competitive-research-2026-11-29.md` R24 | Competitive claims | Restate as "published starting point only" |
| D-7 | Adoption draft says "Four drill scenarios" (library is 10) | `.adoption-drafts/sections/why-adopt.md:14` | Customer-facing understatement | Regenerate from the library count (the pipeline already computes counts elsewhere) |

---

## 7. Technical-debt register (effort + business impact)

| Item | Effort | Business impact if ignored | Timeline |
|---|---|---|---|
| Uncommitted redesign (C-1) | 0.5 d | Finished work is lost if the tree is damaged; also blocks review of the redesign itself | Immediate |
| Entitlements enforcement (H-1/A-1) | 3 d | Pricing tiers are fiction; cannot onboard paying customers honestly | This sprint |
| Uplink routing boundary (H-2/A-2) | 2.5 d | Follower-seat drills diverge silently; every new surface repeats the bug | This sprint |
| T2-B1 attitude honesty (H-10) | 1 d | A command that reports success and does nothing — the product's honesty stance is its differentiator | This sprint |
| Billing durability (H-4, H-5) | 1 d | Orphan accounts, unbounded trail, O(n) webhooks | 2 weeks |
| Metrics/logging honesty (H-6, H-7, M-7) | 0.5 d | Observability lies about freshness and failures | 2 weeks |
| Test-gate integrity (M-32…M-41) | 3 d | Regressions ship green; the suite's reputation is the product's safety net | 1 month |
| Parity single-sourcing (M-23, M-24, M-25, D-4, D-5) | 1.5 d | G6 can never close; determinism claim unverifiable | 1 month |
| Unity reproducibility (H-8, H-9, M-26…M-30) | 2 d | SRD demo pipeline works on one machine only | 1 month |
| Doc-truth sweep (D-1…D-7) | 1.5 d + legal | Licence misrepresentation risk in a commercial product | 1 month |

---

## 8. Recommended sequence

1. **Today** — commit the finished redesign in reviewable batches (C-1; gates verified green today); delete `src/models/twin/shared` and `__t2b1Capture.test.ts`; L-15 hygiene.
2. **This sprint** — H-2 (2 h), H-3 (1 h), H-10 (1 d), H-1 (2 d), H-8 (1 h), M-31 (15 min).
3. **Weeks 2–4** — H-4…H-9; M-1, M-2, M-3, M-5, M-33, M-34, M-24; D-1/D-2 legal review.
4. **Weeks 4–8** — the architecture items A-2…A-7 as their own workstreams.
5. **Quarterly** — L-row cleanup, doc regeneration, `TrimOwner` decision.

## 9. Open questions that block fixes (surface, don't guess)

| # | Question | Blocks | Options |
|---|---|---|---|
| Q-1 | Should rooms be account-owned, or is entitlement account-level only? | H-1/A-1 design | (a) rooms carry `accountId`; (b) compute account usage from seats; (c) defer enforcement and label pricing "indicative" |
| Q-2 | Which parity measurement is authoritative (hash + assertion count)? | M-24, D-4, G6 | (a) TS `d9fc6b24cd4adac0`; (b) re-measure both sides on one day; (c) declare G6 dormant with a dated report |
| Q-3 | Should the alarm announcer clear on resolve, or announce the all-clear? | M-16 | (a) clear; (b) "Alarm cleared" announcement |
| Q-4 | Is the Sony SRD plugin a supported dependency or a local demo? | M-26/A-7 | (a) document as required; (b) split scenes so core runs without it |
| Q-5 | JWT revocation across restarts — deployment choice (carried over from the senior review F7) | auth durability | Redis (compose profile) / persisted file / export-only |
| Q-6 | Worker boot 8 s grace vs this machine's 3 MB-free RAM — keep or tighten (carried over) | failover tuning | keep documented / add boot-progress ping |
