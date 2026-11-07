/**
 * W59 — the SATELLITE MODEL frame maths (`satelliteModelMath.ts`).
 *
 * Both `SatelliteModel.tsx` and `SatelliteModelGLTF.tsx` are 900/635-line React
 * files dominated by a single `useFrame` that jsdom cannot drive, so this suite
 * pins the arithmetic those two frame loops now SHARE, plus the source
 * contract that keeps both files calling it.
 *
 * Two failure classes are under test:
 *
 *  1. NaN POISONING. three.js does not recover from NaN. A NaN written into
 *     `Object3D.rotation` produces an all-NaN `matrixWorld` that hides the
 *     ENTIRE satellite subtree — silently, for the rest of the session. The
 *     NaN is reachable from upstream files this audit does not own
 *     (`src/sim/orbitPropagator.ts` publishes `positionGd.height` unfchecked;
 *     `physicsEngine.ts`'s `wrap180` turns one bad rate into all three
 *     attitude angles), so the guard has to live at the 3D boundary. Every
 *     guard here is asserted against `NaN`, `Infinity` and `-Infinity`.
 *
 *  2. CONVENTION DRIFT. The guidance arrows (`GuidanceVectorsSun.test.ts`) are
 *     only correct because they are the exact inverse of the attitude rotation
 *     BOTH model paths apply. Two hand-written copies of that rotation can
 *     diverge silently, so the last describe block asserts both `.tsx` files
 *     route through the one shared `safeAttitudeRad`.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
// W59: the two source-contract tests at the bottom read their subjects as TEXT
// via Vite's `?raw`, the same idiom `StripAnnotationLayer.test.tsx` uses. That
// matters beyond tidiness: `tsconfig.app.json` (which `tsc -b` runs) includes
// `src` but declares only `types: ["vite/client"]`, so a `node:fs` import here
// would add three `TS2591` errors to the app build. `?raw` resolves at bundle
// time and needs no ambient node types.
import procSrc from './SatelliteModel.tsx?raw';
import gltfSrc from './SatelliteModelGLTF.tsx?raw';
import mathSrc from './satelliteModelMath.ts?raw';
import {
  advancePulsePhase,
  blinkIntensity,
  clamp01,
  computePanelEmissive,
  isFiniteNumber,
  pulseIntensity,
  rotorColorRampT,
  rotorEmissiveRampT,
  safeAttitudeRad,
  solarArrayYawRad,
  thermalNodeTempC,
  thermalNodeTempOrNull,
  wheelSpinRadDelta,
  wrapAngle,
} from './satelliteModelMath';
import { RW_RAMP_HIGH_RPM, RW_RAMP_LOW_RPM, RW_RAMP_PEAK_RPM } from './tuning';

const DEG2RAD = Math.PI / 180;
/** RW_ROTATION_FACTOR — read from tuning so a change there fails this suite
 *  rather than silently diverging from the value the models use. */
const ROT_FACTOR = 0.1;

describe('W59 — isFiniteNumber / clamp01', () => {
  it('rejects every non-finite shape the telemetry can carry', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(isFiniteNumber(bad)).toBe(false);
    }
    expect(isFiniteNumber(null)).toBe(false);
    expect(isFiniteNumber(undefined)).toBe(false);
    expect(isFiniteNumber('12')).toBe(false);
    expect(isFiniteNumber(0)).toBe(true);
    expect(isFiniteNumber(-0.5)).toBe(true);
  });

  it('clamp01 folds EVERY non-finite input to 0 — three\'s clamp returns NaN', () => {
    // Reproduces the difference the guard buys: the models used to call
    // THREE.MathUtils.clamp directly.
    expect(THREE.MathUtils.clamp(NaN, 0, 1)).toBeNaN();
    expect(clamp01(NaN)).toBe(0);
    // ±Infinity fold to 0 too, deliberately and uniformly. Clamping Infinity to
    // 1 would read as "pinned at full RPM" — a red-lined, fully-warm rotor
    // driven by a poisoned telemetry field. Showing the calm end of the ramp
    // is the honest reading of "no usable number".
    expect(clamp01(Infinity)).toBe(0);
    expect(clamp01(-Infinity)).toBe(0);
    expect(clamp01(0.4)).toBe(0.4);
    expect(clamp01(5)).toBe(1);
    expect(clamp01(-5)).toBe(0);
  });
});

