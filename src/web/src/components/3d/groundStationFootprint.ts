/**
 * W59 — the station-footprint INCLUSION PREDICATE, extracted from
 * GroundStationBeams.tsx.
 *
 * WHY this split exists: `isSubPointInStationFootprint` was exported from a React
 * component module, so oxlint's `react(only-export-components)` rule (Vite Fast Refresh)
 * reported it and blocked clean hot-reload of the layer. It is a pure dot-product test
 * against the SAME horizon law the cones use (`horizonCentralAngleRad`, imported from
 * groundStationConeGeometry — there is deliberately no second copy of that law in this
 * folder), so it now lives in this `.ts` sibling.
 *
 * It runs once per station per frame, which is why the no-acos hot path documented below
 * matters; that comment moved with the code VERBATIM.
 */
import * as THREE from 'three';
import { texUnitVector } from '../../utils/sunGeometry';

/**
 * Pure footprint-inclusion predicate (exported for the unit-test surface).
 * `stationUnit` is a unit vector on the globe (texUnitVector of the station's
 * lat/lon); returns true when the sub-satellite point (lat/lon) lies within
 * the station's horizon footprint of central angle `footprintCentralAngleRad`.
 * psi ≤ π/2 by the horizon law and cos is decreasing on [0, π], so inclusion
 * is cos(angle) ≥ cos(psi) — no acos needed in the hot path.
 */
export function isSubPointInStationFootprint(
  stationUnit: readonly [number, number, number],
  subLatDeg: number,
  subLonDeg: number,
  footprintCentralAngleRad: number,
): boolean {
  const [x, y, z] = texUnitVector(subLatDeg, subLonDeg);
  const dot = THREE.MathUtils.clamp(
    stationUnit[0] * x + stationUnit[1] * y + stationUnit[2] * z,
    -1,
    1,
  );
  return dot >= Math.cos(footprintCentralAngleRad);
}