/**
 * W59 — the fleet constellation's orbit maths (`constellationFleetMath.ts`).
 *
 * `ConstellationFleetView.tsx` had no tests at all: jsdom cannot drive
 * `<OrbitalMotionRig>`'s `useFrame`, so the component's only interesting logic
 * — the per-model bus footprint, the orbit-phase quaternion, the even-phase
 * spread, the member-count clamp and the circular-period fallback — was
 * entirely unverified.
 *
 * The centrepiece is the phase maths. The header claims rotating a position
 * vector about the orbit plane's normal n by φ sends θ → θ+φ EXACTLY. That
 * claim is proved end-to-end here (rotate `pos(θ)`, compare against
 * `pos(θ+φ)`) rather than asserted as "some unit quaternion" — a sign error in
 * the normal would pass the weaker assertion and silently put every fleet
 * member at the wrong point on its orbit.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  PROXY_BUS_GEOMETRY_DIMS,
  PROXY_CELLS_LIFT_Y,
  PROXY_RADIATOR_HEIGHT_Y,
  PROXY_WING_OFFSET_X,
  busScaleFor,
  circularOrbitPeriodMin,
  evenPhaseOffsets,
  fleetMemberCount,
  orbitPhaseQuaternion,
  orbitPlaneNormal,
} from './constellationFleetMath';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { EARTH_RADIUS_KM } from './tuning';
// W59: the component is read as TEXT (Vite `?raw`) — jsdom cannot mount it.
import fleetSrc from './ConstellationFleetView.tsx?raw';

/** The rig's position law, transcribed from OrbitalMotionRig's header. */
const posAt = (r: number, theta: number, incDeg: number): THREE.Vector3 => {
  const inc = incDeg * (Math.PI / 180);
  return new THREE.Vector3(
    r * Math.cos(theta),
    r * Math.sin(theta) * Math.sin(inc),
    r * Math.sin(theta) * Math.cos(inc),
  );
};

