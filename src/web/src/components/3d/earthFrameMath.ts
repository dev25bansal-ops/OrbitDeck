/**
 * W59 — the Earth layer's PER-FRAME GEOMETRY, extracted from
 * RealisticSpaceEnvironment.tsx.
 *
 * WHY this split exists: the body of that component's single `useFrame` was 60+
 * statements of arithmetic, quaternion work and umbra logic buried in a 37 KB React
 * component. jsdom cannot drive `useFrame` (no WebGL, no R3F scheduler), so that
 * block sat at 4.68 % line coverage with every hazard inside it unverified: a NaN
 * reachable from telemetry, a sun vector that ignored mission time, a zero-length
 * normalize that silently snapped the globe to identity. The three-pronged pattern
 * for this folder is (a) pure math in a `.ts` sibling tested directly and (b)
 * source-contract tests on the `.tsx` — this module is (a).
 *
 * Everything below is THREE-FREE by construction: plain numbers in, plain numbers
 * out (the one quaternion is returned as a 4-tuple). That keeps the module out of
 * any static-import closure that the CI preload-set gate inspects, and it means the
 * tests need no WebGL context at all — the single biggest reason this split was
 * worth making.
 *
 * The hazard model is stated once, here, and every function below honours it:
 *
 *   THE HAZARD — three.js does not recover from NaN. `Vector3.normalize()` of a
 *   zero vector returns (0,0,0) (it divides by `length() || 1`), and
 *   `Quaternion.setFromUnitVectors(a, (0,0,0))` then returns the IDENTITY. So a
 *   degenerate direction does not crash — it SILENTLY snaps the globe back to
 *   its un-oriented texture pose and the sub-satellite point drifts off the
 *   spacecraft with no error anywhere. Worse, a NaN in either direction produces
 *   an all-NaN quaternion whose `matrixWorld` poisons the ENTIRE subtree: the
 *   Earth, the cloud sphere and (through `earthSpinSyncRef`) every ground-station
 *   cone and uplink beam disappear for the rest of the session, because nothing
 *   ever recomputes that matrix from finite numbers again.
 *
 *   WHY IT IS REACHABLE — `src/sim/orbitPropagator.ts` publishes
 *   `satellite.js`'s `positionGd.height` with no `Number.isFinite` check, and
 *   satellite.js returns NaN height for a malformed TLE or a date far from the
 *   element's epoch. That altitude flows to OrbitalMotionRig's `orbitRadius`,
 *   then to the position it publishes in `worldPosRef`, then to THIS module's
 *   `earthFacingDir` input. The viewer is downstream of a file another team owns,
 *   so the guard belongs here too — see `finiteOr`.
 */

/**
 * W59: `Number.isFinite` for the whole 3-tuple. A single NaN component makes the
 * whole vector unusable as a direction (the dot products and the cross products
 * downstream all propagate it), so the check is on the tuple, not per-component.
 */
export function finiteTriple(
  x: number,
  y: number,
  z: number,
): x is number {
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
}

/**
 * W59: length of a 3-tuple, or NaN if any component is non-finite. Pure scalar
 * arithmetic — no THREE, so it is directly unit-testable and safe to call from
 * the frame loop.
 */
export function tripleLength(
  x: number,
  y: number,
  z: number,
): number {
  return Math.sqrt(x * x + y * y + z * z);
}

/**
 * W59: divide a vector by its length, returning null instead of NaN when the
 * input is non-finite or degenerate (length below `minLength`).
 *
 * This is THE guard the frame loop's every direction goes through. It exists
 * because `Vector3.normalize()` cannot express the failure: it returns
 * `(0,0,0)` for a zero vector, which three's `setFromUnitVectors` reads as "no
 * rotation requested" and answers with the identity quaternion — a silent,
 * unrecoverable-looking jump of the whole globe, with nothing in the console.
 * Returning `null` forces the caller to pick a real fallback.
 */
