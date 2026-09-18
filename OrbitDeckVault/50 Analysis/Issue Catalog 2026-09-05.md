---
tags: [issues, bugs, security, performance, catalog]
updated: 2026-09-05
---

# Issue Catalog 2026-09-05

Category 2 of the [[Comprehensive Analysis 2026-09-05]] — consolidated defect catalog from four fresh audits. All `file:line` evidence re-verified against the current tree on 2026-09-05.

**Relationship to the repo's `ISSUES_AND_FIXES.md` (2026-09-05):** that document tracks 45 issues in its own SEC/BUG/PERF/QL/ARCH/TD namespace. This catalog **confirms** its major items with fresh evidence (marked "≡ SEC-01" etc.) and adds ~70 findings it does not contain (IDs prefixed by area: SRV, WEB, T3D, FEAT, MLF, TWN, DAT). Do not renumber either namespace.

**Severity:** Critical = blocks trust/deployment/core promise · High = breaks a shipped feature or crashes/exploits · Medium = degrades correctness/perf/maintainability · Low = polish. **Effort** = single-engineer hours. **Wave** = P0 Sep 7–12 · P1 Sep 14–26 · P2 Sep 28–Oct 24 · P3 Oct 26–Dec 18 (aligned with `ISSUES_AND_FIXES.md` §8).

Totals: **6 Critical · 17 High · 30 Medium · 20 Low** (73 tracked here).

---

## 🔴 Critical

### C1 · SRV-C1 — Stale `dist/` build serves the pre-security-fix server ≡ SEC-01
- **Evidence:** `package.json` `"start": "node dist/server.js"`; `dist/server.js` mtime Aug 29 vs `src/server.ts` Sep 3. Grep of dist: zero hits for `TOKEN_REGISTRATION_SECRET`, `PRIVILEGED_ROLES`, `RateLimiter`, `/api/rooms`. dist's `/api/auth/token` (dist/server.js:557-563) still mints instructor JWTs with no registration-secret gate.
- **Repro:** `cd src/server && npm start`; POST `/api/auth/token {"operatorId":"x","role":"instructor"}` → 200 with instructor token. Expected: 403 without `TOKEN_REGISTRATION_SECRET`. Actual: minted (the fixed CVSS 8.1 hole, live again).
- **Fix:** rebuild now; add CI gate failing when dist doesn't contain current-source markers; or `prestart: npm run build`. **Effort 1–2 h · Wave P0 · Dependencies: none.**

### C2 · FEAT-2 — Custom-authored scenarios inject the wrong fault ≡ BUG-01
- **Evidence:** `useSatelliteState.ts:135-150` maps only the 4 hardcoded library IDs; any authored scenario (`SCN-<timestamp>`) falls to `else` → `RW2_BEARING_DEGRADATION`. The authoring compiler (`ScenarioAuthoringModal.tsx:102-145`) drops `inject.fault_type`/`parameters` entirely.
- **Repro:** author an "EPS battery thermal runaway" scenario in Scenario Authoring Studio → run it → RW-2 bearing physics fires instead. Expected: authored fault. Actual: wrong subsystem, wrong physics, unverifiable checklist.
- **Fix:** carry `fault_type → faultEnum` through `FDIRScenario`; map in `handleSelectScenario`. **Effort 4 h · Wave P0 · Blocks FEAT-14-adjacent authoring features and ARCH-06.**

