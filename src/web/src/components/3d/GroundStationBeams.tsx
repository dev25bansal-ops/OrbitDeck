/**
 * Audit 4.2 (2026-09-24): GroundStationBeams — ground-station uplink beams.
 *
 * While the twin's LIVE sub-satellite point (stateRef.current.latitudeDeg /
 * longitudeDeg) is inside a station's horizon footprint, this layer draws an
 * additive, opacity-pulsing dashed line from the station to the satellite.
 * The footprint test is the pure horizon geometry of
 * groundStationConeGeometry.horizonCentralAngleRad (imported — no second copy of the
 * horizon law), evaluated at the twin's current altitude.
 *
 * MOUNT CONTRACT (for the wiring agent):
 *  - Mount INSIDE the same wrapper group as GroundStationCones — the group at
 *    EARTH_GROUP_POSITION whose quaternion RealisticSpaceEnvironment syncs to
 *    the live Earth orientation every frame (viewer's `earthSpinRef` group).
 *    Station anchors and the sub-satellite point are computed in that
 *    earth-local skin frame via groundStationConeGeometry.latLonToSceneVec3 (the
 *    folder's single lat/lon → scene conversion site).
 *  - Props:
 *      stateRef             the live store ref from useTwinStateRef() — the
 *                           same ref the environment receives; read
 *                           imperatively in useFrame (zero React renders).
 *      satelliteWorldPosRef the SAME ref passed to
 *                           OrbitalMotionRig.worldPosRef. The rig publishes
 *                           its world position every frame (LVLH = the pinned
 *                           origin since 2.1(e)). Absent/null → all beams idle
 *                           hidden; the layer stays mounted and self-heals.
 *      altitudeKm           static-slice fallback (orbitStatic.altitudeKm),
 *                           used ONLY when the live state has no altitude.
 *      quality              ResolvedQuality; tier 0 renders nothing.
 *  - GroundStationCones keeps its frame-free contract: all per-frame work
 *    (footprint test, endpoint updates, pulse) lives HERE. This component
 *    owns its one useFrame — that is its whole reason to exist.
 *
 * Performance contract:
 *  - One pooled THREE.Line (2-vertex BufferGeometry + LineDashedMaterial) per
 *    station, created once in useMemo and mutated imperatively in useFrame;
 *    no setState, no per-echo mounts. Geometry/material disposed on
 *    unmount/rebuild (same pattern as GroundStationCones).
 *  - Per frame: one texUnitVector call per station, one clamped dot product per
 *    station, and one acos total (`horizonCentralAngleRad`, once — the per-station
 *    footprint test compares the clamped dot against cos(psi) instead of acos'ing).
 *    See groundStationFootprint.ts.
 *  - Zero new npm dependencies.
 */
import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GROUND_STATIONS } from '../../data/groundStations';
import {
  DEFAULT_CONE_ALTITUDE_KM,
  horizonCentralAngleRad,
  latLonToSceneVec3,
} from './groundStationConeGeometry';
// W59: the pure footprint-inclusion predicate moved to a sibling `.ts` module so this
// component module exports only components — Fast Refresh (`react/only-export-components`)
// cannot hot-reload a file that mixes the two. It still uses the SAME imported horizon
// law as the cones; there is deliberately no second copy in this folder.
import { isSubPointInStationFootprint } from './groundStationFootprint';
import { SCENE_EARTH_RADIUS, COLOR_SKY_BLUE, COLOR_NAVY_INDIGO } from './tuning';
import { texUnitVector } from '../../utils/sunGeometry';
import type { ResolvedQuality } from './qualityTiers';
import type { SatelliteState } from '../../types/satellite';

