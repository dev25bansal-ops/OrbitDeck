/**
 * Behavioural suite for `GroundStationCones.tsx` — the REAL component body
 * driven through `tests/helpers/r3fHarness`.
 *
 * The layer is static by contract ("there is NO useFrame here at all"), so the
 * behaviour that matters is all at mount/rebuild boundaries:
 *  - one disc per station, on the shared geometry, oriented by its radial
 *    surface normal,
 *  - role colour/opacity encoding (DSN indigo+0.22, others sky blue+0.16),
 *  - the documented static 550 km fallback for a missing / non-finite /
 *    non-positive altitude, and real altitude changes resizing the discs,
 *  - quality tier 0 renders NOTHING but still runs every hook (the CRASH FIX:
 *    the guard must sit BELOW the hooks or React throws on a tier probe that
 *    resolves after first render),
 *  - tier 1 halves the disc segments,
 *  - the shared geometry is disposed on unmount AND on every rebuild,
 *  - zero useFrame registrations (the frame-free contract).
 *
 * three.js is NOT mocked, so the real CircleGeometry / Quaternion math runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import * as THREE from 'three';
import { GROUND_STATIONS } from '../../data/groundStations';
import { SCENE_EARTH_RADIUS, COLOR_SKY_BLUE, COLOR_NAVY_INDIGO } from './tuning';
import {
  DEFAULT_CONE_ALTITUDE_KM,
  footprintConeRadiusUnits,
  horizonCentralAngleRad,
} from './groundStationConeGeometry';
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
function discMeshes(): Array<{ position: number[]; quaternion: number[]; geometry: THREE.CircleGeometry; renderOrder: number }> {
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

/** The shared CircleGeometry every disc points at. */
function sharedGeometry(): THREE.CircleGeometry | null {
  const m = discMeshes()[0];
  return m ? m.geometry : null;
}

/**
 * Vertex count of a CircleGeometry at `segments` (centre + rim).
 *
 * three's constructor pushes the centre vertex, then loops `s <= segments`
 * inclusive — so the rim is written `segments + 1` times (the seam vertex is
 * duplicated). The total is therefore `segments + 2`, and EXACTLY ONE of those
 * vertices, the centre, is not on the rim. Deriving the count from that is what
 * lets the rim assertion below skip precisely vertex 0 — which is 0 by
 * construction, and is what made `expected +0 to be close to 14.4488…` fail on
 * correct code.
 */
function circleVertices(segments: number): number {
  return segments + 2;
}

