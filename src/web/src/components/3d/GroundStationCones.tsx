import React, { useMemo, useEffect } from 'react';
import * as THREE from 'three';
import { GROUND_STATIONS, type GroundStation } from '../../data/groundStations';
import {
  EARTH_RADIUS_KM,
  SCENE_EARTH_RADIUS,
  COLOR_SKY_BLUE,
  COLOR_NAVY_INDIGO,
} from './tuning';
import { texUnitVector } from '../../utils/sunGeometry';
import type { ResolvedQuality } from './qualityTiers';

/**
 * C05 — Ground-station footprint cones on the 3D globe.
 *
 * Renders one translucent disc ("footprint cone" base — the zero-elevation
 * visibility circle projected onto the globe surface) per station in the
 * static M05a registry (src/web/data/groundStations.ts). Discs are sized by
 * horizon geometry: the Earth central angle of the horizon for a circular
 * orbit at the twin's current altitude,
 *
 *     psi = acos(Re / (Re + h))            [radians]
 *     footprint arc on the scene globe    = psi * SCENE_EARTH_RADIUS
 *
 * Honesty note: when the twin state carries no altitude the component falls
 * back to DEFAULT_CONE_ALTITUDE_KM (550 km, a typical LEO) and the sizing is
 * STATIC — nothing in the UI claims live altitude-driven sizing.
 *
 * Colour encodes station role: DSN deep-space sites are indigo, all other
 * sites are sky blue (both from the shared tuning palette). Opacity is kept
 * low (<= 0.25) so the globe texture stays readable underneath.
 *
 * Performance contract:
 *  - All positions/quaternions and the shared disc geometry are built in
 *    useMemo; there is NO useFrame here at all — the footprints are static
 *    per (station set, altitude, tier).
 *  - The shared geometry is disposed on unmount / rebuild; per-mesh
 *    materials are JSX-owned and released by R3F automatically.
 *  - Quality tier 0 ("safe") skips the layer entirely; tier 1 ("reduced")
 *    halves the disc segment count.
 *  - Zero new npm dependencies.
 */

/** Documented fallback altitude (km) when the twin state has no altitude. */
export const DEFAULT_CONE_ALTITUDE_KM = 550;

/**
 * Pure: Earth central angle (radians) of the horizon for a circular orbit at
 * `altitudeKm`: psi = acos(Re / (Re + h)). Clamped so h <= 0 degrades to
 * psi = 0 (no footprint). Same horizon law as groundWallMath.ts
 * footprintCentralAngleDeg, expressed in radians.
 */
export function horizonCentralAngleRad(
  altitudeKm: number,
  earthRadiusKm: number = EARTH_RADIUS_KM,
): number {
  const r = earthRadiusKm + Math.max(0, altitudeKm);
  return Math.acos(Math.min(1, earthRadiusKm / r));
}

/**
 * Pure: footprint radius in SCENE units for the given altitude. The scene
 * globe has radius SCENE_EARTH_RADIUS (tuning.ts), so an angular footprint of
 * psi radians maps to an arc/chord disc of psi * SCENE_EARTH_RADIUS units.
 */
export function footprintConeRadiusUnits(
  altitudeKm: number,
  earthRadiusKm: number = EARTH_RADIUS_KM,
  sceneEarthRadius: number = SCENE_EARTH_RADIUS,
): number {
  return horizonCentralAngleRad(altitudeKm, earthRadiusKm) * sceneEarthRadius;
}

/**
 * Lat/lon (degrees) -> scene position, using the three.js SphereGeometry
 * equirectangular convention the Earth mesh is textured with.
 *
 * CONVENTION FIX (2026-09-21 "make it real" pass): the previous formula
 * (x = r·sinφ·sin(λ+180), z = r·sinφ·cos(λ+180)) put longitude 0 at −Z —
 * a 90° azimuth error against the actual geometry. Verified empirically
 * by sampling SphereGeometry vertices: uv(0.5,0.5) → (+X), north pole →
 * +Y, 90°E → −Z. The canonical mapping now lives in utils/sunGeometry
 * (texUnitVector, unit length) and this helper is just the radius scale.
 * Every 3D lat/lon consumer must go through this one helper — no second
 * conversion site is allowed in the 3d folder.
 */
export function latLonToSceneVec3(
  latDeg: number,
  lonDeg: number,
  radius: number = SCENE_EARTH_RADIUS,
): THREE.Vector3 {
  const [x, y, z] = texUnitVector(latDeg, lonDeg);
  return new THREE.Vector3(x * radius, y * radius, z * radius);
}

/** Precomputed per-station placement data (built once per altitude change). */
interface ConePlacement {
  station: GroundStation;
  /** Surface position, lifted slightly off the globe to avoid z-fighting. */
  position: [number, number, number];
  /** Quaternion orienting +Y (CircleGeometry's normal) along the surface normal. */
  quaternion: [number, number, number, number];
  isDsn: boolean;
}

