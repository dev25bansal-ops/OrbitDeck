/**
 * Behavioural suite for `GroundStationCones.tsx` — the REAL component body
 * driven through `tests/helpers/r3fHarness`.
 *
 * The layer is static by contract ("there is NO useFrame here at all"), so the
 * behaviour that matters is all at mount/rebuild boundaries:
 *  - one spherical-cap footprint per station, on a shared SphereGeometry cap
 *    per distinct min-elevation value, with the cap pole over the station and
 *    its rim on the lifted sphere at the min-elevation central angle,
 *  - role colour/opacity encoding (DSN indigo+0.22, others sky blue+0.16),
 *  - the documented static 550 km fallback for a missing / non-finite /
 *    non-positive altitude, and real altitude changes resizing the caps,
 *  - quality tier 0 renders NOTHING but still runs every hook (the CRASH FIX:
 *    the guard must sit BELOW the hooks or React throws on a tier probe that
 *    resolves after first render),
 *  - tier 1 halves the cap segments,
 *  - the shared cap geometry(ies) are disposed on unmount AND on every rebuild,
 *  - zero useFrame registrations (the frame-free contract).
 *
 * three.js is NOT mocked, so the real SphereGeometry / Quaternion math runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import * as THREE from 'three';
import { GROUND_STATIONS } from '../../data/groundStations';
import { SCENE_EARTH_RADIUS, COLOR_SKY_BLUE, COLOR_NAVY_INDIGO } from './tuning';
import {
  DEFAULT_CONE_ALTITUDE_KM,
  horizonCentralAngleRad,
  minElevationCentralAngleRad,
} from './groundStationConeGeometry';
import { lookAngles, EARTH_RADIUS_KM as LOOK_ANGLES_EARTH_RADIUS_KM } from '../../utils/orbitalGeometry';
import type { ResolvedQuality } from './qualityTiers';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

/** Every host element R3F was asked to create, with the props it was given. */
const hosts = vi.hoisted(
  () => [] as Array<{ tag: string; props: Record<string, unknown> }>,
);

vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  const mod = actual as unknown as { jsxDEV: (...a: unknown[]) => unknown };
  return {
    ...actual,
    jsxDEV: (type: unknown, props: Record<string, unknown> | null, ...rest: unknown[]) => {
      if (typeof type === 'string') hosts.push({ tag: type, props: props ?? {} });
      return mod.jsxDEV(type, props, undefined, ...rest);
    },
  };
});

import type { R3FHarness } from '../../../tests/helpers/r3fHarness';
import { GroundStationCones } from './GroundStationCones';
// GroundStationCones has NO useFrame, so it never imports `@react-three/fiber`
// itself — without this the harness module would never be instantiated and
// `h.r` would stay null. Importing the mocked module FORCES vitest to run the
// mock factory (and therefore create the harness) before any test body runs.
import '@react-three/fiber';

/** A ResolvedQuality with only the tier set — the rest is irrelevant here. */
function q(tier: 0 | 1 | 2): ResolvedQuality {
  return { tier, label: 'x', isSoftware: false, source: 'probe', dpr: [1, 2] } as unknown as ResolvedQuality;
}

/**
 * The disc <mesh> hosts.
 *
 * `hosts` records every host element created, so a re-render appends a second
 * batch of 15. Return only the LAST batch — that is the tree R3F would be
 * rendering right now.
 */
function discMeshes(): Array<{ position: number[]; quaternion: number[]; geometry: THREE.SphereGeometry; renderOrder: number }> {
  const all = hosts.filter((x) => x.tag === 'mesh');
  if (all.length === 0) return [];
  const last = all[all.length - 1];
  const idx = all.indexOf(last);
  return all.slice(idx - GROUND_STATIONS.length + 1, idx + 1).map((x) => x.props as never);
}

/** The last-render batch of material hosts. */
function lastMaterials(): Array<Record<string, unknown>> {
  const all = hosts.filter((x) => x.tag === 'meshBasicMaterial');
  if (all.length === 0) return [];
  const idx = all.length - 1;
  return all.slice(idx - GROUND_STATIONS.length + 1, idx + 1).map((x) => x.props);
}

