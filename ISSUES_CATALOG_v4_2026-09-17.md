# OrbitDeck — Issues & Required Fixes
## Evidence-graded remediation catalog · 17 September 2026

This standalone catalog supersedes the **status and prioritization** in `ISSUES_CATALOG_2026-09-12.md`. It gives each of the 41 original active IDs — BUG-01 through BUG-06, PERF-01 through PERF-12, SEC-01 through SEC-10, QL-01 through QL-05, ARCH-01 through ARCH-04, TD-01 through TD-04 — a dedicated audited entry. A further 15 follow-up IDs (SEC-11 through SEC-19, PERF-13, QL-06, QL-07, BUG-07, BUG-10, BUG-11) appear in prior handoff context without recoverable evidence; §7 carries them as **unreconciled inventory, not confirmed findings**, and they are not counted among the 41. It is an audit deliverable, not a statement that the project is complete. No application code was changed for this catalog refresh.

**ID coverage note:** the original register contains 41 active issue headings: BUG-01 through BUG-06, PERF-01 through PERF-12, SEC-01 through SEC-10, QL-01 through QL-05, ARCH-01 through ARCH-04, and TD-01 through TD-04. Each has a dedicated entry here. Its retirement footnote also refers to older IDs, including BUG-18 and ARCH-05; these are not additional active findings. Follow-up inventory is retained in §7, including the full SEC-11 through SEC-19 range and QL-06/QL-07. Entries without sufficient original evidence remain unreconciled, not confirmed findings.

## Executive assessment

1. **Critical / P0: repository integrity and backup.** Git cannot read HEAD. The recorded integrity artifact (`outputs/git-integrity-check.txt`) reports the full tally: **268 missing-blob lines**, **1,434 `failed to load pack entry` lines**, **2 `failed to load pack` lines**, and an unreadable last reflog commit object. Recovery of the original history is not established. Git has since been restored (24 commits readable today); the artifact figures date from the 2026-09-17 incident.
2. **High / P0: server-side relay authorization.** The host-command handler validates structure and membership but lacks the role policy used by the ordinary command route. Fix this before a shared-network deployment.
3. **High / P1: room isolation, host ownership and AAR ownership.** Source inspection confirms missing membership enforcement in three ordinary socket handlers, unconditional host reassignment, and AAR routes that authenticate but do not scope reads by owner.
4. **Performance work needs measured baselines.** Synchronous ESA-ADB reading remains in the request path. Prior bundle measurements are useful historical evidence, but old response-time, VRAM and throughput estimates are not fresh benchmarks.
5. **Do not reopen fixed work by copying old status.** SEC-01's public-identity flaw is addressed in current source; BUG-02/03 and SEC-05/08 also have verified remediation evidence. SEC-06 has a production guard, but development guest configuration remains a separate deployment concern.

## Evidence, severity and planning conventions

- **V — Verified:** observed command/test result in this conversation. Its date and scope matter.
- **S — Source-confirmed:** current code directly shows the mechanism; runtime business impact is not measured.
- **H — Historical / confirmation required:** carried from the September 12 audit; not independently reproduced in this refresh. These are investigation tickets, not newly proven defects.
- **R — Remediated:** implementation and available test/source evidence support closure of the stated defect. This does not mean Git history is recoverable.
- **D — Decision / no demonstrated defect:** keep a constraint or acceptance decision; do not invent a runtime failure.

**Severity:** Critical = loss of recoverability or severe operational trust; High = unauthorized state/data effects or major service disruption; Medium = bounded degradation or significant maintenance cost; Low = local cleanup or limited usability/coverage impact. For H items, severity is provisional.

**Priority:** P0 = today / before another shared deployment; P1 = within 1–5 working days and before the affected release; P2 = next 1–2 weeks; P3 = planned 2–6 week backlog. Calendar estimates assume one engineer, **one day = 8 working hours**, and include targeted tests, not external approval/waiting time. Dependencies marked advisory can be worked in parallel. Efforts overlap; do not sum them mechanically.

**Security scoring:** qualitative severity is used. The earlier catalog's numeric CVSS values were not independently validated and must not be treated as audited scores. A dependency audit result is time- and dependency-scope-specific, not proof that the application has no security issues. Security acceptance checks below are defensive; no executable attack payloads or third-party probing instructions are included.

## Verification ledger

| Check | Evidence and scope |
|---|---|
| Full server suite | V, earlier on September 17: **173/173 tests, 19 files**, after dependency and limiter changes |
| Server `tsc --noEmit` | V, same full-server verification command: exit 0 |
| Server production dependency audit | V, earlier September 17: **0 reported vulnerabilities** after update; installed `qs` **6.16.0** read during this refresh; audit not rerun here |
| Isolated limiter regression (SEC-08) | V, this refresh: **2/2**, 1 file; 14.76 s process duration including startup, not an API latency benchmark |
| Web federated tests | V, earlier September 17: **8/8** |
| Full web / Chromium E2E | Earlier pass only: **373/373** and **5/5**; not rerun for this document |
| Git status and log | V, this refresh: both return **fatal: bad object HEAD** |
| Git integrity | V, recorded 2026-09-17: `fsck --full --no-reflogs` exit **42**; artifact `outputs/git-integrity-check.txt` holds **268 missing-blob lines** (:1–275), **1,434 `failed to load pack entry` lines** (:283–1716) and **2 `failed to load pack` lines** (:281–282); reflog tip cannot be read by `cat-file` |
| Current source anchors | S: SEC-01 identity guard, SEC-02/03/04 handlers, AAR routes, JWT verification, synchronous reader and limiter implementation inspected |
| Lint / browser profiling / load testing | Not rerun. Earlier warning counts, resource estimates and proposed targets are explicitly historical or estimated |

