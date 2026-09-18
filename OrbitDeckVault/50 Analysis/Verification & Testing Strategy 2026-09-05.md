---
tags: [testing, qa, verification, strategy]
updated: 2026-09-05
---

# Verification & Testing Strategy 2026-09-05

Category 6 of the [[Comprehensive Analysis 2026-09-05]]: how to prove everything works — and keep proving it. Grounded in what was actually verified on 2026-09-05 and the known test-quality defects (TD-01).

## Current verified state (2026-09-05)

| Suite | Result | Real coverage assessment |
|---|---|---|
| `src/web` vitest | 69 passed, 2 skipped | Good on ring buffer/physics/NOAA parsing; **zero** coverage on telemetryStore, ML service, saraswati tool, federated service, campaignOrchestrator, calibration, useSatelliteState, App shell; ccsds test tests its own local CRC copy (app CRC untested); physics eclipse tests are tautologies; proceduralTextures suites permanently skipped by always-throwing guards |
| `src/server` vitest (`--no-file-parallelism`) | 31/31 | Solid on rate limiter, JWT issuance, socket RBAC basics; **no** test for role-spoof (SRV-H1), `/api/rooms`, disconnect/room GC, telemetry routes, spaceweather cache/backoff |
| Playwright e2e | 1 file (fdir.spec.ts), partially conditional | Recovery click optional via `isVisible()`; "G2 <50 ms" gate asserted nowhere (10 s allowance); test 3 never opens the inspector it names |
| Typecheck | both packages clean | — |
| Coverage tooling | **broken** — thresholds configured in `vite.config.ts` but `@vitest/coverage-v8` not installed; `test:coverage` fails | — |
| CI | **none** (no git) | — |

**Design principle:** every test must be able to fail for the reason it exists. The current suite's main risk is not quantity (100 tests) but *vacuity* — several assert tautologies or skip their own subject.

## 1. Unit layer (target: ≥120 meaningful tests, 80% lines / 75% branches on logic modules)

- **Physics golden files:** capture nominal + each fault's telemetry trajectory (100 ticks) as JSON fixtures; assert regression against them. Catches WEB-B2, WEB-B20, threshold drift (WEB-B23) forever.
- **Recovery semantics:** after `ADCS_SWITCH_WHEEL_SPARE` → assert RW-2 current → 0, friction restored (C3); after `clearAllFaults` → cell temp decays. These two tests would have failed the shipped code.
- **ML feature builder & service:** normalization constants applied (MLF-3), feature vector assembly (MLF-5/6), ONNX label-domain assertion at load (WEB-B17), threshold consistency across modes.
- **Campaign orchestrator:** fake timers — pause cancels pending inject (FEAT-7), resume waits only the remainder (WEB-B12), no re-fire after completion, unknown scenario id **throws** (FEAT-8).
- **Server pure functions:** `spaceWeatherParser` (parseKpLatest both shapes, classifyXray) — easiest 100% in the repo, currently zero; `parseEsaAdbChunk` honesty (SRV-L2).
- **Scenario compiler:** extract the required-key guard into a real `scenarioYamlCompiler.ts` module; test that authored `fault_type` survives compilation (C2) — replaces the current test of the `yaml` npm package (S-2).
- **Store/services:** telemetryStore overlap guard, federated means-vs-ring alignment (WEB-B14 is a one-line test), saraswati `executeTool` command gating (WEB-S1).

## 2. Integration layer (server)

- **Auth matrix:** every socket event × {guest, trainee, observer, instructor, expired, wrong-alg, no-token} — the role-spoof test (SRV-H1) lives here: trainee joins with `role:'instructor'` → assert recorded role stays `trainee`.
- **Room lifecycle:** create → join → join-second-room (SRV-M1 ghosts) → disconnect → GC within TTL; `/api/rooms` 401/403/409/201.
- **Telemetry routes:** opssat pagination + totals (SRV-M11), telemanom malformed-row → 502 not crash (SRV-H4), ESA-ADB index build under a mocked slow file → event loop stays responsive (SRV-H6, measure with a busy-loop probe).
- **Space weather:** mock NOAA/CelesTrak with **msw** (installed, unused — SRV-L14) exercising cache TTL, backoff, and the single-flight fix (SRV-M2). Stop hitting live APIs in tests (SRV-M3).
- **Federated endpoint:** auth required, unknown subsystem → 400, per-key budget (SRV-M6).

## 3. E2E layer (Playwright — expand 1 → 5 suites)

1. `fdir.spec.ts` (fixed): mandatory recovery click; assert input-to-render < 50 ms via an injected `performance.mark` hook, not a 10 s allowance (the G2 gate, honestly this time).
2. `campaign.spec.ts`: run PSLV-C59 campaign headless → assert scenario order, injects visible, AAR derived from actual run (differs across two different runs — the FEAT-6 regression test).
3. `authoring.spec.ts`: author a THERMAL scenario → run it → correct fault physics fires (C2 regression).
4. `multiplayer.spec.ts`: two browser contexts — instructor injects, trainee sees alarm < 200 ms; trainee cannot inject (RBAC end-to-end).
5. `ccsds.spec.ts`: open inspector → sequence counts monotonically increase per APID (FEAT-13) → CRC verified against transmitted bytes.
- **CI hygiene:** un-`skip` the proceduralTextures suites by removing the throwing `require()` guards; assert the skipping mechanisms themselves don't mask failures.

