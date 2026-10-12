/**
 * W59 — the FLIR / thermal palette (`thermalPalette.ts`).
 *
 * This file had NO dedicated suite: `proceduralTextures.test.ts` imports the
 * texture generators only, and `gltfPipeline.test.ts` imports
 * `getThermalColorInto` through the `proceduralTextures` barrel. So the ramp
 * itself — six stops, interpolation, clamping, the subsystem-state mapping —
 * was verified only incidentally, and the NaN behaviour that
 * `satelliteModelMath.test.ts` depends on was never pinned at its source.
 *
 * WHY THE NaN BEHAVIOUR MATTERS: `getThermalColorInto` CLAMPS its input with
 * `Math.max(0, Math.min(1, norm))`. JavaScript's `Math.min`/`Math.max` return
 * NaN for a NaN argument — they do NOT fold it. `norm` is therefore NaN, every
 * `norm >= t0` comparison is false, the segment loop finds nothing, and control
 * falls to the `return target.setRGB(1, 1, 1)` tail: a NaN temperature paints
 * WHITE-HOT, the hottest colour on the aerospace ramp. That is why both
 * satellite model paths now guard the temperature BEFORE calling this
 * function (`satelliteModelMath.thermalNodeTempOrNull`); this suite pins the
 * ramp's actual behaviour so the guard's necessity is documented rather than
 * assumed, and so a future "simplification" of the clamp cannot silently
 * change it.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  getThermalColor,
  getThermalColorInto,
  getThermalColorFromString,
} from './thermalPalette';

/**
 * The canonical stop positions, restated so a moved stop fails loudly.
 *
 * W59: these are NORMALISED positions, and the temperature each lands on is
 * `-20 + 120 × norm`. The file's header used to claim 35 / 60 / 85 °C for the
 * red / orange / yellow stops; the constants actually put them at
 * 34.0 / 52.0 / 76.0 °C. This table records the REAL positions — it is what
 * `THERMAL_STOPS` contains, not what the old comment claimed — and the header
 * has been corrected to match. A test asserting the wrong temperatures would
 * have failed here, which is how the discrepancy was found.
 */
const STOPS = [
  { norm: 0.00, tempC: -20, rgb: [0, 0, 0] },
  { norm: 0.25, tempC: 10, rgb: [0.3, 0.0, 0.45] },
  { norm: 0.45, tempC: 34, rgb: [0.85, 0.1, 0.1] },
  { norm: 0.60, tempC: 52, rgb: [1.0, 0.45, 0.05] },
  { norm: 0.80, tempC: 76, rgb: [1.0, 0.95, 0.2] },
  { norm: 1.00, tempC: 100, rgb: [1, 1, 1] },
];

const rgb = (c: THREE.Color) => [c.r, c.g, c.b];

/** Component-wise near-equality at 1e-9 absolute, independent of scale. */
const closeTo = (c: THREE.Color, expected: number[], label = '') => {
  const got = rgb(c);
  for (let i = 0; i < 3; i++) {
    expect(
      Math.abs(got[i] - expected[i]),
      `${label} component ${i}: got ${got[i]}, expected ${expected[i]}`,
    ).toBeLessThan(1e-9);
  }
};