A green functional suite does not demonstrate complete authorization coverage, browser resource stability, multi-instance consistency or recoverable version history.

# 1. Software bugs and behavioral verification

### BUG-01 — Ref writes during render
**H · Medium · P1 · 3–5 h · Dependency:** component lifecycle review; **Timeline:** within five working days, before Concurrent-mode/compiler rollout.
- **Location/example:** earlier `src/web/src/components/3d/SatelliteModel.tsx:95–99` assigned the state ref during render; similar findings were reported in viewer, campaign and checklist components. Old line anchors require refresh.
- **Safe reproduction:** run the web lint task; isolate each ref warning; in a local development build alternate telemetry updates while the viewer is mounted and inspect committed vs frame-loop state under React StrictMode.
- **Expected:** frame consumers read a committed snapshot. **Historical actual:** render-scope assignment; visual tearing was hypothesized, not reproduced. The historical 15-site count is not a current count.
- **Business impact:** intermittent display inconsistency and skipped compiler optimization.
- **Fix/acceptance:** move handoffs into an appropriate effect or external-store subscription; demonstrate stable frame snapshots without adding a one-frame lag.

### BUG-02 — Unused hosting closure in ML modal
**R · Low · P3/closed · 0 h remaining · Dependency:** none; **Timeline:** retain closure evidence.
- **Location:** `src/web/src/components/ml/MLAnomalyMonitorModal.tsx`.
- **Reproduction/history:** search the earlier revision for `twinStoreIsHosting`; it had a declaration but no callers. Current inspected file has no such declaration.
- **Expected:** use a deliberate hosting policy or remove dead code. **Current actual:** dead closure removed. Its former existence alone did not prove a missing authorization feature.
- **Impact/fix:** reduced maintenance noise; do not reintroduce an unused wrapper.

### BUG-03 — Weak federated weighting fixture
**R · Low · P3/closed · 0 h remaining · Dependency:** shared aggregation; **Timeline:** retain regression.
- **Location:** `src/web/tests/unit/federatedRounds.test.ts:36–45`.
- **Reproduction:** run that test file. Current fixtures use two nonzero contributions and assert **2.5** and **1.625**; all eight tests passed earlier September 17.
- **Expected:** both contributors affect weighted output. **Historical actual:** one fixture used zero for one dimension; that was a coverage-quality concern, not proof the old test passed every possible dropped-contributor mutation.
- **Fix/acceptance:** current explicit weighted means retained; optional mutation testing should prove any stronger claim of mutation sensitivity.

### BUG-04 — Texture tests reportedly skipped
**H · Low · P3 · 1–3 h · Dependency:** canvas test environment; **Timeline:** next 2–6 weeks.
- **Location:** `src/web/tests/unit/proceduralTextures.test.ts`, formerly two skipped cases.
- **Reproduction:** inspect skip declarations and run only that suite, recording passed/skipped counts.
- **Expected:** texture contracts run or have documented platform limitations. **Historical actual:** two excluded cases; current status unconfirmed.
- **Impact/fix:** a coverage gap rather than a proven rendering failure. Restore runnable assertions or explain the intentional exclusion; closure requires the actual test count.

### BUG-05 — Environment ownership/compiler warning
**D/H · Low · P3 · 1–3 h · Dependency:** React compiler policy; **Timeline:** compiler adoption, not emergency remediation.
- **Location:** `src/web/src/components/3d/RealisticSpaceEnvironment.tsx`.
- **Reproduction:** inspect environment assignment lifecycle and run the relevant compiler/lint check.
- **Expected:** effect-owned scene state with cleanup. **Earlier actual:** assignment already inside an effect with an ownership guard, despite a compiler warning. No render-scope runtime bug was established.
- **Impact/fix:** possible optimization bailout. Extract an ownership hook only if it resolves a confirmed warning without changing disposal behavior.

### BUG-06 — Campaign pause/resume boundary ordering
**H · Low · P3 · 2–4 h · Dependency:** campaign scheduler; **Timeline:** before timing-sensitive training claims.
- **Location:** `src/web/src/scenarios/campaignOrchestrator.ts`.
- **Reproduction:** use deterministic local/fake time; pause just before a scheduled event, advance wall time, resume, then compare event count/order with an uninterrupted mission-time run.
- **Expected:** exactly-once, stable mission-time ordering. **Actual:** no failing behavior established in this refresh; earlier catalog also called it unverified.
- **Impact/fix:** qualification timing could be misleading if confirmed. Add boundary tests first, then fix only the demonstrated scheduler defect.

# 2. Performance bottlenecks

Each ticket below separates historical measurements from calculated estimates and specifies the measurement needed for acceptance. No unmeasured millisecond or memory figure is presented as a current fact.

### PERF-01 — Heavy modules reachable from the initial bundle
**H · High · P1 · 8–16 h · Dependency:** Vite chunk graph and UI lazy boundaries; **Timeline:** within five working days after baseline capture.
- **Evidence/location:** earlier `src/web/dist/index.html` had 39 modulepreloads; built entry imported charts/PDF/physics; about 2.4 MB of heavy assets were reported eager. Build output is historical.
- **Expected/actual:** nonessential modals load on demand / previous entry graph pulled their dependencies early.
- **Measure:** rebuild, list preload URLs and compressed bytes; record three cold-cache navigation runs on fixed hardware/network and report median/p95 main-thread work and interactive time.
- **Impact:** slower demo startup; previous 1–2.5 s penalty is an estimate, not a benchmark.
- **Fix/acceptance:** remove eager dependency paths; fail CI if PDF/ML-only modules return to initial preload; compare before/after bytes and timings.