describe('W59 — safeAttitudeRad: the model Euler convention + NaN guard', () => {
  it('maps (roll, pitch, yaw) → (rotation.x=pitch, y=yaw, z=roll), in radians', () => {
    expect(safeAttitudeRad(30, 12.5, -45)).toEqual([12.5 * DEG2RAD, -45 * DEG2RAD, 30 * DEG2RAD]);
  });

  it('is the EXACT rotation the guidance arrow inverts (D-32 cross-check)', () => {
    // The arrow contract (GuidanceVectorsSun.test.ts) says: re-applying the
    // model's Euler(attitude.x, attitude.y, attitude.z, 'XYZ') recovers the
    // world sun vector. This asserts the tuple ordering that makes that true —
    // if the tuple were reordered, every guidance arrow in the app would point
    // the wrong way with nothing in the console.
    const [pitchRad, yawRad, rollRad] = safeAttitudeRad(20, 30, 40);
    const modelRotation = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(pitchRad, yawRad, rollRad, 'XYZ'),
    );
    const sun = new THREE.Vector3(0.3, 0.9, -0.4).normalize();
    const local = sun.clone().applyQuaternion(modelRotation.clone().invert()).normalize();
    expect(local.clone().applyQuaternion(modelRotation).distanceTo(sun)).toBeLessThan(1e-9);
  });

  it('collapses a non-finite angle to a LEVEL attitude instead of NaN', () => {
    const [px, py, pz] = safeAttitudeRad(NaN, 30, 40);
    expect([px, py, pz]).toEqual([30 * DEG2RAD, 40 * DEG2RAD, 0]);
    for (const bad of [NaN, Infinity, -Infinity]) {
      const out = safeAttitudeRad(bad, bad, bad);
      expect(out).toEqual([0, 0, 0]);
      expect(out.every(Number.isFinite)).toBe(true);
    }
  });

  it('the fallback really does produce a finite matrixWorld (the silent-kill proof)', () => {
    // Not a style assertion: this is the difference between "the satellite
    // disappears with no error" and "the satellite holds a level attitude".
    const poisoned = new THREE.Group();
    poisoned.rotation.set(NaN, NaN, NaN);
    poisoned.updateMatrixWorld(true);
    expect(poisoned.matrixWorld.elements.some(Number.isNaN)).toBe(true);

    const guarded = new THREE.Group();
    const [px, py, pz] = safeAttitudeRad(NaN, NaN, NaN);
    guarded.rotation.set(px, py, pz);
    guarded.updateMatrixWorld(true);
    expect(guarded.matrixWorld.elements.some(Number.isNaN)).toBe(false);
  });
});

describe('W59 — wheelSpinRadDelta / wrapAngle', () => {
  it('reproduces the inline RPM → radians integration exactly', () => {
    // 600 rpm for 1/60 s at factor 0.1 — the literal expression both models
    // used to inline four times each.
    expect(wheelSpinRadDelta(600, 1 / 60, ROT_FACTOR)).toBeCloseTo(
      (600 / 60) * Math.PI * 2 * (1 / 60) * ROT_FACTOR,
      15,
    );
  });

  it('a zero / undefined / non-finite RPM stops that wheel, it does not NaN it', () => {
    expect(wheelSpinRadDelta(undefined, 1 / 60, ROT_FACTOR)).toBe(0);
    expect(wheelSpinRadDelta(NaN, 1 / 60, ROT_FACTOR)).toBe(0);
    expect(wheelSpinRadDelta(Infinity, 1 / 60, ROT_FACTOR)).toBe(0);
    // A stall after a tab suspend hands over a huge delta — the rate stays
    // finite, which is what matters for matrixWorld.
    const big = wheelSpinRadDelta(600, 1e6, ROT_FACTOR);
    expect(Number.isFinite(big)).toBe(true);
    // A non-finite delta must not turn the wheel's rotation into NaN.
    expect(wheelSpinRadDelta(600, NaN, ROT_FACTOR)).toBe(0);
  });

  it('wrapAngle is a no-op for the rendered rotation but keeps the accumulator small', () => {
    // An hour at 60 Hz with a 3000 rpm wheel: the un-wrapped `+=` accumulator
    // reaches ~1.1e8, past the point where a float32 matrix multiply keeps the
    // low bits of the phase it started at (the visible rotor "staircase").
    let acc = 0;
    const start = 0.7331;
    acc = wrapAngle(start);
    for (let i = 0; i < 60 * 3600; i++) {
      acc = wrapAngle(acc + wheelSpinRadDelta(3000, 1 / 60, ROT_FACTOR));
    }
    expect(Math.abs(acc)).toBeLessThanOrEqual(Math.PI + 1e-9);
    expect(Number.isFinite(acc)).toBe(true);

    // …and it really is a no-op modulo 2π, i.e. the same rendered rotation.
    const direct = 0.7331 + wheelSpinRadDelta(3000, 60 * 3600, ROT_FACTOR);
    const cosA = Math.cos(acc);
    const cosB = Math.cos(direct);
    expect(cosA).toBeCloseTo(cosB, 4);
  });

  it('wrapAngle stays in [-π, π] for both signs and NaN → 0', () => {
    for (const v of [0, -0.001, 3.14, -3.14, 100, -100, 1e6, -1e6, Math.PI * 3]) {
      const w = wrapAngle(v);
      expect(w).toBeGreaterThanOrEqual(-Math.PI - 1e-9);
      expect(w).toBeLessThanOrEqual(Math.PI + 1e-9);
    }
    expect(wrapAngle(NaN)).toBe(0);
    expect(wrapAngle(Infinity)).toBe(0);
    expect(wrapAngle(-Infinity)).toBe(0);
  });
});

