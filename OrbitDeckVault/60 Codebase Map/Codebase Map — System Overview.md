---
tags: [architecture, codebase-map, specification, technical]
updated: 2026-09-21
---

# Codebase Map — System Overview

> Verified 2026-09-21 by a 13-member read-only fleet that read all 443 tracked text files end to end. Every claim below carries a `file:line`; claims the reads could not confirm are marked `(unverified)`.

## 1 · What this is

OrbitDeck is a satellite mission-control training product: a browser digital twin of a spacecraft, driven by a real physics model, wrapped in an operator console, and multiplayed over a Node gateway with instructor/trainee roles.

```
┌──────────────────────────────────────────────────────────────────────────┐
│  src/web   React 19 + three.js/R3F + Vite(rolldown) + vitest + Playwright │
│    App.tsx  ── no router library; ?view= + ?console= query params         │
│    state/   ── module singletons, consumed via useSyncExternalStore       │
│    sim/     ── physicsEngine.ts, run in a Web Worker with main failover   │
│    services/ ─ socket, telemetry, ML (ONNX), voice, export                │
│    components/mcc|3d|layout|console|…                                     │
└───────────────▲────────────────────────────────▲──────────────────────────┘
        REST /api/*                       Socket.IO rooms
┌───────────────┴────────────────────────────────▼──────────────────────────┐
│  src/server  Express + Socket.IO gateway — server.ts (3,763 lines)        │
│    JWT RS256/HS256 · room seats · RBAC relay · telemetry proxies ·         │
│    AAR + scenario-pack persistence · federated rounds · /metrics            │
└───────────────▲───────────────────────────────────────────────────────────┘
                │ imports (relative ../../shared/*.js)
┌───────────────┴───────────────────────────────────────────────────────────┐
│  src/shared  8 hand-authored anti-drift modules — see                     │
│    [[Codebase Map — Shared Contracts]]                                    │
└───────────────────────────────────────────────────────────────────────────┘
   src/models/ml     Python training → ONNX + metadata  → [[Codebase Map — Data, Twin And ML]]
   src/models/twin  C++ twin for MATLAB Production Server (no JS consumer)
   src/web/src/scenarios/library/*.yaml   ← canonical runtime scenario DSL
```

## 2 · Directory responsibility

| path | files | owns | notes |
|---|---|---|---|
| `src/web/src/components/` | 108 | all UI | `mcc/` 57, `3d/` 17, rest 34 |
| `src/web/src/` (state, services, sim, data, utils, hooks, types) | 82 | twin client | `twinStore.ts`, `physicsEngine.ts` are the heavyweights |
| `src/web/tests/` | 71 | unit + e2e | `unit/` 61, `e2e/` 10 |
| `src/server/` | 46 | gateway | 3,763-line `server.ts` plus `persistence.ts`, `rateLimiter.ts`, `liveStreams.ts` |
| `OrbitDeckVault/` | 45 | this vault | see [[Index]] |
| `src/web/public/` | — | assets | textures, `satellite.glb`, `models/onnx/*.onnx` |
| `research/` + `docs/` | 20 | evidence + product docs | heavily stale, see [[Codebase Map — Doc Accuracy Register]] |

**470 tracked files total; 443 of them are readable text** (the other 27 are ONNX/joblib/image/GLB/pem/lock blobs). `src/web/src/App.css` and two `src/web/src/data/archive/*.json` were deleted during the Wave 9–30 checkpoint and confirmed reference-free.

## 3 · Boot sequence

There is **no provider tree** — this is the whole nesting, `main.tsx:7-13`:

1. `createRoot(#root)` → `StrictMode` → `ErrorBoundary` → `App`.
2. `App.tsx:67` `useSatelliteState()` → `hooks/useSatelliteState.ts:37` calls `twinStore.startTicker()`; cleanup calls `stopTicker`.
3. First `twinStore` construction takes the transport (`twinStore.ts:139` → `twinTransport.ts:618`). `WorkerSupported()` gates on `typeof Worker` and `VITE_TWIN_TRANSPORT !== 'main'`; the worker is `sim/physics.worker.ts`.
4. A second, throwaway `SatelliteDigitalTwin` is built at `twinStore.ts:145-152` purely to seed the snapshot shape — an import-time side effect, along with a scenario-pack fetch (`:178`) and socket listeners (`:182`).
5. `App.tsx:74-90` reads `?view=` (`3d|groundtrack|mcc|wall`) and `?console=`; `:97-121` writes both back with `replaceState`. Deep links are `/?view=mcc&console=eps` style — `RouteErrorBoundary` is handed `routeName="/mcc"` (`App.tsx:220`) for a path that does not exist.
6. Render `:200-278`: skip-link → `MissionHeader` → (`MccWorkspace` | `VideoWall` | `WorkspaceGrid`, each in `RouteErrorBoundary` + `Suspense`) → `TelemetryReplayBar` → `ModalLayer`.