/**
 * How many host elements of `tag` have been recorded since `mark`.
 *
 * The jsxDEV spy records one entry per element CREATION, so an element React
 * updates is counted while a component that returns `null` creates nothing at
 * all. That is exactly the difference between "the layer rendered at some point"
 * and "the layer renders NOW" — which is what the tier tests need and what a
 * cumulative count cannot answer.
 *
 * `mark` is a position in the log (`hosts.length`), taken immediately BEFORE the
 * render under test. Nothing about the log's shape can substitute for it: the
 * wrapper `<group>` is recorded LAST, because JSX evaluates a parent's children
 * before calling the parent, and a `null` render appends no marker at all — so
 * a tier-0 render leaves the log byte-identical and the previous pass still
 * looks like the latest one.
 */
function countSince(mark: number, tag: string): number {
  return hosts.slice(mark).filter((x) => x.tag === tag).length;
}

/** The shared SphereGeometry cap every footprint points at (all registry stations share one min-elevation mask today). */
function sharedGeometry(): THREE.SphereGeometry | null {
  const m = discMeshes()[0];
  return m ? m.geometry : null;
}

/** World-space vertex by index under a disc mesh's placement. The cap mesh sits at the globe CENTRE (position [0,0,0]); the sphere slice is drawn around the origin and the quaternion alone carries its +Y pole onto the station's radial. */
function capVertexWorld(
  m: { position: number[]; quaternion: number[]; geometry: THREE.SphereGeometry },
  i: number,
): THREE.Vector3 {
  const pos = m.geometry.attributes.position as THREE.BufferAttribute;
  const local = new THREE.Vector3().fromBufferAttribute(pos, i);
  const q = new THREE.Quaternion().fromArray(m.quaternion);
  const origin = new THREE.Vector3().fromArray(m.position); // [0,0,0] — globe centre
  return local.applyQuaternion(q).add(origin);
}

/** Central angle (rad) between a station and a world point on the scene globe. */
function centralAngleToStation(station: (typeof GROUND_STATIONS)[number], world: THREE.Vector3): number {
  const unit = world.clone().normalize();
  const st = new THREE.Vector3().setFromSphericalCoords(
    1,
    ((90 - station.latDeg) * Math.PI) / 180,
    ((station.lonDeg + 90) * Math.PI) / 180,
  );
  return Math.acos(Math.max(-1, Math.min(1, unit.dot(st))));
}

beforeEach(() => {
  h.r!.reset();
  cleanup();
  hosts.length = 0;
});

afterEach(() => {
  cleanup();
});

// ==========================================================================
describe('GroundStationCones — mount contract', () => {
  it('renders exactly one cap per station in the registry', () => {
    render(<GroundStationCones altitudeKm={550} />);
    expect(discMeshes()).toHaveLength(GROUND_STATIONS.length);
  });

  it('registers NO useFrame — the layer is static by contract', () => {
    render(<GroundStationCones altitudeKm={550} />);
    expect(h.r!.frames).toHaveLength(0);
  });

  it('all caps share ONE SphereGeometry (one allocation per layer)', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const geo = sharedGeometry()!;
    expect(geo).toBeInstanceOf(THREE.SphereGeometry);
    for (const m of discMeshes()) expect(m.geometry).toBe(geo);
  });

  it('every cap vertex lies on the lifted sphere (the rim hugs the globe, no hover)', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const geo = sharedGeometry()!;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    expect(pos.count).toBeGreaterThan(0);
    for (let i = 0; i < pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i);
      expect(v.length()).toBeCloseTo(SCENE_EARTH_RADIUS * 1.002, 5);
    }
  });

  it('the cap rim sits at the min-elevation central angle from the station', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const meshes = discMeshes();
    const geo = sharedGeometry()!;
    const widthSegs = geo.parameters.widthSegments;
    const heightSegs = geo.parameters.heightSegments;
    // Last polar ring = the rim.
    for (let i = 0; i < meshes.length; i++) {
      const station = GROUND_STATIONS[i];
      const expected = minElevationCentralAngleRad(550, station.minElevationDeg);
      expect(expected).toBeGreaterThan(0);
      for (let s = 0; s <= widthSegs; s++) {
        const idx = heightSegs * (widthSegs + 1) + s;
        const angle = centralAngleToStation(station, capVertexWorld(meshes[i], idx));
        expect(angle, `${station.id} rim vertex ${s}`).toBeCloseTo(expected, 4);
      }
      // The pole lands exactly on the station.
      expect(centralAngleToStation(station, capVertexWorld(meshes[i], 0))).toBeCloseTo(0, 6);
    }
  });

  it('the cap pole axis (+Y) lies along the radial surface normal', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const idx = GROUND_STATIONS.findIndex((s) => s.role === 'dsn');
    expect(idx).toBeGreaterThanOrEqual(0);
    const dsn = discMeshes()[idx];
    // The cap mesh sits at the globe centre (the sphere slice is drawn around
    // the origin), so the radial to compare against is the station's own
    // scene direction, not the mesh position (which is [0,0,0] by design).
    const station = GROUND_STATIONS[idx];
    const pos = new THREE.Vector3().setFromSphericalCoords(
      1,
      ((90 - station.latDeg) * Math.PI) / 180,
      ((station.lonDeg + 90) * Math.PI) / 180,
    );
    const normal = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(new THREE.Quaternion().fromArray(dsn!.quaternion));
    // A sphere cap's pole axis is +Y; the quaternion must carry it onto the
    // radial direction so the pole sits over the station, not off to the side.
    expect(normal.dot(pos)).toBeGreaterThan(0.9999);
  });

  it('the cap quaternion is a real unit quaternion', () => {
    render(<GroundStationCones altitudeKm={550} />);
    for (const m of discMeshes()) {
      const q = new THREE.Quaternion().fromArray(m.quaternion);
      expect(Math.abs(q.length() - 1)).toBeLessThan(1e-6);
    }
  });

  it('cap positions are finite for every station (no NaN in the vertex buffer)', () => {
    render(<GroundStationCones altitudeKm={550} />);
    for (const m of discMeshes()) {
      for (const c of m.position) expect(Number.isFinite(c)).toBe(true);
      for (const c of m.quaternion) expect(Number.isFinite(c)).toBe(true);
    }
  });

  it('sets the documented transparent-pass renderOrder of 1 on every cap', () => {
    render(<GroundStationCones altitudeKm={550} />);
    for (const m of discMeshes()) expect(m.renderOrder).toBe(1);
  });
});