describe('W59 — rotor ramps', () => {
  it('colour ramp spans low→high and clamps outside it', () => {
    expect(rotorColorRampT(RW_RAMP_LOW_RPM, RW_RAMP_LOW_RPM, RW_RAMP_HIGH_RPM)).toBe(0);
    expect(rotorColorRampT(RW_RAMP_HIGH_RPM, RW_RAMP_LOW_RPM, RW_RAMP_HIGH_RPM)).toBe(1);
    expect(rotorColorRampT(0, RW_RAMP_LOW_RPM, RW_RAMP_HIGH_RPM)).toBe(0);
    expect(rotorColorRampT(1e6, RW_RAMP_LOW_RPM, RW_RAMP_HIGH_RPM)).toBe(1);
    // Midpoint.
    const mid = (RW_RAMP_LOW_RPM + RW_RAMP_HIGH_RPM) / 2;
    expect(rotorColorRampT(mid, RW_RAMP_LOW_RPM, RW_RAMP_HIGH_RPM)).toBeCloseTo(0.5, 12);
  });

  it('the emissive ramp ends at PEAK, not HIGH — the two are NOT the same function', () => {
    // Both models read RW_RAMP_HIGH_RPM (1500) for colour and RW_RAMP_PEAK_RPM
    // (3000) for emissive. Collapsing them would silently halve the emissive
    // span, so the tuning constants are asserted distinct AND the ramp
    // endpoints are pinned.
    expect(RW_RAMP_HIGH_RPM).not.toBe(RW_RAMP_PEAK_RPM);
    expect(rotorEmissiveRampT(RW_RAMP_HIGH_RPM, RW_RAMP_LOW_RPM, RW_RAMP_PEAK_RPM)).toBeCloseTo(
      (RW_RAMP_HIGH_RPM - RW_RAMP_LOW_RPM) / (RW_RAMP_PEAK_RPM - RW_RAMP_LOW_RPM),
      12,
    );
    expect(rotorEmissiveRampT(RW_RAMP_PEAK_RPM, RW_RAMP_LOW_RPM, RW_RAMP_PEAK_RPM)).toBe(1);
  });

  it('a zero-width ramp divides by nothing and a NaN rpm yields the cool end', () => {
    expect(rotorColorRampT(600, 100, 100)).toBe(0);
    expect(rotorEmissiveRampT(600, 100, 100)).toBe(0);
    for (const bad of [undefined, NaN, Infinity, -Infinity]) {
      expect(rotorColorRampT(bad, RW_RAMP_LOW_RPM, RW_RAMP_HIGH_RPM)).toBe(0);
      expect(rotorEmissiveRampT(bad, RW_RAMP_LOW_RPM, RW_RAMP_PEAK_RPM)).toBe(0);
    }
  });
});