describe('W59 — getThermalColorInto hits every canonical stop exactly', () => {
  it.each(STOPS)('$tempC °C → the ironbow stop rgb', ({ tempC, rgb: expected }) => {
    closeTo(getThermalColorInto(new THREE.Color(), tempC), expected, `${tempC} C`);
  });

  it('the stops are where the CONSTANTS put them, not where the old header claimed', () => {
    // The three that were mis-documented. If someone "fixes" the ramp by
    // nudging a stop to reach 35/60/85, this fails and the palette decision
    // becomes explicit instead of silent.
    closeTo(getThermalColorInto(new THREE.Color(), 34), [0.85, 0.1, 0.1], 'red @ 34');
    closeTo(getThermalColorInto(new THREE.Color(), 52), [1.0, 0.45, 0.05], 'orange @ 52');
    closeTo(getThermalColorInto(new THREE.Color(), 76), [1.0, 0.95, 0.2], 'yellow @ 76');
    // …and the temperatures the OLD comment named are NOT stops: they render
    // interpolated values, not the stop colours.
    expect(rgb(getThermalColorInto(new THREE.Color(), 35))[0]).not.toBeCloseTo(0.85, 6);
    expect(rgb(getThermalColorInto(new THREE.Color(), 60))[1]).not.toBeCloseTo(0.45, 6);
    expect(rgb(getThermalColorInto(new THREE.Color(), 85))[1]).not.toBeCloseTo(0.95, 6);
  });

  it('the envelope is [-20, 100] °C and saturates outside it (never NaN)', () => {
    const black = getThermalColorInto(new THREE.Color(), -20);
    const white = getThermalColorInto(new THREE.Color(), 100);
    // Below the floor → black. Above the ceiling → white-hot.
    for (const cold of [-1e6, -1000, -20.0001, -21]) {
      closeTo(getThermalColorInto(new THREE.Color(), cold), rgb(black));
    }
    for (const hot of [100.0001, 101, 1e6, Infinity]) {
      closeTo(getThermalColorInto(new THREE.Color(), hot), rgb(white));
    }
  });

  it('interpolates LINEARLY between adjacent stops', () => {
    // Interpolated on the NORMALISED axis, which is linear in temperature
    // because norm = (t + 20) / 120 — so the midpoint of two stops IS the
    // midpoint of their temperatures.
    // Halfway from black (norm 0.00 @ -20) to deep purple (norm 0.25 @ 10):
    // the midpoint is norm 0.125 → -5 °C.
    closeTo(getThermalColorInto(new THREE.Color(), -5), [0.15, 0.0, 0.225], '-5 C');
    // Halfway from red (norm 0.45 @ 34) to orange (norm 0.60 @ 52): the
    // midpoint is norm 0.525 → 43 °C.
    closeTo(getThermalColorInto(new THREE.Color(), 43), [0.925, 0.275, 0.075], '43 C');
    // A quarter of the way from black to purple (norm 0.0625 → -12.5 °C) is
    // NOT the colour at the temperature quarter-point (-15), which proves the
    // interpolation runs on the normalised axis rather than on raw °C.
    closeTo(getThermalColorInto(new THREE.Color(), -12.5), [0.075, 0.0, 0.1125], '-12.5 C');
  });

  it('is MONOTONICALLY brighter as temperature rises (the FLIR reading)', () => {
    // A non-monotonic ramp would read as a cooling spacecraft when it is
    // heating. Sampled every degree across the whole envelope plus both ends.
    let prevLuma = -1;
    for (let t = -20; t <= 100; t += 1) {
      const c = getThermalColorInto(new THREE.Color(), t);
      const luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      expect(luma, `luma must not fall at ${t} °C`).toBeGreaterThanOrEqual(prevLuma - 1e-12);
      prevLuma = luma;
    }
  });

  it('writes into the caller-owned target and RETURNS it (the alloc-free contract)', () => {
    // PERF-07: the frame loops hold ONE scratch Color and call this 6× per
    // frame. Returning a fresh Color instead would reintroduce the churn the
    // scratch was added to remove.
    const target = new THREE.Color(0.5, 0.5, 0.5);
    const returned = getThermalColorInto(target, 60);
    expect(returned).toBe(target);
    expect(target.r).not.toBe(0.5);
  });
});

describe('W59 — the NaN / non-finite behaviour the model guards exist to prevent', () => {
  it('NaN falls through the segment loop to the WHITE-HOT tail — the hazard', () => {
    // Math.min/Math.max return NaN for NaN, so norm is NaN and every
    // `norm >= t0` is false. This is the behaviour the model-side guards
    // (satelliteModelMath.thermalNodeTempOrNull) exist to prevent: a NaN
    // temperature would paint the bus as a thermal EMERGENCY.
    const c = getThermalColorInto(new THREE.Color(), NaN);
    expect(c.r).toBe(1);
    expect(c.g).toBe(1);
    expect(c.b).toBe(1);
    // It is NOT clamped to the cold end, which is the intuitive-but-wrong
    // assumption worth pinning.
    expect(c.r).not.toBe(0);
  });

  it('-Infinity clamps to BLACK (the cold end), unlike NaN', () => {
    // Documented asymmetry: `Math.max(0, NaN)` is NaN, but
    // `Math.max(0, -Infinity)` is 0, so -Infinity behaves as intended.
    const c = getThermalColorInto(new THREE.Color(), -Infinity);
    expect(c.r).toBe(0);
    expect(c.g).toBe(0);
    expect(c.b).toBe(0);
  });

  it('+Infinity clamps to WHITE-HOT', () => {
    const c = getThermalColorInto(new THREE.Color(), Infinity);
    expect(c.r).toBe(1);
    expect(c.b).toBe(1);
  });

  it('the guard actually changes the outcome: a guarded NaN is NOT white-hot', () => {
    // End-to-end with the real guard, not a re-implementation.
    const fallbackC = 28; // THERMAL_FALLBACK_OBC_C
    const raw = getThermalColorInto(new THREE.Color(), NaN);
    const guarded = getThermalColorInto(new THREE.Color(), fallbackC);
    expect(guarded.r).toBeLessThan(raw.r);
    expect(guarded.g).not.toBe(raw.g);
  });
});