### C3 · WEB-B2 — Cleared faults freeze degraded telemetry; recovery success criteria unsatisfiable
- **Evidence:** `clearFault`/`clearAllFaults` (`physicsEngine.ts:335-342`) only delete the fault key; the fault handlers are the only writers of RW-2 current/temp and cell-2 temps. `ADCS_SWITCH_WHEEL_SPARE` (`:367-378`) sets `rw2.isActive=false; targetSpeedRpm=0` but never zeroes `currentDrawAmps` nor restores `frictionCoeff`.
- **Repro:** run SCN-ADCS-01 → execute `ADCS_SWITCH_WHEEL_SPARE` → RW-2 current stays ~0.7 A / 78 °C forever. Expected: "RW-2 current draw drops to 0.0 A" (the scenario's own success criterion, `scenarioLibrary.ts:59`). Actual: never green; scenario unwinnable as taught. Same for SCN-EPS-02 step 4 ("cell #2 temperature decays toward 25 °C" — isolation only stops the ramp, `:662`).
- **Why Critical:** the simulator teaches the wrong outcome; verify steps can never pass. **Fix:** write nominal values on clear/spare (or a decay-to-nominal tail in `update()`). **Effort 3–4 h · Wave P0.**

### C4 · MLF-2 + MLF-3 — ML detection is unmeasured and train/serve-skewed (headline feature)
- **Evidence:** `train_on_real_data.py` trains on the nominal *train* split only; `labeled_anomalies.csv` (present, unused) is never scored; threshold = contamination percentile of training scores (`:129-131`, circular). Meanwhile the browser z-normalizes over its own 80-sample sliding window (`mlAnomalyDetectorService.ts:120-124`) while training normalized on full-channel stats — a sustained fault ramp continuously re-centers the window, so the flagship RW-2 scenario's features stay near zero. UI claims "Zero Hallucinations · Verified Against NASA KDD Benchmark" (`MLAnomalyMonitorModal.tsx:414`) with no benchmark evaluation anywhere.
- **Expected:** detection performance known and quoted. **Actual:** unknown (possibly near-chance on sustained faults); claim is fabricated.
- **Fix:** `--evaluate` pass scoring the labeled test split (PR-AUC per subsystem) + ship per-channel train-time mean/scale in metadata for inference. **Effort 8–12 h · Wave P1 · See [[Beyond the Brief 2026-09-05]] for the claims side.**

### C5 · SEC-02 (confirmed) — `pickle.load` on untrusted Zenodo archives (CVSS 7.8 RCE)
- `convert_esaadb.py:33`. Fix: constrain pickle or switch to CSV/npz; treat dataset archives as untrusted input. **Effort 2–4 h · Wave P0.**

### C6 · SEC-03 (confirmed) — No version control anywhere + `.env` unprotected
- No `.git`; root `.gitignore` (13 lines) does not cover `src/server/.env`; `ALLOW_GUEST=true` ships as the example default (disables socket auth); private key `keys/jwt_private.pem` is mode 644 in-tree. The production guard does not recognize the template's `change-me` JWT_SECRET value. First `git init && git add .` commits all of it.
- **Fix:** add `.env` to gitignore → `git init` → `chmod 600` the key → change example default to `ALLOW_GUEST=false`. **Effort 2 h · Wave P0 · Blocks CI (TD-02) and everything in [[Verification & Testing Strategy 2026-09-05]].**

---

## 🟠 High

| ID | Finding | Evidence & repro (compressed) | Fix | Eff | Wave |
|---|---|---|---|---|---|
| **SRV-H1** | **Client-controlled `role` in `join_room` overrides the JWT role** — any trainee can send `role:'instructor'` and be recorded as room instructor (impersonation + real instructor locked out with `ROOM_HAS_INSTRUCTOR`). NEW, found 2026-09-05. | `server.ts:804` `effectiveRole = (role as MissionRole) \|\| user.role`; `JoinRoomSchema:376` accepts the optional role; `:829-831` grants on `effectiveRole`. Repro: connect with trainee JWT → emit `join_room {roomId, role:'instructor'}` → session_state_update names the trainee as instructor. | Delete `role` from `JoinRoomSchema`; always use `user.role`. | 1 h | P0 |
| SRV-H3 | New `pg` Pool created per session write, never closed — connection/FD exhaustion under a day of traffic | `server.ts:269-278` inside `RedisSessionStore.set` | Module-level lazy Pool | 1–2 h | P1 |
| SRV-H4 | Unguarded `JSON.parse` in `/api/telemetry/nasa-telemanom` — one malformed cell = unhandled rejection = **process crash** (Express 4 async) | `server.ts:1059-1063` vs guarded twin at `:1073-1077` | `safeParseSequence()` helper in both routes | 0.5 h | P0 |
| SRV-H5 | Unhandled `error` on `fs.createReadStream` — transient IO error kills the process | `server.ts:966-1002` (parser guarded, source stream not) | `fileStream.on('error', …)` | 0.5 h | P0 |
| SRV-H6 | First ESA-ADB request synchronously `readSync`-loops a 378–510 MB file — event loop stalled for seconds, all sockets stall ≡ PERF-01 | `server.ts:1175-1209, 1290-1298` | Worker-thread index build + in-flight cache | 3–4 h | P1 |
| FEAT-1 | `PAYLOAD_OVERCURRENT` is a silent no-op — instructor hears a critical alarm, nothing happens | `InstructorControlPanel.tsx:161`; no `update()` branch; `healthPenaltyForFault` → 0 | Implement payload-current ramp or remove button | 2 h | P0 |
| FEAT-6 | Campaign AAR metrics are synthetic ≡ BUG-02 — steps 3/3 hardcoded, integrity {96,94,98,100} constant, reactionTime = 30% × duration; real FDIR timings computed in `FDIRChecklistPanel.tsx:156-162` are never passed in | `campaignOrchestrator.ts:158-189` | Thread `completeCurrentScenario({elapsedSeconds, stepCompletions, rejectedCommands})` | 3 h | P1 |
| FEAT-17 | **Ground-track polyline drawn outside the SVG viewport** — y computed on 0–100 scale, viewBox is `0 0 100 60`; southern-latitude track clipped/wrong | `OrbitGroundTrackMap.tsx:51,67` vs `:93` (stations correctly use ×60 at `:148`) | y × 0.6 or viewBox 100×100 | 0.5 h | P0 |
| FEAT-18 | Fallback latitude `sin(t*0.0011) × inclinationDeg` exceeds ±90° for high-inclination orbits (97.4° SSO) — marker/track leave the map; same formula copied into the C++ twin | `OrbitGroundTrackMap.tsx:64`, `orbitdeck_twin_model.cpp:94` | `asin(sin(inc)·sin(phase))` | 1 h | P1 |
| WEB-B1 | Spacecraft switch inherits load-shedding latch + stale health penalty from the previous vehicle | `physicsEngine.ts:113-118` vs `:23,:27` | Reset both in `setSpacecraftModel` | 0.5 h | P1 |
| WEB-B3 | `webgpuPhysics.init()` re-requests adapter/device per twin; calibration constructs ~85+ twins → 200+ leaked GPUDevices | `webgpuPhysics.ts:94-125`, `calibration.ts:48,185,191` | Memoize init promise, reuse device | 1 h | P1 |
| WEB-B5 | Calibration objective squares `thermalRate` (multiplies by a mystery 0.1) and never injects the battery fault it tunes | `calibration.ts:66` | Fix desired-value formula; inject fault in `simulateMse` | 1–2 h | P2 |
| WEB-B6 | Calibration verify gate unreachable — friction clamp ≤0.005 caps fault current at ~2.13 A vs the 2.5 A gate | `calibration.ts:142,196` | Raise clamp or lower gate | 0.5 h | P2 |
| TWN-1 | `verify_twin.cpp` prints PASS unconditionally — zero assertions, never ramps to the documented 0.085 friction gate ≡ ARCH-04 | `verify_twin.cpp:10-22` | Assert RW current before/after; CTest registration | 2 h | P0 |
| TWN-2 | Uninitialized `EPSState.total_current_a`/`solar_power_w` reads (UB) — indeterminate twin behavior | `orbitdeck_twin_model.cpp:34-41,78-83,105` | Initialize in ctor | 0.2 h | P0 |
| MLF-1 | ML retraining pipeline unrunnable after restructure (paths resolve to `src/datasets/…`, `src/apps/web/…`) ≡ ARCH-05 | `train_on_real_data.py:35-40` | Anchor ROOT at repo root; fix outputs | 0.5 h | P1 |
| TD-01 (confirmed) | Test suite quality: ccsds test tests its own local CRC copy; physics eclipse tests tautological; e2e recovery clicks optional; "G2 <50 ms" gate asserted nowhere | see [[Verification & Testing Strategy 2026-09-05]] | Rebuild per strategy note | 12 h | P1 |

---

## 🟡 Medium (30)

**Server:** SRV-M1 ghost trainees — second `join_room` never leaves the first room; prior rooms never GC, `MAX_TRAINEES` fills with phantoms (`server.ts:826,914-927`, 2 h, P1) · SRV-M2 dead single-flight mutex `swInFlight` never assigned ≡ BUG-07 (`:456,484-526`, 0.5 h, P1) · SRV-M3 `DISABLE_STREAMS` never read — tests hit NOAA/CelesTrak and leak duplicate pollers (`tests/setup.ts:11` vs `server.ts:421`, 1 h, P1) · SRV-M4 no `trust proxy` — behind nginx all clients share one rate-limit bucket (20 logins/min globally) (`:130-139`, 1 h, P1) · SRV-M5 JWT accepted from query string — leaks into proxy logs/history (`:729-731`, 0.5 h, P1) · SRV-M6 unauthenticated `/api/ml/federated/weightUpdate` — anonymous slow-poisoning of global means within ±10 clamps (`:576-610`, 2 h, P1) · SRV-M7 `require('crypto')` in ESM — JWKS fallback can never work, serves stub key without modulus ≡ BUG-06 (`:626-638`, 0.5 h, P1) · SRV-M8 no per-instructor room quota; unclaimed rooms immortal without Redis (`:704-726`, 2 h, P2) · SRV-M9 `activeFaults` grows unbounded, no `clear_faults` event exists (`:859`, 1–2 h, P1) · SRV-M10 dev-mode resolves dataset paths to nonexistent dirs — every telemetry endpoint 503s under `npm run dev` (`:941,1136`, 1 h, P1) · SRV-M11 OPSSAT re-parses 18 MB CSV per request; pagination totals wrong past 5000 rows ≡ PERF-02 (`:1012-1033`, 2–3 h, P1) · SRV-M12 UTF-8 chunk-boundary corruption in byte-index reader (latent) (`:1191-1198`, 2 h, P2) · SRV-M13 rate-limiter "LRU" is FIFO — eviction can reset an attacker's budget (`rateLimiter.ts:79-88`, 1–2 h, P2) · SRV-M14 `.env` not gitignored + `ALLOW_GUEST=true` default ≡ SEC-03 (0.2 h, P0) · SRV-M15 private signing key mode 644 in source tree (0.3 h, P0).

**Web core:** WEB-B4 WebGPU module is dead code; `computeOrbitsBatch` returns input unchanged; "1000-sat SSA @ 60 FPS" unsupported ≡ ARCH-07 (2 h delete / 1–2 d wire, P2-decide) · WEB-B7 calibration MSE compares misaligned time windows (1 h, P2) · WEB-B8 fixed 0.1 s tick desyncs mission clock from wall clock in background tabs — ground track/T+ skew (1–2 h, P1) · WEB-B9 twin constructed during render; StrictMode leaks duplicate NOAA/ISS pollers (1 h, P1) · WEB-B10 `useState` initializers deep-clone state+alarms every render at 10 Hz (0.25 h, P1) · WEB-B12 campaign `resume()` re-waits the full inter-scenario gap; resume-after-complete re-fires (1–2 h, P1) · WEB-B13 campaign `parseYaml` can never parse (globalThis.jsyaml never defined) ≡ ARCH-01/QL-02 part (0.5 h, P1) · WEB-B14 federated `globalMeans` placeholder off by ~6 (SOC) and ~13 (pressure) — 2/6 deltas are garbage (0.5 h, P1) · WEB-B15 "Differential privacy" claim is not DP (no clipping/budget) (2 h, P2) · WEB-B17 ONNX label-domain assumptions unverified (skl2onnx 0/1 vs −1/+1); decision-range mapping yields scores stuck ~[0.25,0.75]; mode-dependent threshold (2–4 h, P1) · WEB-B20 battery power mixes series/parallel conventions — ~208 W demand vs ~134 W solar in sunlight; SOC drains ~25%/h nominally (2–3 h, P1) · WEB-P1 no `manualChunks` — 629 KB entry (2–3 h, P2) · WEB-P2 ONNX WASM inference on main thread (4–6 h, P2) · WEB-P3 10 Hz whole-tree re-render incl. ModalLayer (4–8 h, P2) · WEB-S1 `execute_command` tool executes telecommands with no human-in-the-loop gate — prompt-injection surface the day a real LLM is wired (1 h, P1).

**3D/features/ML/twin:** T3D-1 X-flare solar-panel glow dead — `useFrame` clobbers the subscribed intensity every frame (`SatelliteModel.tsx:439-450` vs `:307-321`, 1 h, P1) · T3D-2 ECI orbit not concentric with Earth (Earth at `(0,-42,-22)`, ring at origin) and inclination tilts only the body (`OrbitalMotionRig.tsx:51-56`, 2 h, P2) · T3D-3 Kapton worker gate requires `crossOriginIsolated` — never true; 80–150 ms first-paint stall ≡ PERF-03 (`proceduralTextures.ts:1658-1663`, 1 h, P1) · T3D-6 vanilla viewer still ships with pre-fix drift (`Date.now()` pulse, unreset green tint) ≡ QL-04 (delete instead, P2) · T3D-7 two parallel 3D viewers shipped ≡ QL-04/T-6 (2 h, P2) · T3D-8 dead trio CameraPresets/ViewerToolbar/HotspotSystem + duplicated inline copies ≡ QL-01 (1 h, P2) · FEAT-3 AAR "evaluator observations" hardcoded RW-2-specific for every scenario ≡ BUG-03 (`AfterActionReviewModal.tsx:165-179`, 2 h, P1) · FEAT-4 certificate hash is a timestamp slice (not SHA-256); jsPDF imported, unused; HTML blob masquerades as PDF ≡ BUG-03 (`QualificationCertificateModal.tsx:5,32-45,141`, 2–4 h, P1) · FEAT-5 Simulink modal "Download SLX" is `alert()` stub; "<18 ms over AWS Mumbai Direct Connect" fabricated ≡ TD-04 (1 h hide / 8 h real, P1) · FEAT-7 pause doesn't cancel pending fault injection ≡ BUG-09 (1.5 h, P1) · FEAT-14 all 13 modals lack `role="dialog"`, focus trap, `aria-modal` (6 h, P2) · FEAT-15 `VaultViewerModal` `?raw`-imports from the vault folder — web build hard-fails if vault moves (1 h, P2) · MLF-4 "Multivariate" claim false — only `telemetryValues[0]` used (0.3 h reword / 8 h real, P1-reword) · MLF-5 trained channel identity ≠ inference channels (alphabetically-first .npy vs RW-2 current) (4 h, P1) · MLF-6 z-score fallback applies 26-dim feature scaler stats to 6 physical channels; hardcoded 0.55 threshold (1 h, P1) · MLF-7 `np.linspace` downsampling destroys temporal locality of lag/rolling features (1 h, P2) · MLF-8 no ONNX↔sklearn numerical parity check (1.5 h, P1) · MLF-10 47 GB ESA-ADB pipeline unused end-to-end (0.5 h decision, P2) · TWN-3 twin README/claims don't match the code (no J2, no RK4, no thermal ODE) (0.5 h reword, P1) · TWN-4 no exportable API (`extern "C"` absent); verify_twin #includes the .cpp (3 h, P2).

---

## ⚪ Low (20)

SRV-L1 duplicated `classifyXray` bypasses T-01 module (0.5 h) · SRV-L2 `parseEsaAdbChunk` Promise-typed-as-array ≡ BUG-08 (0.2 h) · SRV-L3 Redis clients without error handlers/health surface (2 h) · SRV-L4 comment claims Redis cache that doesn't exist (0.2 h) · SRV-L5 `/api/health` discloses origins+token lifetime (0.2 h) · SRV-L6 CORS rejections return 500 with origin echoed (0.5 h) · SRV-L7 CSP `connectSrc ws:` any-host + `styleSrc 'unsafe-inline'` (2 h) · SRV-L8 `/api/ai/saraswati` unauthenticated + manual ACAO header (1 h) · SRV-L9 `InjectAnomalySchema.roomId` missing regex (0.2 h) · SRV-L10 telecommand payload parsed twice; per-event whitelist alloc (0.5 h) · SRV-L11 k6 script can't complete a Socket.IO handshake ≡ TD-03 (3–4 h) · SRV-L12 brittle hardcoded `remaining = 14` auth test (1 h) · SRV-L13 "algorithm mismatch" test never exercises the server (1 h) · SRV-L14 unused `msw` dependency (0.2 h) · SRV-L15 deprecated `max` option in express-rate-limit v8 (0.2 h) · WEB-B11 alarms cloned twice per tick; cleared alarms accumulate unboundedly (0.5 h) · WEB-B22 CSV export truncates to last 60 s with mixed timestamp formats (1 h) · WEB-B23 batch: hardcoded `velocityKmS: 7.61` for all buses, static `sunAngleDeg`, two stations can be "in pass" simultaneously, warn-alarm severity `critical`, RW-2/battery thresholds inconsistent across physicsEngine vs saraswati tool vs scenario library (0.3–2 h) · WEB-S2 `innerHTML` in XR overlay (0.5 h) · T3D-4/5/9 thermal-color per-frame alloc, no-op `castShadow`, ImageBitmap cast (1.2 h) · FEAT-8 `|| SCENARIO_LIBRARY[0]` silent fallback (0.3 h) · FEAT-11 THERMAL filter with zero THERMAL rules (0.5 h) · FEAT-13 CCSDS sequence count `Math.random()` instead of per-APID counter (0.3 h) · FEAT-16 "MATLAB Production Server" claim with no MPS (0.2 h) · FEAT-19 replay "speed" skips frames rather than compressing time (0.2 h) · MLF-9 lag-padding inconsistencies (1 h) · MLF-11 model artifacts duplicated with no sync (0.3 h) · MLF-12 threshold slider is UI-only ≡ BUG-19 (1 h) · TWN-5 empty `src/models/models/` duplicate nesting (0.1 h) · DAT-1 empty `processed/`, 18 MB duplicated segments CSV (0.5 h).

---

## Recommended timeline (merged with `ISSUES_AND_FIXES.md` §8)

| Wave | Dates | Exit criteria |
|---|---|---|
| **P0 — stop the bleed** | Sep 7–12 | `npm start` serves current source (C1); roles server-bound (SRV-H1); crash guards in (SRV-H4/H5); authored scenarios inject their fault (C2); recovery restores telemetry (C3); twin verify asserts (TWN-1/2); git init + env guard (C6); pickle gone (C5) |
| **P1 — trustworthy core** | Sep 14–26 | two scenarios produce two different truthful AARs (FEAT-3/6/4); ML evaluated on labeled split with published PR-AUC (C4); no-ops gone (FEAT-1, T3D-1); ESA index off the event loop (SRV-H6); ghost rooms fixed (SRV-M1); physics clock coherent (WEB-B8/9/10/20); test rebuild started (TD-01) |
| **P2 — submission readiness** | Sep 28–Oct 24 | GIEC docs done ([[Beyond the Brief 2026-09-05]]); bundle budgets; a11y modal wrapper; dead code removed (T3D-6/7/8, WEB-B4, MLF-10); Redis story decided (SRV-H2/ARCH-03); scaling claims honest |
| **P3 — polish & buffer** | Oct 26–Dec 18 | architecture items (server split ARCH-02), advanced features from [[Advanced Features Roadmap 2026-09-05]], frozen buffer Dec 19–24 |

## Links

[[Comprehensive Analysis 2026-09-05]] · [[Strategic Opportunities 2026-09-05]] · [[Enhancement Recommendations 2026-09-05]] · [[Verification & Testing Strategy 2026-09-05]] · [[Beyond the Brief 2026-09-05]]
