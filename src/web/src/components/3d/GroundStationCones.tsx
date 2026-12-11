import React, { useMemo, useEffect } from 'react';
import * as THREE from 'three';
import { GROUND_STATIONS, type GroundStation } from '../../data/groundStations';
import {
  COLOR_SKY_BLUE,
  COLOR_NAVY_INDIGO,
  SCENE_EARTH_RADIUS,
} from './tuning';
import type { ResolvedQuality } from './qualityTiers';
// W59: the footprint GEOMETRY (horizon law, footprint radius, the folder's single
// lat/lon → scene-vector site) and the documented default altitude moved to a sibling
// `.ts` module so this component module exports only components — Fast Refresh
// (`react/only-export-components`) cannot hot-reload a file that mixes the two.
// Pure maths, zero React; code moved verbatim.
import {
  DEFAULT_CONE_ALTITUDE_KM,
  latLonToSceneVec3,
  minElevationCentralAngleRad,
} from './groundStationConeGeometry';
// W59 CORRECTION: the four geometry symbols were also re-exported here so
// `GroundStationBeams.tsx` and `tests/unit/groundStationCones.test.ts` could
// keep their old import paths; a re-export re-triggers the rule rather than
// silencing it, so both now import from `groundStationConeGeometry` directly.

/**
 * C05 — Ground-station footprint cones on the 3D globe.
 *
 * Renders one translucent spherical-cap patch ("footprint cone" base — the
 * station's minimum-elevation visibility circle projected onto the globe
 * surface) per station in the static M05a registry
 * (src/web/data/groundStations.ts). Each cap is sized from altitude +
 * min-elevation geometry:
 *
 *     sinEl = (rs·cos(psi) − Re) / rho,
 *     rho²  = rs² + Re² − 2·rs·Re·cos(psi)     (rs = Re + h)
 *
 * solved for the Earth central angle psi at the station's
 * `minElevationDeg` (see `minElevationCentralAngleRad` in
 * groundStationConeGeometry.ts; the forward
 * form of this law is `orbitalGeometry.lookAngles`,
 * src/utils/orbitalGeometry.ts:70). The cap geometry is a
 * `SphereGeometry(R·1.002, w, h, 0, 2π, 0, psi)` slice (three.js orders its
 * parameters azimuth `phi*` then polar `theta*`, so the polar extent lands in
 * `parameters.thetaLength`) whose +Y pole is
 * oriented onto the station's radial normal, centred at the globe centre,
 * so the patch hugs the sphere instead of floating at the limb the way the
 * previous flat tangent `CircleGeometry` did (its rim sat
 * ≈ R(1/cos(psi) − 1) ≈ 2.7 units above the surface at 550 km).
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
 *  - All positions/quaternions and the shared cap geometry are built in
 *    useMemo; there is NO useFrame here at all — the footprints are static
 *    per (station set, altitude, tier).
 *  - The shared geometry is disposed on unmount / rebuild; per-mesh
 *    materials are JSX-owned and released by R3F automatically.
 *  - Quality tier 0 ("safe") skips the layer entirely; tier 1 ("reduced")
 *    halves the cap segment count.
 *  - Zero new npm dependencies.
 */

/* W59: DEFAULT_CONE_ALTITUDE_KM, footprintConeRadiusUnits and
 * latLonToSceneVec3 moved verbatim to ./groundStationConeGeometry — see the import block
 * above. Nothing below this line changed. */

/** Precomputed per-station placement data (built once per altitude change). */
interface ConePlacement {
  station: GroundStation;
  /** Cap pole surface point (the station, lifted slightly off the globe); the orientation source for the mesh quaternion. */
  position: [number, number, number];
  /** Quaternion orienting +Y (the sphere-cap pole axis) along the surface normal. */
  quaternion: [number, number, number, number];
  isDsn: boolean;
}