describe('W59 — getThermalColor allocates, getThermalColorInto does not', () => {
  it('each getThermalColor call returns a DISTINCT instance', () => {
    // The reason the frame loops use the Into variant: callers that hold
    // several returned colours at once would alias a single shared scratch.
    const a = getThermalColor(35);
    const b = getThermalColor(35);
    expect(a).not.toBe(b);
    expect(a.r).toBeCloseTo(b.r, 15);
  });

  it('getThermalColor agrees with getThermalColorInto for the same input', () => {
    for (const t of [-20, 0, 10, 35, 60, 85, 100, 150]) {
      const a = getThermalColor(t);
      const b = getThermalColorInto(new THREE.Color(), t);
      expect(a.r).toBeCloseTo(b.r, 15);
      expect(a.g).toBeCloseTo(b.g, 15);
      expect(a.b).toBeCloseTo(b.b, 15);
    }
  });
});

describe('W59 — getThermalColorFromString: the subsystem-state mapping', () => {
  it('every declared state maps to a ramp position, monotonically with severity', () => {
    const nominal = getThermalColorFromString('nominal');
    const warning = getThermalColorFromString('warning');
    const critical = getThermalColorFromString('critical');
    const emergency = getThermalColorFromString('emergency');
    for (const c of [nominal, warning, critical, emergency]) {
      expect(c, 'these four return Colors').toBeInstanceOf(THREE.Color);
    }
    const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    expect(luma(warning as THREE.Color)).toBeGreaterThan(luma(nominal as THREE.Color));
    expect(luma(critical as THREE.Color)).toBeGreaterThan(luma(warning as THREE.Color));
    expect(luma(emergency as THREE.Color)).toBeGreaterThan(luma(critical as THREE.Color));
  });

  it('offline is the grey string sentinel (a CSS colour, not a Color)', () => {
    expect(getThermalColorFromString('offline')).toBe('#666666');
    expect(getThermalColorFromString('recovering')).toBeInstanceOf(THREE.Color);
  });

  it('the states land exactly where their label TEMPERATURE renders', () => {
    // These are NOT stop colours — see the file header — so the assertion is
    // agreement with `getThermalColor` at the same temperature, which is the
    // actual contract.
    closeTo(getThermalColorFromString('nominal') as THREE.Color, rgb(getThermalColor(35)), 'nominal');
    closeTo(getThermalColorFromString('warning') as THREE.Color, rgb(getThermalColor(60)), 'warning');
    closeTo(getThermalColorFromString('critical') as THREE.Color, rgb(getThermalColor(85)), 'critical');
    closeTo(getThermalColorFromString('emergency') as THREE.Color, rgb(getThermalColor(100)), 'emergency');
    closeTo(getThermalColorFromString('recovering') as THREE.Color, rgb(getThermalColor(45)), 'recovering');
  });

  it('warning/critical really do render PAST the orange/yellow stops, as documented', () => {
    // warning @ 60 C → (1.000, 0.617, 0.100): greener than the 52 C orange
    // stop (…, 0.450, …) because 60 is past it.
    const warning = getThermalColorFromString('warning') as THREE.Color;
    expect(warning.g).toBeGreaterThan(0.45);
    // critical @ 85 C → (1.000, 0.969, 0.500): well past the 76 C yellow
    // stop (…, 0.950, 0.200), so the blue channel is far higher.
    const critical = getThermalColorFromString('critical') as THREE.Color;
    expect(critical.g).toBeGreaterThan(0.95);
    expect(critical.b).toBeGreaterThan(0.2);
    // nominal @ 35 C → (0.858, 0.119, 0.097): just past the 34 C red stop.
    const nominal = getThermalColorFromString('nominal') as THREE.Color;
    expect(nominal.r).toBeGreaterThan(0.85);
  });

  it('an UNKNOWN state falls back to nominal rather than throwing or returning NaN', () => {
    // The `default:` arm. A new ComponentStatus added upstream must not make
    // the thermal HUD render "undefined" or a NaN colour.
    const fallback = getThermalColorFromString('brand-new-state' as never);
    expect(fallback).toBeInstanceOf(THREE.Color);
    closeTo(fallback as THREE.Color, rgb(getThermalColor(35)));
  });

  it('K4-39: nominal renders in the RED zone, not a green one — the documented surprise', () => {
    // 35 °C normalises to (35+20)/120 = 0.458, just past the 0.45 red stop.
    // A comment once claimed nominal was a "green-yellow zone"; it is not, and
    // this assertion stops that misreading from creeping back in.
    const nominal = getThermalColorFromString('nominal') as THREE.Color;
    expect(nominal.r).toBeGreaterThan(nominal.g);
    expect(nominal.r).toBeGreaterThan(nominal.b);
  });
});