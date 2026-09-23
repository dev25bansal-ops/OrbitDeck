import React, { useMemo } from 'react';
import * as THREE from 'three';
import { OrbitalMotionRig } from './OrbitalMotionRig';
import type { FrameMode } from './OrbitalMotionRig';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import {
  EARTH_GROUP_POSITION,
  EARTH_RADIUS_KM,
  ORBIT_TIME_COMPRESSION_DEFAULT,
  COLOR_RW2_HOUSING_AMBER,
  COLOR_SLATE_HOUSING,
  COLOR_HEX_WHITE,
  COLOR_SOLAR_PANEL_EMISSIVE,
} from './tuning';
import type { ResolvedQuality } from './qualityTiers';

/**
 * 3D folder audit §4.1 — Fleet constellation view (ECI scene element).
 *
 * ECI mode renders one satellite; this mounts the rest of the fleet around
 * the same Earth. Per the catalog: `OrbitalMotionRig` is reused once per
 * fleet member with the member's OWN inclination / altitude / period from
 * the single fleet registry (`src/sim/spacecraftModels.ts`, read-only here),
 * and each member is a lightweight procedural proxy (bus + solar wings only,
 * no reaction wheels, no fault shaders, no per-frame loops of its own — the
 * rigs own all motion).
 *
 * Lighting contract ("sceneSunState-lit"): every proxy material is a shared
 * MeshStandardMaterial — a LIT material, so the proxies are illuminated by
 * the same sun directional light the environment drives from
 * `sceneSunState.dir` every frame (RealisticSpaceEnvironment.tsx:505-509).
 * No proxy re-derives the sun vector; there is exactly one sun in the scene
 * and the proxies inherit it.
 *
 * Phase offsets: the registry defines inclination/altitude/period per model
 * but carries NO phase column (and the TLE mean anomalies sit within ~10° of
 * each other, so they would stack the fleet on top of itself). Phases are
 * therefore DERIVED deterministically from the registry index — member i is
 * placed at phase i·2π/n — no Math.random, no Date.now, replay-safe.
 *
 * Phase mechanics (without editing the shared rig): the rig's phase
 * accumulator always starts at 0, so each rig is wrapped in an outer group
 * anchored at EARTH_GROUP_POSITION and rotated about the orbit plane's
 * normal by the member's phase; an inner group at −EARTH_GROUP_POSITION
 * un-translates the anchor. World position is then EGP + R_n(φ)·pos(θ),
 * i.e. pos(θ+φ) EXACTLY (rotating a circular orbit about its plane normal
 * maps θ → θ+φ). The body attitude picks up the same R_n(φ) premultiplication
 * (the rig authors its own rotation every frame); for near-polar orbits
 * n ≈ ŷ so the error is degrees at most, and for the 53° member it remains a
 * pure body-yaw offset on a ~1.5-unit proxy viewed at fleet distance —
 * cosmetically imperceptible by design.
 *
 * Perf / ownership contract:
 *  - One shared geometry set + one shared material set (4 materials,
 *    4 geometries) at module scope for ALL members: 6 draws per member
 *    (bus, radiator, 2 wing substrates, 2 panel faces) ≈ 4×6 draw calls,
 *    whichever count is requested. `lean` (or tier 1) drops the two panel
 *    faces → 4 draws per member.
 *  - NOTHING shared is ever disposed: module-level three objects attached
 *    via the `geometry`/`material` props are externally-owned from R3F's
 *    point of view (it only auto-disposes <primitive> children it built),
 *    same ownership pattern as GroundStationCones' shared disc
 *    (GroundStationCones.tsx:166-170) — unmount is therefore free: the
 *    rigs drop their groups and the shared geometry/material singletons
 *    stay warm for the next mount.
 *  - Tier 0 (safe / software rasteriser) renders nothing. All hooks run
 *    unconditionally so a pre-probe (quality=null) mount that later
 *    resolves to tier 0 cannot trip "fewer hooks than expected" — same
 *    CRASH FIX discipline documented in GroundStationCones.tsx:140-147.
 *  - Lazy-mountable: default export (plus named) for `React.lazy`; the only
 *    imports are already resident in the viewer bundle (rig, tuning, three).
 *
 * MOUNT CONTRACT (for the wiring agent):
 *  - Mount INSIDE the R3F canvas as a sibling of the twin's OrbitalMotionRig
 *    (same level as GroundStationCones), OUTSIDE any Earth-spin group.
 *  - Pass `frameMode={frameMode}`: the overlay is ECI-only — on 'lvlh' it
 *    returns null (an LVLH rig pins every member at the origin, on top of
 *    the twin) rather than stack the fleet on the main satellite.
 *  - Pass `quality={quality}` (the viewer's ResolvedQuality state) so tier 0
 *    skips the layer and tier 1 drops panel faces.
 *  - Pass `timeCompression={timeCompression}` so fleet members sweep at the
 *    same rate as the twin's rig.
 *  - `count` defaults to 4 (the four distinct fleet models the 2D fleet
 *    overview in src/components/fleet/ConstellationFleetView.tsx attaches
 *    console to); the 5th registry entry renders only with count=5.
 */

