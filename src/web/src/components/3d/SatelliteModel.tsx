import React, { useRef, useMemo, useState, useEffect, useSyncExternalStore } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { SatelliteState } from '../../types/satellite';
import {
  getKaptonBrushedAnisotropic,
  getSilverMLITexture,
  getSolarCellTexture,
  getCarbonFiberTexture,
  getMLINormalMap,
  getThermalColor,
  getSolarCellAntiReflective,
} from './proceduralTextures';
import { useQualityFeature } from './ViewerContext';
import { useTelemetryStore, selectXray } from '../../state/telemetryStore';
import { twinStore } from '../../state/twinStore';
import {
  COLOR_SLATE_500,
  COLOR_AMBER_500,
  COLOR_AMBER_900,
  COLOR_SKY_BLUE,
  COLOR_WARM_AMBER,
  COLOR_GREEN_ACTIVE,
  COLOR_RED_CRITICAL,
  COLOR_RED_DEEP,
  COLOR_HEX_WHITE,
  COLOR_HEX_BLACK,
  COLOR_RW2_HEX_RED,
  COLOR_RW2_HEX_AMBER,
  COLOR_RW2_HEX_SLATE,
  COLOR_INDIGO_RW2_PULSE_BASE,
  COLOR_RW2_HOUSING_AMBER,
  COLOR_RW2_HOUSING_HEX,
  COLOR_SOLAR_PANEL_EMISSIVE,
  COLOR_SUN_VEC_AMBER,
  COLOR_NADIR_VEC_SKY,
  COLOR_VEL_VEC_GREEN,
  COLOR_X_AXIS_RED,
  COLOR_Y_AXIS_GREEN,
  COLOR_Z_AXIS_BLUE,
  // Orbital / thermal / material constants
  RW_RAMP_LOW_RPM,
  RW_RAMP_HIGH_RPM,
  RW_RAMP_PEAK_RPM,
  EMISSIVE_HALF,
  RW2_PULSE_FREQ_HZ,
  RW2_PULSE_BASE,
  RW2_PULSE_AMP,
  ST1_PULSE_FREQ,
  ST1_PULSE_BASE,
  ST1_PULSE_AMP,
  LED_BLINK_FREQ_HZ,
  LED_LOCKED_INTENSITY,
  LED_UNLOCKED_PEAK,
  LED_UNLOCKED_BASE,
  SOLAR_POWER_LOW_W,
  SOLAR_POWER_HIGH_W,
  SOLAR_POWER_BASE_INTENSITY,
  SOLAR_XRAY_BOOST,
  VELOCITY_REF_KMS,
  VELOCITY_ARROW_MIN_SCALE,
  VELOCITY_ARROW_MAX_SCALE,
  THERMAL_FALLBACK_OBC_C,
  THERMAL_FALLBACK_PAYLOAD_C,
  RW_ROTATION_FACTOR,
} from './tuning';

export type ViewShading = 'standard' | 'wireframe' | 'thermal';

/**
 * A16-L3: module-scope normalScale instances (see the same pattern in
 * RealisticSpaceEnvironment.tsx). R3F copies Vector2-typed props into the
 * material's own normalScale, so these shared instances are never mutated;
 * the JSX no longer allocates a fresh Vector2 per render.
 */
const BUS_NORMAL_SCALE = new THREE.Vector2(0.7, 0.7);
const RADIATOR_NORMAL_SCALE = new THREE.Vector2(0.55, 0.55);
const SOLAR_PANEL_NORMAL_SCALE = new THREE.Vector2(0.5, 0.5);

/** Narrow store selector for the SatelliteModel bus-geometry subscription:
 *  returns the primitive bus-type string, so `useSyncExternalStore` sees a
 *  referentially stable snapshot and only re-renders on a spacecraft switch. */
const getBusTypeSnapshot = () => twinStore.getSnapshot().state.spacecraftModel.busType;

interface SatelliteModelProps {
  /** Optional seed snapshot (legacy — no longer consumed: bus geometry
   *  follows the twin store's spacecraft model via the `busType` subscription
   *  in the component). Live telemetry flows via `stateRef` — see
   *  useTwinStateRef — so the canvas never re-renders. */
  state?: SatelliteState;
  /** ENH-01: live store ref — the useFrame loop reads `.current`, so 10 Hz
   *  telemetry flows without React re-renders. */
  stateRef: React.MutableRefObject<SatelliteState>;
  shadingMode: ViewShading;
  showVectors: boolean;
  onSelect: (id: string) => void;
}

/**
 * Realistic Photorealistic Spacecraft CAD Mesh Assembly
 * Extracted from Satellite3DViewerR3F.tsx (Q-01 refactor). Pure presentation;
 * all live-state wiring stays in useFrame / useEffect below.
 */