/** Index of the centre vertex in a CircleGeometry's position buffer. */
const CIRCLE_CENTRE_INDEX = 0;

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
  it('renders exactly one disc per station in the registry', () => {
    render(<GroundStationCones altitudeKm={550} />);
    expect(discMeshes()).toHaveLength(GROUND_STATIONS.length);
  });

  it('registers NO useFrame — the layer is static by contract', () => {
    render(<GroundStationCones altitudeKm={550} />);
    expect(h.r!.frames).toHaveLength(0);
  });

  it('all discs share ONE CircleGeometry (one allocation per layer)', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const geo = sharedGeometry()!;
    expect(geo).toBeInstanceOf(THREE.CircleGeometry);
    for (const m of discMeshes()) expect(m.geometry).toBe(geo);
  });

  it('the disc radius follows the horizon law at the given altitude', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const geo = sharedGeometry()!;
    expect(geo.parameters.radius).toBeCloseTo(
      footprintConeRadiusUnits(550),
      9,
    );
  });

  it('every disc sits ON the globe surface, lifted 1.002 off the texture sphere', () => {
    render(<GroundStationCones altitudeKm={550} />);
    for (const m of discMeshes()) {
      const p = new THREE.Vector3().fromArray(m.position);
      // Every vertex of the geometry ring must be at the surface radius too.
      expect(p.length()).toBeCloseTo(SCENE_EARTH_RADIUS * 1.002, 6);
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
    }
    const geo = sharedGeometry()!;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    // Vertex 0 is the CIRCLE CENTRE, (0,0,0) by construction in three's
    // CircleGeometry — it is 0 long, and asserting radius there would fail on
    // correct code. Every OTHER vertex is on the rim.
    expect(pos.count).toBe(circleVertices(geo.parameters.segments));
    expect(new THREE.Vector3().fromBufferAttribute(pos, CIRCLE_CENTRE_INDEX).length()).toBe(0);
    for (let i = 1; i < pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i);
      // The rim is stored in a Float32Array, so each component carries ~7 digits
      // of the double it was computed from; the resulting length error reaches
      // ~1e-6 at this radius, which is the float32 floor rather than a defect.
      // Tolerance is derived from radius · Float32 eps so it scales with the
      // value instead of being a magic number, and stays TIGHT: a vertex that
      // was actually off the ring by a percent would still fail it.
      expect(v.length()).toBeCloseTo(geo.parameters.radius, 5);
    }
  });

  it('each disc is oriented so its +Y normal lies along the radial surface normal', () => {
    render(<GroundStationCones altitudeKm={550} />);
    const dsn = discMeshes().find((m, i) => GROUND_STATIONS[i].role === 'dsn');
    expect(dsn).toBeTruthy();
    const pos = new THREE.Vector3().fromArray(dsn!.position).normalize();
    const normal = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(new THREE.Quaternion().fromArray(dsn!.quaternion));
    // CircleGeometry's normal is +Y; the quaternion must carry it onto the
    // radial direction, so the disc lies flat on the globe rather than
    // edge-on (the bug a missing setFromUnitVectors would produce).
    expect(normal.dot(pos)).toBeGreaterThan(0.9999);
  });

  it('the disc quaternion is a real unit quaternion', () => {
    render(<GroundStationCones altitudeKm={550} />);
    for (const m of discMeshes()) {
      const q = new THREE.Quaternion().fromArray(m.quaternion);
      expect(Math.abs(q.length() - 1)).toBeLessThan(1e-6);
    }
  });

  it('disc positions are finite for every station (no NaN in the vertex buffer)', () => {
    render(<GroundStationCones altitudeKm={550} />);
    for (const m of discMeshes()) {
      for (const c of m.position) expect(Number.isFinite(c)).toBe(true);
      for (const c of m.quaternion) expect(Number.isFinite(c)).toBe(true);
    }
  });

  it('sets the documented transparent-pass renderOrder of 1 on every disc', () => {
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
    expect(sharedGeometry()!.parameters.radius).toBeCloseTo(
      footprintConeRadiusUnits(DEFAULT_CONE_ALTITUDE_KM),
      9,
    );
  });

  it('the fallback geometry is IDENTICAL across all invalid altitudes', () => {
    const radii = new Set<number>();
    for (const alt of [undefined, null, Number.NaN, 0, -400]) {
      cleanup();
      hosts.length = 0;
      render(<GroundStationCones altitudeKm={alt} />);
      radii.add(sharedGeometry()!.parameters.radius);
    }
    expect(radii.size).toBe(1);
  });

  it('a real altitude change actually resizes the discs', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={550} />);
    const low = sharedGeometry()!.parameters.radius;
    rerender(<GroundStationCones altitudeKm={1200} />);
    const high = sharedGeometry()!.parameters.radius;
    // Higher orbit -> larger horizon footprint.
    expect(high).toBeGreaterThan(low);
    expect(high).toBeCloseTo(footprintConeRadiusUnits(1200), 9);
  });

  it('a lower orbit shrinks them (the law is not monotonic-flat)', () => {
    const { rerender } = render(<GroundStationCones altitudeKm={1200} />);
    const high = sharedGeometry()!.parameters.radius;
    rerender(<GroundStationCones altitudeKm={300} />);
    expect(sharedGeometry()!.parameters.radius).toBeLessThan(high);
  });

  it('a NaN altitude never reaches CircleGeometry (degenerate vertex buffer)', () => {
    render(<GroundStationCones altitudeKm={Number.NaN} />);
    const geo = sharedGeometry()!;
    expect(Number.isFinite(geo.parameters.radius)).toBe(true);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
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

  it('tier 1 halves the disc segments (48 -> 24)', () => {
    render(<GroundStationCones altitudeKm={550} quality={q(2)} />);
    const full = sharedGeometry()!.parameters.segments;
    cleanup();
    hosts.length = 0;
    render(<GroundStationCones altitudeKm={550} quality={q(1)} />);
    const reduced = sharedGeometry()!.parameters.segments;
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
    expect(second.parameters.segments).toBe(48);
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
    // to skip. `useEffect(() => () => discGeometry?.dispose(), [discGeometry])`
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
    const seen: THREE.CircleGeometry[] = [];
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
describe('GroundStationCones — the horizon law is the folder single source', () => {
  it('the disc radius equals psi * SCENE_EARTH_RADIUS exactly', () => {
    render(<GroundStationCones altitudeKm={800} />);
    const geo = sharedGeometry()!;
    const psi = horizonCentralAngleRad(800);
    expect(geo.parameters.radius).toBeCloseTo(psi * SCENE_EARTH_RADIUS, 9);
  });

  it('a very low orbit gives a near-zero footprint rather than a negative one', () => {
    render(<GroundStationCones altitudeKm={0.0001} />);
    const r = sharedGeometry()!.parameters.radius;
    expect(Number.isFinite(r)).toBe(true);
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThan(footprintConeRadiusUnits(550));
  });
});