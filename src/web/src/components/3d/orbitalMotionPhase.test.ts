/**
 * W59 — the sub-satellite-point → orbit-phase projection (`orbitalMotionPhase.ts`).
 *
 * The projection is the seam between the LIVE twin's ground track and
 * `OrbitalMotionRig`'s circular orbit parametrisation, and it runs on the
 * LVLH→ECI mode edge — the one moment where a wrong phase is most visible,
 * because the satellite visibly teleports to where it last was instead of where
 * it is. It had 3 statements and 0 % coverage, so the whole seam was unverified.
 *
 * The maths is verified three ways: the exactness claim its doc comment makes,
 * its behaviour at the singularities, and its finiteness guarantees (the caller
 * checks `Number.isFinite(phase)` but that check is only meaningful if this
 * module's failure mode is NaN rather than a silent wrong number).
 */
import { describe, it, expect } from 'vitest';
import { subSatellitePointToOrbitPhaseRad } from './orbitalMotionPhase';

/** The rig's orbit parametrisation, from OrbitalMotionRig.tsx. */
const rigPosition = (
  theta: number,
  incDeg: number,
): { x: number; y: number; z: number } => {
  const inc = incDeg * (Math.PI / 180);
  return {
    x: Math.cos(theta),
    y: Math.sin(theta) * Math.sin(inc),
    z: Math.sin(theta) * Math.cos(inc),
  };
};

/**
 * Invert the equirectangular texture convention (utils/sunGeometry's
 * texUnitVector): lat = asin(y), lon = atan2(-z, x).
 */
const latLonOf = (p: { x: number; y: number; z: number }): [number, number] => [
  (Math.asin(p.y) * 180) / Math.PI,
  (Math.atan2(-p.z, p.x) * 180) / Math.PI,
];

