# OrbitDeck — Enhancements & Modifications Analysis

**Date:** 2026-09-09 · **Companion to:** `ISSUES_AND_FIXES.md` v3 (defect catalog). This document covers *improvements*, not defects — every proposal is grounded in code read this pass, with file:line evidence, implementation approach, benefits, and trade-offs.

---

## Executive summary — the five highest-leverage moves

1. **Fix the 10 Hz full-tree re-render (ENH-01).** `useSatelliteState` pushes a fresh cloned `SatelliteState` into React state 10×/s; every mounted component re-renders. The store pattern to fix this **already exists in-repo** (`telemetryStore.ts`) but is only used for space-weather. Impact: the single biggest runtime-efficiency and input-latency win available, without changing the physics.
2. **Decide the multiplayer question (ENH-07).** `socket.io-client` is a declared dependency, but **no file in `src/web/src` imports it** — the entire server rooms layer (Socket.IO handlers, JWT handshake, rate limiters, room GC, ~1,400 lines of server code + tests) is currently unreachable from the shipped UI. Either wire it in (the original two-seat instructor/trainee design) or consciously descope it. This is the largest scope-vs-claims gap in the product.
3. **Set a frame budget for the 3D layer (ENH-02).** `proceduralTextures.ts` alone is 1,961 lines of per-pixel canvas work; `SatelliteModel.tsx` is 886 lines with multiple per-frame material updates. A GPU/CPU frame budget with a regression gate turns "it feels heavy on the demo laptop" into a measurable gate.
4. **Move twin+tick loop into a Web Worker (ENH-03).** The physics ticks on the main thread; a long GC pause or a heavy frame directly stalls the mission clock (the code already clamps `dt` to hide this). The `physics.worker.ts` was planned (SESSION_HANDOFF §4.2) and never built.
5. **Make session continuity survive token expiry (ENH-06).** Tokens expire at 90 m; the server's socket middleware rejects expired tokens, but the client has no proactive refresh for the socket path — a 2-hour training session is a realistic mid-drill disconnect.

Each item below carries effort, benefit, and explicit trade-offs. Sequencing and a "do-not-do-yet" list close the document.

---

## ENH-01 — Render-path: replace 10 Hz context-wide setState with slice subscriptions  ★ highest impact / lowest risk

- **Element:** `src/web/src/hooks/useSatelliteState.ts` (294 lines) + every consumer of `satelliteState`/`alarms`.
- **Evidence:** the 100 ms interval calls `setSatelliteState(twin.getStateForRender())` and `setAlarms(...)` every tick ([useSatelliteState.ts:92-100](src/web/src/hooks/useSatelliteState.ts)). `getStateForRender()` (physicsEngine.ts:1126) allocates a shallow-plus-arrays clone (~40 objects) per call. `App.tsx` renders the console layout, `ModalLayer` mounts all modals, so a fresh top-level state object re-renders **every mounted component 10×/s**, including `React.memo` barriers (new object identity defeats them).
- **Approach (incremental, no big-bang):**
  1. Move the tick pipeline into a plain module singleton ("twinTicker"): owns the twin, interval, ring buffer; exposes `subscribe(listener)` and `getSnapshot()`. `useSatelliteState` keeps its public API but sources from the singleton — App no longer re-renders on tick.
  2. Consumers that need telemetry read via `useSyncExternalStore`-backed hooks with **selector granularity**: `useTelemetrySlice(s => s.battery.soc)`, `useAlarms()`, `useAttitude()`. Only components whose slice changed re-render (zustand pattern already proven in `telemetryStore.ts:40-58` — same selectors + version-bump trick).
  3. Keep `setSatelliteState` for the paused/replay path, where whole-state swaps are correct.
