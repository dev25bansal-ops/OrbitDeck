/**
 * D-32 contract suite — the guidance sun arrow's frame math.
 *
 * Pins the two guarantees the defect register demanded:
 *  1. the arrow-local direction is the true INVERSE of the model's own
 *     +Euler attitude convention (X=pitch / Y=yaw / Z=roll — exactly what
 *     SatelliteModel / SatelliteModelGLTF write to the attitude group):
 *     re-applying that rotation recovers the world sun direction for
 *     arbitrary angle combinations, while the old per-axis negation
 *     `Euler(-p,-y,-r)` provably disagrees for mixed attitudes;
 *  2. the mission-time fallback derives from the same utils/sunGeometry
 *     helpers the rendered scene uses (unit vector, deterministic, finite).
 *
 * Pure math — no React/Three rendering involved.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  sunArrowWorldToLocal,
  sunDirectionFromMissionTime,
  velocityArrowScale,
  applyVelocityArrowPose,
} from './guidanceVectorMath';
// W59: the velocity-arrow constants are read from tuning rather than restated,
// so a change there fails this suite instead of silently diverging from what
// GuidanceVectors.tsx actually passes.
import {
  VELOCITY_REF_KMS,
  VELOCITY_ARROW_MIN_SCALE,
  VELOCITY_ARROW_MAX_SCALE,
} from './tuning';
// W59: the component is read as TEXT (Vite `?raw`, the idiom
// StripAnnotationLayer.test.tsx uses) — jsdom cannot drive `useFrame`.
import guidanceSrc from './GuidanceVectors.tsx?raw';

const DEG2RAD = Math.PI / 180;

describe('sunArrowWorldToLocal — model Euler convention (D-32)', () => {
  const sun = new THREE.Vector3(0.3, 0.9, -0.4).normalize();

  it('identity attitude leaves the sun direction unchanged (unit length)', () => {
    const out = new THREE.Vector3();
    sunArrowWorldToLocal(sun, new THREE.Euler(0, 0, 0, 'XYZ'), new THREE.Quaternion(), out);
    expect(out.distanceTo(sun)).toBeLessThan(1e-9);
    expect(Math.abs(out.length() - 1)).toBeLessThan(1e-9);
  });

  it('re-applying the model +Euler rotation recovers the world sun exactly for arbitrary angles', () => {
    const cases: Array<[number, number, number]> = [
      [30, -45, 20],
      [12.5, 200, -140],
      [-80, 10, 350],
      [0, 90, 0],
      [45, 0, -45],
      [90, 90, 90],
    ];
    for (const [pitchDeg, yawDeg, rollDeg] of cases) {
      // Exactly the convention the model writes: rotation.x/y/z from
      // pitch/yaw/roll degrees with three's default 'XYZ' Euler order.
      const attitudeEuler = new THREE.Euler(
        pitchDeg * DEG2RAD,
        yawDeg * DEG2RAD,
        rollDeg * DEG2RAD,
        'XYZ'
      );
      const modelRotation = new THREE.Quaternion().setFromEuler(attitudeEuler);
      const local = new THREE.Vector3();
      sunArrowWorldToLocal(sun, attitudeEuler, new THREE.Quaternion(), local);
      const rendered = local.clone().applyQuaternion(modelRotation);
      expect(rendered.distanceTo(sun)).toBeLessThan(1e-6);
    }
  });

  it('is an order-correct inverse — not the old per-axis Euler negation', () => {
    // For mixed attitudes the old code (applyEuler(Euler(-p,-y,-r), 'XYZ'))
    // is NOT the inverse of Euler(p,y,r,'XYZ'); only the quaternion inverse
    // cancels the parent group's rotation exactly.
    const [pitchDeg, yawDeg, rollDeg] = [20, 30, 40];
    const attitude = new THREE.Euler(
      pitchDeg * DEG2RAD,
      yawDeg * DEG2RAD,
      rollDeg * DEG2RAD,
      'XYZ'
    );
    const modelRotation = new THREE.Quaternion().setFromEuler(attitude);

    const fixed = new THREE.Vector3();
    sunArrowWorldToLocal(sun, attitude, new THREE.Quaternion(), fixed);

    const oldWay = sun.clone().applyEuler(
      new THREE.Euler(
        -pitchDeg * DEG2RAD,
        -yawDeg * DEG2RAD,
        -rollDeg * DEG2RAD,
        'XYZ'
      )
    );

    // The old negated approach disagrees with the true inverse …
    expect(oldWay.distanceTo(fixed)).toBeGreaterThan(1e-3);
    // … so it FAILS to cancel the model rotation in world space, while the
    // fixed convention cancels it exactly.
    expect(
      oldWay.clone().applyQuaternion(modelRotation).distanceTo(sun)
    ).toBeGreaterThan(1e-3);
    expect(
      fixed.clone().applyQuaternion(modelRotation).distanceTo(sun)
    ).toBeLessThan(1e-9);
  });

  it('supports in-place output (out === sunWorldDir), the shape the frame loop uses', () => {
    const euler = new THREE.Euler(33 * DEG2RAD, -17 * DEG2RAD, 81 * DEG2RAD, 'XYZ');
    const inPlace = sun.clone();
    sunArrowWorldToLocal(inPlace, euler, new THREE.Quaternion(), inPlace);
    const separate = new THREE.Vector3();
    sunArrowWorldToLocal(sun, euler, new THREE.Quaternion(), separate);
    expect(inPlace.distanceTo(separate)).toBeLessThan(1e-9);
    expect(Math.abs(inPlace.length() - 1)).toBeLessThan(1e-9);
  });
});

describe('sunDirectionFromMissionTime — shared sunGeometry fallback (D-32)', () => {
  it('returns a finite unit vector, deterministic for fixed inputs', () => {
    const epoch = Date.parse('2026-09-21T12:00:00Z');
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    sunDirectionFromMissionTime(12.3, 5400, epoch, a);
    sunDirectionFromMissionTime(12.3, 5400, epoch, b);
    expect(a.distanceTo(b)).toBeLessThan(1e-12);
    expect(Math.abs(a.length() - 1)).toBeLessThan(1e-12);
    expect(Number.isFinite(a.x + a.y + a.z)).toBe(true);
  });

  it('drifts with mission time (sun walks west through the same helper the scene uses)', () => {
    const epoch = Date.parse('2026-09-21T12:00:00Z');
    const t0 = new THREE.Vector3();
    const t1 = new THREE.Vector3();
    sunDirectionFromMissionTime(0, 0, epoch, t0);
    sunDirectionFromMissionTime(0, 3600, epoch, t1); // one hour of westward drift
    expect(t0.distanceTo(t1)).toBeGreaterThan(0.05);
  });

  /**
   * W59 contract — a non-finite TELEMETRY input must still yield a finite unit
   * vector, matching the sibling pure modules' fold-to-0 convention
   * (`safeAttitudeRad` folds a non-finite angle to level; `orbitPhaseQuaternion`
   * / `orbitPlaneNormal` fold a non-finite phase/inclination to 0).
   *
   * This is the red-on-revert pin for the GuidanceVectors fallback path: the
   * component derives the mission-time sun from the twin's LIVE
   * `longitudeDeg` / `missionTimeSeconds` (unguarded), and a NaN there (seeking
   * into an empty history slot — the state the environment's own `lonFinite`
   * guard and the rig's seed guard both defend against) used to walk through
   * `texUnitVector` as (NaN,·,NaN) and out of the `.normalize()` as an all-NaN
   * direction, which `ArrowHelper.setDirection` turned into an all-NaN sun-arrow
   * quaternion (the cannot-recover matrixWorld class). The velocity arrow and
   * the attitude on the SAME frame body are guarded; this was the one telemetry
   * field on the fallback branch that was not.
   */
  it('a non-finite longitude / mission time folds to the nominal finite unit vector (never NaN)', () => {
    const epoch = Date.parse('2026-09-21T12:00:00Z');
    for (const [lon, t] of [[Number.NaN, 1000], [10, Number.NaN], [Number.NaN, Number.NaN]] as Array<[number, number]>) {
      const out = new THREE.Vector3(9, 9, 9); // pre-poisoned: must be fully overwritten
      const ret = sunDirectionFromMissionTime(lon, t, epoch, out);
      expect(ret).toBe(out); // in-place, the shape the frame loop relies on
      expect(Number.isFinite(out.x + out.y + out.z), `lon=${lon} t=${t} -> ${out.toArray()}`).toBe(true);
      expect(Math.abs(out.length() - 1)).toBeLessThan(1e-12);
    }
    // And the fold is to 0 (the documented behaviour), not to some other
    // finite vector: a poisoned field must equal the nominal (0, 0) derivation.
    const nominal = new THREE.Vector3();
    const poisoned = new THREE.Vector3();
    sunDirectionFromMissionTime(0, 0, epoch, nominal);
    sunDirectionFromMissionTime(Number.NaN, Number.NaN, epoch, poisoned);
    expect(poisoned.distanceTo(nominal)).toBeLessThan(1e-12);
  });
});
/* ==================================================================== *
 * W59 — the VELOCITY arrow's scale, the one guidance arrow whose length
 * is driven by a live telemetry field.
 * ==================================================================== */