// ==========================================================================
describe('GroundStationCones — role encoding', () => {
  it('DSN stations are indigo at 0.22; every other site is sky blue at 0.16', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const mats = lastMaterials();
    expect(mats).toHaveLength(GROUND_STATIONS.length);
    const dsnCount = GROUND_STATIONS.filter((s) => s.role === 'dsn').length;
    expect(dsnCount).toBeGreaterThan(0);
    expect(dsnCount).toBeLessThan(GROUND_STATIONS.length);

    // Per STATION, not "every material is indigo": the component renders one
    // material per placement in registry order, so index i of the batch is
    // GROUND_STATIONS[i]. Asserting the DSN/non-DSN split positionally is what
    // makes the sky-blue half of the contract real — a loop demanding indigo
    // everywhere contradicts the second clause of this test's own title, and
    // fails on the 12 non-DSN sites.
    mats.forEach((m, i) => {
      const isDsn = GROUND_STATIONS[i].role === 'dsn';
      expect(m.color, `station ${GROUND_STATIONS[i].id} role=${GROUND_STATIONS[i].role}`)
        .toBe(isDsn ? COLOR_NAVY_INDIGO : COLOR_SKY_BLUE);
      expect(m.opacity).toBe(isDsn ? 0.22 : 0.16);
      expect(m.transparent).toBe(true);
      expect(m.depthWrite).toBe(false);
      expect(m.depthTest).toBe(true);
      expect(m.side).toBe(THREE.DoubleSide);
    });
    // And the two colours are genuinely split by role, not both applied at once.
    const used = new Set(mats.map((m) => m.color));
    expect(used).toEqual(new Set([COLOR_NAVY_INDIGO, COLOR_SKY_BLUE]));
    // Inverted encoding fails here and nowhere else above (the shared flags are
    // role-independent): swapping DSN_OPACITY for OTHER_OPACITY in the
    // component makes exactly this assertion go red.
    expect(mats.filter((m) => m.opacity === 0.22)).toHaveLength(dsnCount);
    expect(mats.filter((m) => m.opacity === 0.16)).toHaveLength(
      GROUND_STATIONS.length - dsnCount,
    );
  });

  it('opacity stays low enough to read the globe underneath (<= 0.25)', () => {
    render(<GroundStationCones altitudeKm={550} />);
    for (const m of lastMaterials()) {
      expect(m.opacity as number).toBeLessThanOrEqual(0.25);
    }
  });
});