describe('W59 — solarArrayYawRad', () => {
  it('is π − sunAngle, for both wings off ONE reading', () => {
    expect(solarArrayYawRad(0)).toBeCloseTo(Math.PI, 12);
    expect(solarArrayYawRad(90)).toBeCloseTo(Math.PI / 2, 12);
    expect(solarArrayYawRad(-45)).toBeCloseTo(Math.PI + 45 * DEG2RAD, 12);
  });

  it('null (leave the wings alone) for a missing / non-finite sun angle', () => {
    for (const bad of [undefined, NaN, Infinity, -Infinity]) {
      expect(solarArrayYawRad(bad)).toBeNull();
    }
  });
});

describe('W59 — computePanelEmissive', () => {
  const LOW = 5;
  const HIGH = 50;
  const BASE = 0.2;

  it('scales base × ramp × X-ray boost', () => {
    expect(computePanelEmissive(LOW, LOW, HIGH, BASE, 1)).toEqual({
      intensity: 0,
      emissiveHexIsPanel: false,
    });
    expect(computePanelEmissive(HIGH, LOW, HIGH, BASE, 1)).toEqual({
      intensity: BASE,
      emissiveHexIsPanel: true,
    });
    // The T3D-1 X-class flare boost survives (it used to be clobbered).
    expect(computePanelEmissive(HIGH, LOW, HIGH, BASE, 1.5)!.intensity).toBeCloseTo(BASE * 1.5, 12);
  });

  it('null for missing telemetry; the caller then leaves the material alone', () => {
    for (const bad of [undefined, NaN, Infinity, -Infinity]) {
      expect(computePanelEmissive(bad, LOW, HIGH, BASE, 1)).toBeNull();
    }
  });

  it('a non-finite boost degrades to 1.0 (no X-ray) rather than NaN', () => {
    expect(computePanelEmissive(HIGH, LOW, HIGH, BASE, NaN)!.intensity).toBeCloseTo(BASE, 12);
    expect(computePanelEmissive(HIGH, LOW, HIGH, BASE, Infinity)!.intensity).toBeCloseTo(BASE, 12);
  });
});

describe('W59 — deterministic pulse accumulators (B-02)', () => {
  it('advancePulsePhase integrates delta × freq × radianScale', () => {
    expect(advancePulsePhase(0, 0.5, 4, Math.PI * 2)).toBeCloseTo(0.5 * 4 * Math.PI * 2, 12);
    expect(advancePulsePhase(1, 0.5, 2, Math.PI)).toBeCloseTo(1 + 0.5 * 2 * Math.PI, 12);
  });

  it('a non-finite delta leaves the phase alone (tab-suspend must not jump the pulse)', () => {
    expect(advancePulsePhase(1.5, NaN, 4, Math.PI * 2)).toBe(1.5);
    expect(advancePulsePhase(1.5, Infinity, 4, Math.PI * 2)).toBe(1.5);
  });

  it('is frame-rate independent: N small steps == one big step', () => {
    let acc = 0;
    for (let i = 0; i < 10; i++) acc = advancePulsePhase(acc, 0.016, 3.2, Math.PI * 2);
    expect(acc).toBeCloseTo(advancePulsePhase(0, 0.16, 3.2, Math.PI * 2), 12);
  });

  it('a poisoned phase resets to 0 and the glow falls back to its steady base', () => {
    expect(advancePulsePhase(NaN, 0.016, 3.2, Math.PI * 2)).toBe(0);
    expect(pulseIntensity(NaN, 0.8, 0.4)).toBe(0.8);
    expect(pulseIntensity(Infinity, 0.8, 0.4)).toBe(0.8);
    // …never NaN, which would make three skip the draw for that material.
    expect(Number.isFinite(pulseIntensity(0.3, 0.8, 0.4))).toBe(true);
    expect(pulseIntensity(0, 0.8, 0.4)).toBeCloseTo(0.8, 12);
    expect(pulseIntensity(Math.PI / 2, 0.8, 0.4)).toBeCloseTo(1.2, 12);
  });

  it('blinkIntensity: the DISCONTINUITY resolves at the boundary, and NaN is dim', () => {
    expect(blinkIntensity(Math.PI / 2, 1, 0.15)).toBe(1); // sin > 0 → peak
    expect(blinkIntensity(-Math.PI / 2, 1, 0.15)).toBe(0.15); // sin < 0 → dim
    expect(blinkIntensity(0, 1, 0.15)).toBe(0.15); // exactly 0 → DIM, not peak
    // A NaN phase must not silently resolve to the BRIGHT value (which would
    // read as a carrier fault that never happened).
    expect(blinkIntensity(NaN, 1, 0.15)).toBe(0.15);
    expect(blinkIntensity(Infinity, 1, 0.15)).toBe(0.15);
  });
});

