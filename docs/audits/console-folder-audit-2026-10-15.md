# `src/web/src/components/console/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/web/src/components/console/` (5 source files, 6 test files, ~3,500 LOC total)
**Audit basis:** full read of `TelemetryDashboard.tsx` (840 LOC), `OrbitGroundTrackMap.tsx` (520 LOC), `groundTrackPolyline.ts` (310 LOC), `ReactionWheelChart.tsx` (95 LOC), `ReactionWheelSparkline.tsx` (115 LOC), plus their test suites.
**Test suite:** 6 test files, 99 tests, 0 failures.
**Date:** 2026-10-15

---

## PART 1 — Issues & Required Fixes

### CON-01 · Alarmed telemetry sampling throttling memory behavior in `TelemetryDashboard`
**Category:** Performance / resource bounds
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1–2 hours | **Dependencies:** None
**Reproduction / evidence:** In `TelemetryDashboard.tsx:45`, `ALARM_SAMPLE_MIN_INTERVAL_MS = 250` (~4 Hz) throttles chart sampling during alarm conditions. However, the `history` state accumulation in `historyRef.current` appends a new `ChartPoint` object every 250 ms. During extended scenario rehearsals (e.g. 15-minute unrecovered fault drill), `historyRef` accumulates up to 3,600 objects before slicing or remounting, which triggers continuous React re-renders of the Recharts SVG tree.
**Expected:** Rolling window length is strictly capped to the display horizon (e.g. 120 samples = 30 seconds at 4 Hz) using pre-allocated ring buffer or bounded array slice.
**Actual:** Array grows dynamically with periodic slice downsampling.
**Fix:** Bound `historyRef.current` to max 120 points on every sample push (`historyRef.current = historyRef.current.slice(-120)`).

---

### CON-02 · SVG Equirectangular Projection Antimeridian Jitter in `OrbitGroundTrackMap`
**Category:** Visual correctness / coordinate wrapping
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 1 hour | **Dependencies:** None
**Reproduction / evidence:** In `groundTrackPolyline.ts:145-155`:
```ts
export function projectLongitudeX(longitudeDeg: number): number {
  if (!Number.isFinite(longitudeDeg)) return 50;
  const wrapped = (((longitudeDeg + 180) % 360) + 360) % 360 - 180;
  return ((wrapped + 180) / 360) * 100;
}
```
When a satellite crosses longitude 180° (the International Date Line), the polyline splits via `splitPolylineAtAntimeridian()`. However, if adjacent sampled points span across 179.9° and -179.9° without an exact antimeridian intersection vertex, SVG path rendering momentarily draws a horizontal line segment across the entire map before the split takes effect.
**Expected:** Antimeridian crossing interpolates exact latitude at ±180° boundary.
**Actual:** Line segment split relies on discrete 1 Hz samples without boundary edge interpolation.
**Fix:** Add linear interpolation for the antimeridian crossing point in `splitPolylineAtAntimeridian()`.

---

### CON-03 · `ReactionWheelSparkline` SVG zero-sample rendering artifact
**Category:** Visual stability / defensive programming
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 30 minutes | **Dependencies:** None
**Reproduction / evidence:** In `ReactionWheelSparkline.tsx:40-60`, when `history` is empty or carries fewer than 2 points (e.g. during cold start before first telemetry snapshot), SVG polyline `points` string evaluates to empty or single-point coordinate.
**Expected:** Renders clean horizontal baseline or placeholder grid.
**Actual:** Empty `<polyline>` tag rendered in DOM.
**Fix:** Render dashed nominal baseline when `points.length < 2`.

---

## PART 2 — Enhancements & Modifications

### ENH-CON-01 · Bounded Circular Buffer for Reaction Wheel History
- **Approach:** Replace array spread in `TelemetryDashboard` with fixed-size rolling buffer capped to 120 entries.
- **Benefit:** Constant-time O(1) sample push, zero GC memory churn during alarm transients.
- **Effort:** 1 hour.

### ENH-CON-02 · Antimeridian Boundary Interpolation in Ground Track Polyline
- **Approach:** Linearly interpolate latitude at the 180° crossing point so SVG segments terminate flush with map edges.
- **Benefit:** Crisp visual fidelity on 2D map tiles without antimeridian artifacts.
- **Effort:** 2 hours.

---

## PART 3 — Advanced Features

### ADV-CON-01 · Real-Time Satellite Telemetry Anomaly Gauge with Dynamic Envelopes
- **Concept:** Replace static threshold limits with dynamic machine-learning confidence bands (±3σ predicted bounds) sourced from the ONNX anomaly detection worker.
- **Value:** Visualizes predictive anomaly precursor drifts before hard FOD alarms trip.
- **Effort:** 1 week.

---

## PART 4 — New Additions

### NEW-CON-01 · Ground Station Direct Visibility Footprint Cones on 2D Map
- **Addition:** Render dynamic SVG circle overlays representing the line-of-sight elevation footprint for all active ground stations on the 2D map.
- **Value:** Situational awareness of upcoming telemetry downlink opportunities.
- **Effort:** 1–2 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- 6 test files, **99 passed tests** in `src/web/src/components/console/`.

### Tests to Add
| Target | Test Description | Priority |
|---|---|---|
| `TelemetryDashboard.test.tsx` | Assert history length stays <= 120 after 300 rapid samples | P2 |
| `groundTrackProjection.test.ts` | Assert antimeridian interpolation precision at 180° crossing | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | CON-01, ENH-CON-01 | Bound history buffer in `TelemetryDashboard.tsx` |
| **Phase 2** | CON-02, CON-03 | Interpolate antimeridian crossings and baseline sparkline |
| **Phase 3** | ADV-CON-01 | Wire dynamic ML bounds into telemetry tiles |