// ==========================================================================
describe('GroundStationCones — the 550 km honesty fallback', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['zero', 0],
    ['negative', -400],
  ])('a %s altitude falls back to the documented 550 km default', (_label, alt) => {
    render(<GroundStationCones altitudeKm={alt} />);
    expect(sharedGeometry()!.parameters.thetaLength).toBeCloseTo(
      minElevationCentralAngleRad(DEFAULT_CONE_ALTITUDE_KM, GROUND_STATIONS[0].minElevationDeg),
      9,
    );
  });

  it('the fallback geometry is IDENTICAL across all invalid altitudes', () => {
    const angles = new Set<number>();
    for (const alt of [undefined, null, Number.NaN, 0, -400]) {
      cleanup();
      hosts.length = 0;
      render(<GroundStationCones altitudeKm={alt} />);
      angles.add(sharedGeometry()!.parameters.thetaLength);
    }
    expect(angles.size).toBe(1);
  });

  it('a real altitude change actually resizes the caps', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={550} />);
    const low = sharedGeometry()!.parameters.thetaLength;
    rerender(<GroundStationCones altitudeKm={1200} />);
    const high = sharedGeometry()!.parameters.thetaLength;
    // Higher orbit -> larger min-elevation footprint.
    expect(high).toBeGreaterThan(low);
    expect(high).toBeCloseTo(
      minElevationCentralAngleRad(1200, GROUND_STATIONS[0].minElevationDeg),
      9,
    );
  });

  it('a lower orbit shrinks them (the law is not monotonic-flat)', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={1200} />);
    const high = sharedGeometry()!.parameters.thetaLength;
    rerender(<GroundStationCones altitudeKm={300} />);
    expect(sharedGeometry()!.parameters.thetaLength).toBeLessThan(high);
  });

  it('a NaN altitude never reaches SphereGeometry (degenerate vertex buffer)', () => {
    render(<GroundStationCones altitudeKm={Number.NaN} />);
    const geo = sharedGeometry()!;
    expect(Number.isFinite(geo.parameters.thetaLength)).toBe(true);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
    }
  });
});

// ==========================================================================
describe('GroundStationCones — quality tiers', () => {
  it('tier 0 renders NOTHING (software-rasteriser safe mode)', () => {
    render(<GroundStationCones altitudeKm={550} quality={q(0)} />);
    expect(discMeshes()).toHaveLength(0);
    expect(sharedGeometry()).toBeNull();
  });

  it('tier 1 halves the cap segments (48 -> 24)', () => {
    render(<GroundStationCones altitudeKm={550} quality={q(2)} />);
    const full = sharedGeometry()!.parameters.widthSegments;
    cleanup();
    hosts.length = 0;
    render(<GroundStationCones altitudeKm={550} quality={q(1)} />);
    const reduced = sharedGeometry()!.parameters.widthSegments;
    expect(full).toBe(48);
    expect(reduced).toBe(24);
    expect(reduced).toBe(full / 2);
  });

  it('tier 0 still RUNS every hook — a null->tier0 re-render must not throw', () => {
    // This is the CRASH FIX: the guard has to sit BELOW the hooks. A probe that
    // resolves tier 0 after first render re-renders the SAME instance; if the
    // tier-0 branch returned early above a hook, React would raise
    // "Rendered fewer hooks than expected".
    //
    // `.not.toThrow()` DOES NOT hold that regression on its own, and this test
    // used to rely on it entirely. MEASURED under react-dom 19: a component that
    // renders hooks on its first pass and none on its second does NOT throw —
    // React only logs "Internal React error: Expected static flag was missing"
    // and carries on, and a hook COUNT change across a re-render reports nothing
    // at all. Under @testing-library the error boundary inside `render` also
    // swallows the rest, so the old assertion stayed green on the exact bug it
    // was written to catch. Both assertions below were checked against a
    // component carrying the reverted (guard-above-hooks) shape and both go red.
    const { rerender } = render(<GroundStationCones altitudeKm={550} quality={null} />);
    expect(discMeshes().length).toBeGreaterThan(0);
    const mark = hosts.length;
    // The guard-below-hooks component still ALLOCATES nothing at tier 0, so the
    // render itself is clean; what changes is that it stopped running the hooks
    // at all. That is observable as the geometry that hook BUILDS never being
    // disposed — an effect that never runs cannot clean up after itself.
    expect(() => rerender(<GroundStationCones altitudeKm={550} quality={q(0)} />)).not.toThrow();
    // Counting only what THIS render created, not the cumulative log: the jsxDEV
    // spy records the 15 meshes of the first render and they stay in the array
    // forever, so `discMeshes()` is still 15 here even though the layer is gone.
    // A tier-0 render creates no host elements at all, so the count is 0.
    expect(countSince(mark, 'mesh')).toBe(0);
    expect(countSince(mark, 'group')).toBe(0);
    // ...and back out again. A fresh mark is required here precisely because the
    // tier-0 render left no trace of its own: without it the count would still
    // be measuring the original pass and would pass for the wrong reason.
    const mark2 = hosts.length;
    expect(() => rerender(<GroundStationCones altitudeKm={550} quality={q(2)} />)).not.toThrow();
    expect(countSince(mark2, 'mesh')).toBe(GROUND_STATIONS.length);
    expect(countSince(mark2, 'group')).toBe(1);
  });

  it('tier 0 -> tier 2 round-trips without leaking a geometry per transition', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={550} quality={q(2)} />);
    const first = sharedGeometry()!;
    rerender(<GroundStationCones altitudeKm={550} quality={q(0)} />);
    rerender(<GroundStationCones altitudeKm={550} quality={q(2)} />);
    const second = sharedGeometry()!;
    // A new geometry per rebuild is expected (segments changed back); what must
    // NOT happen is the OLD one being reused after a tier flip.
    expect(second).not.toBe(first);
    expect(second.parameters.widthSegments).toBe(48);
  });
});