- **Benefits:** re-renders drop from ~every-component-10×/s to per-slice-on-change (alarms re-render only when alarms change; the 3D viewer — which reads via `stateRef` in `useFrame` — can subscribe to a ref, zero re-renders). Lower main-thread pressure directly improves frame pacing and input latency; removes ~4 GC-eligible object trees per second.
- **Trade-offs:** migration must be component-by-component (the hook's 20-field return object is a wide API; a breakage here touches many files); `useSyncExternalStore` requires stable selector results — the version-bump pattern from telemetryStore is the template. Estimated **3–5 days** including tests. Risk: medium (behavioral parity needs the existing 261-test suite plus a new render-count test using React Profiler in CI).
- **Sequencing:** do before ENH-02/ENH-03 so frame-budget measurements reflect the final render path.

## ENH-02 — 3D layer: frame budget + degradation tiers

- **Element:** `src/web/src/components/3d/proceduralTextures.ts` (1,961 lines), `SatelliteModel.tsx` (886), `Satellite3DViewerR3F.tsx` (479), `RealisticSpaceEnvironment.tsx`.
- **Evidence:** procedural texture generation is heavy canvas work (the file has its own worker variant, `proceduralTexturesWorker.ts`, used for some paths); `SatelliteModel` runs multiple `useFrame` writers (rotor spin, fault pulse, thermal color, HUD pins). The GPU capability probe exists (`gpuCapabilities`), but there is **no measured frame budget** and no automated gate — regressions are invisible until a human notices jank (exactly how the GLB size regression slipped through).
- **Approach:**
  1. Add a dev-only `FrameBudget` overlay: rolling p50/p95 frame time, `renderer.info.render.calls`/`triangles`, JS heap — rendered as a small HUD chip, gated behind `import.meta.env.DEV`.
  2. Extend the existing Playwright spec with a perf pass: load console, run 10 s, assert p95 frame time < 33 ms on the CI runner's software GL (calibrate the threshold once; the point is regression detection, not absolute truth).
  3. Degradation tiers keyed off the existing GPU probe: tier-0 full (all 886 lines of detail), tier-1 drops procedural night-lights/cloud drift and reduces DPR, tier-2 swaps `SatelliteModel` for `SatelliteModelGLTF` at reduced material updates. Codify what "software rasteriser" means today (currently ad-hoc).
- **Benefits:** demo-day safety (the laptop is always the worst case); objective gate prevents silent regressions; tiering gives the WebXR/mobile path a defined floor.
- **Trade-offs:** Playwright perf assertions are noisy on shared CI runners — use generous thresholds + trend comparison rather than hard fail at first; tiers multiply QA surface (each tier needs a screenshot). Estimated **2–3 days** for budget + gate, +1–2 days for tiers.

## ENH-03 — Simulation: move the twin tick loop into a Web Worker

- **Element:** `src/web/src/sim/physicsEngine.ts` (1,163 lines) ticked from `useSatelliteState`'s `setInterval` on the main thread.
- **Evidence:** the dt-clamp comment ([useSatelliteState.ts:54-58](src/web/src/hooks/useSatelliteState.ts)) documents the failure mode: "setInterval fires late under load or tab throttling… desynced the mission clock." The worker plan exists (SESSION_HANDOFF §4.2: "no `physics.worker.ts`"); `mlInference.worker.ts` proves the pattern already works in this codebase (module worker + main-thread fallback).
- **Approach:**
  1. `physics.worker.ts` owns the twin instance, runs the 100 ms tick, posts `getStateForRender`-style snapshots at 10 Hz (structured-clone of the plain state object is cheap and off-main-thread).
  2. Command/fault/alarm-ack calls become postMessage RPC with correlation ids; keep the existing `SatelliteDigitalTwin` API as the main-thread fallback (feature-detect `Worker` + same module import) so vitest/jsdom and the determinism suite are untouched — the determinism tests (`determinismRun.test.ts`) run against the class directly.
  3. Replay/pause routes through the same worker (seek = set mission clock; the ring buffer stays in the worker, CSV export requests a copy).
- **Benefits:** mission clock no longer competes with 3D/GC on the main thread (helps ENH-02's p95); tab throttling no longer distorts dt; the twin becomes multi-consumer-safe (campaign orchestrator, ML modal and viewer all read the same snapshot stream instead of each holding the twin).
- **Trade-offs:** every twin call site becomes async-ish (API churn across `App`/`ModalLayer`/`FDIRChecklistPanel`/`CampaignRunner`); structured-clone cost of the 10 Hz snapshot replaces in-process clone (net win only after ENH-01 stops re-rendering the tree); debugging moves into worker devtools. Estimated **4–6 days**; do **after** ENH-01.

## ENH-04 — Scenario system: scenario packs + hot-reload authoring loop

- **Element:** `src/web/src/scenarios/` (loader.ts, faultRouting.ts, library/, schema, authoring modal).
- **Evidence:** the YAML DSL is now the canonical runtime source with a hand-rolled schema validator and 11 tests — a real strength. But scenarios ship **inside the bundle** (`library/*.yaml` imported statically), the authoring modal exports YAML to clipboard/file with no round-trip, and instructors cannot add a scenario without a rebuild.
- **Approach:**
  1. Bundle the 4 canonical library YAMLs (deterministic base), then load **scenario packs** at runtime: `GET /api/scenarios/packs` (server reads a gitignored `scenarios-packs/` dir next to `aar.jsonl`), schema-validated with the existing validator before activation; invalid packs listed with errors instead of silently dropped (the loader already returns structured errors).
  2. Authoring modal round-trip: "Save to server" posts the YAML (instructor JWT), server persists + revalidates, console hot-reloads the library list. This turns the authoring modal from a demo into the actual instructor workflow.
  3. Keep `resolveScenarioFault` as the single compile gate (it already normalizes aliases and toasts unsupported faults).
- **Benefits:** instructors build curricula without engineering help — the product's stated purpose (rehearsal training) becomes self-serve; the 10-scenario campaign stops being the only content path.
- **Trade-offs:** server-persisted scenarios are untrusted input — the schema validator must run server-side too (it already exists; wire, don't rewrite); adds a persistence surface (same JSONL discipline as AAR). Estimated **3–4 days**.

## ENH-05 — Observability: `/metrics` coverage for the things that actually break demos

- **Element:** `src/server/src/server.ts` (`/metrics`, W46) + client-side error surface.
- **Evidence:** `/metrics` counts HTTP by status class and event-loop lag — good hygiene, but the demo-critical signals are missing: socket handshake failures by reason, room lifecycle (created/ended/expired), injection latency (fault-inject → first alarm render), and ESA-ADB index build time/cache hit rate (the PERF-01 path).
- **Approach:** add four hand-rolled counters/gauges alongside `httpRequestTotalByClass` (the pattern is already there — no new dependency): `orbitdeck_socket_handshake_total{reason}`, `orbitdeck_rooms_active`, `orbitdeck_inject_to_alarm_ms` (histogram, measured server-side at inject ack vs first alarm broadcast), `orbitdeck_esaadb_index_hits_total`. Add a pino child logger for `runId` so a demo session is greppable end-to-end.
- **Benefits:** during the incubator pilot, "why was the demo laggy?" becomes answerable from data; inject-to-alarm is the core training-loop latency and should be a tracked SLO (target < 250 ms p95).
- **Trade-offs:** hand-rolled metrics don't aggregate across instances (fine — single-instance is the honest deployment, see ARCH-05); small memory cost per histogram. Estimated **1–2 days**.

## ENH-06 — Session continuity: proactive token refresh + reconnect UX

- **Element:** `src/web/src/services/apiAuth.ts`, socket auth path, `ModalLayer`.
- **Evidence:** tokens expire at 90 m (`JWT_TOKEN_EXPIRY_SECONDS = 5400`). `apiAuth` handles the REST path well (cache + clear-on-401), but there is no proactive refresh, and — per ENH-07 — no socket client exists yet to carry the token at all. A 2-hour rehearsal is the target use; a mid-drill auth failure currently surfaces as generic fetch failures.
- **Approach:**
  1. Store `expiresAt` from the mint response; `getApiToken()` refreshes when < 5 min remain (single-flight refresh already exists for minting — extend it).
  2. When the socket layer lands (ENH-07), handshake auth + `connect_error` classification: distinguish `token expired` (silent re-mint + reconnect) from `room full`/`role denied` (user-visible modal). The server's connect_error messages already carry these strings.
  3. A persistent "session expires in mm:ss" chip in the console header during the last 10 minutes — cheap, honest, and demo-relevant.
- **Benefits:** drills longer than 90 minutes stop being time bombs; error UX matches the instructor-facing product story.
- **Trade-offs:** proactive refresh adds a timer dependency (must be cleared on unmount like every other timer in this codebase — see the WEB-B9 leak lesson); silent re-mint must never loop (cap retries, surface after 3 failures). Estimated **1–2 days**.

## ENH-07 — Multiplayer: wire the rooms layer into the UI — or descope it honestly

- **Element:** server rooms layer (Socket.IO handlers, `/api/rooms`, JWT handshake, join/inject/telecommand limiters, room GC — the best-tested server code: `rooms.test.ts`, `socketHandlers.test.ts`, `gateCodes.test.ts`, `authNegative.test.ts`) vs. the web client, which **never imports `socket.io-client`** (verified: 0 matches in `src/web/src`; the dependency sits unused in `package.json:31`).
- **What this means today:** the instructor seats at a second console cannot see the trainee's session; fault injection happens locally in every browser; "multi-user instructor/trainee rooms with role-based command gating" (README's verified-claims section) describes server capability, not product behavior. This is the largest gap between the README's architecture diagram and the running product.
- **Approach A (wire it — recommended if two-seat demos are a GIEC requirement):**
  1. `socketService.ts`: `createRoom` (instructor), `joinRoom` (trainee), typed event wrappers for `inject_fault` / `telecommand` / `state_update` / `alarm`. The server side is done and tested — this is client work only.
  2. Authoritative-twin decision: simplest correct model is **trainee-hosted twin** (trainee's browser runs the physics; instructor sends inject/telecommand events; state broadcasts flow trainee → room). Server stays a relay with role gating (its current design). Avoid server-side twin (that is ARCH-05 territory).
  3. Reuse ENH-06's token refresh for handshake + re-auth; reuse ENH-01's slice stores so remote state updates land in the same render path as local ones.
- **Approach B (descope):** remove the `socket.io-client` dependency, retitle README's L2 as "session gateway (API-only; rooms layer staged)", and keep the tested server code dormant. Honest, cheap, and reversible — but forfeits the two-seat demo.
- **Benefits (A):** the founding product scenario (instructor injects, trainee responds, evaluator watches) becomes real; differentiates the GIEC demo from a single-browser sim. Benefits (B): −~200 KB of client deps, zero maintenance of an unused layer.
- **Trade-offs (A):** the client work is real (est. **5–8 days** including tests); network-added failure modes in the demo (mitigate with local-loopback fallback mode); scenario-timer ownership must be single-writer (trainee twin) to avoid double-injection. Estimated (B): **0.5 day**.

## ENH-08 — ML monitor: display thresholds + evaluation depth

- **Element:** `src/web/src/components/ml/MLAnomalyMonitorModal.tsx` (428 lines), `mlAnomalyDetectorService.ts` (775), `mlTrainedModelsMetadata.json`.
- **Evidence:** the service is genuinely strong (real ONNX IsolationForest, train-time normalization, worker inference, per-channel evaluation tables in metadata). Two UX/product gaps: (a) detector sensitivity — the audit trail (vault Issue Catalog) recorded that the threshold slider was UI-only (MLF-12 class); the modal should either expose **real** decision-threshold control or remove the control (v2 killed the fake badge; the slider needs the same honesty check); (b) the evaluation tables in metadata are never surfaced in the modal — per-channel recall/precision is exactly the evidence evaluators ask for, one `useState` tab away.
- **Approach:** (1) verify slider wiring; if unwired, either bind it to the z-score fallback's threshold + display "affects fallback mode only", or remove it and show the fixed ONNX threshold with its evaluated operating point; (2) add an "Evaluation" tab rendering `mlTrainedModelsMetadata.json` per-channel tables (data already bundled).
- **Benefits:** turns existing, honest ML evidence into visible product credibility; removes the last potentially-deceptive control.
- **Trade-offs:** exposing thresholds invites tuning-to-taste; mitigate by displaying the evaluated operating point next to the control. Estimated **0.5–1 day**.

## ENH-09 — Data layer: dataset presence probe + onboarding state machine

- **Element:** telemetry endpoints (503 when datasets absent), `RealDataStreamingModal`, `liveTelemetryService`.
- **Evidence:** the server returns honest 503s with clear errors when `datasets/` is missing (CI even tests the ML-parity path), but the **client** shows generic errors; a fresh clone + demo on a dataset-less machine is the standard incubator-evaluator environment.
- **Approach:** `/api/telemetry/datasets` already exists — build a boot-time capability probe into `liveTelemetryService`: one fetch, cached, exposing `{ opssat: boolean, telemanom: boolean, esaadb: boolean, reason? }`. Modals render a pre-emptive "dataset not installed — see docs/installation.md §5" state with the exact `convert_esaadb.py` command instead of a broken table; space-weather (no dataset needed) stays fully live so the demo never looks empty.
- **Benefits:** the dataset-less evaluator path becomes a designed state, not a failure; support burden drops.
- **Trade-offs:** one more boot request (negligible); probe must not block first render (fire-and-forget with per-modal fallbacks). Estimated **1 day**.

## ENH-10 — Server: extract the twin-event contract into a shared types package

- **Element:** duplicated shapes between `src/server/src/server.ts` (zod schemas: inject, telecommand, AAR, rooms) and `src/web/src/types/satellite.ts` / scenario loader.
- **Evidence:** the AAR certificate-hash canonicalization was explicitly mirrored by hand between `persistence.ts` and the client (comment: "mirrored from the client") — the exact duplication that drifts (v3's ARCH-06 added a parity gate for the *campaign JSON*; this is the code-level equivalent). Fault-name strings are allowlisted in three places (server zod, `faultRouting.ts`, physicsEngine's switch).
- **Approach:** `src/shared/` workspace package (tsconfig project references already exist in web): `faultNames.ts` (const array + type), `aarCanonicalization.ts` (single implementation used by both sides via path import), scenario schema types. Server imports from `../shared`; web aliases `@shared/*`. CI already typechecks both — drift becomes a compile error instead of a runtime discovery.
- **Benefits:** kills the mirrored-canonicalization class of drift permanently; fault allowlists become single-sourced (WEB-B23's "thresholds inconsistent across engine/tool/scenario" lesson, generalized).
- **Trade-offs:** build-order coupling between packages (mitigated by project references); one-time refactor touches both sides. Estimated **2–3 days**; naturally precedes ARCH-02's server split.

---

## Recommended sequencing

| Wave | Items | Why this order | Est. |
|---|---|---|---|
| 1 | ENH-01 (render path) | Unblocks honest measurement of everything else; biggest UX win | 3–5 d |
| 2 | ENH-02 (frame budget) + ENH-06 (token refresh) | Guardrails before deeper surgery; cheap wins | 3–5 d |
| 3 | ENH-07 (multiplayer decision) | Scope decision gates two seats of work; needs ENH-01/06 landed | 5–8 d or 0.5 d |
| 4 | ENH-03 (worker) + ENH-04 (scenario packs) | Deepest client changes; both benefit from ENH-01 stores | 7–10 d |
| 5 | ENH-10 (shared types) → ARCH-02 (server split) | Shared types first makes the split mechanical | 2–3 d |
| Ongoing | ENH-05 (metrics), ENH-08 (ML honesty), ENH-09 (dataset UX) | Independent, slot between waves | 2.5–4 d |

**Total:** ~2.5–4 weeks of focused work; waves 1–2 alone (~1 week) deliver most of the felt improvement before the GIEC freeze in mid-December.

## Explicitly not recommended now

- **Server-authoritative physics / Redis-backed rooms (ARCH-05):** large, risky, and the single-instance demo doesn't need it. Revisit post-submission.
- **Migrating off zustand/adding a state framework:** `telemetryStore.ts` is already the right pattern; ENH-01 reuses it. New frameworks would be churn.
- **Rewriting proceduralTextures as GPU shaders:** the 1,961-line file is ugly but cached and worker-offloaded where it matters; shaderization is high-risk visual-equivalence work with no evaluator-visible payoff.
- **MATLAB Production Server integration:** correctly staged as roadmap (post-TD-04 fix); no code path should depend on it before it exists.
