/**
 * OrbitDeck Thermal Infrared False-Color (FLIR) Palette
 *
 * Wave-52 split (3D Folder Audit 2026-09-23, item 2.1(h)): pulled out of
 * proceduralTextures.ts. Pure helpers — no canvas, no texture cache. The
 * canonical 6-stop ironbow ramp over the aerospace thermal envelope
 * [-20 degC, 100 degC], plus the subsystem-state mapping used by the
 * satellite model thermal pass.
 */

import * as THREE from 'three';

/**
 * Thermal Infrared False-Color (FLIR) Palette Map
 *
 * Canonical FLIR ironbow-style ramp mapped over the aerospace thermal
 * envelope [-20°C, 100°C]:
 *   -20°C  → black
 *    10°C  → deep purple
 *    35°C  → red
 *    60°C  → orange
 *    85°C  → yellow
 *   100°C  → white-hot
 *
 * Inputs are clamped, so out-of-range values saturate to the ends of the
 * ramp (no NaN colours).
 */
/**
 * A16-M6: the 6-stop FLIR ramp (black, purple, red, orange, yellow,
 * white-hot) is constant data — hoisted to module scope so the per-call
 * allocation (6 tuples + 6 nested arrays) that this every-frame helper
 * used to make on each invocation is gone.
 *
 * PERF-07: `getThermalColor` keeps allocating one result Color per call
 * (required — callers pinned by proceduralTextures.test.ts may hold several
 * returned colours at once, so a single shared scratch would alias them).
 * Per-frame consumers that copy the result immediately (SatelliteModel's
 * thermal pass) now use `getThermalColorInto` with a caller-owned scratch
 * Color, removing the per-frame allocation entirely.
 */
const THERMAL_STOPS: ReadonlyArray<readonly [number, readonly [number, number, number]]> = [
  [0.00, [0.00, 0.00, 0.00]], // black
  [0.25, [0.30, 0.00, 0.45]], // deep purple
  [0.45, [0.85, 0.10, 0.10]], // red
  [0.60, [1.00, 0.45, 0.05]], // orange
  [0.80, [1.00, 0.95, 0.20]], // yellow
  [1.00, [1.00, 1.00, 1.00]], // white-hot
];

export function getThermalColorInto(target: THREE.Color, tempC: number): THREE.Color {
  const norm = Math.max(0, Math.min(1, (tempC - (-20)) / 120));

  // Locate the segment containing `norm` and linearly interpolate.
  for (let i = 0; i < THERMAL_STOPS.length - 1; i++) {
    const [t0, c0] = THERMAL_STOPS[i];
    const [t1, c1] = THERMAL_STOPS[i + 1];
    if (norm >= t0 && norm <= t1) {
      const span = t1 - t0 || 1;
      const t = (norm - t0) / span;
      return target.setRGB(
        c0[0] + (c1[0] - c0[0]) * t,
        c0[1] + (c1[1] - c0[1]) * t,
        c0[2] + (c1[2] - c0[2]) * t,
      );
    }
  }

  // Fallback (shouldn't trigger because norm is clamped 0..1, but TS wants it)
  return target.setRGB(1, 1, 1);
}

export function getThermalColor(tempC: number): THREE.Color {
  return getThermalColorInto(new THREE.Color(), tempC);
}

// Report 6: FLIR Palette Sharpen — owns this function. Do not edit from other agents.
export function getThermalColorFromString(
  state: 'nominal' | 'warning' | 'critical' | 'emergency' | 'offline' | 'recovering'
): THREE.Color | string {
  switch (state) {
    // K4-39: this comment used to claim a "green-yellow zone". False for this
    // ramp — 35 C normalises to 0.458, just past the 0.45 red stop, so nominal
    // renders DEEP RED (rgb ~ 0.858, 0.119, 0.097). The canonical 6-stop ramp is
    // left as-is: making nominal read cool is a palette decision, not a comment fix.
    case 'nominal':   return getThermalColor(35);  // red zone (0.458 on the ironbow ramp)
    case 'warning':   return getThermalColor(60);  // orange zone
    case 'critical':  return getThermalColor(85);  // yellow-white zone
    case 'emergency': return getThermalColor(100); // white-hot
    case 'offline':   return '#666666';            // gray
    case 'recovering':return getThermalColor(45);  // red-orange
    default:          return getThermalColor(35);
  }
}