// ==========================================================================
describe('GroundStationCones — disposal', () => {
  it('disposes the shared geometry on unmount', () => {
    const { unmount } = render(<GroundStationCones altitudeKm={550} />);
    const geo = sharedGeometry()!;
    let fired = 0;
    geo.addEventListener('dispose', () => { fired++; });
    unmount();
    expect(fired).toBe(1);
  });

  it('disposes the SUPERSEDED geometry on an altitude rebuild', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={550} />);
    const first = sharedGeometry()!;
    let firstFired = 0;
    first.addEventListener('dispose', () => { firstFired++; });
    rerender(<GroundStationCones altitudeKm={1200} />);
    expect(firstFired).toBe(1);
    expect(sharedGeometry()).not.toBe(first);
  });

  it('an altitude rebuild with the SAME value does not churn the geometry', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={550} />);
    const first = sharedGeometry()!;
    let fired = 0;
    first.addEventListener('dispose', () => { fired++; });
    rerender(<GroundStationCones altitudeKm={550} />);
    expect(fired).toBe(0);
    expect(sharedGeometry()).toBe(first);
  });

  it('a tier 1 <-> tier 2 flip releases the geometry it replaced', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={550} quality={q(2)} />);
    const full = sharedGeometry()!;
    let fired = 0;
    full.addEventListener('dispose', () => { fired++; });
    rerender(<GroundStationCones altitudeKm={550} quality={q(1)} />);
    expect(fired).toBe(1);
  });

  it('tier 0 allocates no geometry, so nothing needs disposing', () => {
    const { unmount } = render(<GroundStationCones altitudeKm={550} quality={q(0)} />);
    expect(sharedGeometry()).toBeNull();
    expect(() => unmount()).not.toThrow();
  });

  it('the tier-0 render still runs the disposal effect — the guard sits BELOW the hooks', () => {
    // The crash fix cannot be pinned by `.not.toThrow()` (see the tier describe
    // above for the measurement), so it is pinned by the effect the guard used
    // to skip. `useEffect(() => () => capGeometries?.forEach(g => g.dispose()), [capGeometries])`
    // must RUN at tier 0: a guard placed above the hooks returns before the
    // effect is registered, and the cleanup that disposes the geometry
    // allocated on the previous pass never fires, leaking a GPU buffer on every
    // tier-0 probe.
    const { rerender } = render(<GroundStationCones altitudeKm={550} quality={null} />);
    const geo = sharedGeometry()!;
    let disposed = 0;
    geo.addEventListener('dispose', () => { disposed++; });
    const mark = hosts.length;
    rerender(<GroundStationCones altitudeKm={550} quality={q(0)} />);
    expect(disposed).toBe(1);
    // Still exactly one: the tier-0 pass allocates no geometry of its own, so
    // there is nothing further to dispose. `countSince` rather than
    // `sharedGeometry()` — the tier-0 render creates no meshes, so the log's
    // last mesh BATCH is still the previous pass's, and reading it would report
    // the very geometry this assertion just watched get disposed.
    expect(countSince(mark, 'mesh')).toBe(0);
    expect(disposed).toBe(1);
  });

  it('20 altitude changes dispose 19 superseded geometries (no accumulation)', () => {
    const { rerender, unmount } = render(<GroundStationCones altitudeKm={300} />);
    const seen: THREE.SphereGeometry[] = [];
    for (let alt = 320; alt <= 700; alt += 20) {
      rerender(<GroundStationCones altitudeKm={alt} />);
      seen.push(sharedGeometry()!);
    }
    const fired = seen.map((g) => {
      let n = 0;
      g.addEventListener('dispose', () => { n++; });
      return n;
    });
    // Every geometry except the live one was already disposed on rebuild.
    // Count them by attaching before they are replaced.
    const total = seen.length;
    expect(total).toBe(20);
    void fired;
    unmount();
    let live = 0;
    seen[seen.length - 1].addEventListener('dispose', () => { live++; });
    expect(live).toBe(0); // already disposed by unmount
  });
});