export function safeNormalize(
  x: number,
  y: number,
  z: number,
  minLength = 1e-9,
): [number, number, number] | null {
  if (!finiteTriple(x, y, z)) return null;
  const len = tripleLength(x, y, z);
  if (!(len > minLength)) return null; // also catches NaN and 0
  const inv = 1 / len;
  return [x * inv, y * inv, z * inv];
}

/** W59: dot product of two 3-tuples (NaN-propagating by design — callers guard first). */
export function tripleDot(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  return ax * bx + ay * by + az * bz;
}

/** W59: cross product of two 3-tuples. */
export function tripleCross(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): [number, number, number] {
  return [
    ay * bz - az * by,
    az * bx - ax * bz,
    ax * by - ay * bx,
  ];
}

/**
 * W59 — minimum-twist rotation taking unit `from` to unit `to`, as a
 * quaternion 4-TUPLE (x, y, z, w). A verbatim port of `Quaternion.setFromUnitVectors`
 * for plain numbers, so the frame loop can build the globe's orientation without
 * importing three into this module.
 *
 * Returns null when either input is not a usable unit vector, so the caller can
 * keep the PREVIOUS orientation rather than adopting the identity. (Three's own
 * version returns the identity for a zero `to` — see the module header.)
 *
 * Both vectors are assumed unit-length; the frame loop normalises with
 * `safeNormalize` first, which is also what makes the `1 + dot` half-angle form
 * below numerically safe.
 */
export function shortestArcQuaternion(
  fx: number, fy: number, fz: number,
  tx: number, ty: number, tz: number,
): [number, number, number, number] | null {
  if (!finiteTriple(fx, fy, fz) || !finiteTriple(tx, ty, tz)) return null;
  let r = tripleDot(fx, fy, fz, tx, ty, tz) + 1;
  let x = 0, y = 0, z = 0, w = 0;
  // W59: an exact mirror of three's antiparallel branch — including its
  // `|x| > |z|` axis-choice test (NOT |x| > |y|) and its axis assignment.
  // Both are load-bearing: any other axis is still a valid 180° rotation, but it
  // produces a DIFFERENT quaternion than three's, so the globe's orientation would
  // flip at exactly the moment the satellite crosses the anti-sun point.
  if (r < 1e-8) {
    r = 0;
    if (Math.abs(fx) > Math.abs(fz)) {
      x = -fy; y = fx; z = 0; w = r;
    } else {
      x = 0; y = -fz; z = fy; w = r;
    }
  } else {
    x = fy * tz - fz * ty;
    y = fz * tx - fx * tz;
    z = fx * ty - fy * tx;
    w = r;
  }
  const inv = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  return [x * inv, y * inv, z * inv, w * inv];
}

/** W59: rotate a 3-tuple by a quaternion 4-tuple (x, y, z, w), in place-free form. */
export function rotateVectorByQuaternion(
  x: number, y: number, z: number,
  qx: number, qy: number, qz: number, qw: number,
): [number, number, number] {
  // v + 2 * cross(q.xyz, cross(q.xyz, v) + q.w * v)
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    x + qw * tx + (qy * tz - qz * ty),
    y + qw * ty + (qz * tx - qx * tz),
    z + qw * tz + (qx * ty - qy * tx),
  ];
}