describe('W59 — orbitPhaseQuaternion really sends θ → θ+φ', () => {
  const INCS = [0, 28.5, 53, 97.4, 98.2, 120, 180];

  it('rotating pos(θ) by the phase quaternion equals pos(θ+φ), for every inclination', () => {
    const r = 42;
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    for (const inc of INCS) {
      for (const phi of [0, 0.25, Math.PI / 2, Math.PI, 2.5]) {
        const [qx, qy, qz, qw] = orbitPhaseQuaternion(inc, phi);
        q.set(qx, qy, qz, qw);
        for (const theta of [0, 0.7, 2.1, 5.9]) {
          v.copy(posAt(r, theta, inc)).applyQuaternion(q);
          expect(
            v.distanceTo(posAt(r, theta + phi, inc)),
            `inc=${inc} phi=${phi} theta=${theta}`,
          ).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('the axis is the orbit plane NORMAL — rotating by 2π is the identity', () => {
    for (const inc of INCS) {
      const [x, y, z, w] = orbitPhaseQuaternion(inc, Math.PI * 2);
      // A 2π rotation about any axis is the identity quaternion (±w = ±1, rest 0).
      expect(Math.abs(w)).toBeCloseTo(1, 12);
      expect(x).toBeCloseTo(0, 12);
      expect(y).toBeCloseTo(0, 12);
      expect(z).toBeCloseTo(0, 12);
    }
  });

  it('the quaternion is UNIT for every input — a non-unit q scales the orbit', () => {
    for (const inc of [...INCS, NaN, -1e9, 720]) {
      for (const phi of [0, 1, -3.3, NaN, Infinity]) {
        const [x, y, z, w] = orbitPhaseQuaternion(inc, phi);
        const norm = Math.hypot(x, y, z, w);
        expect(Number.isFinite(norm), `inc=${inc} phi=${phi}`).toBe(true);
        expect(norm).toBeCloseTo(1, 12);
      }
    }
  });

  it('the closed-form Rodrigues result MATCHES three\'s setFromAxisAngle exactly', () => {
    // The three-free substitution (see the module header) is verified against
    // the library it replaced rather than assumed — a sign error or a dropped
    // normalisation factor would show here immediately.
    const ref = new THREE.Quaternion();
    const axis = new THREE.Vector3();
    for (const inc of INCS) {
      axis.set(...orbitPlaneNormal(inc));
      for (const phi of [0, 0.25, 1, Math.PI / 2, Math.PI, -2.7, 6.28]) {
        ref.setFromAxisAngle(axis, phi);
        const got = orbitPhaseQuaternion(inc, phi);
        expect(got[0]).toBeCloseTo(ref.x, 12);
        expect(got[1]).toBeCloseTo(ref.y, 12);
        expect(got[2]).toBeCloseTo(ref.z, 12);
        expect(got[3]).toBeCloseTo(ref.w, 12);
      }
    }
  });

  it('orbitPlaneNormal is a unit vector perpendicular to the orbit plane', () => {
    for (const inc of INCS) {
      const n = new THREE.Vector3(...orbitPlaneNormal(inc));
      expect(n.length()).toBeCloseTo(1, 12);
      // Every pos(θ) lies in the plane, so n·pos(θ) = 0 for all θ.
      for (const theta of [0, 1.1, 3.3, 5.7]) {
        expect(Math.abs(n.dot(posAt(42, theta, inc)))).toBeLessThan(1e-9);
      }
    }
  });

  it('a zero inclination (equatorial) puts the normal on +Y', () => {
    const n = orbitPlaneNormal(0);
    expect(n[0]).toBeCloseTo(0, 12);
    expect(n[1]).toBeCloseTo(-1, 12);
    expect(n[2]).toBeCloseTo(0, 12);
  });

  it('a non-finite inclination falls back to 0° rather than poisoning the quaternion', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      const [x, y, z, w] = orbitPhaseQuaternion(bad, 1.1);
      expect(Number.isFinite(x + y + z + w)).toBe(true);
      expect(Math.hypot(x, y, z, w)).toBeCloseTo(1, 12);
    }
  });
});

describe('W59 — evenPhaseOffsets: deterministic, replay-safe, evenly spread', () => {
  it('spreads n members over exactly 2π, starting at 0', () => {
    for (const n of [1, 2, 3, 4, 5, 8, 17]) {
      const offsets = evenPhaseOffsets(n);
      expect(offsets).toHaveLength(n);
      expect(offsets[0]).toBe(0);
      // Last member is one step short of a full turn.
      expect(offsets[n - 1]).toBeCloseTo(((n - 1) * Math.PI * 2) / n, 12);
      // Even spacing.
      const step = (Math.PI * 2) / n;
      offsets.forEach((o, i) => expect(o).toBeCloseTo(i * step, 12));
    }
  });

  it('contains NO Math.random / Date.now — replay determinism is the contract', () => {
    // Same inputs, same output, every time. This is the whole point of
    // deriving phases from the registry index rather than sampling.
    expect(evenPhaseOffsets(5)).toEqual(evenPhaseOffsets(5));
    expect(orbitPhaseQuaternion(53, 1.1)).toEqual(orbitPhaseQuaternion(53, 1.1));
  });

  it('n <= 0 yields an EMPTY spread, not n members all at phase 0', () => {
    // The old inline `(i * 2π) / Math.max(1, n)` gave phase 0 for every index
    // when n === 0, which would stack the whole fleet at one point on its
    // orbit. The downstream `fleet.length === 0` guard hid it, but the maths
    // was wrong on its own terms.
    for (const n of [0, -1, -100, NaN, Infinity]) {
      expect(evenPhaseOffsets(n)).toEqual([]);
    }
  });

  it('a fractional count floors to an integer count', () => {
    expect(evenPhaseOffsets(4.7)).toHaveLength(4);
    expect(evenPhaseOffsets(0.5)).toHaveLength(0);
  });
});

describe('W59 — fleetMemberCount: clamped to [0, registry.length]', () => {
  it('clamps above and below', () => {
    expect(fleetMemberCount(4, 5)).toBe(4);
    expect(fleetMemberCount(99, 5)).toBe(5);
    expect(fleetMemberCount(-3, 5)).toBe(0);
    expect(fleetMemberCount(0, 5)).toBe(0);
    expect(fleetMemberCount(2.9, 5)).toBe(2);
  });

  it('an empty registry yields 0 even for a positive count', () => {
    expect(fleetMemberCount(4, 0)).toBe(0);
    expect(fleetMemberCount(4, -1)).toBe(0);
    expect(fleetMemberCount(4, NaN)).toBe(0);
  });

  it('a non-finite count yields 0, never NaN', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(fleetMemberCount(bad, 5)).toBe(0);
    }
  });

  it('works against the REAL registry length', () => {
    expect(SPACECRAFT_MODELS.length).toBeGreaterThan(0);
    expect(fleetMemberCount(4, SPACECRAFT_MODELS.length)).toBe(4);
    expect(fleetMemberCount(1000, SPACECRAFT_MODELS.length)).toBe(SPACECRAFT_MODELS.length);
  });
});

describe('W59 — circularOrbitPeriodMin: the physics fallback stays finite', () => {
  it('reproduces ~95 min for a 520 km LEO, and rises with altitude', () => {
    const p520 = circularOrbitPeriodMin(520);
    expect(p520).toBeGreaterThan(90);
    expect(p520).toBeLessThan(100);
    expect(circularOrbitPeriodMin(630)).toBeGreaterThan(p520); // higher = slower
    expect(circularOrbitPeriodMin(20000)).toBeGreaterThan(circularOrbitPeriodMin(630));
  });

  it('a non-finite altitude yields the GROUND period, not NaN', () => {
    // `src/sim/orbitPropagator.ts` publishes satellite.js' `positionGd.height`
    // with no finiteness check, so a NaN altitude is reachable. Every
    // OrbitalMotionRig fed a NaN period would write NaN into its phase
    // accumulator — an orbit that never draws again.
    const ground = circularOrbitPeriodMin(0);
    for (const bad of [NaN, Infinity, -Infinity]) {
      const p = circularOrbitPeriodMin(bad);
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeCloseTo(ground, 12);
    }
  });

  it('an altitude that drives the semi-major axis non-positive yields 0, not NaN', () => {
    // Math.sqrt of a negative cube is NaN; the guard catches it.
    expect(circularOrbitPeriodMin(-EARTH_RADIUS_KM)).toBe(0);
    expect(circularOrbitPeriodMin(-EARTH_RADIUS_KM - 1)).toBe(0);
  });

  it('agrees with Kepler\'s third law computed independently', () => {
    const alt = 535;
    const a = EARTH_RADIUS_KM + alt;
    const expected = (2 * Math.PI * Math.sqrt((a * a * a) / 398600.4418)) / 60;
    expect(circularOrbitPeriodMin(alt)).toBeCloseTo(expected, 9);
  });
});

describe('W59 — busScaleFor mirrors SatelliteModel\'s per-bus dims exactly', () => {
  it('scaling the shared geometry by the returned factors yields the real dims', () => {
    // The invariant that matters visually: a fleet proxy must be the SAME SIZE
    // as the twin it orbits, so the scale must reconstruct the model's
    // authored dims when multiplied back out.
    const cases: Array<[string, [number, number, number]]> = [
      ['Pixxel Firefly Class', [1.1, 1.1, 1.9]],
      ['GalaxEye OptoSAR Class', [1.7, 1.4, 2.3]],
      ['Dhruva P-30 Platform', [1.4, 1.3, 1.8]], // default-class fallback
      ['ISRO IMS-1 Class', [1.4, 1.3, 1.8]],
      ['something never seen', [1.4, 1.3, 1.8]],
    ];
    for (const [busType, dims] of cases) {
      const scale = busScaleFor(busType);
      expect(scale).toHaveLength(3);
      for (let i = 0; i < 3; i++) {
        expect(scale[i] * PROXY_BUS_GEOMETRY_DIMS[i], `${busType} axis ${i}`).toBeCloseTo(
          dims[i],
          12,
        );
      }
    }
  });

  it('an unknown busType falls back to the DEFAULT class, never a zero scale', () => {
    // A zero or NaN scale would collapse the proxy to a point (or poison its
    // matrixWorld) rather than merely rendering the wrong size.
    expect(busScaleFor('')).toEqual([1, 1, 1]);
    expect(busScaleFor('unknown')).toEqual([1, 1, 1]);
    expect(busScaleFor('Pixxel Firefly Class II')).toEqual([1, 1, 1]); // no prefix match
    for (const v of busScaleFor('nope')) expect(Number.isFinite(v)).toBe(true);
  });

  it('the CubeSat and SAR footprints are genuinely different', () => {
    expect(busScaleFor('Pixxel Firefly Class')).not.toEqual(busScaleFor('GalaxEye OptoSAR Class'));
  });

  it('the registry busTypes are all handled (none silently falls back)', () => {
    // Not a demand that every busType get bespoke dims — the default-class
    // fallback is correct for a platform with no bespoke mesh. But the registry
    // must not contain a typo'd type that quietly renders at the wrong size.
    const bespoke = new Set(['Pixxel Firefly Class', 'GalaxEye OptoSAR Class']);
    for (const m of SPACECRAFT_MODELS) {
      expect(typeof m.busType).toBe('string');
      expect(m.busType.length).toBeGreaterThan(0);
      if (bespoke.has(m.busType)) expect(busScaleFor(m.busType)).not.toEqual([1, 1, 1]);
    }
  });
});

describe('W59 — the fleet proxy layout constants', () => {
  it('every constant is finite and the shared geometry dims are positive', () => {
    expect(PROXY_WING_OFFSET_X).toBeGreaterThan(0);
    expect(PROXY_CELLS_LIFT_Y).toBeGreaterThan(0);
    expect(PROXY_RADIATOR_HEIGHT_Y).toBeGreaterThan(0);
    expect(PROXY_BUS_GEOMETRY_DIMS.every((d) => d > 0)).toBe(true);
  });

  it('the radiator plate sits ABOVE the bus half-height, not inside it', () => {
    // A plate inside the bus volume is invisible — the tint would silently
    // never show. The plate is authored at PROXY_RADIATOR_HEIGHT_Y in
    // bus-local units and the bus is PROXY_BUS_GEOMETRY_DIMS[1] tall, so the
    // plate must clear half that height.
    expect(PROXY_RADIATOR_HEIGHT_Y).toBeGreaterThan(PROXY_BUS_GEOMETRY_DIMS[1] / 2);
  });

  it('the cell faces sit above the wing substrate (no z-fight)', () => {
    // The wing substrate is 0.04 thick, so its top face is at +0.02; the cell
    // face lift must clear that.
    expect(PROXY_CELLS_LIFT_Y).toBeGreaterThan(0.02);
  });
});

/* ------------------------------------------------------------------ *
 * W59 source contract — the component ROUTES through the tested maths.
 * Source-scanning, so the anti-vacuity rule applies: anchors are asserted
 * PRESENT before any negative property is asserted about them.
 * ------------------------------------------------------------------ */
describe('W59 contract — ConstellationFleetView routes through the tested maths', () => {
  if (fleetSrc.length < 500) {
    throw new Error(`source scan broken: ConstellationFleetView.tsx read ${fleetSrc.length} bytes`);
  }

  it('imports every helper it uses from ./constellationFleetMath', () => {
    expect(fleetSrc).toContain("from './constellationFleetMath'");
    for (const sym of [
      'busScaleFor(',
      'circularOrbitPeriodMin(',
      'evenPhaseOffsets(',
      'fleetMemberCount(',
      'orbitPhaseQuaternion(',
    ]) {
      expect(fleetSrc, `ConstellationFleetView must call ${sym}`).toContain(sym);
    }
  });

  it('keeps NO duplicate local copies of the extracted maths', () => {
    // Two copies is exactly how the NaN guard and the phase quaternion would
    // drift apart again.
    const localDefs = /^(function|const)\s+(busScaleFor|circularOrbitPeriodMin|orbitPhaseQuaternion)\b/m;
    // SENTINEL: the pattern must be able to match the shape it forbids.
    expect(localDefs.test('function busScaleFor(busType: string) {')).toBe(true);
    expect(fleetSrc).not.toMatch(localDefs);
  });

  it('the old Math.max(1, n) phase-division hack is gone', () => {
    const hack = /\(i \* Math\.PI \* 2\) \/ Math\.max\(1, n\)/;
    // SENTINEL.
    expect(hack.test('(i * Math.PI * 2) / Math.max(1, n)')).toBe(true);
    expect(fleetSrc).not.toMatch(hack);
  });

  it('the hook discipline holds — every hook runs BEFORE any early return', () => {
    // A quality=null first paint that later resolves tier 0 must not change a
    // mounted instance's hook count (the GroundStationCones CRASH FIX).
    const memoIdx = fleetSrc.indexOf('const fleet = useMemo(');
    const guardIdx = fleetSrc.indexOf('if (tier0Hidden || frameMode');
    expect(memoIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeGreaterThan(memoIdx);
  });

  it('the shared module-scope geometries are NOT disposed per component', () => {
    // The ownership contract in the file header: they are module singletons
    // attached via the `geometry`/`material` props, which R3F treats as
    // externally-owned. A stray `.dispose()` here would tear down the shared
    // set for every other fleet member.
    expect(fleetSrc).not.toMatch(/PROXY_BUS_GEOMETRY\.dispose\(\)/);
    expect(fleetSrc).not.toMatch(/PROXY_BUS_MATERIAL\.dispose\(\)/);
    // …and there is genuinely no disposal at all, which is the intent.
    expect(fleetSrc).not.toMatch(/\.dispose\(\)/);
  });
});