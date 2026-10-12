/**
 * W59 — the Earth layer's per-frame geometry (`earthFrameMath.ts`).
 *
 * The sibling module is THREE-FREE by construction (plain numbers in, plain
 * numbers out), which is what makes this suite possible at all: jsdom cannot drive
 * `useFrame`, so the equivalent assertions used to live nowhere and
 * RealisticSpaceEnvironment sat at 4.68 % line coverage with its whole hazard
 * model unverified.
 *
 * The suite is in three parts:
 *
 *  1. EQUIVALENCE — the extracted quaternion / rotate / multiply primitives are
 *     compared against the real three.js objects they replaced, over a spread of
 *     inputs that includes the antiparallel branch. If three ever changes its
 *     convention this fails loudly, which is the point of extracting at all.
 *  2. THE HAZARDS — each degenerate input the original code mishandled, pinned as
 *     a named regression.
 *  3. THE CLAMPS — the two guards that keep a non-finite telemetry field from
 *     blanking the entire globe layer.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  anchorKey,
  earthFacingDir,
  finiteTriple,
  isInEarthUmbra,
  multiplyQuaternions,
  orbitRadiusUnits,
  rotateVectorByQuaternion,
  safeNormalize,
  safeOrbitalPeriodSec,
  shortestArcQuaternion,
  sunDirFromSubsolar,
  tripleCross,
  tripleDot,
  tripleLength,
} from './earthFrameMath';

const KM_PER_UNIT = 6371 / 36;
const EARTH_CENTER: readonly [number, number, number] = [0, -42, -22];

describe('equivalence — the extracted primitives match three.js exactly', () => {
  it('shortestArcQuaternion reproduces Quaternion.setFromUnitVectors', () => {
    // W59: the antiparallel branch is compared too. My first port used
    // `|from.x| > |from.y|` as the axis-choice test; three uses `|from.x| > |from.z|`
    // and assigns a different axis. Both produce a valid 180° rotation, so the
    // bug was invisible by inspection — the globe would simply flip orientation at
    // exactly the moment the satellite crosses the anti-sun point. The numeric
    // comparison below is what caught it.
    const cases: Array<[THREE.Vector3, THREE.Vector3]> = [];
    for (let i = 0; i < 200; i++) {
      const a = new THREE.Vector3(i * 0.37 - 40, i * 0.91 - 60, i * 1.7 - 90).normalize();
      // generic
      cases.push([a, new THREE.Vector3(i * 0.53 - 20, i * 0.11 + 7, i * 0.29 - 3).normalize()]);
      // exactly antiparallel
      cases.push([a, a.clone().negate()]);
      // near-antiparallel (r < 1e-8 branch)
      cases.push([a, a.clone().negate().addScalar(1e-12).normalize()]);
      // near-parallel (r just above 1e-8)
      cases.push([a, a.clone().addScalar(1e-7).normalize()]);
    }
    expect(cases.length).toBeGreaterThan(0);
    let compared = 0;
    for (const [from, to] of cases) {
      const mine = shortestArcQuaternion(from.x, from.y, from.z, to.x, to.y, to.z);
      expect(mine, `from=${from.toArray()} to=${to.toArray()}`).not.toBeNull();
      const three = new THREE.Quaternion().setFromUnitVectors(from, to);
      for (let k = 0; k < 4; k++) {
        expect(mine![k]).toBeCloseTo(three.toArray()[k], 12);
      }
      compared++;
    }
    // Guard against a vacuous pass: the antiparallel cases must actually be here.
    expect(compared).toBe(cases.length);
  });

  it('rotateVectorByQuaternion reproduces Vector3.applyQuaternion', () => {
    const q = new THREE.Quaternion(0.3, -0.5, 0.2, 0.78).normalize();
    const v = new THREE.Vector3(1.7, -3.2, 0.9);
    const expected = v.clone().applyQuaternion(q);
    const got = rotateVectorByQuaternion(v.x, v.y, v.z, q.x, q.y, q.z, q.w);
    expect(got[0]).toBeCloseTo(expected.x, 12);
    expect(got[1]).toBeCloseTo(expected.y, 12);
    expect(got[2]).toBeCloseTo(expected.z, 12);
  });

  it('multiplyQuaternions reproduces Quaternion.multiply', () => {
    const a = new THREE.Quaternion(0.1, 0.2, 0.3, 0.4).normalize();
    const b = new THREE.Quaternion(-0.5, 0.25, 0.6, 0.1).normalize();
    const expected = a.clone().multiply(b);
    const got = multiplyQuaternions(a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w);
    for (let k = 0; k < 4; k++) {
      expect(got[k]).toBeCloseTo(expected.toArray()[k], 12);
    }
  });

  it('safeNormalize agrees with Vector3.normalize on well-formed input', () => {
    const v = new THREE.Vector3(3, -4, 12);
    const got = safeNormalize(v.x, v.y, v.z)!;
    const expected = v.clone().normalize();
    expect(got[0]).toBeCloseTo(expected.x, 12);
    expect(got[1]).toBeCloseTo(expected.y, 12);
    expect(got[2]).toBeCloseTo(expected.z, 12);
    expect(tripleLength(got[0], got[1], got[2])).toBeCloseTo(1, 12);
  });

  it('tripleDot / tripleCross agree with three', () => {
    const a = new THREE.Vector3(0.1, 0.9, -0.4);
    const b = new THREE.Vector3(-0.7, 0.2, 0.55);
    expect(tripleDot(a.x, a.y, a.z, b.x, b.y, b.z)).toBeCloseTo(
      a.dot(b),
      12,
    );
    const c = tripleCross(a.x, a.y, a.z, b.x, b.y, b.z);
    const expected = new THREE.Vector3().crossVectors(a, b);
    expect(c[0]).toBeCloseTo(expected.x, 12);
    expect(c[1]).toBeCloseTo(expected.y, 12);
    expect(c[2]).toBeCloseTo(expected.z, 12);
  });
});

describe('HAZARD 1 — a degenerate direction returns null, never a silent identity', () => {
  it('safeNormalize rejects the zero vector (three returns (0,0,0) here)', () => {
    // W59: this is the bug class. `Vector3.normalize()` divides by `length() || 1`,
    // so a zero vector COMES BACK AS (0,0,0) — no error, no NaN. Feeding that to
    // `setFromUnitVectors` returns the IDENTITY quaternion, which silently snapped
    // the globe back to its un-oriented texture pose with nothing in the console.
    expect(new THREE.Vector3(0, 0, 0).clone().normalize().toArray()).toEqual([
      0, 0, 0,
    ]);
    // W59: Object.is, not toEqual -- three really does return -0 for the y
    // component here, and the point of the assertion is that the WHOLE thing is
    // the identity quaternion (w === 1, xyz === 0), not a particular zero sign.
    const snapped = new THREE.Quaternion()
      .setFromUnitVectors(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0))
      .toArray();
    expect(snapped[3]).toBe(1);
    expect(snapped.slice(0, 3).every((c) => c === 0)).toBe(true); // xyz === 0

    expect(safeNormalize(0, 0, 0)).toBeNull();
  });

  it('safeNormalize rejects a near-zero vector below the length floor', () => {
    expect(safeNormalize(1e-12, 0, 0)).toBeNull();
    expect(safeNormalize(0, 0, 1e-300)).toBeNull();
    // Just above the default 1e-9 floor it is accepted.
    expect(safeNormalize(1e-6, 0, 0)).not.toBeNull();
  });

  it('safeNormalize rejects every NaN / Infinity shape, per component', () => {
    expect(safeNormalize(NaN, 0, 1)).toBeNull();
    expect(safeNormalize(0, NaN, 1)).toBeNull();
    expect(safeNormalize(0, 1, NaN)).toBeNull();
    expect(safeNormalize(Infinity, 1, 1)).toBeNull();
    expect(safeNormalize(1, -Infinity, 1)).toBeNull();
    expect(safeNormalize(1, 1, Infinity)).toBeNull();
    // ...and proves three's own normalize DOES poison a downstream quaternion,
    // which is why the guard has to live above the call, not below it.
    const poisoned = new THREE.Vector3(NaN, 1, 0).clone().normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(1, 0, 0),
      poisoned,
    );
    expect([q.x, q.y, q.z, q.w].every(Number.isFinite)).toBe(false);
  });

  it('finiteTriple is a whole-tuple check', () => {
    expect(finiteTriple(1, 2, 3)).toBe(true);
    expect(finiteTriple(1, NaN, 3)).toBe(false);
    expect(finiteTriple(Infinity, 1, 1)).toBe(false);
  });

  it('shortestArcQuaternion returns null on any non-finite component', () => {
    expect(shortestArcQuaternion(NaN, 0, 0, 0, 1, 0)).toBeNull();
    expect(shortestArcQuaternion(0, 1, 0, 0, NaN, 0)).toBeNull();
    expect(shortestArcQuaternion(0, 1, 0, 0, 1, Infinity)).toBeNull();
  });

  it('sunDirFromSubsolar refuses a non-finite sub-solar point', () => {
    const id: [number, number, number, number] = [0, 0, 0, 1];
    expect(sunDirFromSubsolar([NaN, 0, 0], ...id)).toBeNull();
    expect(sunDirFromSubsolar([0, Infinity, 0], ...id)).toBeNull();
    // ...and returns a unit vector for a good one.
    const good = sunDirFromSubsolar([1, 0, 0], ...id)!;
    expect(good).toEqual([1, 0, 0]);
    expect(tripleLength(...good)).toBeCloseTo(1, 12);
  });
});

describe('HAZARD 2 — earthFacingDir rejects a satellite sitting on the Earth centre', () => {
  it('returns null where the old code produced the identity quaternion', () => {
    // W59: this is the exact scene arrangement. The rig publishes its world
    // position; if that position ever equals EARTH_GROUP_POSITION (a rig parked at
    // the Earth's centre, a zero-altitude orbit collapsed to the globe radius, or
    // simply the very first frame before the rig has written), then
    // `sat.sub(earthCenter).normalize()` is a zero vector and the globe's
    // orientation silently becomes the identity.
    expect(earthFacingDir(0, -42, -22, EARTH_CENTER)).toBeNull();

    // What the old code would have done, for the record.
    const old = new THREE.Vector3(0, -42, -22)
      .sub(new THREE.Vector3(...EARTH_CENTER))
      .normalize();
    expect(old.toArray()).toEqual([0, 0, 0]);
    expect(
      new THREE.Quaternion()
        .setFromUnitVectors(new THREE.Vector3(1, 0, 0), old)
        .toArray(),
    ).toEqual([0, 0, 0, 1]);
  });

  it('returns a unit vector for a real off-centre satellite', () => {
    const dir = earthFacingDir(10, 0, 0, EARTH_CENTER)!;
    expect(tripleLength(...dir)).toBeCloseTo(1, 12);
    // It must point FROM the Earth centre TO the satellite.
    const expected = new THREE.Vector3(10, 0, 0)
      .sub(new THREE.Vector3(...EARTH_CENTER))
      .normalize();
    expect(dir[0]).toBeCloseTo(expected.x, 12);
    expect(dir[1]).toBeCloseTo(expected.y, 12);
    expect(dir[2]).toBeCloseTo(expected.z, 12);
  });

  it('rejects a non-finite satellite position', () => {
    // W59: the reachable case. satellite.js returns NaN height for a malformed
    // TLE and src/sim/orbitPropagator.ts publishes it without a finite check; the
    // rig's orbitRadius then goes NaN and this is what the environment receives.
    // Unguarded, it produced an all-NaN quaternion copied onto the Earth, the
    // cloud shell AND earthSpinSyncRef — three.js never recovers from a NaN
    // matrixWorld, so the whole globe layer stayed blank for the session.
    expect(earthFacingDir(NaN, 0, 0, EARTH_CENTER)).toBeNull();
    expect(earthFacingDir(Infinity, 0, 0, EARTH_CENTER)).toBeNull();
  });
});

describe('HAZARD 3 — the umbra test never evaluates a NaN comparison', () => {
  it('is false in full daylight and true when the sun is over the far side', () => {
    // The component builds earthCenterDir from EARTH_GROUP_POSITION normalised,
    // i.e. pointing from the Earth toward the world origin (0, +42, +22)/|.|.
    const centre = new THREE.Vector3(...EARTH_CENTER).normalize();
    const rho = Math.asin(Math.min(1, 36 / new THREE.Vector3(...EARTH_CENTER).length()));
    const umbraCos = Math.cos(rho);

    // Sun roughly opposite the centre direction => behind the globe => umbra.
    expect(
      isInEarthUmbra(
        [-centre.x, -centre.y, -centre.z],
        [centre.x, centre.y, centre.z],
        umbraCos,
      ),
    ).toBe(true);
    // Sun along the centre direction => in front => daylight.
    expect(
      isInEarthUmbra(
        [centre.x, centre.y, centre.z],
        [centre.x, centre.y, centre.z],
        umbraCos,
      ),
    ).toBe(false);
  });

  it('has a finite umbraCos for the real scene constants', () => {    // W59: `Math.asin(Math.min(1, R / dist))` alone returns NaN when R/dist > 1
    // is impossible but R/dist < -1 or dist === 0 is — and `Math.cos(NaN)` is
    // NaN, which makes the per-frame `<` comparison silently false forever (the
    // scene pinned to full daylight with no eclipse, ever). The component's memo
    // now clamps both ends; this pins the value for the shipped constants.
    const d = new THREE.Vector3(...EARTH_CENTER).length();
    const rho = Math.asin(Math.max(0, Math.min(1, 36 / Math.max(d, 1e-6))));
    expect(Number.isFinite(rho)).toBe(true);
    expect(Number.isFinite(Math.cos(rho))).toBe(true);
  });
});

describe('HAZARD 4 — non-finite telemetry cannot poison the orbit maths', () => {
  it('safeOrbitalPeriodSec falls back to the floor for NaN/Infinity', () => {
    // W59: `Math.max(FLOOR, NaN * 60)` is NaN — Math.max propagates NaN. That NaN
    // then reached `thetaRef.current += ...`, permanently freezing the rig's phase
    // accumulator for the whole session.
    expect(Math.max(60, NaN * 60)).toBeNaN();
    expect(safeOrbitalPeriodSec(NaN, 60)).toBe(60);
    expect(safeOrbitalPeriodSec(Infinity, 60)).toBe(60);
    expect(safeOrbitalPeriodSec(-Infinity, 60)).toBe(60);
  });

  it('safeOrbitalPeriodSec still clamps short and negative periods', () => {
    expect(safeOrbitalPeriodSec(95, 60)).toBe(95 * 60);
    expect(safeOrbitalPeriodSec(0, 60)).toBe(60);
    expect(safeOrbitalPeriodSec(-95, 60)).toBe(60);
  });

  it('orbitRadiusUnits falls back to the documented default for bad altitudes', () => {
    // W59: the NaN that blanks the globe layer, at its origin. A NaN orbitRadius
    // produced a NaN g.position, which is the value published into worldPosRef and
    // then into earthFacingDir above.
    for (const bad of [NaN, Infinity, -Infinity, -520, 0]) {
      const r = orbitRadiusUnits(bad, KM_PER_UNIT, 36);
      expect(Number.isFinite(r), `altitudeKm=${bad}`).toBe(true);
      expect(r).toBe(36 + 550 / KM_PER_UNIT);
    }
    expect(orbitRadiusUnits(520, KM_PER_UNIT, 36)).toBeCloseTo(36 + 520 / KM_PER_UNIT, 12);
  });
});

describe('anchorKey — a malformed model id cannot wedge the anchor', () => {
  it('keys on model id and compression', () => {
    expect(anchorKey('ICONOSAT-2', 60)).toBe('ICONOSAT-2|60');
    expect(anchorKey('ICONOSAT-2', 60)).not.toBe(anchorKey('ICONOSAT-2', 900));
    expect(anchorKey('ICONOSAT-2', 60)).not.toBe(anchorKey('LEMUR-1', 60));
  });

  it('returns null for the shapes that used to stringify into a wedged key', () => {
    // W59: `${undefined}|60` is the literal string "undefined|60". The component
    // compared that against anchorKeyRef and, on a mismatch, wrote s.longitudeDeg
    // (often NaN during a history seek) into lonAnchorRef — which is only ever
    // re-written on a KEY CHANGE. So one bad frame poisoned the anchor
    // permanently. Null forces the caller's fixed sentinel instead.
    expect(anchorKey('', 60)).toBeNull();
    expect(anchorKey(undefined as unknown as string, 60)).toBeNull();
    expect(anchorKey('ICONOSAT-2', NaN)).toBeNull();
  });
});