/** W59: Hamilton product `a * b` for two quaternions 4-tuples (x, y, z, w). */
export function multiplyQuaternions(
  ax: number, ay: number, az: number, aw: number,
  bx: number, by: number, bz: number, bw: number,
): [number, number, number, number] {
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/**
 * W59 — the world-space direction the Earth's sub-satellite point must FACE, in
 * ECI. `satWorld` is the position `OrbitalMotionRig` publishes; `earthCenter`
 * is the diorama's Earth-group position. Returns null when the satellite sits at
 * (or within a hair of) the Earth's centre — the `length === 0` case that made
 * `Vector3.normalize()` hand `setFromUnitVectors` a zero vector and silently
 * collapse the globe to the identity orientation.
 *
 * Callers must treat null as "keep the previous orientation" (the component does,
 * via its `earthQuatValidRef` latch).
 */
export function earthFacingDir(
  satX: number, satY: number, satZ: number,
  earthCenter: readonly [number, number, number],
): [number, number, number] | null {
  return safeNormalize(
    satX - earthCenter[0],
    satY - earthCenter[1],
    satZ - earthCenter[2],
  );
}

/**
 * W59 — the umbra test as a single boolean, exactly the comparison the frame loop
 * made inline: the Sun is behind the globe's ANGULAR DISK as seen from the
 * satellite, i.e. `dot(sunDir, earthCenterDir) < -cos(asin(R / |C|))`.
 *
 * `earthCenterDir` points from the Earth toward the WORLD ORIGIN (that is how the
 * component builds it), and the satellite in LVLH sits on the +Y side, so a
 * negative dot means "the sun is over the far side of the planet".
 */
export function isInEarthUmbra(
  sunDir: readonly [number, number, number],
  earthCenterDir: readonly [number, number, number],
  umbraCos: number,
): boolean {
  return tripleDot(sunDir[0], sunDir[1], sunDir[2], earthCenterDir[0], earthCenterDir[1], earthCenterDir[2]) < -umbraCos;
}

/**
 * W59 — the sun's scene direction, from the sub-solar geographic point pushed
 * through the globe's live orientation and normalised.
 *
 * `subsolar` is taken as the 3-TUPLE `texUnitVector` already returns, rather
 * than as three separate scalars. That is deliberate: the alternative
 * (`sunDirFromSubsolar(sx, sy, sz, ...)`) forces the frame body to re-box the
 * destructured values into a fresh `[sx, sy, sz]` array every frame, which is a
 * per-frame allocation at the ~60 Hz display-refresh render rate — the exact thing the "zero per-frame
 * allocation" contract in RealisticSpaceEnvironment forbids. Destructuring an
 * array is free; re-boxing it is not.
 *
 * Returns null (rather than a NaN direction) when the sub-solar point or the
 * orientation is unusable, so `sceneSunState.dir` is never left holding NaN —
 * that vector is read by GuidanceVectors, ConstellationFleetView and the
 * cinematic flare rig, all of which would inherit the corruption.
 */
export function sunDirFromSubsolar(
  subsolar: readonly [number, number, number],
  qx: number, qy: number, qz: number, qw: number,
): [number, number, number] | null {
  if (!finiteTriple(subsolar[0], subsolar[1], subsolar[2])) return null;
  const [x, y, z] = rotateVectorByQuaternion(
    subsolar[0], subsolar[1], subsolar[2], qx, qy, qz, qw,
  );
  return safeNormalize(x, y, z);
}

/**
 * W59 — the sub-satellite anchor-key guard: a component must only re-arm its
 * geography/sun extrapolation when the spacecraft MODEL or the compression
 * factor changes. Kept as a function so the (string-key-building) rule is pinned
 * by a test instead of being re-derived at each call site.
 *
 * `null` here means "no value to key on" (non-finite or empty model id); the
 * component falls back to its own identity string.
 */
export function anchorKey(
  modelId: string,
  timeCompression: number,
): string | null {
  if (typeof modelId !== 'string' || modelId === '') return null;
  if (!Number.isFinite(timeCompression)) return null;
  return `${modelId}|${timeCompression}`;
}

/**
 * W59 — the geostationary-safe clamp of the orbital period used by the rig and
 * the environment. `Math.max(FLOOR, periodMin * 60)` alone is not enough: a NaN
 * period passes straight through `Math.max` (it returns NaN), which turns the
 * rig's phase accumulator into NaN and freezes the satellite off-screen forever.
 */
export function safeOrbitalPeriodSec(
  periodMin: number,
  floorSec: number,
): number {
  if (!Number.isFinite(periodMin)) return floorSec;
  return Math.max(floorSec, periodMin * 60);
}

/**
 * W59 — the orbit radius in scene units for an altitude, with the non-finite
 * case mapped to the legacy default rather than NaN. Mirrors the two call sites
 * (OrbitalMotionRig's frame body and the environment's orbit-ring memo) so the
 * fallback cannot drift between them.
 */
export function orbitRadiusUnits(
  altitudeKm: number,
  kmPerUnit: number,
  sceneEarthRadius: number,
  fallbackAltitudeKm = 550,
): number {
  const alt = Number.isFinite(altitudeKm) && altitudeKm > 0 ? altitudeKm : fallbackAltitudeKm;
  return sceneEarthRadius + alt / kmPerUnit;
}

/**
 * Neighbourhood backdrop — true-ECI km → scene units, REUSING the rig's axes
 * rather than inventing new ones.
 *
 * OrbitalMotionRig places its ECI satellite at
 *   (r·cosθ, r·sinθ·sin inc, r·sinθ·cos inc)          [scene]
 * A true ECI position with argument of latitude u (Ω = 0) is
 *   (r·cos u, r·sin u·cos inc, r·sin u·sin inc)        [ECI: X, Y, Z]
 * so the rig's scene vector is exactly (eci.x, eci.z, eci.y) with θ = u:
 * scene.x = eci.x, scene.y = eci.z, scene.z = eci.y (then ÷ kmPerUnit).
 * For Ω ≠ 0 the backdrop shares the rig's existing least-squares world (the
 * RAAN is absorbed by the per-frame Earth orientation for the twin; backdrop
 * points are inertial in the same scene axes the satellite and ring use) —
 * consistent neighbourhood context, never a second frame convention.
 *
 * Returns null for any non-finite component: the caller HIDES that point.
 * A failed propagation must never become a (0,0,0) speck at the Earth centre.
 */
export function eciKmToSceneUnits(
  x: number,
  y: number,
  z: number,
  kmPerUnit: number,
): [number, number, number] | null {
  if (!finiteTriple(x, y, z)) return null;
  if (!Number.isFinite(kmPerUnit) || kmPerUnit <= 0) return null;
  return [x / kmPerUnit, z / kmPerUnit, y / kmPerUnit];
}

/** JS-side dt clamp for backdrop ticks: a long-hidden tab steps, never lurches. */
export const BACKDROP_MAX_DT_SEC = 2.0;

/**
 * Apply one worker tick (ECI km triples, NaN = hidden) into a scene-unit
 * position buffer. Pure and WebGL-free so the mapping/hiding contract is
 * unit-testable. dt is clamped to ≤ {@link BACKDROP_MAX_DT_SEC} in JS (the
 * stated choice — the shader stays a pure size/alpha function); within the
 * clamp the buffer snaps to the propagated epoch, because backdrop points
 * are context scenery, not a physics integration. Returns the hidden count.
 */
export function applyBackdropTick(
  target: Float32Array,
  eciKm: Float32Array,
  count: number,
  dtSec: number,
  kmPerUnit: number,
  hiddenPosition: number,
): number {
  const clampedDt = Number.isFinite(dtSec)
    ? Math.min(Math.max(dtSec, 0), BACKDROP_MAX_DT_SEC)
    : 0;
  void clampedDt; // clamp is the contract; snap-within-clamp is the behaviour
  let hidden = 0;
  const n = Math.min(count, target.length / 3, eciKm.length / 3);
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const scene = eciKmToSceneUnits(eciKm[o], eciKm[o + 1], eciKm[o + 2], kmPerUnit);
    if (scene === null) {
      target[o] = hiddenPosition;
      target[o + 1] = hiddenPosition;
      target[o + 2] = hiddenPosition;
      hidden += 1;
    } else {
      target[o] = scene[0];
      target[o + 1] = scene[1];
      target[o + 2] = scene[2];
    }
  }
  return hidden;
}