// ---------------------------------------------------------------------------
// SHARED GEOMETRY SET (module singletons — never disposed, see header)
// ---------------------------------------------------------------------------

/** Bus box authored at the DEFAULT class dims (1.4×1.3×1.8); per-model dims
 *  are applied by mesh scale (see busScaleFor below and SatelliteModel.tsx:484,
 *  which own the same three bus footprints). */
const PROXY_BUS_GEOMETRY = new THREE.BoxGeometry(1.4, 1.3, 1.8);

/** Solar wing substrate (yoke panel backer), both wings share it. */
const PROXY_WING_GEOMETRY = new THREE.BoxGeometry(2.1, 0.04, 1.3);

/** Solar cell face plane (normal +Z authored; rotated −X 90° in JSX so it
 *  faces +Y like the main model's panels). */
const PROXY_CELLS_GEOMETRY = new THREE.PlaneGeometry(2.0, 1.2);

/** Top radiator plate, same convention as above. */
const PROXY_RADIATOR_GEOMETRY = new THREE.PlaneGeometry(1.0, 1.5);

// ---------------------------------------------------------------------------
// SHARED MATERIAL SET (module singletons; static — never mutated per member)
// ---------------------------------------------------------------------------

/** Dark navy body colour for the cell face (no tuning token exists for this;
 *  named here to keep the material literal-free). */
const PROXY_CELLS_BODY_HEX = 0x101d3d;

/** Gold-Kapton-ish bus blanket (same palette token as the twin's bus). */
const PROXY_BUS_MATERIAL = new THREE.MeshStandardMaterial({
  color: COLOR_RW2_HOUSING_AMBER,
  metalness: 0.85,
  roughness: 0.3,
});

/** Dark structural wing substrate. */
const PROXY_WING_MATERIAL = new THREE.MeshStandardMaterial({
  color: COLOR_SLATE_HOUSING,
  metalness: 0.5,
  roughness: 0.45,
});

/** Solar cells — faint navy emissive so wings read against space without a
 *  power model (proxies carry no telemetry; this is presentation only). */
const PROXY_CELLS_MATERIAL = new THREE.MeshStandardMaterial({
  color: PROXY_CELLS_BODY_HEX,
  emissive: COLOR_SOLAR_PANEL_EMISSIVE,
  emissiveIntensity: 0.35,
  metalness: 0.9,
  roughness: 0.15,
  side: THREE.DoubleSide,
});

/** White radiator plate (top face, +Y). */
const PROXY_RADIATOR_MATERIAL = new THREE.MeshStandardMaterial({
  color: COLOR_HEX_WHITE,
  metalness: 0.98,
  roughness: 0.08,
});

// ---------------------------------------------------------------------------
// Per-model bus footprint (magic numbers named once, mirroring
// SatelliteModel.tsx:484 — the registry busTypes the twin UI also keys on)
// ---------------------------------------------------------------------------

/** Wing-arm X offset (bus center → wing center) in bus-local units. */
const PROXY_WING_OFFSET_X = 1.75;

/** Cell face lift above the substrate top face (0.02 + z-fight margin). */
const PROXY_CELLS_LIFT_Y = 0.025;

/** Radiator height above bus centre (inside the bus-scale group). */
const PROXY_RADIATOR_HEIGHT_Y = 0.68;

/** Panel-face plane tilt: −90° about X maps the authored +Z normal to +Y
 *  (sun-facing when the body is attitude-level), matching the procedural
 *  model's panel convention (SatelliteModel.tsx:547/573). */
