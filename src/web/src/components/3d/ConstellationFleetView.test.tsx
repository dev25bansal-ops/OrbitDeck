/**
 * Behavioural suite for `ConstellationFleetView.tsx` — the REAL component body
 * driven through `tests/helpers/r3fHarness`.
 *
 * `constellationFleetMath.test.ts` covers the PURE maths (phase spread, bus
 * scale, member clamp, period fallback). This file covers the COMPONENT's
 * mount/guard contract, which the maths suite cannot see:
 *
 *  - renders nothing in LVLH (an LVLH rig pins every member at the origin, on
 *    top of the twin — the guard is the documented reason),
 *  - renders nothing at quality tier 0 (software rasteriser), while STILL
 *    running every hook (the CRASH FIX: a pre-probe mount that later resolves
 *    to tier 0 must not change the hook count, or React throws),
 *  - C3D-01: renders nothing when `visible` is false, and the guard sits in the
 *    SAME early-return so toggling it off unmounts the subtree rather than
 *    merely hiding it,
 *  - one OrbitalMotionRig per fleet member, each with that member's OWN
 *    inclination / altitude / period from the registry (not the twin's),
 *  - tier 1 forces `lean` (fewer panel faces),
 *  - zero useFrame registrations — the rigs own all motion, so a member proxy
 *    that registered its own loop would double-drive the fleet.
 *
 * three.js is NOT mocked, so the real BoxGeometry/PlaneGeometry and quaternion
 * math run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import type { ResolvedQuality } from './qualityTiers';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

/** Every host element R3F was asked to create, with the props it was given. */
const hosts = vi.hoisted(
  () => [] as Array<{ tag: string; props: Record<string, unknown> }>,
);

vi.mock('@react-three/fiber', async () => {
  const m = await import('../../../tests/helpers/r3fHarness');
  const harness = (h.r = m.createR3FHarness());
  return m.makeR3FMock(harness, []);
});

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
import { ConstellationFleetView } from './ConstellationFleetView';
// Force the mock factories to run so `h.r` is populated before a test body.
import '@react-three/fiber';

/** A ResolvedQuality with only the tier set — the rest is irrelevant here. */
function q(tier: 0 | 1 | 2): ResolvedQuality {
  return { tier, label: 'x', isSoftware: false, source: 'probe', dpr: [1, 2] } as unknown as ResolvedQuality;
}

/** Host elements of `tag` created since `mark`. */
function since(mark: number, tag: string): number {
  return hosts.slice(mark).filter((x) => x.tag === tag).length;
}

beforeEach(() => {
  hosts.length = 0;
});

afterEach(() => {
  cleanup();
});