export const SatelliteModel = React.memo(function SatelliteModel({
  stateRef: liveStateRef,
  shadingMode,
  showVectors,
  onSelect,
}: SatelliteModelProps) {
  const groupRef = useRef<THREE.Group>(null);
  // BUG-01 fix: no local mirror + no render-time write. The frame loop reads
  // the live store ref directly; `state` only seeds first-render geometry
  // (bus class never changes mid-render without a remount).

  // BUG-01 completion: bus-geometry discriminator. The caller can no longer
  // pass a render-time seed (`state={stateRef.current}` read a ref during
  // render — the BUG-01 hazard), so the bus type follows the twin store via
  // a narrow external-store subscription. busType is a primitive string, so
  // the snapshot is referentially stable and this re-renders ONLY on an
  // actual spacecraft switch, matching the documented seed contract
  // ("bus class selects mesh dimensions — stable per spacecraft switch").
  const busType = useSyncExternalStore(
    twinStore.subscribe,
    getBusTypeSnapshot,
  );

  // Flywheel rotors
  const rw1MeshRef = useRef<THREE.Mesh>(null);
  const rw2MeshRef = useRef<THREE.Mesh>(null);
  const rw3MeshRef = useRef<THREE.Mesh>(null);
  const rw4MeshRef = useRef<THREE.Mesh>(null);

  // Dynamic Shader Material Refs
  const rw2MatRef = useRef<THREE.MeshStandardMaterial>(null);
  const rw4MatRef = useRef<THREE.MeshStandardMaterial>(null);
  // Report 1: Reaction Wheel Detailing - tetrahedral frame + speed-color rotor shader
  const rw1RotorMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const rw2RotorMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const rw3RotorMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const rw4RotorMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const tempRotorColorRef = useRef<THREE.Color>(new THREE.Color());
  // B-02 fix: deterministic, frame-rate-independent pulse phases. Replaces
  // Math.sin(Date.now() * k) which recomputed per frame and broke replay determinism.
  const rw2PhaseRef = useRef(0);
  const st1PhaseRef = useRef(0);
  const ledPhaseRef = useRef(0);
  // P-01 fix: rotor-color ramp endpoints hoisted to refs.
  const coolRotorColorRef = useRef(new THREE.Color(COLOR_SKY_BLUE));
  const warmRotorColorRef = useRef(new THREE.Color(COLOR_WARM_AMBER));
  const st1LensMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const busMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const radiatorMatRef = useRef<THREE.MeshStandardMaterial>(null);
  // Report 3: Antenna Assembly - gimbal mount / sub-reflector / tripod LED material ref
  const ledMatRef = useRef<THREE.MeshStandardMaterial>(null);
  // Report 2: Solar Array panel material refs (emissive driven by powerWatts)
  const portPanelMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const starboardPanelMatRef = useRef<THREE.MeshStandardMaterial>(null);
  // T3D-1 fix: X-class flare boost lives in a ref that the per-frame
  // updatePanelEmissive multiplies in. The old approach wrote emissiveIntensity
  // directly from the telemetry subscription, but useFrame overwrote it every
  // frame, so the 1.5x X-flare boost was instantly clobbered and never visible.
  const xrayBoostRef = useRef(1);

  // Report 1: Tetrahedral aluminum mount frame vertices (centroid ~[0.56, 0, 0])
  // Report 1: Solar Array Sun-Tracking refs
  const solarArrayPortRef = useRef<THREE.Group>(null);
  const solarArrayStarboardRef = useRef<THREE.Group>(null);

  // PBR Textures
  const tetraFrameVertices = useMemo<[number, number, number][]>(() => [
    [0.56, 0.25, 0.4],
    [0.56, -0.2, 0.4],
    [0.56, 0.25, -0.4],
    [0.56, -0.2, -0.4],
  ], []);

  // B-07 fix: pre-compute the 6 tetra edge transforms (position + quaternion +
  // length) once at module level. Previously 6 fresh Vector3/Quaternion objects
  // were allocated on every render inside the JSX IIFE.
  const tetraFrameEdges = useMemo(() => {
    const v = tetraFrameVertices;
    const edges: [number, number][] = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
    const up = new THREE.Vector3(0, 1, 0);
    return edges.map(([a, b]) => {
      const start = new THREE.Vector3(...v[a]);
      const end = new THREE.Vector3(...v[b]);
      const mid = start.clone().add(end).multiplyScalar(0.5);
      const dir = end.clone().sub(start);
      const len = dir.length();
      const quat = new THREE.Quaternion().setFromUnitVectors(up, dir.normalize());
      return { mid: mid.toArray() as [number, number, number], quat: quat.toArray() as [number, number, number, number], len };
    });
  }, [tetraFrameVertices]);

  // PBR Textures
  // Report 1: switched bus MLI to brushed anisotropic map. The goldMLI texture
  // is now async (off-main-thread worker), so we resolve it via useEffect and
  // store the resolved CanvasTexture in state. Other textures remain sync.
  const [goldMLI, setGoldMLI] = useState<THREE.CanvasTexture | null>(null);
  useEffect(() => {
    let cancelled = false;
    getKaptonBrushedAnisotropic().then((tex) => {
      if (!cancelled) setGoldMLI(tex);
    });
    return () => { cancelled = true; };
  }, []);
  const textures = useMemo(() => ({
    goldMLI,
    silverMLI: getSilverMLITexture(),
    solarCells: getSolarCellTexture(),
    carbonFiber: getCarbonFiberTexture(),
    mliNormal: getMLINormalMap(),
    // Report 2: applied AR coating normal map
    solarCellAR: getSolarCellAntiReflective(),
  }), [goldMLI]);

  // A16-M1: normal-map gating follows the resolved quality tier first and
  // the raw GPU probe (measured once by <GpuProbe/>) as the fallback.
  const { normalMaps: normalMapsEnabled } = useQualityFeature();

  // Guidance Arrow Helpers (B-06 fix: re-oriented each frame from live attitude
  // and scaled by velocityKmS — see useFrame below; objects still created once).
  const arrowHelpers = useMemo(() => {
    const sunArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0.8, 1).normalize(), new THREE.Vector3(0, 0, 0), 2.5, COLOR_SUN_VEC_AMBER, 0.35, 0.18);
    const nadirArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 0), 2.2, COLOR_NADIR_VEC_SKY, 0.35, 0.18);
    const velArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 2.0, COLOR_VEL_VEC_GREEN, 0.35, 0.18);
    return { sunArrow, nadirArrow, velArrow };
  }, []);

  // B-06/P-01 fix: shared scratch vectors so no per-frame allocation.
  const tmpDirRef = useRef(new THREE.Vector3());
  const tmpEulerRef = useRef(new THREE.Euler());

  /* REPORT 6: Body axes indicator */
  // BUG-01 completion: this memo previously depended on `state.attitude.mode`,
  // but the arrow geometry never reads the mode (fixed axis directions and
  // lengths), so the dependency only recreated identical ArrowHelpers. With
  // the render-time seed prop gone (see the busType subscription above) the
  // dep source no longer exists — the axes are mount-stable.
  const bodyAxes = useMemo(() => {
    const x = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), 0.5, COLOR_X_AXIS_RED, 0.12, 0.08);
    const y = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 0.5, COLOR_Y_AXIS_GREEN, 0.12, 0.08);
    const z = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), 0.5, COLOR_Z_AXIS_BLUE, 0.12, 0.08);
    return { x, y, z };
  }, []);

  // A16-M4 fix: ArrowHelpers are handed to <primitive>, which R3F never
  // auto-disposes — every mount/unmount leaked 6 Line+cone geometries and
  // materials. ArrowHelper.dispose() releases both children; run it when the
  // memo sets are replaced or the component unmounts.
  useEffect(() => {
    return () => {
      for (const helper of [
        arrowHelpers.sunArrow,
        arrowHelpers.nadirArrow,
        arrowHelpers.velArrow,
        bodyAxes.x,
        bodyAxes.y,
        bodyAxes.z,
      ]) {
        try {
          helper.dispose();
        } catch {
          /* already disposed / older three */
        }
      }
    };
  }, [arrowHelpers, bodyAxes]);

  const isThermal = shadingMode === 'thermal';
  const wireframe = shadingMode === 'wireframe';

  // Frame update for attitude kinematics, flywheel rotation, and live thermal shader
  useFrame((_, delta) => {
    // BUG-01 fix: read the live store ref directly. The previous sync line
    // (`if (liveStateRef) stateRef.current = ...`) wrote a ref outside an
    // event/effect — that write is now a READ of the single source of truth.
    const s = liveStateRef.current;

    // 1. Satellite Attitude Kinematics (Roll, Pitch, Yaw in LVLH)
    if (groupRef.current) {
      groupRef.current.rotation.x = (s.attitude.pitchDeg * Math.PI) / 180;
      groupRef.current.rotation.y = (s.attitude.yawDeg * Math.PI) / 180;
      groupRef.current.rotation.z = (s.attitude.rollDeg * Math.PI) / 180;
    }

    // 1b. B-06 fix: re-orient guidance arrows from the live body attitude and
    // scale the velocity arrow by velocityKmS. Uses a shared scratch vector —
    // no per-frame allocations.
    const tmpDir = tmpDirRef.current;
    // Sun vector in body frame: fixed ECI direction transformed by inverse attitude.
    // Approximation: rotate the canonical sun direction by the negated Euler angles.
    tmpDir.set(1, 0.8, 1).normalize();
    tmpDir.applyEuler(tmpEulerRef.current.set(
      -(s.attitude.pitchDeg * Math.PI) / 180,
      -(s.attitude.yawDeg * Math.PI) / 180,
      -(s.attitude.rollDeg * Math.PI) / 180,
    ));
    arrowHelpers.sunArrow.setDirection(tmpDir.normalize());

    // Nadir is always -Z in body frame (Earth-pointing), but magnitude breathes with altitude.
    tmpDir.set(0, 0, -1);
    arrowHelpers.nadirArrow.setDirection(tmpDir);

    // Velocity arrow: prograde (+Y in LVLH), scaled by velocity (7.5 km/s nominal).
    const vScale = THREE.MathUtils.clamp(s.velocityKmS / VELOCITY_REF_KMS, VELOCITY_ARROW_MIN_SCALE, VELOCITY_ARROW_MAX_SCALE);
    tmpDir.set(0, 1, 0);
    arrowHelpers.velArrow.setDirection(tmpDir);
    arrowHelpers.velArrow.setLength(2.0 * vScale, 0.35 * vScale, 0.18 * vScale);

    // 2. High-speed Reaction Wheel Flywheel Rotation
    const rw1 = s.reactionWheels.find(w => w.id === 1);
    const rw2 = s.reactionWheels.find(w => w.id === 2);
    const rw3 = s.reactionWheels.find(w => w.id === 3);
    const rw4 = s.reactionWheels.find(w => w.id === 4);

    if (rw1MeshRef.current && rw1) rw1MeshRef.current.rotation.y += (rw1.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;
    if (rw2MeshRef.current && rw2) rw2MeshRef.current.rotation.y += (rw2.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;
    if (rw3MeshRef.current && rw3) rw3MeshRef.current.rotation.y += (rw3.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;
    if (rw4MeshRef.current && rw4) rw4MeshRef.current.rotation.y += (rw4.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;

    // Report 1: Speed-based rotor color (cool blue at rest, warm amber at high RPM)
    // P-01 fix: hoist the two ramp endpoints to refs so the per-frame closure does
    // not allocate fresh THREE.Color instances on every tick.
    const tmpColor = tempRotorColorRef.current;
    const coolColor = coolRotorColorRef.current;
    const warmColor = warmRotorColorRef.current;
    const updateRotorColor = (matRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>, speedRpm: number | undefined) => {
      if (!matRef.current || matRef.current.color === undefined || speedRpm === undefined) return;
      const t = THREE.MathUtils.clamp((speedRpm - RW_RAMP_LOW_RPM) / (RW_RAMP_HIGH_RPM - RW_RAMP_LOW_RPM), 0, 1);
      tmpColor.copy(coolColor).lerp(warmColor, t);
      matRef.current.color.copy(tmpColor);
    };
    updateRotorColor(rw1RotorMatRef, rw1?.speedRpm);
    updateRotorColor(rw2RotorMatRef, rw2?.speedRpm);
    updateRotorColor(rw3RotorMatRef, rw3?.speedRpm);
    updateRotorColor(rw4RotorMatRef, rw4?.speedRpm);

    // Report 1: Speed-based rotor emissive boost — sky-blue glow that ramps with RPM (independent of rotor color)
    const updateRotorEmissive = (
      matRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>,
      speedRpm: number | undefined
    ) => {
      if (!matRef.current || !matRef.current.emissive || speedRpm === undefined) return;
      const t = THREE.MathUtils.clamp((speedRpm - RW_RAMP_LOW_RPM) / (RW_RAMP_PEAK_RPM - RW_RAMP_LOW_RPM), 0, 1);
      const intensity = 0.3 * t;
      matRef.current.emissiveIntensity = intensity;
      if (t > 0) {
        matRef.current.emissive.setHex(COLOR_SKY_BLUE);
      }
    };
    updateRotorEmissive(rw1RotorMatRef, rw1?.speedRpm);
    updateRotorEmissive(rw2RotorMatRef, rw2?.speedRpm);
    updateRotorEmissive(rw3RotorMatRef, rw3?.speedRpm);
    updateRotorEmissive(rw4RotorMatRef, rw4?.speedRpm);

    // RW-4 active-spare override: emerald glow to match housing (rw4MatRef) when commanded active
    if (rw4RotorMatRef.current && rw4RotorMatRef.current.emissive && rw4 && rw4.isActive === true) {
      rw4RotorMatRef.current.emissiveIntensity = EMISSIVE_HALF;
      rw4RotorMatRef.current.emissive.setHex(COLOR_GREEN_ACTIVE);
    }

    // Solar array sun-tracking (Report 1: Solar Array Sun-Tracking)
    const sa0 = s.solarArrays[0];
    if (sa0) {
      const sunRad = (sa0.sunAngleDeg * Math.PI) / 180;
      if (solarArrayPortRef.current) solarArrayPortRef.current.rotation.y = Math.PI - sunRad;
      if (solarArrayStarboardRef.current) solarArrayStarboardRef.current.rotation.y = Math.PI - sunRad;
    }

    // Report 2: Solar panel emissive ramps with powerWatts (5W -> 50W mapped to 0..1).
    // Look up each wing by its `panel` discriminator rather than array index to stay
    // robust to ordering changes. Reuse the material's existing emissive Color so we
    // do not allocate any new objects per frame.
    const portWing = s.solarArrays.find(w => w.panel === 'Port');
    const starboardWing = s.solarArrays.find(w => w.panel === 'Starboard');
    const updatePanelEmissive = (
      matRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>,
      powerWatts: number | undefined
    ) => {
      if (!matRef.current || !matRef.current.emissive || powerWatts === undefined) return;
      const t = THREE.MathUtils.clamp((powerWatts - SOLAR_POWER_LOW_W) / (SOLAR_POWER_HIGH_W - SOLAR_POWER_LOW_W), 0, 1);
      // T3D-1 fix: multiply the X-ray boost (1.0 nominal, 1.5 during X-class
      // flares — see the telemetry subscription below) into the per-frame
      // intensity write so the boost survives useFrame and stays visible.
      matRef.current.emissiveIntensity = SOLAR_POWER_BASE_INTENSITY * t * xrayBoostRef.current;
      if (t > 0) {
        matRef.current.emissive.setHex(COLOR_SOLAR_PANEL_EMISSIVE);
      } else {
        matRef.current.emissive.setHex(COLOR_HEX_BLACK);
      }
    };
    updatePanelEmissive(portPanelMatRef, portWing?.powerWatts);
    updatePanelEmissive(starboardPanelMatRef, starboardWing?.powerWatts);

    // 3. RW-2 Friction Anomaly Thermal Glow & Status Shaders
    if (rw2MatRef.current && rw2 && rw2MatRef.current.color && rw2MatRef.current.emissive) {
      if (isThermal) {
        // A16-M6: compute the ramp colour once per material, not twice.
        const c = getThermalColor(rw2.temperatureC);
        rw2MatRef.current.color.copy(c);
        rw2MatRef.current.emissive.copy(c);
        rw2MatRef.current.emissiveIntensity = EMISSIVE_HALF;
      } else if (rw2.status === 'critical') {
        rw2MatRef.current.color.setHex(COLOR_RW2_HEX_RED);
        rw2MatRef.current.emissive.setHex(COLOR_RED_DEEP);
        // B-02 fix: accumulated phase instead of Date.now() — deterministic replay.
        rw2PhaseRef.current += delta * RW2_PULSE_FREQ_HZ;
        rw2MatRef.current.emissiveIntensity = RW2_PULSE_BASE + Math.sin(rw2PhaseRef.current) * RW2_PULSE_AMP;
      } else if (rw2.status === 'warning') {
        rw2MatRef.current.color.setHex(COLOR_RW2_HEX_AMBER);
        rw2MatRef.current.emissive.setHex(COLOR_AMBER_900);
        rw2MatRef.current.emissiveIntensity = EMISSIVE_HALF;
      } else {
        rw2MatRef.current.color.setHex(COLOR_RW2_HEX_SLATE);
        rw2MatRef.current.emissive.setHex(COLOR_HEX_BLACK);
        rw2MatRef.current.emissiveIntensity = 0;
      }
    }

    // Spare RW-4 Commanded Active Indicator
    if (rw4MatRef.current && rw4 && rw4MatRef.current.color && rw4MatRef.current.emissive) {
      if (rw4.isActive) {
        rw4MatRef.current.color.setHex(COLOR_GREEN_ACTIVE);
        rw4MatRef.current.emissive.setHex(COLOR_INDIGO_RW2_PULSE_BASE);
        rw4MatRef.current.emissiveIntensity = 0.6;
      } else {
        rw4MatRef.current.color.setHex(COLOR_RW2_HOUSING_HEX);
        rw4MatRef.current.emissive.setHex(COLOR_HEX_BLACK);
        rw4MatRef.current.emissiveIntensity = 0;
      }
    }

    // Star Tracker 1 Lock Loss Alert
    const st1 = s.starTrackers.find(st => st.id === 1);
    if (st1LensMatRef.current && st1 && st1LensMatRef.current.emissive) {
      if (!st1.locked) {
        st1LensMatRef.current.emissive.setHex(COLOR_RED_CRITICAL);
        // B-02 fix: accumulated phase (deterministic) instead of Date.now().
        st1PhaseRef.current += delta * ST1_PULSE_FREQ;
        st1LensMatRef.current.emissiveIntensity = ST1_PULSE_BASE + Math.sin(st1PhaseRef.current) * ST1_PULSE_AMP;
      } else {
        st1LensMatRef.current.emissive.setHex(COLOR_SKY_BLUE);
        st1LensMatRef.current.emissiveIntensity = 0.3;
      }
    }

    // B-12 fix: gimbal RF LED blinks 1 Hz only when carrier lock is lost.
    const ledMat = ledMatRef.current;
    if (ledMat && ledMat.emissive) {
      if (!s.rf.carrierLock) {
        ledPhaseRef.current += delta * LED_BLINK_FREQ_HZ * Math.PI;
        const blink = Math.sin(ledPhaseRef.current) > 0 ? LED_UNLOCKED_PEAK : LED_UNLOCKED_BASE;
        ledMat.emissive.setHex(COLOR_RED_CRITICAL);
        ledMat.emissiveIntensity = blink;
      } else {
        ledMat.emissive.setHex(COLOR_VEL_VEC_GREEN);
        ledMat.emissiveIntensity = LED_LOCKED_INTENSITY;
      }
    }

    // Thermal False-Color Mode Shaders for Main Bus & Radiator
    if (isThermal) {
      const obcTemp = s.thermalNodes.find(n => n.id === 'OBC')?.temperatureC || THERMAL_FALLBACK_OBC_C;
      const radTemp = s.thermalNodes.find(n => n.id === 'PAYLOAD')?.temperatureC || THERMAL_FALLBACK_PAYLOAD_C;
      if (busMatRef.current && busMatRef.current.color && busMatRef.current.emissive) {
        const c = getThermalColor(obcTemp);
        busMatRef.current.color.copy(c);
        busMatRef.current.emissive.copy(c);
        busMatRef.current.emissiveIntensity = 0.4;
      }
      if (radiatorMatRef.current && radiatorMatRef.current.color && radiatorMatRef.current.emissive) {
        const c = getThermalColor(radTemp);
        radiatorMatRef.current.color.copy(c);
        radiatorMatRef.current.emissive.copy(c);
        radiatorMatRef.current.emissiveIntensity = 0.4;
      }
      // B-05 fix: full-spacecraft FLIR — colourise every thermal node, not just
      // bus + radiator. RW-2 uses its dedicated material ref; battery, propulsion,
      // and OBC map to the bus face materials via the same thermal ramp.
      const batNode = s.thermalNodes.find(n => n.id === 'BATTERY');
      const propNode = s.thermalNodes.find(n => n.id === 'PROPULSION');
      const rw2Node = s.thermalNodes.find(n => n.id === 'RW_BOX');
      if (rw2MatRef.current && rw2Node && rw2MatRef.current.color && rw2MatRef.current.emissive) {
        const c = getThermalColor(rw2Node.temperatureC);
        rw2MatRef.current.color.copy(c);
        rw2MatRef.current.emissive.copy(c);
        rw2MatRef.current.emissiveIntensity = 0.4;
      }
      if (radiatorMatRef.current && batNode && radiatorMatRef.current.color) {
        // Battery node drives the radiator (both are thermally coupled plates).
        const c = getThermalColor(batNode.temperatureC);
        radiatorMatRef.current.color.copy(c);
        radiatorMatRef.current.emissive.copy(c);
      }
      if (busMatRef.current && propNode && busMatRef.current.color) {
        // Propulsion node tints the bus (tank sits inside the bus volume).
        const c = getThermalColor(propNode.temperatureC);
        busMatRef.current.color.copy(c);
        busMatRef.current.emissive.copy(c);
      }
    } else {
      if (busMatRef.current && busMatRef.current.color && busMatRef.current.emissive) {
        busMatRef.current.color.setHex(COLOR_RW2_HOUSING_AMBER);
        busMatRef.current.emissive.setHex(COLOR_HEX_BLACK);
        busMatRef.current.emissiveIntensity = 0;
      }
      if (radiatorMatRef.current && radiatorMatRef.current.color && radiatorMatRef.current.emissive) {
        radiatorMatRef.current.color.setHex(COLOR_HEX_WHITE);
        radiatorMatRef.current.emissive.setHex(COLOR_HEX_BLACK);
        radiatorMatRef.current.emissiveIntensity = 0;
      }
    }
  });

  // X-ray class -> solar panel glow (T3D-1 fix): when an X-class flare is
  // active, store the 1.5x boost multiplier in xrayBoostRef only. The old code
  // also assigned emissiveIntensity directly here, but updatePanelEmissive
  // overwrote it on the next frame, so the boost never showed. Driven by the
  // telemetry store (the polling lifecycle now lives at the app root, not in
  // this viewer).
  useEffect(() => {
    const applyXray = (xray: ReturnType<typeof selectXray>) => {
      const xrayClass = xray?.latest?.fluxClass ?? '';
      const isX = String(xrayClass).toUpperCase().startsWith('X');
      xrayBoostRef.current = isX ? SOLAR_XRAY_BOOST : 1.0;
    };
    applyXray(useTelemetryStore.getState().snapshot.xray);
    const unsubscribe = useTelemetryStore.subscribe((state) => applyXray(state.snapshot.xray));
    return unsubscribe;
  }, []);

  // BUG-01 completion: busType comes from the narrow store subscription at
  // the top of the component (the legacy seed prop no longer arrives).
  const isCubeSat = busType === 'Pixxel Firefly Class';
  const isSAR = busType === 'GalaxEye OptoSAR Class';

  return (
    <group ref={groupRef}>
      {/* ========================================================= */}
      {/* 1. SATELLITE MAIN BUS CHASSIS (Gold Kapton MLI Blanket)  */}
      {/* ========================================================= */}
      <group name="MainBusStructure" onClick={() => onSelect('MainBus')}>
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={isCubeSat ? [1.1, 1.1, 1.9] : isSAR ? [1.7, 1.4, 2.3] : [1.4, 1.3, 1.8]} />
          <meshStandardMaterial
            ref={busMatRef}
            color={COLOR_RW2_HOUSING_AMBER}
            emissive={COLOR_HEX_BLACK}
            map={isThermal ? null : textures.goldMLI}
            normalMap={isThermal || !normalMapsEnabled ? null : textures.mliNormal}
            normalScale={BUS_NORMAL_SCALE}
            roughness={0.25}
            metalness={0.88}
            envMapIntensity={1.3}
            wireframe={wireframe}
          />
        </mesh>

        {/* Structural Edge Framing Rails (Anodized Aluminum 6061-T6) */}
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={isCubeSat ? [1.12, 1.12, 1.92] : [1.42, 1.32, 1.82]} />
          <meshStandardMaterial
            color={0x64748b}
            metalness={0.9}
            roughness={0.2}
            wireframe={true}
          />
        </mesh>

        {/* Top Thermal Radiator Panel (+Y space-pointing) */}
        <mesh
          name="RadiatorPanel"
          position={[0, (isCubeSat ? 0.555 : 0.655), 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          onClick={(e) => { e.stopPropagation(); onSelect('RadiatorPanel'); }}
        >
          <planeGeometry args={[1.0, 1.5]} />
          <meshStandardMaterial
            ref={radiatorMatRef}
            color={COLOR_HEX_WHITE}
            emissive={COLOR_HEX_BLACK}
            map={isThermal ? null : textures.silverMLI}
            normalMap={isThermal || !normalMapsEnabled ? null : textures.mliNormal}
            normalScale={RADIATOR_NORMAL_SCALE}
            roughness={0.08}
            metalness={0.98}
            envMapIntensity={1.5}
            side={THREE.DoubleSide}
            wireframe={wireframe}
          />
        </mesh>
      </group>

      {/* ========================================================= */}
      {/* 2. SOLAR ARRAY WINGS (Photovoltaic Panels)                */}
      {/* ========================================================= */}
      {/* Port Solar Array */}
      <group ref={solarArrayPortRef} name="SolarArray-Port" position={[-1.7, 0, 0]} onClick={(e) => { e.stopPropagation(); onSelect('SolarArray-Port'); }}>
        <mesh position={[0.7, 0, 0]}>
          <cylinderGeometry args={[0.04, 0.04, 0.8, 12]} />
          <meshStandardMaterial color={COLOR_RW2_HOUSING_HEX} metalness={0.9} roughness={0.2} />
        </mesh>
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={[1.8, 0.04, 1.4]} />
          <meshStandardMaterial map={textures.carbonFiber} roughness={0.4} metalness={0.5} wireframe={wireframe} />
        </mesh>
        <mesh position={[0, 0.022, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[1.75, 1.35]} />
          <meshStandardMaterial
            ref={portPanelMatRef}
            map={textures.solarCells}
            normalMap={isThermal || !normalMapsEnabled ? null : textures.solarCellAR}
            normalScale={SOLAR_PANEL_NORMAL_SCALE}
            roughness={0.12}
            metalness={0.9}
            envMapIntensity={1.7}
            side={THREE.DoubleSide}
            wireframe={wireframe}
          />
        </mesh>
      </group>

      {/* Starboard Solar Array */}
      <group ref={solarArrayStarboardRef} name="SolarArray-Starboard" position={[1.7, 0, 0]} onClick={(e) => { e.stopPropagation(); onSelect('SolarArray-Starboard'); }}>
        <mesh position={[-0.7, 0, 0]}>
          <cylinderGeometry args={[0.04, 0.04, 0.8, 12]} />
          <meshStandardMaterial color={COLOR_RW2_HOUSING_HEX} metalness={0.9} roughness={0.2} />
        </mesh>
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={[1.8, 0.04, 1.4]} />
          <meshStandardMaterial map={textures.carbonFiber} roughness={0.4} metalness={0.5} wireframe={wireframe} />
        </mesh>
        <mesh position={[0, 0.022, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[1.75, 1.35]} />
          <meshStandardMaterial
            ref={starboardPanelMatRef}
            map={textures.solarCells}
            normalMap={isThermal || !normalMapsEnabled ? null : textures.solarCellAR}
            normalScale={SOLAR_PANEL_NORMAL_SCALE}
            roughness={0.12}
            metalness={0.9}
            envMapIntensity={1.7}
            side={THREE.DoubleSide}
            wireframe={wireframe}
          />
        </mesh>
      </group>

      {/* ========================================================= */}
      {/* 3. ADCS REACTION WHEEL ASSEMBLY                           */}
      {/* ========================================================= */}
      <group name="ReactionWheelBay">
        {/* RW-1 (X-Axis Momentum Wheel) */}
        <group position={[0.56, 0.25, 0.4]} rotation={[0, Math.PI / 2, 0]} onClick={(e) => { e.stopPropagation(); onSelect('RW-1'); }}>
          <mesh>
            <cylinderGeometry args={[0.18, 0.18, 0.09, 24]} />
            <meshStandardMaterial color={COLOR_RW2_HEX_SLATE} metalness={0.92} roughness={0.15} wireframe={wireframe} />
          </mesh>
          <mesh ref={rw1MeshRef} position={[0, 0.05, 0]}>
            <cylinderGeometry args={[0.15, 0.15, 0.02, 16]} />
            <meshStandardMaterial ref={rw1RotorMatRef} color={COLOR_SKY_BLUE} metalness={0.95} roughness={0.1} />
            {/* Report 1: RW-1 hub disc on rotor face */}
            <mesh position={[0, 0.07, 0]}>
              <cylinderGeometry args={[0.13, 0.13, 0.005, 16]} />
              <meshStandardMaterial color={COLOR_SKY_BLUE} metalness={0.9} roughness={0.1} />
            </mesh>
          </mesh>
        </group>

        {/* RW-2 (Y-Axis Fault Wheel with Dynamic Heat Glow) */}
        <group position={[0.56, -0.2, 0.4]} rotation={[Math.PI / 2, 0, 0]} onClick={(e) => { e.stopPropagation(); onSelect('RW-2'); }}>
          <mesh>
            <cylinderGeometry args={[0.18, 0.18, 0.09, 24]} />
            <meshStandardMaterial ref={rw2MatRef} color={COLOR_RW2_HEX_SLATE} emissive={COLOR_HEX_BLACK} metalness={0.92} roughness={0.15} wireframe={wireframe} />
          </mesh>
          <mesh ref={rw2MeshRef} position={[0, 0.05, 0]}>
            <cylinderGeometry args={[0.15, 0.15, 0.02, 16]} />
            <meshStandardMaterial ref={rw2RotorMatRef} color={COLOR_SLATE_500} metalness={0.95} roughness={0.1} />
            {/* Report 1: RW-2 hub disc on rotor face */}
            <mesh position={[0, 0.07, 0]}>
              <cylinderGeometry args={[0.13, 0.13, 0.005, 16]} />
              <meshStandardMaterial color={COLOR_SKY_BLUE} metalness={0.9} roughness={0.1} />
            </mesh>
          </mesh>
        </group>

        {/* RW-3 (Z-Axis Momentum Wheel) */}
        <group position={[0.56, 0.25, -0.4]} rotation={[0, 0, Math.PI / 2]} onClick={(e) => { e.stopPropagation(); onSelect('RW-3'); }}>
          <mesh>
            <cylinderGeometry args={[0.18, 0.18, 0.09, 24]} />
            <meshStandardMaterial color={COLOR_RW2_HEX_SLATE} metalness={0.92} roughness={0.15} wireframe={wireframe} />
          </mesh>
          <mesh ref={rw3MeshRef} position={[0, 0.05, 0]}>
            <cylinderGeometry args={[0.15, 0.15, 0.02, 16]} />
            <meshStandardMaterial ref={rw3RotorMatRef} color={COLOR_SKY_BLUE} metalness={0.95} roughness={0.1} />
            {/* Report 1: RW-3 hub disc on rotor face */}
            <mesh position={[0, 0.07, 0]}>
              <cylinderGeometry args={[0.13, 0.13, 0.005, 16]} />
              <meshStandardMaterial color={COLOR_SKY_BLUE} metalness={0.9} roughness={0.1} />
            </mesh>
          </mesh>
        </group>

        {/* RW-4 (Skewed Redundant Spare Wheel) */}
        <group position={[0.56, -0.2, -0.4]} rotation={[Math.PI / 4, Math.PI / 4, 0]} onClick={(e) => { e.stopPropagation(); onSelect('RW-4'); }}>
          <mesh>
            <cylinderGeometry args={[0.18, 0.18, 0.09, 24]} />
            <meshStandardMaterial ref={rw4MatRef} color={COLOR_RW2_HOUSING_HEX} emissive={COLOR_HEX_BLACK} metalness={0.92} roughness={0.15} wireframe={wireframe} />
          </mesh>
          <mesh ref={rw4MeshRef} position={[0, 0.05, 0]}>
            <cylinderGeometry args={[0.15, 0.15, 0.02, 16]} />
            <meshStandardMaterial ref={rw4RotorMatRef} color={COLOR_GREEN_ACTIVE} metalness={0.95} roughness={0.1} />
            {/* Report 1: RW-4 hub disc on rotor face */}
            <mesh position={[0, 0.07, 0]}>
              <cylinderGeometry args={[0.13, 0.13, 0.005, 16]} />
              <meshStandardMaterial color={COLOR_SKY_BLUE} metalness={0.9} roughness={0.1} />
            </mesh>
          </mesh>

          {/* Report 1: Tetrahedral aluminum mount frame connecting the 4 reaction wheels.
              B-07 fix: transforms precomputed in tetraFrameEdges useMemo — no per-render allocation. */}
          {tetraFrameEdges.map((edge, idx) => (
            <mesh
              key={`tetra-edge-${idx}`}
              position={edge.mid}
              quaternion={edge.quat}
            >
              <cylinderGeometry args={[0.012, 0.012, edge.len, 8]} />
              <meshStandardMaterial color={COLOR_RW2_HEX_SLATE} metalness={0.9} roughness={0.2} wireframe={wireframe} />
            </mesh>
          ))}
        </group>
      </group>

      {/* ========================================================= */}
      {/* 4. STAR TRACKERS & NAVIGATION BAFFLES                     */}
      {/* ========================================================= */}
      <group name="StarTrackerAssembly">
        <group position={[0.3, 0.35, -0.98]} rotation={[Math.PI / 2, 0, 0]} onClick={(e) => { e.stopPropagation(); onSelect('StarTracker_1'); }}>
          <mesh position={[0, 0.15, 0]}>
            <cylinderGeometry args={[0.14, 0.09, 0.3, 20]} />
            <meshStandardMaterial map={textures.carbonFiber} roughness={0.5} metalness={0.3} wireframe={wireframe} />
          </mesh>
          <mesh position={[0, 0.02, 0]}>
            <circleGeometry args={[0.08, 20]} />
            <meshStandardMaterial ref={st1LensMatRef} color={COLOR_INDIGO_RW2_PULSE_BASE} emissive={COLOR_SKY_BLUE} emissiveIntensity={0.4} roughness={0.05} metalness={0.9} />
          </mesh>
        </group>

        <group position={[-0.3, 0.35, -0.98]} rotation={[Math.PI / 2, 0.2, 0]} onClick={(e) => { e.stopPropagation(); onSelect('StarTracker_2'); }}>
          <mesh position={[0, 0.15, 0]}>
            <cylinderGeometry args={[0.14, 0.09, 0.3, 20]} />
            <meshStandardMaterial map={textures.carbonFiber} roughness={0.5} metalness={0.3} wireframe={wireframe} />
          </mesh>
          <mesh position={[0, 0.02, 0]}>
            <circleGeometry args={[0.08, 20]} />
            <meshStandardMaterial color={COLOR_INDIGO_RW2_PULSE_BASE} emissive={COLOR_GREEN_ACTIVE} emissiveIntensity={0.3} roughness={0.05} metalness={0.9} />
          </mesh>
        </group>
      </group>

      {/* ========================================================= */}
      {/* 5. PAYLOAD INSTRUMENTS (Hyperspectral Optics / SAR Radar)   */}
      {/* ========================================================= */}
      {isSAR ? (
        <group name="SAR_Radar_Array" position={[0, 0, 1.25]} onClick={(e) => { e.stopPropagation(); onSelect('SAR_Payload'); }}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <boxGeometry args={[2.2, 0.05, 1.2]} />
            <meshStandardMaterial color={COLOR_AMBER_900} metalness={0.95} roughness={0.1} map={textures.goldMLI} />
          </mesh>
          <mesh position={[0, 0.4, 0]}>
            <coneGeometry args={[0.15, 0.3, 16]} />
            <meshStandardMaterial color={0xe2e8f0} metalness={0.9} roughness={0.2} />
          </mesh>
        </group>
      ) : (
        <group name="OpticalPayload" position={[0, -0.1, -1.02]} rotation={[Math.PI / 2, 0, 0]} onClick={(e) => { e.stopPropagation(); onSelect('OpticalPayload'); }}>
          <mesh position={[0, 0.2, 0]}>
            <cylinderGeometry args={[0.24, 0.28, 0.45, 24]} />
            <meshStandardMaterial map={textures.carbonFiber} roughness={0.3} metalness={0.6} />
          </mesh>
          <mesh position={[0, 0.41, 0]}>
            <circleGeometry args={[0.22, 24]} />
            <meshStandardMaterial
              color={0x0369a1}
              emissive={COLOR_INDIGO_RW2_PULSE_BASE}
              emissiveIntensity={EMISSIVE_HALF}
              roughness={0.02}
              metalness={0.95}
              transparent
              opacity={0.92}
            />
          </mesh>
          {/* Report 2: Optical Baffle Cone - 4-stage baffle + sun shroud */}
          <mesh position={[0, 0.46, 0]}>
            <cylinderGeometry args={[0.18, 0.20, 0.05, 24]} />
            <meshStandardMaterial color={0x111111} roughness={0.95} metalness={0.1} />
          </mesh>
          <mesh position={[0, 0.51, 0]}>
            <cylinderGeometry args={[0.15, 0.18, 0.05, 24]} />
            <meshStandardMaterial color={0x111111} roughness={0.95} metalness={0.1} />
          </mesh>
          <mesh position={[0, 0.56, 0]}>
            <cylinderGeometry args={[0.12, 0.15, 0.05, 24]} />
            <meshStandardMaterial color={0x111111} roughness={0.95} metalness={0.1} />
          </mesh>
          <mesh position={[0, 0.61, 0]}>
            <cylinderGeometry args={[0.09, 0.12, 0.05, 24]} />
            <meshStandardMaterial color={0x111111} roughness={0.95} metalness={0.1} />
          </mesh>
          <mesh position={[0, 0.69, 0]}>
            <cylinderGeometry args={[0.22, 0.22, 0.08, 24, 1, true]} />
            <meshStandardMaterial color={0x050505} roughness={1.0} metalness={0.0} side={THREE.DoubleSide} />
          </mesh>
        </group>
      )}

      {/* ========================================================= */}
      {/* 6. RF ANTENNAS & S-BAND DISH                              */}
      {/* ========================================================= */}
      <group name="AntennaDish" position={[0, 0.5, 0.95]} onClick={(e) => { e.stopPropagation(); onSelect('AntennaDish'); }}>
        <mesh rotation={[Math.PI, 0, 0]}>
          <sphereGeometry args={[0.42, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2.8]} />
          <meshStandardMaterial
            color={0xf8fafc}
            roughness={0.2}
            metalness={0.7}
            side={THREE.DoubleSide}
            wireframe={wireframe}
          />
        </mesh>
        <mesh position={[0, 0, -0.22]}>
          <cylinderGeometry args={[0.04, 0.04, 0.12, 12]} />
          <meshStandardMaterial color={COLOR_INDIGO_RW2_PULSE_BASE} metalness={0.9} roughness={0.1} />
        </mesh>
        {/* Report 3: Gimbal mount box at the dish base */}
        <mesh position={[0, -0.08, -0.22]}>
          <boxGeometry args={[0.12, 0.08, 0.12]} />
          <meshStandardMaterial color={COLOR_RW2_HOUSING_HEX} metalness={0.85} roughness={0.3} />
        </mesh>
        {/* Report 3: Sub-reflector (white ceramic) at dish focus */}
        <mesh position={[0, 0.35, 0]}>
          <cylinderGeometry args={[0.04, 0.06, 0.08, 12]} />
          <meshStandardMaterial color={0xf8fafc} roughness={0.4} metalness={0.2} />
        </mesh>
        {/* Report 3: 3-leg focus tripod (chrome struts, 120° around focus axis) */}
        {[0, 1, 2].map((i) => {
          const angle = (i * 120 * Math.PI) / 180;
          const legX = Math.cos(angle) * 0.08;
          const legZ = Math.sin(angle) * 0.08;
          return (
            <mesh
              key={`tripod-leg-${i}`}
              position={[legX, 0.18, legZ]}
              rotation={[0, -angle, Math.PI / 8]}
            >
              <cylinderGeometry args={[0.008, 0.008, 0.3, 6]} />
              <meshStandardMaterial color={0xcbd5e1} metalness={0.95} roughness={0.1} />
            </mesh>
          );
        })}
        {/* Report 3: Red emissive RF downlink LED on gimbal mount */}
        <mesh position={[0, -0.05, -0.15]}>
          <sphereGeometry args={[0.02, 12, 12]} />
          <meshStandardMaterial
            ref={ledMatRef}
            color={COLOR_RED_CRITICAL}
            emissive={COLOR_RED_CRITICAL}
            emissiveIntensity={EMISSIVE_HALF}
            roughness={0.3}
            metalness={0.1}
          />
        </mesh>
      </group>

      {/* ========================================================= */}
      {/* 7. COLD-GAS RCS PROPULSION & MAGNETORQUERS                */}
      {/* ========================================================= */}
      <group name="PropulsionSystem">
        <mesh position={[0, -0.25, 0]} onClick={(e) => { e.stopPropagation(); onSelect('PropulsionTank'); }}>
          <sphereGeometry args={[0.32, 20, 20]} />
          <meshStandardMaterial color={COLOR_RW2_HEX_SLATE} metalness={0.96} roughness={0.1} />
        </mesh>

        {/* Report 6: Propellant Tank Plumbing - regulator + fill valves */}
        {/* Pressure regulator block on +X face of tank */}
        <mesh position={[0.40, -0.25, 0]}>
          <boxGeometry args={[0.12, 0.10, 0.10]} />
          <meshStandardMaterial color={COLOR_SLATE_500} metalness={0.85} roughness={0.3} />
        </mesh>

        {/* Fill valve cylinders protruding from regulator in +X direction */}
        <mesh position={[0.50, -0.20, 0.03]} rotation={[0, 0, -Math.PI / 2]}>
          <cylinderGeometry args={[0.018, 0.018, 0.08, 12]} />
          <meshStandardMaterial color={0xb45309} metalness={0.9} roughness={0.25} />
        </mesh>
        <mesh position={[0.50, -0.30, -0.03]} rotation={[0, 0, -Math.PI / 2]}>
          <cylinderGeometry args={[0.018, 0.018, 0.08, 12]} />
          <meshStandardMaterial color={0xb45309} metalness={0.9} roughness={0.25} />
        </mesh>

        {/* Fill caps at outer tips of valves */}
        <mesh position={[0.58, -0.20, 0.03]} rotation={[0, 0, -Math.PI / 2]}>
          <cylinderGeometry args={[0.025, 0.025, 0.015, 12]} />
          <meshStandardMaterial color={0xb45309} metalness={0.9} roughness={0.25} />
        </mesh>
        <mesh position={[0.58, -0.30, -0.03]} rotation={[0, 0, -Math.PI / 2]}>
          <cylinderGeometry args={[0.025, 0.025, 0.015, 12]} />
          <meshStandardMaterial color={0xb45309} metalness={0.9} roughness={0.25} />
        </mesh>

        {/* 4x RCS Thruster Pods */}
        {[
          [-0.55, -0.55, -0.85],
          [0.55, -0.55, -0.85],
          [-0.55, -0.55, 0.85],
          [0.55, -0.55, 0.85],
        ].map((pos, idx) => (
          <mesh key={idx} position={pos as [number, number, number]}>
            <coneGeometry args={[0.06, 0.12, 12]} />
            <meshStandardMaterial color={COLOR_RW2_HOUSING_AMBER} metalness={0.95} roughness={0.1} />
          </mesh>
        ))}
      </group>

      {/* 3-Axis Copper Magnetorquer Rods */}
      <group name="Magnetorquers">
        <mesh position={[0, -0.52, 0.6]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.025, 0.025, 0.9, 12]} />
          <meshStandardMaterial color={0xb45309} metalness={0.9} roughness={0.3} />
        </mesh>
        <mesh position={[-0.52, 0, 0.6]}>
          <cylinderGeometry args={[0.025, 0.025, 0.9, 12]} />
          <meshStandardMaterial color={0xb45309} metalness={0.9} roughness={0.3} />
        </mesh>
      </group>

      {/* ========================================================= */}
      {/* 8. ORBITAL REFERENCE GUIDANCE VECTORS                     */}
      {/* ========================================================= */}
      {showVectors && (
        <group name="OrbitalVectors">
          <primitive object={arrowHelpers.sunArrow} />
          <primitive object={arrowHelpers.nadirArrow} />
          <primitive object={arrowHelpers.velArrow} />
        </group>
      )}

      {/* ========================================================= */}
      {/* 9. BODY-FRAME AXES INDICATOR (X red, Y green, Z blue)      */}
      {/* ========================================================= */}
      <group name="BodyAxes">
        <primitive object={bodyAxes.x} />
        <primitive object={bodyAxes.y} />
        <primitive object={bodyAxes.z} />
      </group>
    </group>
  );
});