### PERF-02 — Large ML runtime and duplicated bundles
**H · High · P1 · 8–24 h · Dependency:** ML worker/fallback contract; **Timeline:** before release on constrained networks.
- **Evidence/location:** historical `dist/assets/ort-wasm-simd-threaded.jsep-*.wasm` was **27,797,172 B** (27.80 MB decimal / 26.51 MiB); two approximately 403–405 KB ORT bundles were observed. Not remeasured here.
- **Expected/actual:** inference assets downloaded only when needed / previous main-thread and worker paths both packaged runtime code.
- **Measure:** first ML-open transferred bytes, compile time, peak JS/WASM memory, fallback responsiveness. Earlier 8–12 s download and 100 MB heap claims are unverified estimates.
- **Fix/acceptance:** consider worker-only inference plus a lightweight statistical fallback; preserve feature parity, compare build graph and cold-open metrics; verify server compression rather than assuming it.

### PERF-03 — GPU resource lifecycle gaps
**H · High · P1 · 8–16 h · Dependency:** scene/cache ownership; **Timeline:** before repeated-view demos.
- **Location:** satellite model components, `RealisticSpaceEnvironment.tsx`, `proceduralTextures.ts`.
- **Historical example:** materials cloned on toggles and PMREM/cache lifetime not explicitly bounded. A low count of `dispose()` calls alone is not proof of leaks because framework ownership may dispose resources.
- **Reproduction/measure:** perform ten mount/unmount and wireframe-toggle cycles locally; record renderer geometry/texture/program counters after settling plus frame-time p95.
- **Expected/actual:** resource counts plateau / growth was alleged, not demonstrated in this refresh. Earlier 111 MB and 20–120 ms figures are estimates.
- **Fix/acceptance:** dispose only owned resources; preserve shared cache users; resource counts stabilize and toggles do not create persistent growth.

### PERF-04 — Synchronous ESA-ADB reads on request path
**S · High · P1 · 4–8 h · Dependency:** byte-index reader tests; **Timeline:** within five working days, before concurrent room use.
- **Location:** `src/server/src/server.ts:3069` uses `fs.readSync` in `readEsaAdbLines`; request code invokes the reader.
- **Expected/actual:** file IO yields to the event loop / synchronous reads block it until completion. Blocking mechanism confirmed; duration not measured.
- **Measure:** representative local slice reads with simultaneous health/socket activity; report request p50/p95, event-loop delay p95, bytes read and requests/s at fixed concurrency. Earlier 5–250 ms blocking is only an estimate.
- **Fix/acceptance:** use async file handles, retain byte/newline correctness and bounded allocation; existing `esaAdbIndex.test.ts` remains green and side-traffic latency improves. Full server extraction is not a prerequisite.

### PERF-05 — Broad state-driven React reconciliation
**H · Medium · P2 · 8 h · Dependency:** state signatures and component prop identity; **Timeline:** next two weeks.
- **Location:** `useSatelliteState.ts`, `App.tsx`, console/dashboard subtrees.
- **Historical actual:** version-driven updates reportedly caused 2–4 broad renders/s. **Expected:** unchanged visual subtrees avoid reconciliation.
- **Measure:** React Profiler commits/s, p95 render duration and scripting time in a fixed five-minute drill; no current rate measured.
- **Impact/fix:** CPU/battery overhead; introduce content selectors and selective memoization without dropping telemetry or alarm changes. Accept only measured improvement.

### PERF-06 — Alarm-rate chart sampling
**H · Medium · P2 · 4 h · Dependency:** PERF-05 advisable; **Timeline:** same rendering pass.
- **Location:** `TelemetryDashboard.tsx`; earlier `hasAlarm || secondChanged` sampling.
- **Expected/actual:** defined telemetry cadence independent of rerenders / historical alarm condition samples at update cadence and formats each sample.
- **Measure:** samples/s, chart rebuilds/s and formatter calls under nominal vs fault conditions. Prior 8–48 ms/s cost was estimated.
- **Fix/acceptance:** explicit mission-time cadence and cached formatter; preserve immediate alarm display while chart histories honor intended sampling resolution.

### PERF-07 — Per-frame temporary allocations
**H · Medium · P2 · 4–8 h · Dependency:** thermal coloring/frame loop; **Timeline:** next two weeks.
- **Location:** `SatelliteModel.tsx`, thermal color helpers and environment uniforms.
- **Expected/actual:** reused scratch values / prior repeated Color creation and array scans.
- **Measure:** allocation timeline and frame-time p95/p99; historical 6,700 objects/s is a source-derived estimate, not a recorded profile.
- **Fix/acceptance:** hoist immutable stops, cache lookups, reuse scratch colors; appearance unchanged and allocation rate lower in thermal mode.