/** Lift above the disc layer so the beam root is not swallowed by the footprint. */
const BEAM_SURFACE_LIFT = 1.004;
/** Transparent-pass order: after cones (1), before echo rings (10). */
const BEAM_RENDER_ORDER = 3;
/** Opacity envelope: base + swing·sin(...), so beams breathe around ~0.3–0.8. */
const BEAM_OPACITY_BASE = 0.55;
const BEAM_OPACITY_SWING = 0.25;
const BEAM_PULSE_FREQ_HZ = 1.1;
/** Dash pattern (scene units); every live frame re-runs computeLineDistances
 *  (a 2-vertex line — negligible) so the pattern stays even as the beam
 *  stretches with the satellite. */
const BEAM_DASH_SIZE = 1.6;
const BEAM_DASH_GAP = 1.2;

const DSN_BEAM_COLOR = COLOR_NAVY_INDIGO; // deep-space sites (indigo, as the cones)
const OTHER_BEAM_COLOR = COLOR_SKY_BLUE; // other sites (sky blue, as the cones)

/**
 * Pure footprint-inclusion predicate.
 *
 * W59: the implementation moved verbatim to ./groundStationFootprint (a sibling `.ts`
 * module) and is imported above, so this component module exports only components —
 * Fast Refresh (`react/only-export-components`) cannot hot-reload a file that mixes the
 * two. `stationUnit` is a unit vector on the globe (texUnitVector of the station's
 * lat/lon); returns true when the sub-satellite point (lat/lon) lies within
 * the station's horizon footprint of central angle `footprintCentralAngleRad`.
 * psi ≤ π/2 by the horizon law and cos is decreasing on [0, π], so inclusion
 * is cos(angle) ≥ cos(psi) — no acos needed in the hot path.
 */

export interface GroundStationBeamsProps {
  /** Live twin store ref (useTwinStateRef) — read per frame, never rendered. */
  stateRef: React.MutableRefObject<SatelliteState>;
  /** Same ref passed to OrbitalMotionRig.worldPosRef (updated every frame,
   *  LVLH = pinned origin). Optional so progressive wiring can mount the
   *  layer before the rig publishes; beams idle hidden until it arrives. */
  satelliteWorldPosRef?: React.MutableRefObject<THREE.Vector3 | null>;
  /** Static-orbit altitude fallback (orbitStatic.altitudeKm); only used when
   *  the live state carries no altitude (same honesty rule as the cones). */
  altitudeKm?: number | null;
  /** Resolved quality tier; tier 0 ("safe") skips the layer entirely. */
  quality?: ResolvedQuality | null;
}

