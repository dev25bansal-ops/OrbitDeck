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
} from './GuidanceVectors';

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
});