## 4 · The real-time data path

```
physics.worker.ts:78 tick()  ── every 100 ms (10 Hz), one structuredClone
  → twinTransport.ts:121 WorkerClient.onmessage → :484 AutoTwinTransport forwarder
  → twinStore.ts:354 ingestSnapshot
        :362 voiceIO.observeAlarms      :367 ring-buffer push
        :384 1 Hz history sample (every 10th tick, cap 120 @ :393)
        :440 commit() → listeners
  → twinStoreHooks.ts:48 frameCoalescedSubscribe   ← the batching layer
  → React
```

Verified batching semantics: `frameCoalescedSubscribe` folds to **one `requestAnimationFrame` pass per subscriber**. The first notification of a frame arms the rAF (`:62`); every later notification in that frame is **discarded, not queued** — there is no buffer, so dropped frames *are* the backpressure. The flush re-reads the latest snapshot (`:55`), which is why stale frames vanish by design. Cost: ≤1 frame of latency. `subscribeScenario`/`subscribeAar` are deliberately **not** coalesced (`:323`, `:336`). Ingest itself still runs at full 10 Hz — only the React notification folds.

The multiplayer path is separate and shares the same sink: host `twinStore.ts:304` → `sendHostState` → `mirror_state` → follower `twinStore.ts:188-195` → the same `ingestSnapshot`. Single-writer per room is enforced server-side (`server.ts:2605` `host_state`).

## 5 · Failure handling

| layer | mechanism | evidence |
|---|---|---|
| Physics worker | 8 s boot watchdog, 3 s liveness, 5 s per-RPC timeout | `twinTransport.ts:40-47` |
| └ failover | `die()` → swap to main-thread twin, replay ≤500 recorded mutations, re-run pending RPCs | `:521-557`, **once-only** (`:522`) |
| └ visibility | one `console.warn` (`:524`); `failoverReason` (`:501`) has no UI consumer `(unverified)` | degrade is otherwise silent |
| Socket | socket.io `reconnection:true`, delay 1 s, max 5 s, **no attempt cap** | `socketService.ts:267-270` |
| └ re-join | replays `lastJoinParams` on `connect` (`:190`); `connect_error` retries **exactly once** with a re-minted token (`:203-217`) | |
| ML worker | 10 s call / 120 s init guard; 3 timeouts permanently disable | `mlAnomalyDetectorService.ts:99,105,430-434` |
| REST | every call swallows to `null`/`[]`/cached | `liveTelemetryService.ts:139,199,308` |

A failed telemetry poll leaves the last cached snapshot on screen with **no staleness banner** — the operator cannot tell live data from 40-minute-old data.

## 6 · Module map

- [[Codebase Map — Server Gateway]] — every route, every socket event, the authz boundary, persistence
- [[Codebase Map — Shared Contracts]] — the anti-drift layer, scenario DSL, vocabularies
- [[Codebase Map — Data, Twin And ML]] — physics engine, stores, 3D scene, ONNX detectors
- [[Codebase Map — Console UI]] — MCC panels, modal registry, design-system reality
- [[Codebase Map — Testing And Gates]] — what CI actually enforces, test inventory, coverage holes
- [[Codebase Map — Defect Register]] — 47 verified defects
- [[Codebase Map — Doc Accuracy Register]] — where the prose lies
- [[MOC - Codebase Map]] — navigation

---

## Method

`git ls-files` → strip binary/lock blobs → partition into 13 disjoint manifests under `outputs/buckets/` → assert union equals 443 with zero overlap and zero missing → dispatch 8 read-only members then 5, each reading its manifest in full. Re-measure before trusting any number: this vault's history is exactly the failure mode [[Codebase Map — Doc Accuracy Register]] documents.