const PROXY_FACE_TILT: [number, number, number] = [-Math.PI / 2, 0, 0];

/**
 * Bus dims per registry busType → scale of PROXY_BUS_GEOMETRY. Kept in
 * registry order; unknown busTypes fall back to the default-class footprint.
 * Values mirror SatelliteModel.tsx:484 exactly (Pixxel cube 1.1²×1.9,
 * OptoSAR 1.7×1.4×2.3, default 1.4×1.3×1.8).
 */
function busScaleFor(busType: string): [number, number, number] {
  switch (busType) {
    case 'Pixxel Firefly Class':
      return [1.1 / 1.4, 1.1 / 1.3, 1.9 / 1.8];
    case 'GalaxEye OptoSAR Class':
      return [1.7 / 1.4, 1.4 / 1.3, 2.3 / 1.8];
    default:
      return [1, 1, 1];
  }
}

/**
 * Quaternion that rotates the rig's orbit path by `phaseOffsetRad` along the
 * orbit: the rig's position law is
 *     pos(θ) = (r·cosθ, r·sinθ·sin i, r·sinθ·cos i)
 * whose plane normal is n = (0, −cos i, sin i). Rotating position vectors
 * about n by φ sends θ → θ+φ exactly (see header).
 */
function orbitPhaseQuaternion(
  inclinationDeg: number,
  phaseOffsetRad: number,
): [number, number, number, number] {
  const inc = THREE.MathUtils.degToRad(inclinationDeg);
  const normal = new THREE.Vector3(0, -Math.cos(inc), Math.sin(inc));
  const q = new THREE.Quaternion().setFromAxisAngle(normal, phaseOffsetRad);
  return [q.x, q.y, q.z, q.w];
}

/** Double-offset counter for the phase wrapper (see header). */
const NEG_EARTH_GROUP_POSITION: [number, number, number] = [
  -EARTH_GROUP_POSITION[0],
  -EARTH_GROUP_POSITION[1],
  -EARTH_GROUP_POSITION[2],
];

/** Default fleet size: the four distinct fleet models the 2D fleet overview
 *  (src/components/fleet/ConstellationFleetView.tsx) offers console attach
 *  for — registry entries 0..3. */
export const FLEET_VIEW_DEFAULT_COUNT = 4;

/** Earth standard gravitational parameter (km³/s²) for the period fallback. */
const EARTH_MU_KM3_S2 = 398600.4418;

/** Circular-orbit period (minutes) from altitude — physics fallback used
 *  only if a registry entry's optional `orbitalPeriodMin` is absent (the
 *  current registry always sets it; the type marks it optional). */
function circularOrbitPeriodMin(altitudeKm: number): number {
  const semiMajorKm = EARTH_RADIUS_KM + altitudeKm;
  const seconds = 2 * Math.PI * Math.sqrt(
    (semiMajorKm * semiMajorKm * semiMajorKm) / EARTH_MU_KM3_S2,
  );
  return seconds / 60;
}

export interface ConstellationFleetViewProps {
  /** Number of fleet members to draw, read in registry order from
   *  SPACECRAFT_MODELS. Clamped to [0, registry.length]. Default 4. */
  count?: number;
  /** Lean-feature flag: drops the two cell-face planes per member (4 draws
   *  instead of 6). Also implied by quality tier 1. */
  lean?: boolean;
  /** Resolved quality tier from the viewer's QualityContext state. Tier 0
   *  (safe / software rasteriser) unmounts the layer entirely; tier 1 forces
   *  lean. `null` = pre-probe first paint: render full (same precedent as
   *  GroundStationCones, which also renders under quality=null). */
  quality?: ResolvedQuality | null;
  /** Viewer frame mode. ECI-only overlay: on 'lvlh' renders nothing (an LVLH
   *  rig pins every member at the origin, on top of the twin). Default
   *  'eci'. */
  frameMode?: FrameMode;
  /** W101 orbit time compression, shared with the twin's rig so the fleet
   *  sweeps at the same visible rate. Default ORBIT_TIME_COMPRESSION_DEFAULT. */
  timeCompression?: number;
}

/** One fleet member: 6 (or 4 in lean mode) meshes drawn entirely from the
 *  module-level shared geometry/material set. Purely presentational — no
 *  state, no frame loop. */