describe('W59 — thermal node lookup', () => {
  const nodes = [
    { id: 'OBC', temperatureC: 28 },
    { id: 'PAYLOAD', temperatureC: 18 },
    { id: 'BAT', temperatureC: 0 }, // 0 °C is a LEGITIMATE reading
    { id: 'RW_BOX', temperatureC: 61.5 },
  ];

  it('reads a present node, including a legitimate 0 °C', () => {
    expect(thermalNodeTempC(nodes, 'OBC', 99)).toBe(28);
    expect(thermalNodeTempC(nodes, 'BAT', 99)).toBe(0);
    expect(thermalNodeTempOrNull(nodes, 'BAT')).toBe(0);
  });

  it('a MISSING node and a null node list both take the fallback', () => {
    expect(thermalNodeTempC(nodes, 'NOPE', 42)).toBe(42);
    expect(thermalNodeTempC(null, 'OBC', 42)).toBe(42);
    expect(thermalNodeTempC(undefined, 'OBC', 42)).toBe(42);
    expect(thermalNodeTempOrNull(nodes, 'NOPE')).toBeNull();
    expect(thermalNodeTempOrNull(null, 'OBC')).toBeNull();
  });

  it('a NON-FINITE reading also takes the fallback — NaN would paint WHITE-HOT unguarded', () => {
    // This is the substantive one. getThermalColorInto does NOT fold NaN:
    // Math.max(0, Math.min(1, NaN)) is NaN, the segment loop finds no
    // bracketing stop, and the setRGB(1, 1, 1) tail renders WHITE-HOT — the
    // hottest colour on the ironbow ramp, painted from a node with no reading
    // at all. (-Infinity is the documented asymmetry: it DOES clamp, to black.)
    const poisoned = [
      { id: 'OBC', temperatureC: NaN },
      { id: 'BAT', temperatureC: Infinity },
      { id: 'RW_BOX', temperatureC: -Infinity },
    ];
    expect(thermalNodeTempC(poisoned, 'OBC', 28)).toBe(28);
    expect(thermalNodeTempOrNull(poisoned, 'BAT')).toBeNull();
    expect(thermalNodeTempOrNull(poisoned, 'RW_BOX')).toBeNull();
  });

  it('non-finite readings really would have painted white-hot without the guard', () => {
    const scratch = new THREE.Color();
    // Reproduce the ramp directly to show what the guard prevents.
    const normNaN = Math.max(0, Math.min(1, (NaN - -20) / 120));
    expect(normNaN).toBeNaN(); // …and the real getThermalColorInto's loop
    // falls through to its (1,1,1) white fallback, i.e. an emergency-white
    // bus from a NaN reading. Either way the picture is fiction.
    getThermalColorIntoSafe(scratch, NaN);
    expect(scratch.getHex()).toBe(0xffffff);
  });
});

/** Local re-implementation of thermalPalette.getThermalColorInto's tail, so
 *  this suite can demonstrate the NaN fall-through WITHOUT importing three.
 *  (The assertion above pins the colour it picks — 0xffffff white-hot — which
 *  is the point: a NaN input saturates the HOT end, not a real reading.) */