describe('W59 — velocityArrowScale: the NaN guard three\'s clamp does not give', () => {
  const scale = (v: number) =>
    velocityArrowScale(v, VELOCITY_REF_KMS, VELOCITY_ARROW_MIN_SCALE, VELOCITY_ARROW_MAX_SCALE);

  it('is 1.0 at the nominal reference velocity (7.5 km/s)', () => {
    expect(scale(VELOCITY_REF_KMS)).toBeCloseTo(1, 12);
  });

  it('clamps to the tuning envelope at both ends', () => {
    expect(scale(0)).toBe(VELOCITY_ARROW_MIN_SCALE);
    expect(scale(-4)).toBe(VELOCITY_ARROW_MIN_SCALE);
    expect(scale(1e6)).toBe(VELOCITY_ARROW_MAX_SCALE);
    expect(scale(VELOCITY_REF_KMS * 1.2)).toBeCloseTo(1.2, 12);
  });

  it('a NaN / ±Infinity velocity folds to the MINIMUM scale, never NaN', () => {
    // The real hazard: src/sim/orbitPropagator.ts:49 publishes velocityKmS
    // straight from satellite.js' ECI velocity with NO finiteness check, and
    // three's MathUtils.clamp is `max(min, min(max, v))` which PROPAGATES
    // NaN. The old inline clamp therefore passed NaN to
    // ArrowHelper.setLength, writing an all-NaN scale on the arrow's line and
    // cone — a matrixWorld three never recomputes from finite numbers again.
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(scale(bad)).toBe(VELOCITY_ARROW_MIN_SCALE);
    }
    // Reproduce the bug the guard prevents: three's own clamp really does
    // return NaN here, so this is a genuine difference and not a restatement.
    expect(THREE.MathUtils.clamp(NaN / VELOCITY_REF_KMS, VELOCITY_ARROW_MIN_SCALE, VELOCITY_ARROW_MAX_SCALE)).toBeNaN();
  });

  it('a zero/NaN reference velocity falls back to the minimum instead of dividing by zero', () => {
    expect(velocityArrowScale(7.5, 0, 0.5, 1.5)).toBe(0.5);
    expect(velocityArrowScale(7.5, NaN, 0.5, 1.5)).toBe(0.5);
  });
});

