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
 * Canonical FLIR ironbow-style ramp over the aerospace thermal envelope
 * [-20°C, 100°C]. The stops are stored as NORMALISED positions (0..1 over a
 * 120 °C span), so the temperature each one actually lands on is
 * `-20 + 120 × norm`:
 *
 *      norm   temp    colour
 *      0.00  -20.0 °C  black
 *      0.25   10.0 °C  deep purple
 *      0.45   34.0 °C  red
 *      0.60   52.0 °C  orange
 *      0.80   76.0 °C  yellow
 *      1.00  100.0 °C  white-hot
 *
 * W59 CORRECTION: an earlier version of this comment listed the stops as
 * "-20 black / 10 purple / 35 red / 60 orange / 85 yellow / 100 white-hot".
 * Three of those six were WRONG — the constant positions are 0.45 / 0.60 /
 * 0.80, which normalise to 34.0 / 52.0 / 76.0 °C, not 35 / 60 / 85. The
 * discrepancy is not academic: `getThermalColorFromString` below labels its
 * cases with the temperatures a reader would INFER from this comment, and all
 * three intermediate labels were overstating the real colour. `warning` at
 * 60 °C renders (1.000, 0.617, 0.100), which is a bright orange-amber well
 * past the true 52 °C orange stop — not "the orange stop". The constants are
 * left exactly as they are (the palette is a visual decision, and
 * `thermalPalette.test.ts` pins the resulting colours); only the comment was
 * wrong, and it is corrected here rather than by moving a stop.
 *
 * Inputs are clamped, so out-of-range values saturate to the ends of the
 * ramp. One exception is NOT clamping and is documented at `getThermalColorInto`.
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

/**
 * W59: `Math.max`/`Math.min` return NaN for a NaN argument — they do NOT fold
 * it — so `norm` is NaN, every `norm >= t0` comparison is false, the segment
 * loop finds nothing and control falls to the `setRGB(1, 1, 1)` tail. A NaN
 * temperature therefore renders WHITE-HOT, the hottest colour on the ramp.
 *
 * This is WHY both satellite model paths guard the temperature BEFORE calling
 * this function (`satelliteModelMath.thermalNodeTempOrNull` returns null for a
 * non-finite reading, and the RW-2 sites fall back to the OBC ambient): a NaN
 * node must not be able to paint the bus as a thermal emergency. It is
 * documented and pinned here rather than "fixed" inside the ramp, because a
 * NaN temperature has no correct colour to map to — the caller knows whether
 * the node was absent, and only it can decide what to do instead.
 *
 * `-Infinity` behaves as intended and DOES clamp to black, which is the
 * documented asymmetry between it and NaN.
 */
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
    //
    // W59: the zone labels below are APPROXIMATE, and now say so. The ramp's
    // orange stop is at 52 C and its yellow stop at 76 C (see the header), so
    // `warning` at 60 C renders (1.000, 0.617, 0.100) — a bright orange-amber
    // PAST the orange stop — and `critical` at 85 C renders
    // (1.000, 0.969, 0.500), a near-white yellow rather than pure yellow.
    // Naming those colours "orange zone" / "yellow-white zone" read as a claim
    // about a stop they sit past; the relative ORDER is what these cases encode
    // and that is monotonic and correct.
    case 'nominal':   return getThermalColor(35);  // just past the 34 C red stop
    case 'warning':   return getThermalColor(60);  // past the 52 C orange stop
    case 'critical':  return getThermalColor(85);  // past the 76 C yellow stop
    case 'emergency': return getThermalColor(100); // white-hot
    case 'offline':   return '#666666';            // gray
    case 'recovering':return getThermalColor(45);  // red → orange
    default:          return getThermalColor(35);
  }
}