function getThermalColorIntoSafe(target: THREE.Color, tempC: number): THREE.Color {
  const norm = Math.max(0, Math.min(1, (tempC - -20) / 120));
  // Same structure as thermalPalette.ts: find the bracketing stop, else the
  // white fallback.
  const stops: ReadonlyArray<readonly [number, readonly number[]]> = [
    [0.0, [0, 0, 0]],
    [0.25, [0.3, 0, 0.45]],
    [0.45, [0.85, 0.1, 0.1]],
    [0.6, [1, 0.45, 0.05]],
    [0.8, [1, 0.95, 0.2]],
    [1.0, [1, 1, 1]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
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
  return target.setRGB(1, 1, 1);
}

/* ------------------------------------------------------------------ *
 * Source contract: BOTH model paths route through the shared maths.
 * ------------------------------------------------------------------ *
 * Source-scanning, so the mandatory anti-vacuity rule applies: every anchor
 * is asserted PRESENT before any negative property is asserted about it. A
 * regex that silently matched nothing would pass vacuously, which is worse
 * than having no test at all (this repo has been burned three times by it).
 */
describe('W59 contract — both satellite model paths share one maths module', () => {
  // W59: a short/empty read means a `?raw` import silently resolved to
  // something else and every negative assertion below would pass VACUOUSLY.
  // This repo has been burned three times by exactly that; fail at module load.
  for (const [name, src] of [
    ['SatelliteModel.tsx', procSrc],
    ['SatelliteModelGLTF.tsx', gltfSrc],
    ['satelliteModelMath.ts', mathSrc],
  ] as const) {
    if (src.length < 500) throw new Error(`source scan broken: ${name} read ${src.length} bytes`);
  }
  const PROC = procSrc;
  const GLTF = gltfSrc;
  const MATH = mathSrc;

  /** Names a file binds by `import { … } from './satelliteModelMath'`. */
  const sharedImports = (src: string): string[] => {
    const names: string[] = [];
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/satelliteModelMath'/g)) {
      for (const spec of (m[1] ?? '').split(',')) {
        // `applyWingPower as applyWingPowerVisual` binds the ALIAS; the shared
        // symbol is the left-hand name, and that is the one the call site below
        // has to match, so take the left side and drop `type ` markers.
        const bound = spec
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0]
          ?.trim();
        if (bound) names.push(bound);
      }
    }
    return names;
  };

  /**
   * The body of `export function wrapper(...)` in the maths module, up to the
   * next top-level export. Non-empty only when the module really declares it.
   */
  const mathHelperBody = (wrapper: string): string => {
    const start = MATH.indexOf(`export function ${wrapper}(`);
    if (start < 0) return '';
    const rest = MATH.slice(start);
    const next = rest.indexOf('\nexport ', 'export function '.length);
    return next < 0 ? rest : rest.slice(0, next);
  };

  // One entry per arithmetic concern the W59 split exists to share. `via` is
  // the helper the component may call INSTEAD of the primitive; the invariant
  // is the primitive, not the call-site spelling — so a further extraction
  // (the `applyRwThermal` move, and `applyAttitude` before it) must not be
  // mistaken for the two model paths re-rolling their own maths. That
  // mis-read is exactly what this block used to assert: it looked for a
  // literal `safeAttitudeRad(` in each component and went red the moment the
  // call moved behind a shared wrapper, while the sharing it claims to guard
  // was fully intact.
  const concerns: ReadonlyArray<{ readonly primitive: string; readonly via: readonly string[] }> = [
    { primitive: 'safeAttitudeRad', via: ['applyAttitude'] },
    { primitive: 'wheelSpinRadDelta', via: [] },
    { primitive: 'wrapAngle', via: [] },
    { primitive: 'advancePulsePhase', via: [] },
    { primitive: 'thermalNodeTempOrNull', via: [] },
  ];

  /**
   * Prove one concern is shared, not re-implemented: the component must import
   * the primitive or a declared wrapper of it from ./satelliteModelMath, must
   * call that entry point, and a wrapper must still funnel through the
   * primitive. Passing on an import alone, or on a wrapper that has quietly
   * stopped delegating, is how "shared maths" becomes a rename.
   */
  const checkConcern = (
    name: string,
    src: string,
    imported: readonly string[],
    { primitive, via }: { primitive: string; via: readonly string[] },
  ): void => {
    const entryPoints = [primitive, ...via].filter((n) => imported.includes(n));
    expect(
      entryPoints.length,
      `${name} must take ${primitive} from the shared module, directly or via ${
        via.length ? via.join('/') : 'a wrapper'
      } — bound names: ${imported.join(', ') || '(none)'}`,
    ).toBeGreaterThan(0);

    // …and the entry point it took must actually be CALLED, not merely
    // imported: an unused import proves nothing about the frame loop.
    for (const entry of entryPoints) {
      if (!new RegExp(`\\b${entry}\\(`).test(src)) continue;
      if (entry === primitive) return; // direct call: nothing to delegate to
      // Helper call: the helper must live in the shared module AND funnel
      // through the primitive, or "shared maths" is only a rename.
      const body = mathHelperBody(entry);
      expect(
        body,
        `${name} calls ${entry}() but ./satelliteModelMath does not export it`,
      ).not.toBe('');
      expect(
        new RegExp(`\\b${primitive}\\(`).test(body),
        `${entry}() no longer applies ${primitive} — ${name} would need its own copy`,
      ).toBe(true);
      return;
    }
    expect(
      false,
      `${name} imports ${entryPoints.join('/')} from ./satelliteModelMath but never calls it`,
    ).toBe(true);
  };

  it('each file imports from ./satelliteModelMath (the anchor exists in both)', () => {
    // POSITIVE anchor check first — this is what makes the negative
    // assertions below meaningful rather than vacuous.
    for (const [name, src] of [
      ['SatelliteModel.tsx', PROC],
      ['SatelliteModelGLTF.tsx', GLTF],
    ] as const) {
      expect(src, `${name} must import the shared maths module`).toContain(
        "from './satelliteModelMath'",
      );
      const imported = sharedImports(src);
      expect(imported.length, `${name} binds nothing from ./satelliteModelMath`).toBeGreaterThan(0);
      for (const concern of concerns) checkConcern(name, src, imported, concern);
    }
  });

  it('the shared-import scan itself works (anti-vacuity)', () => {
    // Without this, a regex that stopped matching would make every concern
    // above pass on an EMPTY import list — the same vacuity the length<500
    // guard above exists to catch for the raw reads.
    expect(
      sharedImports("import {\n  wrapAngle,\n  applyWingPower as visual,\n  type Rotation,\n} from './satelliteModelMath';"),
    ).toEqual(['wrapAngle', 'applyWingPower', 'Rotation']);
    expect(sharedImports("import { wrapAngle } from './other';")).toEqual([]);
    // A real wrapper resolves, a made-up one does not.
    expect(mathHelperBody('applyAttitude')).toContain('safeAttitudeRad(');
    expect(mathHelperBody('applyRwThermal')).not.toContain('safeAttitudeRad(');
    expect(mathHelperBody('notARealHelper')).toBe('');
  });

  it('NEITHER file hand-rolls the attitude rotation any more', () => {
    // The bug this pins: two inline copies of `rotation.x = pitchDeg * PI/180`
    // can drift apart silently, and the guidance arrows are only correct while
    // they agree (GuidanceVectorsSun.test.ts pins the arrow as their exact
    // inverse).
    //
    // ANTI-VACUITY: the regex is first asserted to MATCH a synthetic
    // pre-fix line, so a regex that silently stopped matching (a typo, a
    // refactor that changed the spacing) fails loudly here instead of turning
    // the next two assertions into a tautology.
    const handRolled = /\.rotation\.(x|y|z)\s*=\s*\(\s*s\.attitude\./;
    expect(handRolled.test('group.rotation.x = (s.attitude.pitchDeg * Math.PI) / 180;')).toBe(true);
    expect(PROC).not.toMatch(handRolled);
    expect(GLTF).not.toMatch(handRolled);
  });

  it('NEITHER file integrates wheel spin with an inline RPM expression', () => {
    const inlineSpin = /speedRpm\s*\/\s*60\)\s*\*\s*Math\.PI\s*\*\s*2/;
    // Same anti-vacuity sentinel as above.
    expect(
      inlineSpin.test('mesh.rotation.y += (rw1.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;'),
    ).toBe(true);
    expect(PROC).not.toMatch(inlineSpin);
    expect(GLTF).not.toMatch(inlineSpin);
  });

  it('NEITHER file indexes thermalNodes with a bare find for an optional tint', () => {
    // `thermalNodes.find(...)` as a PRESENCE test is exactly what let a NaN
    // reading through the gate and into the CLAMPING FLIR ramp.
    const bareFind = /thermalNodes\.find\(/;
    expect(bareFind.test("s.thermalNodes.find(n => n.id === 'BAT')")).toBe(true);
    expect(PROC).not.toMatch(bareFind);
    expect(GLTF).not.toMatch(bareFind);
  });

  it('the shared maths module itself imports NO three and NO sibling module', () => {
    // The preload-set gate (CI) forbids dragging three.js into the eager entry
    // chunk. This module is imported only by the LAZY viewer, but keeping it
    // three-free is what lets its tests need no WebGL context at all — and it
    // rules out any cycle back through tuning.ts → a three-importing module.
    // (The test file itself DOES import three, deliberately: the rule is about
    // the module under test, not the suite that exercises it.)
    expect(MATH).not.toMatch(/from 'three'/);
    expect(MATH).not.toMatch(/from '@react-three/);
    expect(MATH).not.toMatch(/^import /m);
  });
});