### PERF-08 — Full-state mirror bandwidth
**H/S · Medium · P2 · 8–16 h · Dependency:** shared mirror contract and journal cadence; **Timeline:** before multi-room deployment.
- **Location:** `twinStore.ts`, `socketService.ts`, `server.ts:2340` rebroadcast.
- **Expected/actual:** bounded broadcast bandwidth / full state is relayed; fresh byte/rate measurement pending.
- **Sizing estimate:** 6–9 KB payload × 10 updates/s × 4 recipients = **240–360 KB/s** application payload, roughly **864–1,296 MB/hour**; protocol overhead excluded. Not a measured egress rate. A cap of 90 events/10 s averages 9/s, not an unlimited 10 Hz stream.
- **Measure:** bytes and delivered updates/s per room plus drop/latency distribution; reconcile producer cadence with limiter budget.
- **Fix/acceptance:** throttle/coalesce and evaluate deltas or compression; preserve recovery from missing deltas and journal fidelity. Report CPU and bandwidth trade-offs.

### PERF-09 — Scene draw-call/idle cost
**H · Medium · P3 · 16–24 h · Dependency:** render-quality tiers; **Timeline:** next 2–6 weeks.
- **Location:** satellite mesh hierarchy and viewer Canvas; earlier source count of 47 meshes is not a GPU draw-call measurement.
- **Expected/actual:** static/idle scenes scale to hardware / historical instancing and demand-render opportunities.
- **Measure:** actual draw calls, triangles, frame p95, GPU/CPU utilization and idle power on target devices. Prior 55–65 draw calls and 30–45 fps claims are unverified estimates.
- **Fix/acceptance:** instance repeated geometry and evaluate adaptive DPR/demand rendering; retain live motion correctness and benchmark each quality tier.

### PERF-10 — Synchronous first-mount texture work
**H · Medium · P3 · 8–16 h · Dependency:** cache lifecycle, PERF-03; **Timeline:** after profiling, next 2–6 weeks.
- **Location:** `proceduralTextures.ts`, texture-producing component memos.
- **Expected/actual:** first paint remains responsive / earlier multiple synchronous pixel loops.
- **Measure:** first-mount long tasks and texture preparation time; prior 3 million iterations and 180–450 ms stall are estimates.
- **Fix/acceptance:** cache, precompute or defer expensive generation after measuring; no visual regression and reduced longest main-thread task.

### PERF-11 — Texture tiering and possibly unused assets
**H · Low · P3 · 4–8 h · Dependency:** asset ownership and quality policy; **Timeline:** next 2–6 weeks.
- **Location:** `public/textures/earth/`, `RealisticSpaceEnvironment.tsx`; historical unused names `earth_specular_2048.jpg` and `earth_clouds_1024.png`.
- **Expected/actual:** only required tier-appropriate textures ship / earlier five 2048-square textures and two apparently unused assets (~583 KB total).
- **Measure:** current network requests, format/mipmap-aware texture memory and dynamic asset references. The old **111 MB VRAM** claim is not established and should not be used as fact.
- **Fix/acceptance:** validate references before removal; select lower-resolution tiers; remeasure payload and renderer resources.

### PERF-12 — Synchronous small-file metadata reads
**S/H · Low · P3 · 4 h · Dependency:** cache invalidation semantics; **Timeline:** with data-serving cleanup.
- **Location:** `server.ts:2875,2925` retain `readFileSync` for metadata/JSON; other old stat-path claims unconfirmed.
- **Expected/actual:** repeated requests reuse validated metadata / current synchronous reads remain at inspected sites.
- **Measure:** file-read count and p95 response latency over repeated local catalog requests. Earlier 0.2–1.1 ms cost is not a measured current result.
- **Fix/acceptance:** bounded mtime/version cache and async stat/read; explicit invalidation on publication; test stale-cache refresh and malformed-file behavior.

# 3. Security and access-control remediation

### SEC-01 — Publicly asserted operator identity
**R/S · formerly High/P0; now regression maintenance · 0–2 h review · Dependency:** registration policy; **Timeline:** retain tests before authorization refactoring.
- **Location:** `server.ts:1617–1655`; `tests/sec01OperatorIdSpoofing.test.ts`.
- **Historical problem:** public identity input was trusted as an ownership key. **Current actual:** only secret-authenticated privileged issuance trusts a requested identity; public issuance gets a server-generated UUID identity.
- **Expected/acceptance:** public callers cannot choose another operator's authorization identity. Existing three-test file passed in the earlier 173-test run. Review private role issuance and identity lifecycle separately rather than reopening the fixed public path.
- **Impact:** prior cross-identity ownership risk; no current numeric CVSS asserted.

### SEC-02 — Host-command relay lacks equivalent role policy
**S · High · P0 · 4–8 h · Dependency:** common command authorization policy; SEC-01 regression must remain green; **Timeline:** before shared-network deployment.
- **Location:** `server.ts:2369–2437`; compare ordinary-command policy at `2244–2254`. Client application in `twinStore.ts` was implicated historically; not independently re-audited here.
- **Expected/actual:** the gateway enforces the same role/command permissions on every route / relay performs structural and membership checks but no equivalent role gate in the inspected handler.
- **Impact:** mission state integrity can depend on trusting a client rather than gateway policy.
- **Fix/acceptance:** centralized deny-by-default command policy before relay; defensive matrix tests for each role and command class assert no delivery, state change or journal success on denial. Add host-side defense in depth, not as the sole authorization boundary.

### SEC-03 — Ordinary socket mutations omit membership checks
**S · High · P1 · 4–8 h · Dependency:** shared membership helper; **Timeline:** within two working days, before concurrent-room use.
- **Location:** `server.ts:2171–2281` covers three ordinary mutation handlers.
- **Expected/actual:** authorized role AND membership in the target room / handlers obtain a session from the supplied room identifier without comparing the socket's authoritative membership map.
- **Impact:** room isolation and journal attribution are not consistently enforced. Higher priority than cosmetic lint work.
- **Fix/acceptance:** enforce authoritative membership before any mutation/broadcast; local negative tests assert nonmembers cannot affect a room, while valid member workflows remain unchanged. Identity remediation alone does not close this issue.