describe('W59 — applyVelocityArrowPose: the three scale components never disagree', () => {
  /** Minimal stand-in with three's real ArrowHelper scale semantics. */
  const makeArrow = () => {
    const calls: Array<{ len: number; head?: number; width?: number }> = [];
    const dirs: THREE.Vector3[] = [];
    return {
      calls,
      dirs,
      setDirection(d: THREE.Vector3) { dirs.push(d.clone()); },
      setLength(l: number, h?: number, w?: number) { calls.push({ len: l, head: h, width: w }); },
    };
  };

  it('sets direction to body +Y prograde (LVLH) and scales all three by vScale', () => {
    const arrow = makeArrow();
    const scratch = new THREE.Vector3();
    const vScale = applyVelocityArrowPose(
      arrow, scratch, VELOCITY_REF_KMS, VELOCITY_REF_KMS,
      VELOCITY_ARROW_MIN_SCALE, VELOCITY_ARROW_MAX_SCALE,
    );
    expect(vScale).toBeCloseTo(1, 12);
    expect(arrow.dirs).toHaveLength(1);
    expect(arrow.dirs[0].toArray()).toEqual([0, 1, 0]);
    // The 0.35 / 0.18 head ratios are the component's own — asserting them
    // pins the arrow's SHAPE, not just its length.
    expect(arrow.calls[0]).toEqual({ len: 2.0, head: 0.35, width: 0.18 });
  });

  it('a poisoned velocity still produces a FINITE, correctly-proportioned arrow', () => {
    const arrow = makeArrow();
    const scratch = new THREE.Vector3();
    const vScale = applyVelocityArrowPose(
      arrow, scratch, NaN, VELOCITY_REF_KMS,
      VELOCITY_ARROW_MIN_SCALE, VELOCITY_ARROW_MAX_SCALE,
    );
    const call = arrow.calls[0];
    expect(Number.isFinite(call.len)).toBe(true);
    expect(Number.isFinite(call.head!)).toBe(true);
    expect(Number.isFinite(call.width!)).toBe(true);
    // Proportions preserved (this is what "the three components never
    // disagree" means): line 2.0·k, head 0.35·k, width 0.18·k.
    expect(call.head! / call.len).toBeCloseTo(0.35 / 2.0, 12);
    expect(call.width! / call.len).toBeCloseTo(0.18 / 2.0, 12);
    expect(vScale).toBe(VELOCITY_ARROW_MIN_SCALE);
  });

  it('reuses the caller scratch — it must not allocate a Vector3 per frame', () => {
    const arrow = makeArrow();
    const scratch = new THREE.Vector3(9, 9, 9);
    applyVelocityArrowPose(arrow, scratch, 7.5, 7.5, 0.5, 1.5);
    // Identity: the same instance was written, not a fresh one.
    expect(scratch.toArray()).toEqual([0, 1, 0]);
  });
});