## 4. Performance verification (make the claimed gates real)

| Gate | Today | Verification method |
|---|---|---|
| G2 input-to-render < 50 ms | asserted nowhere | Playwright + CDP tracing on inject → alarm render, p95 over 100 runs in CI (debug + prod builds) |
| 60 FPS on Intel Iris Xe | borderline (8–12 ms frames measured Aug 27) | `stats.js` panel + CI perf smoke on compositor frame time; budget fail = build warn |
| 10 Hz loop P95 < 8 ms | measured 2–5 ms, not gated | hook-level timing ring + CI assertion |
| Server fanout p95 < 50 ms | k6 script can't complete a Socket.IO handshake (SRV-L11/TD-03) | rewrite k6 with full SIO CONNECT(40)+auth or use `socket.io-client` in a Node load runner; 100 rooms × 16 trainees |
| Bundle budgets | 629 KB entry, no budget gate | size-limit or CI `stat` check: shell ≤ 200 KB gz, 3D ≤ 350 KB, ORT lazy ≤ 1.5 MB (WEB-P1) |
| Memory growth < 5 MB/h | unmeasured | 1 h soak in CI nightly (headless, heap snapshots at t=0/1h) |
| Event-loop stall < 100 ms | SRV-H6 unmeasured | `perf_hooks.monitorEventLoopDelay` in the load runner |

## 5. Security verification

- **Auth/JWT:** wrong-alg token **through the real `io.use`** (current test calls `jwt.verify` directly — SRV-L13); query-string token rejected after SRV-M5 fix; privileged role requires secret (exists, but only in src — the dist-parity gate in [[New Additions 2026-09-05]] N1 is what keeps it that way).
- **SAST/dependencies:** `npm audit` + Renovate gate; grep-CI for `pickle.load`, hardcoded secrets, `dangerouslySetInnerHTML`; CodeQL (free for this repo size) once on GitHub.
- **Fuzz-lite:** zod schemas already reject malformed payloads — property-test them (fast-check) on `join_room`/`inject_anomaly`/`telecommand` with adversarial strings ( roomId traversal, 64-char faults).
- **Security smoke in e2e:** unauthenticated page load → no privileged UI; API without token → 401s; CSP headers asserted in prod build.
- **Data safety:** assert `convert_esaadb.py` no longer `pickle.load`s (C5) via a unit test on its loader function.

## 6. ML & twin verification (the evidence layer)

- **Labeled evaluation:** PR-AUC/F1 per subsystem on OPSSAT-AD/Telemanom test splits, computed in CI nightly, published into `mlTrainedModelsMetadata.json` and the model card UI (C4). This is *the* verification artifact for the flagship claim.
- **ONNX↔sklearn parity:** max abs diff < 1e-5 on 100 real feature rows (MLF-8).
- **Twin parity:** `verify_twin` rewritten with real assertions (TWN-1) + CTest; golden-vector comparison C++ vs TS twin (same command stream → same telemetry, < 1e-6) run in CI weekly (STRATEGIC_ANALYSIS target).
- **Determinism:** 1000-replay scripted run → SHA-256 of telemetry stream identical across runs and machines (feeds [[Advanced Features Roadmap 2026-09-05]] A4).

## 7. UAT / acceptance (human verification)

- **Pilot rubric (G4 gate from [[Build Plan — Technical]]):** 3 satellite-domain reviewers run one full scenario each; pass = detect ≤ 120 s, correct isolation step, no checklist-order violation, AAR matches their lived experience.
- **Instructor dry-run:** one non-founder instructor runs a class session from the console alone; pass = zero "how do I…" interruptions, injection feels in-control.
- **Accessibility pass:** keyboard-only + screen-reader (NVDA) run of one scenario; all 13 modals operable (FEAT-14).
- **Claims audit (unique to this project):** a reviewer clicks every modal and tries every download/export, comparing each stated number/label against reality — the TD-04/FEAT cluster is the cheapest thing for an outsider to catch and the most expensive to explain.
- **Demo-day rehearsal script:** `src/web/docs/demo-script.md` executed on a clean machine via `docker compose up` (N2) — twice, by someone who didn't write the code.

## Quality gates summary (CI enforcement)

1. typecheck (both) · 2. unit+integration green · 3. coverage ≥ 80/75 on logic modules · 4. dist-parity assert · 5. bundle budgets · 6. no skipped tests (fail on `skip` count > 0 — the two current permanent skips are masking) · 7. mutation score > 60% on physicsEngine + campaignOrchestrator (Stryker, weekly not per-PR) · 8. perf smoke warn-level · 9. `npm audit` no highs · 10. e2e suites nightly.

## Links

[[Comprehensive Analysis 2026-09-05]] · [[Issue Catalog 2026-09-05]] · [[New Additions 2026-09-05]] · [[Enhancement Recommendations 2026-09-05]] · [[Beyond the Brief 2026-09-05]] · [[Build Plan — Technical]]