function buildPlacements(radius: number): ConePlacement[] {
  const surfaceR = radius * 1.002; // slight lift above the textured sphere
  return GROUND_STATIONS.map((station) => {
    const pos = latLonToSceneVec3(station.latDeg, station.lonDeg, surfaceR);
    // Rotate the disc's +Y normal onto the radial surface normal.
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      pos.clone().normalize(),
    );
    return {
      station,
      position: [pos.x, pos.y, pos.z],
      quaternion: [q.x, q.y, q.z, q.w],
      isDsn: station.role === 'dsn',
    };
  });
}

const DSN_COLOR = COLOR_NAVY_INDIGO; // deep-space network sites
const OTHER_COLOR = COLOR_SKY_BLUE; // LEO/ISTRAC/backup sites
const DSN_OPACITY = 0.22;
const OTHER_OPACITY = 0.16;
/** Audit 2.1(f): explicit transparent-pass order — draws after default-order
 *  transparent surfaces (cloud sphere) and before GroundStationBeams (3) and
 *  the CommandEchoLayer rings (10), so tier-transition composites are stable. */
const DISC_RENDER_ORDER = 1;

export interface GroundStationConesProps {
  /** Twin-state altitude in km; undefined/null falls back to the documented 550 km default. */
  altitudeKm?: number | null;
  /** Resolved quality tier; tier 0 skips the layer, tier 1 halves segments. */
  quality?: ResolvedQuality | null;
}

export const GroundStationCones: React.FC<GroundStationConesProps> = ({
  altitudeKm,
  quality,
}) => {
  // Tier 0 ("safe" — software rasteriser) renders no cones at all.
  // CRASH FIX (audit): the tier-0 `return null` used to sit ABOVE the hooks.
  // The first render always runs with quality=null (the GPU probe has not
  // fired), so a probe that resolved tier 0 re-rendered the SAME instance
  // with fewer hooks → React threw "Rendered fewer hooks than expected" and
  // the ErrorBoundary replaced the entire 3D twin. Hook order must be
  // unconditional; the tier guard now sits below the hooks (and the disc
  // geometry is simply not allocated at tier 0).
  const tier0 = quality?.tier === 0;

  const segments = quality?.tier === 1 ? 24 : 48;
  // Honesty: no altitude in the twin state -> documented static default.
  const altKm =
    typeof altitudeKm === 'number' && Number.isFinite(altitudeKm) && altitudeKm > 0
      ? altitudeKm
      : DEFAULT_CONE_ALTITUDE_KM;

  const coneRadius = useMemo(
    () => footprintConeRadiusUnits(altKm),
    [altKm],
  );

  const placements = useMemo(() => buildPlacements(SCENE_EARTH_RADIUS), []);

  // One shared disc geometry for every station; disposed on unmount/rebuild.
  // null at tier 0 — the layer is skipped, but the hook still runs (order).
  const discGeometry = useMemo(
    () => (tier0 ? null : new THREE.CircleGeometry(coneRadius, segments)),
    [coneRadius, segments, tier0],
  );
  useEffect(() => () => discGeometry?.dispose(), [discGeometry]);

  // Guard AFTER the hooks (see CRASH FIX note above); the `!discGeometry`
  // half keeps TS narrowing `geometry={discGeometry}` non-null below.
  if (tier0 || !discGeometry) return null;

  // LOCAL frame: the caller wraps this component in a group placed at
  // EARTH_GROUP_POSITION and synced to the Earth's live orientation, so
  // the footprint discs ride the rotating globe (they are geographic
  // features — they must spin with the geography, not sit inertially
  // fixed while the Earth turns under them). GroundStationBeams shares
  // this exact wrapper (audit 4.2).
  //
  // Audit 2.1(f) — z-fight tuning during tier transitions:
  //  * renderOrder = DISC_RENDER_ORDER (1) lifts the discs above every
  //    transparent surface with the default order 0 — during a tier switch
  //    the 24-segment discs and the cloud-sphere remnant (scale 1.008,
  //    depthWrite off) sit close enough in depth that three's distance-sorted
  //    transparent pass flips between them frame to frame. An explicit order
  //    makes the composite deterministic (CommandEchoLayer's rings use 10).
  //  * depthTest stays TRUE (stated explicitly here so it is a reviewed
  //    decision, not an accident): the discs must still be occluded by the
  //    opaque globe — depthTest=false would paint far-side cones straight
  //    through the planet. depthWrite stays false (nothing the disc draws
  //    should hide later transparent layers).
  // The existing disposal effect and the frame-free contract are untouched.
  return (
    <group>
      {placements.map((p) => (
        <mesh
          key={p.station.id}
          position={p.position}
          quaternion={p.quaternion}
          geometry={discGeometry}
          renderOrder={DISC_RENDER_ORDER}
        >
          <meshBasicMaterial
            color={p.isDsn ? DSN_COLOR : OTHER_COLOR}
            transparent
            opacity={p.isDsn ? DSN_OPACITY : OTHER_OPACITY}
            side={THREE.DoubleSide}
            depthWrite={false}
            depthTest={true}
          />
        </mesh>
      ))}
    </group>
  );
};

export default GroundStationCones;