const FleetMemberProxy = React.memo(function FleetMemberProxy({
  busType,
  lean,
}: {
  busType: string;
  lean: boolean;
}) {
  const busScale = busScaleFor(busType);
  return (
    <group name="FleetMemberProxy">
      {/* Bus + radiator share the bus footprint scale so the plate tracks
          bus-class dims. */}
      <group scale={busScale}>
        <mesh geometry={PROXY_BUS_GEOMETRY} material={PROXY_BUS_MATERIAL} />
        <mesh
          position={[0, PROXY_RADIATOR_HEIGHT_Y, 0]}
          rotation={PROXY_FACE_TILT}
          geometry={PROXY_RADIATOR_GEOMETRY}
          material={PROXY_RADIATOR_MATERIAL}
        />
      </group>
      {/* Port wing */}
      <mesh
        position={[-PROXY_WING_OFFSET_X, 0, 0]}
        geometry={PROXY_WING_GEOMETRY}
        material={PROXY_WING_MATERIAL}
      />
      {!lean && (
        <mesh
          position={[-PROXY_WING_OFFSET_X, PROXY_CELLS_LIFT_Y, 0]}
          rotation={PROXY_FACE_TILT}
          geometry={PROXY_CELLS_GEOMETRY}
          material={PROXY_CELLS_MATERIAL}
        />
      )}
      {/* Starboard wing */}
      <mesh
        position={[PROXY_WING_OFFSET_X, 0, 0]}
        geometry={PROXY_WING_GEOMETRY}
        material={PROXY_WING_MATERIAL}
      />
      {!lean && (
        <mesh
          position={[PROXY_WING_OFFSET_X, PROXY_CELLS_LIFT_Y, 0]}
          rotation={PROXY_FACE_TILT}
          geometry={PROXY_CELLS_GEOMETRY}
          material={PROXY_CELLS_MATERIAL}
        />
      )}
    </group>
  );
});

/**
 * ECI fleet constellation overlay (§4.1). See header for the full mount
 * contract and the phase/lighting/disposal mechanics.
 */
export const ConstellationFleetView: React.FC<ConstellationFleetViewProps> = ({
  count = FLEET_VIEW_DEFAULT_COUNT,
  lean = false,
  quality = null,
  frameMode = 'eci',
  timeCompression = ORBIT_TIME_COMPRESSION_DEFAULT,
}) => {
  // Hook discipline: ALL hooks before any early return (GroundStationCones
  // CRASH FIX — a quality=null first paint that later resolves tier 0 must
  // not change the hook count of a mounted instance).
  const tier = quality?.tier ?? 2;
  const tier0Hidden = tier === 0;
  const leanResolved = lean || tier === 1;

  // Fleet config: registry order, exactly `count` members, deterministic
  // phase spread (registry carries no phase column — see header).
  const fleet = useMemo(() => {
    const n = Math.floor(
      Math.max(0, Math.min(count, SPACECRAFT_MODELS.length)),
    );
    return SPACECRAFT_MODELS.slice(0, n).map((model, i) => ({
      model,
      // registry carry: period may be absent in the type — physics fallback.
      orbitalPeriodMin:
        model.orbitalPeriodMin ?? circularOrbitPeriodMin(model.orbitAltitudeKm),
      // Even phase spread: member i at phase i·2π/n radians.
      phaseQuaternion: orbitPhaseQuaternion(
        model.inclinationDeg,
        (i * Math.PI * 2) / Math.max(1, n),
      ),
    }));
  }, [count]);

  // Guards AFTER the hooks (see hook discipline above).
  if (tier0Hidden || frameMode !== 'eci' || fleet.length === 0) return null;

  return (
    <group name="ConstellationFleet">
      {fleet.map(({ model, orbitalPeriodMin, phaseQuaternion }) => (
        <group
          key={model.id}
          position={EARTH_GROUP_POSITION}
          quaternion={phaseQuaternion}
        >
          <group position={NEG_EARTH_GROUP_POSITION}>
            <OrbitalMotionRig
              frameMode={frameMode}
              orbitalPeriodMin={orbitalPeriodMin}
              altitudeKm={model.orbitAltitudeKm}
              inclinationDeg={model.inclinationDeg}
              timeCompression={timeCompression}
            >
              <FleetMemberProxy busType={model.busType} lean={leanResolved} />
            </OrbitalMotionRig>
          </group>
        </group>
      ))}
    </group>
  );
};

export default ConstellationFleetView;