### SEC-04 — Host ownership is replaceable without explicit transfer
**S · High · P1 · 4–8 h · Dependency:** owner/host-election policy; **Timeline:** alongside SEC-03.
- **Location:** `server.ts:2318–2335` assigns `hostSocketId` whenever the sender differs.
- **Expected/actual:** an approved host retains its seat until disconnect or authorized transfer / the current path reassigns host ownership without checking existing ownership or host eligibility.
- **Impact:** authoritative telemetry continuity and command destination integrity.
- **Fix/acceptance:** define eligible roles/capabilities, atomic claim and explicit transfer; verify occupied-seat rejection, permitted reconnect, approved transfer and journal continuity. Do not assume instructor-only hosting is already the agreed product requirement.

### SEC-05 — Vulnerable production dependency chain
**R · formerly Medium/P1 · 0 h remediation; 1 h release recheck · Dependency:** lockfile/reproducible installation; **Timeline:** before packaging.
- **Location:** `src/server/package-lock.json`; installed qs 6.16.0 confirmed in this refresh.
- **Historical actual:** production audit reported three moderate entries in the qs/body-parser/express chain. **Current evidence:** earlier post-update audit reported zero, followed by successful full server verification.
- **Fix/acceptance:** retain reviewed lockfile, verify clean-install audit in release CI; audit results do not replace application authorization testing. Commit remains blocked by TD-05.

### SEC-06 — Guest-enabled configuration
**R/H · Medium · P1 deployment check · 1–2 h · Dependency:** environment owner; **Timeline:** before any external demo.
- **Location:** `server.ts:55–57`; environment values are private and not reproduced in this report.
- **Expected/actual:** production cannot boot with guest mode enabled / current guard rejects it and earlier auth tests passed. Whether a development server is currently exposed was not checked.
- **Fix/acceptance:** production guard closed; separately require explicit guest policy and loopback-only local development, and verify deployed effective configuration. Do not mark all guest exposure resolved solely from the boot guard.

### SEC-07 — AAR authentication without owner-scoped access
**S/H · High · P1 · 8–16 h · Dependency:** identity, persistence schema/migration; **Timeline:** before storing real operator assessments.
- **Location:** `server.ts:1773–1824`: list/get routes authenticate, then access storage without passing an owner filter. POST persists the client record. Duplicate-ID shadowing in `persistence.ts` is historical and still needs targeted validation.
- **Expected/actual:** records bound to trusted owner and immutable unique ID / current route-level ownership enforcement is absent.
- **Impact:** confidential assessment access and integrity ambiguity. Hash consistency alone does not establish authorship or eligibility.
- **Fix/acceptance:** server-assigned ownership/IDs, explicit instructor read policy, unique record constraint and migration; defensive tests cover cross-owner denial and duplicate rejection without exposing real records.

### SEC-08 — Limiter lifecycle and capacity
**R · formerly Medium/P2 · 0 h remaining for stated leak · Dependency:** limiter policy; **Timeline:** retain regressions.
- **Location:** `server.ts:329–339,2449–2454`; `rateLimiter.ts:77–90`; limiter tests.
- **Expected/actual:** all maps expire, disconnect releases socket keys, capacity is bounded at insertion / those controls are now present. The 16 limiter unit tests and two integration tests passed earlier; two integration tests reran successfully in this refresh.
- **Acceptance:** sweeps, immediate cleanup, LRU behavior and rejection metrics remain covered. Eviction is not a rejected request. Capacity bounding does not by itself prove abuse-proof aggregate rate limiting; evicted keys lose their prior budget.

### SEC-09 — Token context and revocation policy gaps
**S/H · Medium · P2 · 4–12 h · Dependency:** issuer/audience migration and credential lifecycle; **Timeline:** before cross-environment credential sharing.
- **Location:** `server.ts:1560,2026` verifies with pinned algorithm; no issuer/audience/maxAge options shown. System-wide revocation absence not fully re-audited.
- **Expected/actual:** tokens have deployment-specific context and a defined invalidation path / current inspected verification options enforce only algorithm among those context checks. Expiry may still be enforced by the JWT library and must not be described as absent.
- **Impact/fix:** avoid cross-environment acceptance; introduce issuer/audience consistently for mint and verify, define expiry/revocation migration, and test wrong-context rejection plus normal renewal.

### SEC-10 — Identity randomness, noise claims and secret quality
**Partial R/S/H · Medium · P2 · 4–8 h · Dependency:** config validation and privacy wording; **Timeline:** next week; secret policy before deployment.
- **Location:** identity generation `server.ts:1642+` now uses UUIDs; secret checks around `143–154` reject unset or exact built-in fallback, not a general weak-secret policy. Privacy implementation remains historical.
- **Expected/actual:** unpredictable identities, strong configured secrets and accurate privacy claims / identity component is remediated; broader secret validation still needs strengthening. Do not claim all configured placeholders are accepted without testing policy.
- **Impact/fix:** validate secret quality without logging values; inspect statistical-noise claims and avoid asserting formal differential privacy without a privacy budget/accountant; test startup policy with synthetic configuration values.

# 4. Code quality and maintainability