export const GroundStationBeams: React.FC<GroundStationBeamsProps> = ({
  stateRef,
  satelliteWorldPosRef,
  altitudeKm,
  quality,
}) => {
  const groupRef = useRef<THREE.Group>(null);
  // Same CRASH-FIX discipline as GroundStationCones: every hook runs
  // unconditionally (quality=null on first render), the tier guard sits below.
  const tier0 = quality?.tier === 0;

  // Pooled per-station line objects, built once per tier flip. All positions
  // live in the earth-local frame (the wrapper's transform moves them to
  // world); the satellite endpoint is patched each frame from the rig's world
  // position via worldToLocal.
  const beams = useMemo(() => {
    if (tier0) return null;
    return GROUND_STATIONS.map((station, i) => {
      const stationUnit = texUnitVector(station.latDeg, station.lonDeg);
      const anchor = latLonToSceneVec3(
        station.latDeg,
        station.lonDeg,
        SCENE_EARTH_RADIUS * BEAM_SURFACE_LIFT,
      );
      // Second vertex starts at the anchor; patched to the satellite per frame.
      const geometry = new THREE.BufferGeometry().setFromPoints([anchor, anchor]);
      const material = new THREE.LineDashedMaterial({
        color: station.role === 'dsn' ? DSN_BEAM_COLOR : OTHER_BEAM_COLOR,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        dashSize: BEAM_DASH_SIZE,
        gapSize: BEAM_DASH_GAP,
      });
      const line = new THREE.Line(geometry, material);
      line.computeLineDistances();
      line.visible = false;
      line.frustumCulled = false; // endpoints move every frame
      line.renderOrder = BEAM_RENDER_ORDER;
      // Golden-ratio offset (i·φ mod 1) desynchronises the pulses so adjacent
      // stations never blink in lockstep.
      return { line, material, stationUnit, pulsePhase: (i * 1.618) % 1 };
    });
  }, [tier0]);

  // Disposal parity with GroundStationCones: shared-per-layer geometry and
  // materials are released on unmount/rebuild.
  useEffect(() => {
    if (!beams) return;
    return () => {
      for (const b of beams) {
        b.line.geometry.dispose();
        b.material.dispose();
      }
    };
  }, [beams]);

  // Per-instance scratch vector (no module-global mutable state — D-35 rule).
  const scratchSat = useRef(new THREE.Vector3()).current;

  // W59: `react(immutability)` flags this callback because `beams` came out of
  // `useMemo` and the loop mutates the objects it holds. SUPPRESSED WITH
  // REASON — it is a false positive on the R3F imperative idiom, and the
  // rule's suggested fix would break the layer.
  //
  // Why it is safe: `beams` is a `useMemo` over `[tier0]` — a fresh pool of
  // per-station THREE.Line objects per tier flip, built once and then only
  // animated. Nothing renders FROM the pool's contents except
  // `<primitive object={b.line} />`, whose identity is the memo's identity,
  // so React never re-reads a mutated field. The writes below ARE the
  // intended work: they patch the pooled line's endpoint from the rig's live
  // world position and drive the opacity pulse the layer exists to draw.
  // Routing that through `setState` would re-render React at the render frame
  // rate to animate two numbers, and — worse — would make the layer depend on
  // React's commit cadence, which is exactly what the R3F useFrame contract
  // exists to avoid. The file header's performance contract ("no setState, no
  // per-frame React renders") depends on it.
  //
  // `beams` is ALSO the dep of the disposal effect above, so the pool is
  // released exactly once when it is replaced or unmounted — a per-frame copy
  // of this list would break that too.
  // oxlint-disable-next-line react/immutability
  useFrame(({ clock }) => {
    const g = groupRef.current;
    if (!g || !beams) return;

    const satWorld = satelliteWorldPosRef?.current ?? null;
    if (satWorld) g.worldToLocal(scratchSat.copy(satWorld));

    const s = stateRef.current;
    const altKm =
      Number.isFinite(s.altitudeKm) && s.altitudeKm > 0
        ? s.altitudeKm
        : typeof altitudeKm === 'number' && Number.isFinite(altitudeKm) && altitudeKm > 0
          ? altitudeKm
          : DEFAULT_CONE_ALTITUDE_KM;
    const psi = horizonCentralAngleRad(altKm);
    const haveSub =
      Number.isFinite(s.latitudeDeg) && Number.isFinite(s.longitudeDeg);
    const t = clock.elapsedTime;

        for (const b of beams) {
      const inFootprint =
        haveSub &&
        satWorld !== null &&
        isSubPointInStationFootprint(b.stationUnit, s.latitudeDeg, s.longitudeDeg, psi);
      // oxlint-disable-next-line react/immutability
      b.line.visible = inFootprint;
      if (!inFootprint) {
        b.material.opacity = 0;
        continue;
      }
      const pos = b.line.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(1, scratchSat.x, scratchSat.y, scratchSat.z);
      pos.needsUpdate = true;
      b.line.computeLineDistances();
      b.material.opacity =
        BEAM_OPACITY_BASE +
        BEAM_OPACITY_SWING * Math.sin(t * BEAM_PULSE_FREQ_HZ * Math.PI * 2 + b.pulsePhase);
    }
  });

  // Guard AFTER the hooks (CRASH FIX note); tier 0 renders nothing.
  if (tier0 || !beams) return null;

  return (
    <group ref={groupRef}>
      {beams.map((b) => (
        <primitive key={b.line.id} object={b.line} />
      ))}
    </group>
  );
};

export default GroundStationBeams;