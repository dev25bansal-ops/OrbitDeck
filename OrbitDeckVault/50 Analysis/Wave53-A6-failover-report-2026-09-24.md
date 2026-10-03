---
tags: [wave-53, sim, report]
title: "Wave53-A6 failover report"
date: 2026-09-24
---

# Wave 53 — A6 failover continuity and pause-aware watchdog

## Claims verified

Read `OrbitDeckVault/50 Analysis/Sim Folder Audit 2026-09-23.md`, issues 1
(SIM-1) and 5 (SIM-2), before editing. Both claims were re-verified in the
current source: `AutoTwinTransport.failover()` previously created a fresh
main-thread twin without applying the last worker frame, and
`WorkerClient.stopTicker()` left the steady-state liveness timer armed.

## Changes

- `src/web/src/sim/twinTransport.ts:55-101` — added the pure exported
  `TwinCheckpointSeed(snapshot)` helper (plus
  `buildTwinCheckpointSeed` alias). It deep-clones the observed state and
  alarms, carries `missionStartMs`, and preserves engine-private checkpoint
  fields when an optional engine checkpoint is supplied.
- `src/web/src/sim/twinTransport.ts:103-120` — added the transport-level
  `applyCheckpointSeed` hook.
- `src/web/src/sim/twinTransport.ts:163-245, 299-317` — retained the last
  worker snapshot, made liveness conditional on an actively ticking worker,
  and added `disarmLivenessWatchdog()`. `stopTicker()` now disarms the
  watchdog; real `onerror`/`onmessageerror`/RPC/liveness failures still reach
  the existing exactly-once `die()` path.
- `src/web/src/sim/twinTransport.ts:397-525` — `MainThreadTwinTransport`
  applies the seed through `SatelliteDigitalTwin.restoreCheckpoint()` and
  emits the preserved mission epoch.
- `src/web/src/sim/twinTransport.ts:616-654` — `AutoTwinTransport.failover()`
  captures the last worker frame, applies the seed to the fresh fallback,
  then replays mutations and pending commands in the existing order.

## Additive tests

- `src/web/tests/unit/twinTransport.test.ts:113-167` — seed deep-clone and
  fresh-fallback mission-clock preservation.
- `src/web/tests/unit/twinTransport.test.ts:328-402` — worker crash after a
  snapshot preserves T+37.4/T+51.6, detecting the former T+0 reset.
- `src/web/tests/unit/twinTransport.test.ts:404-480` — a deliberate pause
  beyond 3 s does not downgrade, re-arming liveness after resume still detects
  a wedged worker, and a repeated genuine worker error downgrades exactly once.

No existing assertions were changed or weakened.

## Exact lead wiring required

The transport-side snapshot currently contains only the render state and
alarms. To preserve engine-private checkpoint fields (active fault anchors,
alarm sequence, stale health, latched shedding, and purge relief), the lead
must wire an engine-exported `TwinCheckpoint` into the worker/store snapshot
path. The transport already accepts it as `TwinSnapshot.checkpoint` and uses
it when building the seed. The lead should:

1. Add a minimal engine accessor (for example,
   `exportCheckpointForTransport()` / a snapshot checkpoint field) in
   `physicsEngine.ts` and include that checkpoint in worker snapshots; do not
   infer private state from `SatelliteState`.
2. In `twinStore.ts`, retain the latest complete seed/frame and pass it to
   `buildTwinCheckpointSeed` (or the transport hook) if the store becomes the
   failover seed owner.
3. Keep the transport's current order: seed the fallback first, then replay
   mutations and pending commands. The existing mutation replay remains
   best-effort; command-id reconciliation is outside A6.

No changes were made to `physicsEngine.ts` or `twinStore.ts` because they are
off-limits in this wave.

## Verification

Run from `D:\OrbitDeck\src\web`:

- `npx tsc -b; echo "REAL-EXIT $?"` → **REAL-EXIT 0**
- `npx tsc --noEmit -p tsconfig.tests.json; echo "REAL-EXIT $?"` → **REAL-EXIT 0**
- `npx vitest run tests/unit/twinTransport.test.ts --no-file-parallelism; echo "REAL-EXIT $?"` → **REAL-EXIT 0**, 1 file, 27/27 tests passed.

No dependencies were installed and no commit was created. Other working-tree
changes belonged to concurrent agents and were not touched.