### QL-01 — Gateway responsibilities concentrated in one file
**S · Medium · P2 · 16–24 h · Dependency:** stabilize SEC-02/03/04 interfaces first; **Timeline:** next two weeks.
- **Location:** `src/server/src/server.ts` currently **3,892 lines** (`wc -l`, measured 2026-09-21); routes, authorization, socket lifecycle, metrics and IO share the module.
- **Expected/actual:** bounded responsibility modules / a small domain change affects a large mixed-responsibility file.
- **Reproduction/evidence:** line count and inspected handler/IO blocks; earlier route-count totals not remeasured.
- **Business impact/fix:** review friction and regression exposure. Extract authorization, data serving and lifecycle seams in behavior-preserving slices; existing tests plus public export contracts remain green. Large size alone is not a runtime failure.

### QL-02 — Lint noise and mixed exports
**H · Low · P2 · 4–8 h · Dependency:** BUG-01 and export boundaries; **Timeline:** next two weeks.
- **Location:** web lint task; historical 78 warnings/zero errors across refs, unused names and component exports.
- **Expected/actual:** actionable clean baseline / historical warning noise; count is stale after fixes.
- **Reproduction:** run lint once, group rules and classify false positives. **Fix:** remove dead code and split exports only where justified; no blanket rule disabling. Track current warning count in CI; business benefit is more reliable review signals.

### QL-03 — Temporary audit/probe residue
**R/H · Low · P3 verification · 0.5–1 h · Dependency:** test discovery rules; **Timeline:** release hygiene.
- **Location:** earlier web probe tests and web/server `.audit-*.json` files.
- **Expected/actual:** production/tests contain only intentional artifacts / named residue was checked absent earlier September 17. Prior wording called the same files both committed and untracked; committed status is not established now.
- **Acceptance:** inspect test discovery and tracked files after Git recovery; absence checks are not a substitute for diff review. Do not delete broad filename patterns.

### QL-04 — Empty folders and vault snapshot drift
**H · Low · P3 · 2–4 h · Dependency:** vault-copy build process; **Timeline:** next 2–6 weeks.
- **Location:** scenario reference folders, web archive/vault-snapshot and `scripts/copy-vault-docs.mjs`.
- **Expected/actual:** authoritative source and generated snapshot documented / historical duplicated snapshots and empty directories; current divergence not demonstrated.
- **Reproduction:** compare authoritative and generated snapshots after prebuild; identify manually edited copies. **Fix/acceptance:** deterministic copy/parity check and ownership note; eliminate ambiguity without deleting needed sources.

### QL-05 — Type escapes near UI state setters
**H · Low · P3 · 2–4 h · Dependency:** tab/document/difficulty unions; **Timeline:** next 2–6 weeks.
- **Location:** `SimulinkModelViewerModal.tsx`, `ScenarioAuthoringModal.tsx`, `VaultViewerModal.tsx`; old `as any` count unconfirmed.
- **Expected/actual:** typed accepted UI states / historical casts bypassed setter constraints. Platform API shims are not automatically defects.
- **Reproduction:** inspect each cast and compile negative type fixtures for invalid state IDs. **Fix/acceptance:** explicit unions and validated adapters; clean typecheck without replacing casts with suppressions. Impact: lower future regression cost.

# 5. Architecture, reliability and extensibility

### ARCH-01 — Distributed session consistency not demonstrated
**H/S · High for multi-instance use · P1 before scaling, P3 for single instance · 24–40 h · Dependency:** QL-01, persistence ownership; **Timeline:** before second gateway instance.
- **Location:** `server.ts:651` selects Redis or in-memory SessionStore; room sockets and related state remain coordinated in the gateway. The mere presence of Redis does not prove all state is shared, and the old claim that everything is process-local is too broad.
- **Expected/actual:** two instances agree on room/host/journal mutations / no two-instance correctness evidence in this refresh.
- **Safe validation:** isolated two-instance integration environment with synthetic rooms; assert consistent host ownership, membership, journals and single-writer persistence after restart.
- **Business impact/fix:** split rooms or lost session evidence if unsupported scale-out is enabled. Keep an explicit single-instance deployment limit until durable shared-state/locking and restart tests pass. Distributed readiness is not blocked solely by a file extraction task.

### ARCH-02 — JS/C++ model equivalence not established
**H · Medium · P2 · 16–24 h parity, or 2–4 h truthful scope documentation · Dependency:** numerical tolerances/model ownership; **Timeline:** before model-equivalence claims.
- **Location:** `src/models/twin/` versus `src/web/src/sim/physicsEngine.ts` and CI.
- **Expected/actual:** claimed equivalent models share golden vectors / earlier no cross-implementation parity gate; current CI not re-audited.
- **Reproduction:** compare matching initial conditions and supported operations with explicit tolerances. **Fix/acceptance:** golden-vector CI or designate C++ reference-only; never use tests of one implementation as proof for another.

### ARCH-03 — Runtime naming obscures deployed model
**D/H · Low · P3 · 1–4 h · Dependency:** ARCH-02 scope decision; **Timeline:** before deployment documentation sign-off.
- **Location:** runtime configuration, browser simulation imports and README.
- **Expected/actual:** documentation names the actual production simulation / historical `js-fallback` naming implied a primary C++ integration that was not demonstrated.
- **Validation/fix:** trace runtime selection in build and startup; document JS as primary if that is the product decision. No unsupported need to build a C++ browser integration is assumed.