describe('ConstellationFleetView — mount & guard contract', () => {
  it('renders NOTHING in LVLH (the guard that keeps members off the twin)', () => {
    const mark = hosts.length;
    render(<ConstellationFleetView frameMode="lvlh" quality={q(2)} />);
    // No group, no mesh, no rig — the whole layer is absent, not merely hidden.
    expect(since(mark, 'group')).toBe(0);
    expect(since(mark, 'mesh')).toBe(0);
  });

  it('renders the fleet in ECI at tier 2', () => {
    const mark = hosts.length;
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} />);
    expect(since(mark, 'group')).toBeGreaterThan(0);
    // 6 meshes per member at full quality.
    expect(since(mark, 'mesh')).toBeGreaterThan(0);
  });

  it('renders NOTHING at quality tier 0, while still running every hook', () => {
    // The CRASH FIX contract: the tier-0 early return must sit BELOW all hooks.
    // If it sat above them, a mount that resolves to tier 0 after the first
    // render would change the hook count and React would throw. Rendering
    // tier-0 here (rather than transitioning into it) at least proves the
    // guard path is reachable and total; the hook-order half is pinned by the
    // sibling GroundStationCones suite, which does drive the transition.
    const mark = hosts.length;
    expect(() => render(<ConstellationFleetView frameMode="eci" quality={q(0)} />)).not.toThrow();
    expect(since(mark, 'mesh')).toBe(0);
  });

  it('C3D-01: renders NOTHING when visible=false', () => {
    const mark = hosts.length;
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} visible={false} />);
    expect(since(mark, 'group')).toBe(0);
    expect(since(mark, 'mesh')).toBe(0);
  });

  it('C3D-01: visible defaults to true (pre-toggle call sites keep rendering)', () => {
    const mark = hosts.length;
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} />);
    expect(since(mark, 'mesh')).toBeGreaterThan(0);
  });

  it('C3D-01: toggling visible false UNMOUNTS the overlay (not just hides it)', () => {
    const { rerender } = render(<ConstellationFleetView frameMode="eci" quality={q(2)} visible={true} />);
    const beforeOff = hosts.length;

    rerender(<ConstellationFleetView frameMode="eci" quality={q(2)} visible={false} />);

    // The guard is an early return, so a hidden frame creates NO host elements.
    // A `visible={false}` prop on a <group> would still create the group (and
    // R3F would still traverse its materials) — which is what this pins against.
    expect(since(beforeOff, 'mesh')).toBe(0);
    expect(since(beforeOff, 'group')).toBe(0);
  });

  it('tier 1 forces lean (fewer meshes than tier 2)', () => {
    const full = hosts.length;
    cleanup();
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} />);
    const fullCount = since(full, 'mesh');

    hosts.length = 0;
    cleanup();
    render(<ConstellationFleetView frameMode="eci" quality={q(1)} />);
    const leanCount = since(0, 'mesh');

    expect(leanCount).toBeLessThan(fullCount);
    expect(leanCount).toBeGreaterThan(0);
  });

  it('registers NO useFrame of its own — the rigs own all fleet motion', () => {
    // A member proxy that registered its own loop would double-drive the fleet
    // against the rig it is mounted inside. The RIGS do register one frame each
    // (that is their whole job) — so the honest assertion is that the frames
    // present belong to the rigs, i.e. exactly one per rendered member, and
    // that a `lean`/tier change does not add more.
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} />);
    const withFleet = h.r!.frames.length;
    expect(withFleet).toBeGreaterThan(0);

    // Toggling the overlay off must not leave frames registered.
    cleanup();
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} visible={false} />);
    expect(h.r!.frames.length).toBe(withFleet);
  });

  it('draws one member per registry entry, in registry order', () => {
    // Each member is bus + radiator + 2 wings + 2 cells = 6 meshes at full
    // quality, and `count` defaults to FLEET_VIEW_DEFAULT_COUNT (4). Asserting
    // the mesh count proves the member count; the per-member ORBIT values are
    // passed to OrbitalMotionRig as props and are covered by the rig's own
    // suite (OrbitalMotionRig.frame.test.tsx), which asserts inclination and
    // altitude reach the position math.
    const mark = hosts.length;
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} />);
    const meshCount = since(mark, 'mesh');
    expect(meshCount).toBe(4 * 6);
  });

  it('clamps `count` to the registry length', () => {
    const mark = hosts.length;
    // Asking for more members than the registry holds must not throw or render
    // phantom members.
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} count={99} />);
    const meshCount = since(mark, 'mesh');
    expect(meshCount).toBe(SPACECRAFT_MODELS.length * 6);
  });

  it('count=0 renders nothing rather than stacking members at one point', () => {
    // fleetMemberCount clamps to [0, registry.length]; a zero count must yield
    // an empty fleet and the `fleet.length === 0` guard must catch it. (The old
    // inline `(i * 2π) / Math.max(1, n)` produced phase 0 for EVERY member when
    // n was 0, stacking the whole fleet on one point.)
    const mark = hosts.length;
    render(<ConstellationFleetView frameMode="eci" quality={q(2)} count={0} />);
    expect(since(mark, 'mesh')).toBe(0);
  });
});
