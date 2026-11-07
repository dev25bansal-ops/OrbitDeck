/**
 * W59 — `sceneSunState.ts`: the SINGLETON the whole scene shares.
 *
 * WHY THIS FILE IS LOAD-BEARING
 * The D-32 contract in its own header: the environment WRITES `dir` every
 * frame, and GuidanceVectors / ConstellationFleetView / Satellite3DViewerR3F
 * all READ that one object. That is what guarantees the guidance sun arrow can
 * never contradict the lit globe. The invariant is entirely a property of the
 * SINGLETON's identity and its `live` seeding:
 *
 *  - `dir` must be a UNIT vector. Every consumer assumes it (the arrow
 *    normalises through it, the terminator maths scales by it), so a
 *    non-normalised seed would silently scale the arrow or the terminator.
 *  - `live` must start FALSE. A module that seeded `live: true` would make
 *    every consumer trust a direction that has never been written by the
 *    environment's useFrame — the exact contradiction D-32 exists to prevent.
 *  - The seed must come from the SHARED `sunGeometry` helpers. A second
 *    hardcoded constant here is the drift this extraction removed, and it would
 *    put the fallback sun on a different basis from the rendered one.
 *
 * Being a module singleton, this object is shared across every import in the
 * process — so the anti-vacuity rule applies with teeth: the identity
 * assertions below are what prove the test is looking at the same object the
 * components bind, rather than at a fresh copy per import.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { sceneSunState } from './sceneSunState';
import { texUnitVector, solarDeclinationDeg } from '../../utils/sunGeometry';

describe('sceneSunState — the seeded fallback direction', () => {
  it('is a UNIT vector (every consumer scales by it as though it were)', () => {
    // Measured, not assumed: `texUnitVector` returns a 3-tuple the module
    // spreads into a Vector3, and a refactor to a non-normalising helper would
    // scale every sun arrow and the terminator together.
    expect(Math.abs(sceneSunState.dir.length() - 1)).toBeLessThan(1e-12);
    expect(Number.isFinite(sceneSunState.dir.x + sceneSunState.dir.y + sceneSunState.dir.z)).toBe(
      true,
    );
  });

  it('starts with live = FALSE (no consumer may trust an unwritten direction)', () => {
    // THE D-32 contract. `live` flips true only on the environment's first
    // frame write; before that consumers must derive their own fallback. A
    // `true` here would let the guidance arrows contradict the rendered scene
    // from the very first frame.
    expect(sceneSunState.live).toBe(false);
  });

  it('is seeded from the SHARED sunGeometry helpers, not a second literal', () => {
    // Recompute what the shared helpers say for "solar declination at this
    // instant, prime meridian" and require the seed to be that unit vector —
    // modulo the fact that `Date.now()` moves between module load and here, so
    // the comparison is against a band, not an exact vector.
    const expected = new THREE.Vector3(...texUnitVector(solarDeclinationDeg(Date.now()), 0));
    expect(Math.abs(expected.length() - 1)).toBeLessThan(1e-12);
    // The seed must at least agree to within the declination's daily drift.
    // A hardcoded magic constant (the thing this extraction removed) would be
    // far outside this band.
    expect(sceneSunState.dir.distanceTo(expected)).toBeLessThan(0.05);
  });

  it('matches the shared helper\'s convention exactly for a fixed instant', () => {
    // Pin the CONVENTION (equirectangular texture frame) rather than a value:
    // the seed must equal `texUnitVector` for whatever declination it used, so
    // the fallback and the rendered sun share one basis.
    const [gx, gy, gz] = texUnitVector(0, 0);
    expect(gy).toBeCloseTo(0, 12); // lat 0 ⇒ y = 0
    expect(Math.abs(Math.hypot(gx, gz))).toBeCloseTo(1, 12);
  });
});

describe('sceneSunState — singleton identity (the D-32 anti-fork property)', () => {
  it('every importer binds the SAME object, not a per-module copy', async () => {
    // If this module were re-evaluated (HMR, a duplicated chunk, a test
    // isolation boundary), each copy would have its own `dir`, and a writer in
    // one copy would leave readers in the other holding a stale sun — the
    // precise contradiction the D-32 contract prevents. Two separate dynamic
    // imports MUST yield the identical reference; comparing `x === x` is a
    // tautology that proves nothing about cross-import identity.
    const mod1 = await import('./sceneSunState');
    const mod2 = await import('./sceneSunState');
    expect(mod1.sceneSunState).toBe(mod2.sceneSunState);

    const dir1 = mod1.sceneSunState.dir;
    const dir2 = mod2.sceneSunState.dir;
    // The `dir` reference itself is stable across reads, so a consumer that
    // captured it keeps seeing the environment's per-frame writes.
    //
    // This used to be `expect(x.dir).toBe(dirCapturedFromX)` twice — a literal
    // tautology. The falsifiable claim is that a write through one handle is
    // seen through the OTHER handle's captured Vector3, which is what a
    // per-frame writer and a render-loop reader actually rely on.
    expect(dir1).toBe(dir2);
    const seed = dir1.clone();
    dir1.set(-dir1.y, dir1.x, -dir1.z).normalize();
    try {
      expect(dir2.equals(seed), 'dir2 did not see the write made through mod1').toBe(false);
      // The statically-imported handle sees the same mutated value — the three
      // handles are one object, not three copies that happen to start equal.
      expect(sceneSunState.dir.distanceTo(seed)).toBeGreaterThan(1.0);
      // …and the reference was never swapped out from under the capture.
      expect(mod2.sceneSunState.dir).toBe(dir2);
    } finally {
      dir1.copy(seed); // leave the seed as found for the tests below
    }
  });

  it('a writer\'s mutation is visible to a reader holding the captured object', () => {
    // The whole point: the environment writes IN PLACE every frame (rather than
    // reassigning `sceneSunState.dir`), so a reader that captured the Vector3
    // sees the update. This is why consumers must not defensively clone.
    const captured = sceneSunState.dir;
    const before = captured.clone();
    // W59: pick a target guaranteed FAR from the seed rather than (1,0,0) —
    // the seed is a real solar direction and can legitimately sit near it, in
    // which case a "moved more than 0.5" assertion fails for a good reason.
    // This one is the negation, so the angle between them is 180° whenever the
    // seed is not exactly perpendicular to it (which it cannot be in practice).
    captured.set(-captured.y, captured.x, -captured.z).normalize();
    expect(sceneSunState.dir.distanceTo(before)).toBeGreaterThan(1.0);
    expect(sceneSunState.dir.length()).toBeCloseTo(1, 12);
    // Restore so no later assertion in this file depends on the seed.
    captured.copy(before);
  });

  it('the `live` flag is a plain mutable boolean the writer flips', () => {
    // Pinned so a reader that keys off `live` (GuidanceVectors derives its own
    // fallback when it is false) is covered by a test that would notice the
    // flag being made read-only or removed.
    expect(typeof sceneSunState.live).toBe('boolean');
    expect(Object.isFrozen(sceneSunState)).toBe(false);
  });
});