### ARCH-04 — Duplicate campaign data, protected historically by parity gate
**D/H · Low · P3 monitoring · 0–2 h · Dependency:** CI parity check; **Timeline:** each campaign change.
- **Location:** `src/campaigns/pslv-c59.json`, `src/web/src/data/pslv-c59.json`.
- **Expected/actual:** byte-equivalent intentional copies / prior comparison passed; not rerun here. No current divergence alleged.
- **Acceptance:** retain a deterministic generation/parity gate and verify it still runs. Business impact is future drift, not a demonstrated current defect.

# 6. Technical debt and operational blockers

### TD-01 — No configured off-device repository backup
**V historical configuration · Critical · P0 · 1–3 h after destination available · Dependency:** owner-approved remote/access; **Timeline:** today.
- **Location:** Git remote configuration; earlier `git remote -v` was empty. Only named adjacent backup locations were checked, not all disks or personal folders.
- **Expected/actual:** verified off-device recovery copy / no configured remote was available during the incident.
- **Impact/fix:** loss of work/history on one disk. Preserve source securely, obtain a trusted destination, then verify an independent clone/restore. A local ZIP on the same disk is not disaster recovery. No claim that no external backup exists.

### TD-02 — Uncommitted change inventory cannot be established
**V · High · P0 · 4–8 h after recovery · Dependency:** TD-05, secret review; **Timeline:** immediately after recoverable baseline.
- **Location:** working tree; earlier approximately 40 dirty paths is historical, not a current count.
- **Reproduction:** `git status --porcelain` currently fails with bad HEAD. **Expected/actual:** reliable diff against a commit / current baseline inaccessible.
- **Impact/fix:** ownership of edits and release provenance unclear. Preserve files, restore history when possible, review diffs in slices and commit only verified intended changes. Do not blindly stage the whole repository.

### TD-03 — Evidence/documentation freshness
**H · Low · P2 · 2–4 h · Dependency:** final verification and release snapshot; **Timeline:** before release handoff.
- **Location:** README and verification claims.
- **Expected/actual:** dated, scoped test/model claims / earlier numeric claims diverged from executed counts. E2E has since been run, but is not fresh in this catalog turn.
- **Validation/fix:** compare each claim with a named command/run date and scope; distinguish current vs prior-pass results. Prefer linked run artifacts over timeless hard-coded counts. Business impact: review credibility and reproducibility.

### TD-04 — Ignore-rule changes lack recoverable review baseline
**H/V blocker · Low · P2 · 1–2 h · Dependency:** TD-05/TD-02; **Timeline:** before first restored commit.
- **Location:** `.gitignore`; earlier modified status cannot currently be reconfirmed.
- **Expected/actual:** deliberate ignore rules and known tracked state / historical diff unavailable with missing history.
- **Acceptance:** review rule intent, tracked secrets and generated artifacts after recovery; ignored does not mean untracked. Never infer secret safety from `.gitignore` alone.

### TD-05 — Missing Git objects prevent history access
**V · Critical · P0 · 2–8 h initial recovery assessment; recovery duration unknown · Dependency:** intact clone/backup or storage recovery; **Timeline:** today, before commit-dependent work.
- **Location:** `.git/objects`, refs and index. Recorded 2026-09-17 checks: fsck exit 42, **268 missing-blob lines**, **1,434 `failed to load pack entry` lines** and **2 `failed to load pack` lines**; `git cat-file` cannot read reflog tip `461c16db0e2719bf0a99735cd7614ad1e5cf6966`. Both status and five-entry log fail with `fatal: bad object HEAD`. Raw integrity output is `outputs/git-integrity-check.txt`. Git history has since been restored (24 commits readable today).
- **Expected/actual:** readable HEAD and object graph / branch reference exists after an earlier attempted reconstruction but its object cannot be read. Reflog IDs are not recovered commits.
- **Cause:** undetermined. The failed stash preceded discovery; that is not proof stash deleted data. Missing objects do not reveal how they were lost.
- **Preservation:** earlier ZIP `.workbuddy-ai/sec08-preservation.zip` contains 39 entries of surviving metadata and four source/test files, verified at creation **before later limiter edits**. It is a partial local preservation copy, not full current source/history backup. Reference creation and ZIP creation were writes, not read-only operations.
- **Fix/acceptance:** preserve current files and metadata before recovery; restore matching objects from an intact trusted copy and require readable log/status plus clean object integrity. If no history source exists, a new separately preserved baseline requires explicit acceptance of history loss. Do not reset, clean, garbage-collect or reinitialize as a substitute for recovery. Earlier reference-only repair did not succeed.
- **Business impact:** provenance/recovery failure and blocked commits. Application tests can still run; Git corruption does not automatically prove the source files are damaged.

# 7. Follow-up findings and closed behavioral fixes

### Unreconciled inventory (no evidence in the available records)

SEC-11, SEC-12, SEC-13, SEC-14, SEC-15, SEC-16, SEC-17, SEC-18, SEC-19, PERF-13, QL-06, QL-07, BUG-07, BUG-10, BUG-11 — **H · severity/priority not assignable · 2–4 h · Dependency: original audit notes · Timeline: next planning session.**

These identifiers appear in prior handoff context without sufficient descriptions or evidence in the available catalog. They are **unreconciled inventory**, not confirmed issues or closed fixes. Recover the original findings before assigning scope, severity or estimated remediation. Do not invent specifics to fill numbering gaps.

| ID | Status |
|---|---|
| SEC-11 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-12 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-13 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-14 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-15 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-16 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-17 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-18 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| SEC-19 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| PERF-13 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| QL-06 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| QL-07 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| BUG-07 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| BUG-10 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |
| BUG-11 | Unreconciled inventory — identifier appears in prior handoff context without recoverable description or evidence. Not a confirmed issue. |

