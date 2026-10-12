/**
 * W59 — the sub-satellite-point → orbit-phase projection, extracted from
 * OrbitalMotionRig.tsx.
 *
 * WHY this split exists: `subSatellitePointToOrbitPhaseRad` was exported from a React
 * component module, so oxlint's `react(only-export-components)` rule (Vite Fast Refresh)
 * reported it and blocked clean hot-reload of the rig. It is a pure projection with no
 * React or R3F dependency, so it now lives in this `.ts` sibling.
 *
 * The audit 2.1(e) derivation comment moved with it VERBATIM — that comment is the
 * contract, and it records why this is exact on the rig's own ground track and a
 * least-squares compromise elsewhere.
 */
import * as THREE from 'three';
// Single lat/lon → unit-vector conversion site (GroundStationCones contract).
import { texUnitVector } from '../../utils/sunGeometry';

/**
 * Pure (audit 2.1(e)): map the twin's LIVE sub-satellite point to the rig's
 * argument-of-latitude theta. The rig parametrises its circular orbit as
 *
 *     û(θ) = (cos θ, sin θ·sin inc, sin θ·cos inc)      [orbit plane]
 *
 * and the sub-satellite direction in the globe's skin frame is
 * p̂ = texUnitVector(lat, lon) (same convention as
 * groundStationConeGeometry.latLonToSceneVec3, which wraps it). Projecting p̂ onto the plane spanned
 * by êx and ên = (0, sin inc, cos inc) gives the best-fit phase:
 *
 *     θ = atan2(p̂·ên, p̂·êx) = atan2(sin(inc)·p̂y + cos(inc)·p̂z, p̂x)
 *
 * Exact whenever the live point lies on the rig's Ω = 0 ground track (the
 * identity texLat = asin(sinθ·sin inc) recovers θ); everywhere else it is the
 * least-squares compromise — the real orbit's RAAN is absorbed by the
 * environment's per-frame Earth orientation, so the seed only needs to put
 * the satellite at a phase consistent with where the twin actually is.
 */
export function subSatellitePointToOrbitPhaseRad(
  latitudeDeg: number,
  longitudeDeg: number,
  inclinationDeg: number,
): number {
  const incRad = THREE.MathUtils.degToRad(inclinationDeg);
  const [gx, gy, gz] = texUnitVector(latitudeDeg, longitudeDeg);
  return Math.atan2(Math.sin(incRad) * gy + Math.cos(incRad) * gz, gx);
}