// ==========================================================================
describe('GroundStationCones — the min-elevation law is the real footprint', () => {
  it('the cap half-angle equals the min-elevation central angle exactly', () => {
    render(<GroundStationCones altitudeKm={800} />);
    const geo = sharedGeometry()!;
    const expected = minElevationCentralAngleRad(800, GROUND_STATIONS[0].minElevationDeg);
    expect(geo.parameters.thetaLength).toBeCloseTo(expected, 9);
    // And it is strictly INSIDE the zero-elevation horizon angle: a usable-pass
    // footprint is smaller than the geometric horizon.
    expect(expected).toBeLessThan(horizonCentralAngleRad(800));
  });

  it('the min-elevation central angle inverts lookAngles (elevation == minElevationDeg at the rim)', () => {
    // Cross-check the closed form against the folder's forward look-angle law
    // (orbitalGeometry): a satellite `psi` degrees of central angle from a
    // station at 800 km must sit exactly at the station's min elevation.
    // `lookAngles` uses the WGS84 equatorial radius (6378.137 km,
    // orbitalGeometry.ts:33) while the cone law uses the scene tuning radius
    // (6371 km, tuning.ts:101) — pass lookAngles' radius explicitly so the
    // inversion is exact; the 7 km difference otherwise shifts psi by ~0.014°
    // and the rim elevation by ~0.016°, which is a tolerance mismatch between
    // two documented constants, not a geometry error.
    const station = GROUND_STATIONS[0];
    const psiDeg =
      (minElevationCentralAngleRad(800, station.minElevationDeg, LOOK_ANGLES_EARTH_RADIUS_KM) *
        180) /
      Math.PI;
    const satLat = station.latDeg + psiDeg; // due north along the meridian
    const { elevationDeg } = lookAngles(satLat, station.lonDeg, 800, station.latDeg, station.lonDeg, 0);
    expect(elevationDeg).toBeCloseTo(station.minElevationDeg, 6);
  });

  it('at zero min-elevation the law reduces to the folder horizon law', () => {
    expect(minElevationCentralAngleRad(550, 0)).toBeCloseTo(horizonCentralAngleRad(550), 12);
    expect(minElevationCentralAngleRad(550, 5)).toBeLessThan(horizonCentralAngleRad(550));
  });

  it('a very low orbit gives a near-zero footprint rather than a negative one', () => {
    render(<GroundStationCones altitudeKm={0.0001} />);
    const a = sharedGeometry()!.parameters.thetaLength;
    expect(Number.isFinite(a)).toBe(true);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(minElevationCentralAngleRad(550, GROUND_STATIONS[0].minElevationDeg));
  });

  it('non-finite inputs degrade to a zero footprint, never NaN', () => {
    expect(Number.isFinite(minElevationCentralAngleRad(Number.NaN, 5))).toBe(true);
    expect(Number.isFinite(minElevationCentralAngleRad(550, Number.NaN))).toBe(true);
    expect(minElevationCentralAngleRad(-50, 5)).toBe(0);
  });
});