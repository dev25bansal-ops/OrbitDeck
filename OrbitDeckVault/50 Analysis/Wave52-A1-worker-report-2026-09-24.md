---
title: "Wave52-A1-worker-report"
date: 2026-09-24
tags: [wave-52, 3d, report]
---

# Wave 52 — A1 worker resilience (LEAD-EXECUTED)

Two delegated agents (A1, A1b) both returned empty results with zero file
changes; the lead took the item over rather than burn a third attempt.

## Changes

### proceduralTexturesWorker.ts (audit items 1.1 + 1.2)
- `failWorker(err)` helper: rejects every in-flight request, clears all
  reply timers, terminates and NULLS `workerInstance` — the next
  `ensureWorker()` spawns a fresh worker instead of postMessage-ing into a
  corpse (the 1.1 HIGH).
- Error listener now routes through `failWorker`
  (previously rejected in-flight requests but never dropped the dead worker).
- `armRequestTimeout(id)`: 5 s watchdog per request (REQUEST_TIMEOUT_MS)
  rejecting into the caller's existing sync fallback path (1.2). Timers
  cleared on settlement; `__resetKaptonWorkerCache` clears them too.

### proceduralTextures.worker.ts
- `handleEarthAlbedoGrade` exported (no signature change) for the A5
  sync-vs-worker parity test. Note for A5: the function allocates an
  OffscreenCanvas internally — the parity test in jsdom must stub
  `globalThis.OffscreenCanvas` (2D context returning the seeded pixels).

### tests/unit/proceduralTexturesWorker.test.ts (additive only)
- FakeWorker: added `hangMode` (no reply ever) + `terminate = vi.fn()`.
- New tests:
  1. dead worker dropped on error — retry spawns a FRESH worker
     (instances.length 2; the old code would reuse the dead instance →
     this assertion is the sensitivity probe for 1.1);
  2. hung worker rejects via the reply timeout (fake timers, handler
     attached BEFORE advancing — vitest flags post-hoc handlers as
     unhandled rejections);
  3. hung worker replaced after timeout — next request succeeds on a fresh
     worker.

## Verification
- `npx vitest run tests/unit/proceduralTexturesWorker.test.ts --no-file-parallelism` → REAL-EXIT 0, 7/7 pass, zero unhandled errors.
- `npx tsc -b` → REAL-EXIT 2, sole error is an unclosed `<XR>` JSX tag in
  Satellite3DViewerR3F.tsx:521 — A2's concurrent in-flight WebXR edit, not
  this file set. Full app typecheck re-runs at wave closeout.