/* ------------------------------------------------------------------ *
 * W59 source contract — the component ROUTES through the guarded maths.
 * ------------------------------------------------------------------ *
 * Source-scanning, so the anti-vacuity rule applies: the anchor is asserted
 * PRESENT before any negative property is asserted about it.
 */
describe('W59 contract — GuidanceVectors routes through the guarded scale', () => {
  // Fail at module load rather than let a broken scan pass vacuously.
  if (guidanceSrc.length < 500) {
    throw new Error(`source scan broken: GuidanceVectors.tsx read ${guidanceSrc.length} bytes`);
  }

  it('the component still imports and calls applyVelocityArrowPose', () => {
    expect(guidanceSrc).toContain("from './guidanceVectorMath'");
    expect(guidanceSrc).toContain('applyVelocityArrowPose(');
  });

  it('the inline NaN-propagating clamp is GONE (it is the bug)', () => {
    // Anti-vacuity: the regex must match a pre-fix line before we assert the
    // component no longer contains one.
    const inline = /THREE\.MathUtils\.clamp\(\s*s\.velocityKmS/;
    expect(
      inline.test('const vScale = THREE.MathUtils.clamp(s.velocityKmS / VELOCITY_REF_KMS, MIN, MAX);'),
    ).toBe(true);
    expect(guidanceSrc).not.toMatch(inline);
  });

  it('the module under test keeps the two D-32 sun transforms it always had', () => {
    expect(guidanceSrc).toContain('sunArrowWorldToLocal(');
    expect(guidanceSrc).toContain('sunDirectionFromMissionTime(');
  });
});