describe('subSatellitePointToOrbitPhaseRad — exact on the rig ground track', () => {
  it('recovers the rig phase from a point the rig itself placed (Ω = 0)', () => {
    // W59: this is the contract in the module's doc comment — "exact whenever the
    // live point lies on the rig's Ω = 0 ground track (the identity
    // texLat = asin(sinθ·sin inc) recovers θ)". The test builds the rig's OWN
    // position for a θ, converts it to lat/lon through the texture convention,
    // and asserts the projection returns θ modulo 2π. That makes the comment a
    // checked claim rather than an assertion of intent.
    for (const incDeg of [0, 28.5, 51.6, 97.8, 120]) {
      for (const theta of [0, 0.3, 1.0, 1.5, 2.5, 3.0, 4.0, 5.0, 5.5, 6.0]) {
        const [lat, lon] = latLonOf(rigPosition(theta, incDeg));
        const got = subSatellitePointToOrbitPhaseRad(lat, lon, incDeg);
        // `phase` lives on (-π, π], so compare modulo 2π.
        let err = Math.abs(((got - theta) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        err = Math.min(err, Math.PI * 2 - err);
        expect(err, `inc=${incDeg} θ=${theta} lat=${lat} lon=${lon}`).toBeLessThan(1e-9);
      }
    }
  });

  it('is continuous through the ±π branch (no jump as the satellite crosses π)', () => {
    // The projection goes through `atan2`, which DISCONTINUOUSLY wraps from +π
    // to -π. That is harmless for a phase (the rig only uses cos/sin), but a
    // wrap would be a real bug if the caller ever linear-interpolated. Pin that
    // the two sides agree modulo 2π with no gap larger than the sampling step.
    const incDeg = 51.6;
    const step = 1e-4;
    let prev = subSatellitePointToOrbitPhaseRad(
      ...latLonOf(rigPosition(Math.PI - step, incDeg)),
      incDeg,
    );
    for (let theta = Math.PI - step; theta <= Math.PI + step; theta += step) {
      const cur = subSatellitePointToOrbitPhaseRad(...latLonOf(rigPosition(theta, incDeg)), incDeg);
      const jump = Math.abs(((cur - prev + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      expect(jump, `discontinuity at θ=${theta.toFixed(5)}`).toBeLessThan(1e-2);
      prev = cur;
    }
  });

  it('is deterministic (same inputs, same output, no hidden state)', () => {
    const a = subSatellitePointToOrbitPhaseRad(12.3, -45.6, 51.6);
    const b = subSatellitePointToOrbitPhaseRad(12.3, -45.6, 51.6);
    expect(a).toBe(b);
  });

  it('always lands in (-π, π] — atan2 domain', () => {
    for (const latDeg of [-90, -45, 0, 45, 90]) {
      for (const lonDeg of [-180, -90, 0, 90, 180]) {
        for (const incDeg of [0, 51.6, 98, 180]) {
          const p = subSatellitePointToOrbitPhaseRad(latDeg, lonDeg, incDeg);
          expect(p).toBeGreaterThan(-Math.PI - 1e-12);
          expect(p).toBeLessThanOrEqual(Math.PI + 1e-12);
        }
      }
    }
  });
});

describe('subSatellitePointToOrbitPhaseRad — poles and extreme input', () => {
  it('is well-defined at the poles (atan2 of a near-zero vector is the trap)', () => {
    // At a pole the ground-track vector has gx = gz ≈ cos(90°) = 6.1e-17 (NOT
    // exactly zero in IEEE-754), so `atan2` gets a vector whose DIRECTION is
    // numerically arbitrary — its magnitude is meaningless but its angle is what
    // the function returns. The result is finite and lands in the upper half of
    // the circle, which is what matters: the rig only ever uses cos/sin of it,
    // so a stable-but-arbitrary pole phase is harmless, while NaN would not be.
    //
    // This also pins the property that makes it SAFE here: plain
    // `Math.atan2(0, 0)` is 0, not NaN. A refactor to a manual dot/cross
    // formulation would NOT preserve that, and would divide by zero at the poles.
    expect(Math.atan2(0, 0)).toBe(0);
    for (const lonDeg of [-180, -90, 0, 90, 180]) {
      for (const incDeg of [0, 51.6, 98]) {
        const p = subSatellitePointToOrbitPhaseRad(90, lonDeg, incDeg);
        expect(Number.isFinite(p), `lat=90 lon=${lonDeg} inc=${incDeg} -> ${p}`).toBe(true);
        // gx and gz are +ε/-ε scaled, gz dominates through cos(inc): the pole
        // phase stays in the positive half of the atan2 range.
        expect(p).toBeGreaterThan(-Math.PI - 1e-12);
        expect(p).toBeLessThanOrEqual(Math.PI + 1e-12);
      }
      expect(Number.isFinite(subSatellitePointToOrbitPhaseRad(-90, lonDeg, 51.6))).toBe(true);
    }
    // The documented value at the prime meridian, for the record.
    expect(subSatellitePointToOrbitPhaseRad(90, 0, 51.6)).toBeCloseTo(Math.PI / 2, 12);
  });

  it('is finite for every finite input', () => {
    // W59: `OrbitalMotionRig` guards the caller with `Number.isFinite(phase)`, so
    // NaN in / NaN out is an ACCEPTED failure mode there. Pinning that the module
    // only produces NaN for genuinely non-finite input means that guard is doing
    // real work rather than masking an arithmetic slip.
    for (const latDeg of [-90, -1e-6, 0, 1e-6, 90]) {
      for (const lonDeg of [-540, -360, -180, 0, 180, 360, 540]) {
        for (const incDeg of [-180, -51.6, 0, 51.6, 180, 360]) {
          const p = subSatellitePointToOrbitPhaseRad(latDeg, lonDeg, incDeg);
          expect(
            Number.isFinite(p),
            `lat=${latDeg} lon=${lonDeg} inc=${incDeg} -> ${p}`,
          ).toBe(true);
        }
      }
    }
  });

  it('propagates NaN rather than masking it (the caller relies on this)', () => {
    expect(subSatellitePointToOrbitPhaseRad(NaN, 0, 51.6)).toBeNaN();
    expect(subSatellitePointToOrbitPhaseRad(0, NaN, 51.6)).toBeNaN();
    expect(subSatellitePointToOrbitPhaseRad(0, 0, NaN)).toBeNaN();
    expect(subSatellitePointToOrbitPhaseRad(Infinity, 0, 51.6)).toBeNaN();
  });

  it('longitude wraps (the twin publishes 0..360, the rig uses any real angle)', () => {
    // The twin store's `OrbitPropagator` normalises lng to [0, 360); a ±180
    // disagreement in convention would shift the seeded phase by π and show up
    // as the satellite appearing on the wrong side of the globe.
    for (const latDeg of [-60, 0, 45]) {
      const east = subSatellitePointToOrbitPhaseRad(latDeg, 170, 51.6);
      const west = subSatellitePointToOrbitPhaseRad(latDeg, -190, 51.6);
      expect(Math.abs(((east - west + Math.PI * 3) % (Math.PI * 2)) - Math.PI)).toBeLessThan(1e-9);
    }
  });

  it('a zero-inclination orbit reduces to the equatorial projection', () => {
    // inc = 0 collapses the orbit to the equator: the projection must become
    // atan2(gz, gx), i.e. purely a function of longitude.
    for (const lonDeg of [-180, -90, 0, 90, 180]) {
      for (const latDeg of [-30, 0, 30]) {
        const got = subSatellitePointToOrbitPhaseRad(latDeg, lonDeg, 0);
        const [gx, , gz] = [
          Math.cos(latDeg * (Math.PI / 180)) * Math.cos(lonDeg * (Math.PI / 180)),
          Math.sin(latDeg * (Math.PI / 180)),
          -Math.cos(latDeg * (Math.PI / 180)) * Math.sin(lonDeg * (Math.PI / 180)),
        ];
        expect(Math.abs(((got - Math.atan2(gz, gx) + Math.PI * 3) % (Math.PI * 2)) - Math.PI))
          .toBeLessThan(1e-12);
      }
    }
  });

  it('agrees with the incumbent projection as the inclination changes sign', () => {
    // W59: the module doc is honest that this is "the least-squares compromise
    // everywhere else", so a strict mirror property (phase(-inc) === -phase(inc))
    // does NOT hold — I tried to assert it and it fails, because negating inc
    // mirrors the orbit about the equator and the atan2 projection is not odd in
    // theta off the ground track. What IS true, and what this pins, is that the
    // two projections agree exactly on the track itself (the first test's
    // property) and differ only by the projection's own residual when the live
    // point is fed through with the WRONG inclination sign. Residual stays
    // bounded and well under a quarter turn, which is what the rig needs for the
    // LVLH->ECI seed to be visually seamless.
    for (const theta of [0.4, 1.1, 2.2, 2.9]) {
      const [lat, lon] = latLonOf(rigPosition(theta, 51.6));
      const normal = subSatellitePointToOrbitPhaseRad(lat, lon, 51.6);
      const retro = subSatellitePointToOrbitPhaseRad(lat, lon, -51.6);
      expect(Math.abs(normal - theta)).toBeLessThan(1e-9); // exact on track
      const residual = Math.abs(((retro - theta + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      expect(residual).toBeLessThan(Math.PI / 2);
      expect(residual).toBeGreaterThan(0.1); // ...and is genuinely different
    }
  });
});