### RETIRED

Referenced only as historical context; retired in catalog v3 and intentionally without dedicated entries here.

| ID | Status |
|---|---|
| BUG-18 | Retired in catalog v3; carried forward only as a historical reference. |
| ARCH-05 | Retired in catalog v3; carried forward only as a historical reference. |

### Closed behavioral fixes and prior-pass remediations

| ID / scope | Evidence and behavior | Severity / priority / effort / dependency / timeline |
|---|---|---|
| BUG-08 worker settlement | Prior pass remediated pending RPC settlement through failover; retain failover/dispose tests. Expected every call settles once; original behavior left calls pending. Reflog/history reported `e530dfc`, object availability not established now. | Medium; closed regression maintenance; 0–2 h review; transport facade; next transport change |
| BUG-12 flush acknowledgement | Prior pass implemented boundary over outstanding calls; later calls belong to another boundary. Current interface/implementations exist; earlier seven regressions support closure, not freshly rerun here. Historical commit ID `eab54f0`. | Medium; closed; 0–2 h review; worker transport; next transport change |
| BUG-09 replay/live semantics | Current `twinStore.ts` retains live `lastState`; earlier review found journal timestamps/AAR need live state while replay controls display. No demonstrated bug to fix. Acceptance: define intended live-vs-replay evidence time before changing behavior. | Low/decision; P3; 2–4 h; journal/AAR policy; before replay semantics change |
| Transport disposal leak | Prior failing tests showed residual engine polling/listeners; `dispose` was changed to destroy engine and clear subscribers. Fake-timer baseline and no-listener-after-dispose contracts passed earlier. Historical commit `eeb112c`. | Medium; closed; 0–2 h review; lifecycle; next transport change |
| Offline polling switch ignored | Prior stubbed-fetch test reproduced five requests despite `DISABLE_STREAMS=1`; guard now exits before polling. Earlier full suite included the passing zero-request/zero-timer test. Historical commit `461c16d`. | Medium; closed; 0–1 h review; streams startup; next startup change |
| Cold-import test flake | Earlier server import measured roughly 11 s against 15 s hook timeout; hook budget raised to 60 s and repeated runs passed. This is a tolerance change, not proof imports are faster. Monitor startup and retain tight individual test timeout. | Low; mitigated; 1–4 h if recurrence; runner/import graph; next CI failure |
| Unreconciled IDs (BUG-07, BUG-10, BUG-11, SEC-11–SEC-19, PERF-13, QL-06/07) | These identifiers appear in prior handoff context without sufficient descriptions/evidence in the available catalog. They are **unreconciled inventory**, not confirmed issues or closed fixes. Each has a dedicated row in the Unreconciled inventory subsection above. Recover their original findings before assigning scope or estimating remediation. Do not invent specifics to fill numbering gaps. | Severity/priority not assignable; 2–4 h inventory reconciliation; original audit notes; next planning session |

# 8. Consolidated remediation sequence

| Order | Work package | Exit criterion | Effort / dependency |
|---|---|---|---|
| 1 — P0 | TD-05 + TD-01 preservation and recovery | Trusted recoverable copy; readable original history if obtainable; otherwise explicit history-loss decision | 2–8 h assessment plus external wait; owner backup/remote |
| 2 — P0, can proceed on preserved source | SEC-02 relay authorization | Gateway policy shared across command paths; deny cases cannot deliver or mutate | 4–8 h; policy agreement, retain SEC-01 tests |
| 3 — P1 | SEC-03 + SEC-04 room/host boundary | Membership enforced and host transfer explicit | 8–16 h combined, shared helpers reduce overlap |
| 4 — P1 | SEC-07 assessment ownership; SEC-06 deployment check | Scoped immutable records; effective configuration verified | 9–18 h; persistence and role policy |
| 5 — P1 | PERF-04 and measurement-first PERF-01/02/03 | Correct async IO; before/after browser/resource evidence | Reader 4–8 h; remaining performance tickets gated by measurements |
| 6 — P0/P2 once history accessible | TD-02 + TD-04 + TD-03 | Reviewed commits, safe ignore rules and dated reproducible evidence | Overlapping 6–12 h review; TD-05 |
| 7 — P2 | BUG-01, PERF-05/06/07/08, SEC-09/10, QL-02 | Stable snapshots, lower measured render/network cost, consistent token/config policy | Ticket estimates above; preserve user-visible telemetry |
| 8 — P2/P3 | QL-01, ARCH-01/02/03 and remaining investigations | Bounded modules, explicit deployment/model scope and confirmed acceptance tests | Scope depends on multi-instance/product requirements |

**Dependencies are not universal blockers:** Git recovery blocks trustworthy commits and history review, not every code inspection or local test. SEC-03/04 do not need to wait for a full architectural rewrite. SEC-01's public identity fix is already in place. Single-instance operation and reference-only C++ may be valid explicit scope decisions rather than mandatory new features.

## Definition of closure

For each open issue: record a current source anchor, a failing safe test or measured baseline where practical, the implemented correction, passing targeted and affected-suite results, any before/after metrics, and a recoverable reviewed commit. For H items: first confirm or retire the claim. For security: functional tests alone are insufficient; include denied-action acceptance checks. For performance: define hardware, fixture, duration, payload/concurrency and variance. This catalog is complete as a documented remediation inventory; **the project remediation backlog is not complete**.