function buildPlacements(radius: number): ConePlacement[] {
  const surfaceR = radius * 1.002; // slight lift above the textured sphere
  return GROUND_STATIONS.map((station) => {
    const pos = latLonToSceneVec3(station.latDeg, station.lonDeg, surfaceR);
    // Rotate the cap's +Y pole onto the radial surface normal.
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
  // Height segments for the cap's polar sweep: a few rings are enough for a
  // translucent surface patch (the cap follows the sphere exactly at the rim;
  // interior rings only soften shading, and the material is basic/unlit).
  const polarSegments = Math.max(2, Math.round(segments / 8));
  // Honesty: no altitude in the twin state -> documented static default.
  const altKm =
    typeof altitudeKm === 'number' && Number.isFinite(altitudeKm) && altitudeKm > 0
      ? altitudeKm
      : DEFAULT_CONE_ALTITUDE_KM;

  // Real visibility footprint per station: the central angle at which a
  // satellite at `altKm` sits at that station's `minElevationDeg`. Every
  // station in the current registry uses 5°, but the per-station value is
  // honoured so a future station with a different mask draws its own cap;
  // stations sharing (altKm, minElevationDeg) share one geometry (see below).
  const stationHalfAngles = useMemo(() => {
    const byMinElevation = new Map<number, number>();
    for (const station of GROUND_STATIONS) {
      if (!byMinElevation.has(station.minElevationDeg)) {
        byMinElevation.set(
          station.minElevationDeg,
          minElevationCentralAngleRad(altKm, station.minElevationDeg),
        );
      }
    }
    return byMinElevation;
  }, [altKm]);

  const placements = useMemo(() => buildPlacements(SCENE_EARTH_RADIUS), []);

  // Spherical-cap footprints: one shared SphereGeometry slice per distinct
  // (min-elevation) value, centred at the globe centre with its +Y pole
  // rotated onto each station's radial normal by `buildPlacements`'s
  // quaternion. The mesh sits AT the globe centre (position [0,0,0]): the
  // slice is drawn on a sphere of the lifted radius around the origin, so
  // the quaternion alone places the pole over the station — placing the mesh
  // at the surface point as well would double-offset the cap and halve the
  // rim's central angle (the pole offset is NOT orthogonal to the slice
  // radius except at theta=0).
  const capGeometries = useMemo(() => {
    if (tier0) return null;
    const map = new Map<number, THREE.SphereGeometry>();
    for (const [minElevationDeg, halfAngle] of stationHalfAngles) {
      map.set(
        minElevationDeg,
        new THREE.SphereGeometry(
          SCENE_EARTH_RADIUS * 1.002,
          segments,
          polarSegments,
          0,
          Math.PI * 2,
          0,
          Math.max(0, halfAngle),
        ),
      );
    }
    return map;
  }, [stationHalfAngles, segments, polarSegments, tier0]);
  useEffect(
    () => () => capGeometries?.forEach((g) => g.dispose()),
    [capGeometries],
  );

  // Guard AFTER the hooks (see CRASH FIX note above); the `!capGeometries`
  // half keeps TS narrowing `geometry={...}` non-null below.
  if (tier0 || !capGeometries) return null;

  // LOCAL frame: the caller wraps this component in a group placed at
  // EARTH_GROUP_POSITION and synced to the Earth's live orientation, so
  // the footprint caps ride the rotating globe (they are geographic
  // features — they must spin with the geography, not sit inertially
  // fixed while the Earth turns under them). GroundStationBeams shares
  // this exact wrapper (audit 4.2).
  //
  // Audit 2.1(f) — z-fight tuning during tier transitions:
  //  * renderOrder = DISC_RENDER_ORDER (1) lifts the caps above every
  //    transparent surface with the default order 0 — during a tier switch
  //    the 24-segment caps and the cloud-sphere remnant (scale 1.008,
  //    depthWrite off) sit close enough in depth that three's distance-sorted
  //    transparent pass flips between them frame to frame. An explicit order
  //    makes the composite deterministic (CommandEchoLayer's rings use 10).
  //  * depthTest stays TRUE (stated explicitly here so it is a reviewed
  //    decision, not an accident): the caps must still be occluded by the
  //    opaque globe — depthTest=false would paint far-side cones straight
  //    through the planet. depthWrite stays false (nothing the cap draws
  //    should hide later transparent layers).
  // The existing disposal effect and the frame-free contract are untouched.
  return (
    <group>
      {placements.map((p) => (
        <mesh
          key={p.station.id}
          position={[0, 0, 0]}
          quaternion={p.quaternion}
          geometry={capGeometries.get(p.station.minElevationDeg)!}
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
