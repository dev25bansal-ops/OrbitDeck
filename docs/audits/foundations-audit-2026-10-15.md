# `src/web/src/` (Foundations Layer: hooks, utils, data, types, lib) — Issues, Enhancements & Verification Strategy

**Target folders:** `src/web/src/hooks/`, `src/web/src/utils/`, `src/web/src/data/`, `src/web/src/types/`, `src/web/src/lib/`
**File count & LOC:** 26 source files, 29 test files, ~21,000 LOC total.
**Audit basis:** exhaustive inspection of React slice hooks, Web Audio synthesis, coordinate transforms, data registries, type models, and class name utilities.
**Test suite:** 29 test files, 531 passed tests, 0 failures.
**Date:** 2026-10-15

---

## PART 1 — Issues & Required Fixes

### FND-01 · Web Audio AudioContext suspended state recovery in `audioManager.ts`
**Category:** Audio fidelity / user experience
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1–2 hours | **Dependencies:** None
**Reproduction / evidence:** In `audioManager.ts:25-45`, the `AudioContext` is created lazily on first sound trigger. In Chromium and Safari under strict autoplay policy, an AudioContext created before user gesture starts in `'suspended'` state. While user-initiated buttons call `audioManager.play()`, automated alarm triggers arriving from the server over WebSocket (e.g. `onRemoteEffect` or scheduled scenario injections) attempt to schedule audio nodes on a suspended context. In some browsers, `ctx.state === 'suspended'` causes audio output to be silently dropped.
**Expected:** When audio context is suspended, `audioManager` queues the tone request and attaches a one-time document gesture listener (`pointerdown` / `keydown`) that automatically resumes the context and plays the pending alarm.
**Actual:** Sound fails to emit if no user gesture has occurred on the page.
**Fix:** Implement an auto-resume document gesture listener in `audioManager.ts` matching the pattern used in `mccTones.ts:65-75`.

---

### FND-02 · Unconstrained DOM toast container stacking in `toast.ts`
**Category:** Visual polish / DOM hierarchy
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 1 hour | **Dependencies:** None
**Reproduction / evidence:** In `toast.ts`, each `showToast()` call creates an independent `<div>` with `fixed bottom-4 right-4 z-50` and appends it directly to `document.body`. When 3+ toasts fire in quick succession (e.g. multi-step scenario completion or rapid command acks), the toasts render directly on top of each other at identical pixel coordinates, obscuring previous messages.
**Expected:** A single shared fixed toast container (`#orbitdeck-toast-root`) with flexbox vertical stacking (`flex flex-col gap-2`).
**Actual:** Overlapping absolute DOM nodes.
**Fix:** Manage a persistent container element and stack active toasts vertically.

---

### FND-03 · `telemetryRingBuffer.ts` buffer channel width vs catalog capacity
**Category:** Architectural consistency / bounds
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 30 minutes | **Dependencies:** None
**Reproduction / evidence:** In `telemetryRingBuffer.ts:18`, `const CHANNELS = 32`. In `channelCatalog.ts`, the catalog defines 33 distinct telemetry channels (6 GNC, 7 EPS, 6 TTC, 5 COMMS, 5 FLIGHT, 4 SCIENCE). While currently only a subset are streamed into the fast ring buffer, having a 32-channel buffer limits future expansion.
**Expected:** Ring buffer width is sized with headroom (e.g. 64 channels).
**Actual:** Exactly 32 channels.
**Fix:** Increase `CHANNELS` from 32 to 64.

---

## PART 2 — Enhancements & Modifications

### ENH-FND-01 · AudioContext Gesture-Driven Auto-Resume
- **Approach:** Add auto-resume listener on `window` in `audioManager.ts` so background WebSocket alarms sound immediately upon first user interaction.
- **Benefit:** Guarantees no missed mission alarms.
- **Effort:** 1 hour.

### ENH-FND-02 · Cohesive Toast Stacking Container
- **Approach:** Ensure toasts stack neatly with smooth fade-out and slide-up transitions.
- **Benefit:** Clean, readable feedback during fast-paced scenario drills.
- **Effort:** 1 hour.

---

## PART 3 — Advanced Features

### ADV-FND-01 · Spatial Web Audio Positional Audio Panning
- **Concept:** Map satellite body relative attitude and antenna orientations into a 3D Web Audio `PannerNode`, giving acoustic directional cues when wearing headphones.
- **Value:** Immersive auditory feedback for flight controllers.
- **Effort:** 1–2 weeks.

---

## PART 4 — New Additions

### NEW-FND-01 · High-Frequency Telemetry Ring Buffer Export API
- **Addition:** Export typed views of the `Float64Array` ring buffer as Arrow or Parquet buffers for high-speed local data science analysis.
- **Value:** Frictionless bridge to external Python / Jupyter analysis workflows.
- **Effort:** 3–4 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- 29 test files, **531 passed tests** across hooks, utils, data, types, lib.

### Tests to Add
| Target | Test Description | Priority |
|---|---|---|
| `audioManager.test.ts` | Assert pending audio plays after suspended state resume | P2 |
| `toast.test.ts` | Assert multiple toasts stack with distinct offsets | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | FND-01, ENH-FND-01 | Add AudioContext auto-resume in `audioManager.ts` |
| **Phase 2** | FND-02, ENH-FND-02 | Stack toasts in `toast.ts` |
| **Phase 3** | FND-03 | Expand ring buffer channel width |
