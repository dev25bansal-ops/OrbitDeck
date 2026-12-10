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
  getThermalColorInto,
  getSolarCellAntiReflective,
} from './proceduralTextures';
import { useQualityFeature } from './viewerContexts';
import { useTelemetryStore, selectXray } from '../../state/telemetryStore';
import { twinStore } from '../../state/twinStore';
import {
  COLOR_SLATE_500,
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
  COLOR_VEL_VEC_GREEN,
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
  THERMAL_FALLBACK_OBC_C,
  THERMAL_FALLBACK_PAYLOAD_C,
  RW_ROTATION_FACTOR,
} from './tuning';
import { GuidanceVectors } from './GuidanceVectors';
// W59: the frame loop's PER-FRAME ARITHMETIC — attitude Euler, wheel spin, the
// rotor colour/emissive ramps, sun-tracking yaw, the panel emissive ramp, the
// deterministic pulse accumulators and the thermal-node lookup — moved to a
// three-free sibling so it can be unit-tested (jsdom cannot drive `useFrame`).
// See that file's header for the NaN hazard the guards exist for.
import {
  advancePulsePhase,
  applyAttitude,
  applyRwThermal,
  applyWingPower,
  blinkIntensity,
  computePanelEmissive,
  isFiniteNumber,
  pulseIntensity,
  rotorColorRampT,
  rotorEmissiveRampT,
  solarArrayYawRad,
  thermalNodeTempC,
  thermalNodeTempOrNull,
  wheelSpinRadDelta,
  wrapAngle,
} from './satelliteModelMath';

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

// 2.1(d) folder-audit fix: shared MODULE-LEVEL geometries for the parts the
// JSX used to rebuild per instance. These are attached via the mesh
// `geometry` prop, which R3F treats as externally-owned and never
// auto-disposes (only <primitive> geometries declared as JSX children get
// disposed on unmount) — same ownership pattern as the GroundStationCones
// shared disc (its module-singleton `discGeometry` memo). Because they are
// module singletons they must NEVER be disposed per-component; they live for
// the module's life, exactly like the BUS_NORMAL_SCALE constants above.

/** RW-1..4 rotor hub disc — r 0.13, 0.005 thick, 16 segments. All four
 *  wheels use this one instance (4 fewer geometry allocs/4 fewer disposals). */
const RW_HUB_DISC_GEOMETRY = new THREE.CylinderGeometry(0.13, 0.13, 0.005, 16);

/** Tetra frame edge — the SAME cylinder every edge used (r 0.012, 8 segments)
 *  authored at unit height; each edge's distinct `edge.len` is applied via
 *  mesh scale [1, len, 1]. Scaling a unit cylinder by len along its axis
 *  lands the vertices at exactly ±len/2 — bit-identical output to authoring
 *  the cylinder at that height — so the rendered frame is unchanged. */
const TETRA_FRAME_EDGE_GEOMETRY = new THREE.CylinderGeometry(0.012, 0.012, 1, 8);

/** Narrow store selector for the SatelliteModel bus-geometry subscription:
 *  returns the primitive bus-type string, so `useSyncExternalStore` sees a
 *  referentially stable snapshot and only re-renders on a spacecraft switch. */
const getBusTypeSnapshot = () => twinStore.getSnapshot().state.spacecraftModel.busType;

/* ------------------------------------------------------------------ *
 * W59 — the three MATERIAL-UPDATER HELPERS, hoisted to module scope.
 *
 * Each of these used to be `const f = (…) => {…}` declared INSIDE the
 * component's `useFrame` body. That allocated three fresh function objects on
 * EVERY frame — for helpers that close over nothing frame-local except their
 * arguments. The scratch `THREE.Color`s they need are passed IN rather than
 * read from a ref, which is what lets them live at module scope without
 * becoming shared mutable module state.
 * ------------------------------------------------------------------ */

/** Report 1 (P-01): rotor colour along the cool-blue → warm-amber RPM ramp. */
function applyRotorColor(
  matRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>,
  speedRpm: number | undefined,
  scratch: THREE.Color,
  cool: THREE.Color,
  warm: THREE.Color,
): void {
  const mat = matRef.current;
  if (!mat || mat.color === undefined || speedRpm === undefined) return;
  const t = rotorColorRampT(speedRpm, RW_RAMP_LOW_RPM, RW_RAMP_HIGH_RPM);
  mat.color.copy(scratch.copy(cool).lerp(warm, t));
}

/** Report 1: the INDEPENDENT sky-blue emissive ramp (peaks at RW_RAMP_PEAK_RPM). */
function applyRotorEmissive(
  matRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>,
  speedRpm: number | undefined,
): void {
  const mat = matRef.current;
  if (!mat || !mat.emissive || speedRpm === undefined) return;
  const t = rotorEmissiveRampT(speedRpm, RW_RAMP_LOW_RPM, RW_RAMP_PEAK_RPM);
  mat.emissiveIntensity = 0.3 * t;
  if (t > 0) {
    mat.emissive.setHex(COLOR_SKY_BLUE);
  }
}

/**
 * Report 2 (T3D-1): panel emissive from wing watts and the X-ray boost.
 *
 * The boost is passed IN and multiplied here rather than written to the
 * material by the telemetry subscription, because `useFrame` overwrites
 * `emissiveIntensity` on the very next frame — which is exactly the bug the
 * T3D-1 fix addresses and the reason the subscription only ever touches a ref.
 */
function applyPanelEmissive(
  matRef: React.MutableRefObject<THREE.MeshStandardMaterial | null>,
  powerWatts: number | undefined,
  xrayBoost: number,
): void {
  const mat = matRef.current;
  if (!mat || !mat.emissive) return;
  // `computePanelEmissive` folds the ramp, the base intensity and the boost
  // into one pure call; null means the wing has no telemetry, which preserves
  // the original `powerWatts === undefined` guard.
  const visual = computePanelEmissive(
    powerWatts,
    SOLAR_POWER_LOW_W,
    SOLAR_POWER_HIGH_W,
    SOLAR_POWER_BASE_INTENSITY,
    xrayBoost,
  );
  if (!visual) return;
  mat.emissiveIntensity = visual.intensity;
  mat.emissive.setHex(
    visual.emissiveHexIsPanel ? COLOR_SOLAR_PANEL_EMISSIVE : COLOR_HEX_BLACK,
  );
}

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
  // PERF-07: one scratch Color for the whole thermal pass. The six ramp
  // lookups per frame in thermal mode now write into this instance instead
  // of allocating a fresh THREE.Color each (values are .copy()-ied into the
  // target materials before the scratch is reused on the next lookup).
  const thermalScratchRef = useRef<THREE.Color>(new THREE.Color());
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
  // D-31: these are BUS-ABSOLUTE — each is exactly one wheel group's mount
  // position — so the frame mesh that consumes them must be mounted at the bus
  // root (see the RW_TetrahedralFrame sibling group), never inside a wheel.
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

  // A16-M1: normal-map gating follows the resolved quality tier first and
  // the raw GPU probe (measured once by <GpuProbe/>) as the fallback.
  // Declared ABOVE `textures` so it can gate the two per-pixel normal-map
  // generators (K4-08): each is 512², so the pair costs ~525k trig ops on
  // the main thread, and every material below nulls `normalMap` whenever
  // the flag is false — at tier 0 that build was provably dead work.
  const { normalMaps: normalMapsEnabled } = useQualityFeature();

  // PBR Textures
  // Report 1: switched bus MLI to brushed anisotropic map. The goldMLI texture
  // is now async (off-main-thread worker), so we resolve it via useEffect and
  // store the resolved CanvasTexture in state. Other textures remain sync,
  // but deferred to requestIdleCallback (fallback: setTimeout 0) so the first
  // 3D frame paints without the 512–1024² canvas-texture block on the main
  // thread at mount. The `map` bindings tolerate null (colour-only PBR) until
  // the idle callback resolves — same degradation the goldMLI async path uses.
  const [goldMLI, setGoldMLI] = useState<THREE.CanvasTexture | null>(null);
  useEffect(() => {
    let cancelled = false;
    getKaptonBrushedAnisotropic().then((tex) => {
      if (!cancelled) setGoldMLI(tex);
    }).catch(() => {
      if (!cancelled) setGoldMLI(null);
    });
    return () => { cancelled = true; };
  }, []);
  // Audit Med-2: defer the synchronous 512²–1024² canvas textures off the
  // critical mount path. requestIdleCallback with a 1 s deadline ensures the
  // textures still appear even under continuous main-thread load; environments
  // without rIC fall back to a macrotask so the first frame is not blocked.
  const [syncTextures, setSyncTextures] = useState<{
    silverMLI: THREE.CanvasTexture;
    solarCells: THREE.CanvasTexture;
    carbonFiber: THREE.CanvasTexture;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const build = (): void => {
      if (cancelled) return;
      try {
        setSyncTextures({
          silverMLI: getSilverMLITexture(),
          solarCells: getSolarCellTexture(),
          carbonFiber: getCarbonFiberTexture(),
        });
      } catch {
        // Texture generation failed (e.g. no 2d context) — null maps degrade
        // to colour-only PBR, never a blank canvas.
      }
    };
    let idleHandle: number | undefined;
    let timeoutHandle: number | undefined;
    const ric = (
      window as unknown as {
        requestIdleCallback?: (cb: IdleRequestCallback, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      idleHandle = ric.call(window, build, { timeout: 1000 });
    } else {
      timeoutHandle = window.setTimeout(build, 0);
    }
    return () => {
      cancelled = true;
      if (idleHandle !== undefined) {
        (window as unknown as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback?.(idleHandle);
      }
      if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
    };
  }, []);
  const textures = useMemo(() => ({
    goldMLI,
    silverMLI: syncTextures?.silverMLI ?? null,
    solarCells: syncTextures?.solarCells ?? null,
    carbonFiber: syncTextures?.carbonFiber ?? null,
    // K4-08: both normal maps are 512² per-pixel generators, so build them
    // only when the resolved tier will actually bind them. Mirrors the tier
    // gating the environment uses for its own normal-map fetch
    // (RealisticSpaceEnvironment gates the photo normal-map load on the same
    // `normalMapsEnabled` flag).
    mliNormal: normalMapsEnabled ? getMLINormalMap() : null,
    // Report 2: applied AR coating normal map
    solarCellAR: normalMapsEnabled ? getSolarCellAntiReflective() : null,
  }), [goldMLI, syncTextures, normalMapsEnabled]);

  // Architecture pass: the guidance arrows + body axes (and their per-frame
  // re-orientation / disposal discipline) moved to the shared
  // <GuidanceVectors/> so the GLB path gets them too — the viewer toggle is
  // no longer procedural-only.

  const isThermal = shadingMode === 'thermal';
  const wireframe = shadingMode === 'wireframe';

  // Frame update for attitude kinematics, flywheel rotation, and live thermal shader
  useFrame((_, delta) => {
    // BUG-01 fix: read the live store ref directly. The previous sync line
    // (`if (liveStateRef) stateRef.current = ...`) wrote a ref outside an
    // event/effect — that write is now a READ of the single source of truth.
    const s = liveStateRef.current;

    // 1. Satellite Attitude Kinematics (Roll, Pitch, Yaw in LVLH)
    // W59: `safeAttitudeRad` applies the same X=pitch / Y=yaw / Z=roll
    // convention the guidance arrows invert (guidanceVectorMath), and folds
    // any non-finite angle to 0 — a NaN in `rotation` writes an all-NaN
    // `matrixWorld` that hides the entire satellite subtree for the rest of
    // the session with nothing in the console.
    if (groupRef.current) {
      applyAttitude(groupRef.current.rotation, s.attitude);
    }

    // 1b. Guidance arrows + body axes are re-oriented by the shared
    // <GuidanceVectors/> component (its own useFrame, same stateRef).

    // 2. High-speed Reaction Wheel Flywheel Rotation.
    // Audit Med-3: the frame loop previously ran SEVEN linear searches every
    // frame at ~60 Hz — four `reactionWheels.find(...)` (ids 1-4), two
    // `solarArrays.find(...)` (panel 'Port' / 'Starboard') and one
    // `starTrackers.find(...)` (id 1). Each is a small array (4/2/2), so the
    // cost is modest on its own, but the loop is P-01 "zero per-frame
    // allocation" discipline: five closure allocations per frame for no lookup
    // benefit. All seven lookups now come from ONE pass that builds index maps
    // for the arrays this frame reads; the maps are frame-local and never
    // escape, so a reordered telemetry array only changes which slot a wheel
    // lands in, never which wheel a ref receives.
    const rwById = new Map<number, (typeof s.reactionWheels)[number]>();
    for (const w of s.reactionWheels) rwById.set(w.id, w);
    const saByPanel = new Map<string, (typeof s.solarArrays)[number]>();
    for (const w of s.solarArrays) saByPanel.set(w.panel, w);
    const st1 = s.starTrackers.find((st) => st.id === 1);
    const rw1 = rwById.get(1);
    const rw2 = rwById.get(2);
    const rw3 = rwById.get(3);
    const rw4 = rwById.get(4);

    // W59: `wheelSpinRadDelta` + `wrapAngle`. The spin rate is now a FUNCTION of
    // telemetry rather than an accumulator the frame loop `+=`s in place: the
    // stored `rotation.y` previously grew without bound (an hour at 60 Hz with
    // a 3000 rpm wheel is ~1.1e8 rad, past the point where a float32 matrix
    // multiply keeps the low bits of the phase it started at, so the rotor
    // visibly quantised into steps). Wrapping to [-π, π] is a no-op for the
    // rendered rotation — a rotation about Y is 2π-periodic — but keeps the
    // stored value small and exactly reproducible across a replay.
    if (rw1MeshRef.current && rw1) rw1MeshRef.current.rotation.y = wrapAngle(rw1MeshRef.current.rotation.y + wheelSpinRadDelta(rw1.speedRpm, delta, RW_ROTATION_FACTOR));
    if (rw2MeshRef.current && rw2) rw2MeshRef.current.rotation.y = wrapAngle(rw2MeshRef.current.rotation.y + wheelSpinRadDelta(rw2.speedRpm, delta, RW_ROTATION_FACTOR));
    if (rw3MeshRef.current && rw3) rw3MeshRef.current.rotation.y = wrapAngle(rw3MeshRef.current.rotation.y + wheelSpinRadDelta(rw3.speedRpm, delta, RW_ROTATION_FACTOR));
    if (rw4MeshRef.current && rw4) rw4MeshRef.current.rotation.y = wrapAngle(rw4MeshRef.current.rotation.y + wheelSpinRadDelta(rw4.speedRpm, delta, RW_ROTATION_FACTOR));

    // Report 1: Speed-based rotor color (cool blue at rest, warm amber at high RPM)
    // P-01 fix: hoist the two ramp endpoints to refs so the per-frame closure does
    // not allocate fresh THREE.Color instances on every tick.
    // W59: the three updater helpers themselves are hoisted to MODULE SCOPE
    // below (`applyRotorColor` / `applyRotorEmissive` / `applyPanelEmissive`).
    // They used to be `const f = (…) => {…}` INSIDE this loop, which allocated
    // three fresh function objects on every frame at 10-60 Hz for no reason —
    // they close over nothing frame-local except the ramp inputs.
    applyRotorColor(rw1RotorMatRef, rw1?.speedRpm, tempRotorColorRef.current, coolRotorColorRef.current, warmRotorColorRef.current);
    applyRotorColor(rw2RotorMatRef, rw2?.speedRpm, tempRotorColorRef.current, coolRotorColorRef.current, warmRotorColorRef.current);
    applyRotorColor(rw3RotorMatRef, rw3?.speedRpm, tempRotorColorRef.current, coolRotorColorRef.current, warmRotorColorRef.current);
    applyRotorColor(rw4RotorMatRef, rw4?.speedRpm, tempRotorColorRef.current, coolRotorColorRef.current, warmRotorColorRef.current);

    // Report 1: Speed-based rotor emissive boost — sky-blue glow that ramps with RPM (independent of rotor color)
    applyRotorEmissive(rw1RotorMatRef, rw1?.speedRpm);
    applyRotorEmissive(rw2RotorMatRef, rw2?.speedRpm);
    applyRotorEmissive(rw3RotorMatRef, rw3?.speedRpm);
    applyRotorEmissive(rw4RotorMatRef, rw4?.speedRpm);

    // RW-4 active-spare override: emerald glow to match housing (rw4MatRef) when commanded active
    if (rw4RotorMatRef.current && rw4RotorMatRef.current.emissive && rw4 && rw4.isActive === true) {
      rw4RotorMatRef.current.emissiveIntensity = EMISSIVE_HALF;
      rw4RotorMatRef.current.emissive.setHex(COLOR_GREEN_ACTIVE);
    }

    // Solar array sun-tracking (Report 1: Solar Array Sun-Tracking)
    // W59: `solarArrayYawRad` returns null for a non-finite sun angle, and the
    // caller then leaves both wings where they are rather than snapping them
    // to a fabricated hinge angle. Both wings share ONE drive reading (sa0) —
    // the wings are rigidly yoked, so there is no per-wing angle.
    const sa0 = s.solarArrays[0];
    const wingYaw = solarArrayYawRad(sa0?.sunAngleDeg);
    if (wingYaw !== null) {
      if (solarArrayPortRef.current) solarArrayPortRef.current.rotation.y = wingYaw;
      if (solarArrayStarboardRef.current) solarArrayStarboardRef.current.rotation.y = wingYaw;
    }

    // Report 2: Solar panel emissive ramps with powerWatts (5W -> 50W mapped to 0..1).
    // Look up each wing by its `panel` discriminator rather than array index to stay
    // robust to ordering changes. Reuse the material's existing emissive Color so we
    // do not allocate any new objects per frame.
    const portWing = saByPanel.get('Port');
    const starboardWing = saByPanel.get('Starboard');
    applyPanelEmissive(portPanelMatRef, portWing?.powerWatts, xrayBoostRef.current);
    applyPanelEmissive(starboardPanelMatRef, starboardWing?.powerWatts, xrayBoostRef.current);

    // 3. RW-2 Friction Anomaly Thermal Glow & Status Shaders
    {
      const { nextPhase } = applyRwThermal(
        rw2MatRef.current,
        rw2,
        isThermal,
        thermalScratchRef.current,
        rw2PhaseRef.current,
        delta,
        THERMAL_FALLBACK_OBC_C,
        {
          red: COLOR_RW2_HEX_RED,
          redDeep: COLOR_RED_DEEP,
          amber: COLOR_RW2_HEX_AMBER,
          amberDeep: COLOR_AMBER_900,
          slate: COLOR_RW2_HEX_SLATE,
          black: COLOR_HEX_BLACK,
          half: EMISSIVE_HALF,
        },
        {
          pulseFreqHz: RW2_PULSE_FREQ_HZ,
          pulseBase: RW2_PULSE_BASE,
          pulseAmp: RW2_PULSE_AMP,
          radianScale: Math.PI * 2,
        },
        (target, tempC) => getThermalColorInto(target as THREE.Color, tempC),
      );
      rw2PhaseRef.current = nextPhase;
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
    // `st1` is already bound by the single-pass indexed lookup above; reuse it
    // rather than re-finding (and rather than shadowing the binding).
    if (st1LensMatRef.current && st1 && st1LensMatRef.current.emissive) {
      if (!st1.locked) {
        st1LensMatRef.current.emissive.setHex(COLOR_RED_CRITICAL);
        // B-02 fix: accumulated phase (deterministic) instead of Date.now().
        st1PhaseRef.current = advancePulsePhase(st1PhaseRef.current, delta, ST1_PULSE_FREQ, Math.PI * 2);
        st1LensMatRef.current.emissiveIntensity = pulseIntensity(st1PhaseRef.current, ST1_PULSE_BASE, ST1_PULSE_AMP);
      } else {
        st1LensMatRef.current.emissive.setHex(COLOR_SKY_BLUE);
        st1LensMatRef.current.emissiveIntensity = 0.3;
      }
    }

    // B-12 fix: gimbal RF LED blinks 1 Hz only when carrier lock is lost.
    const ledMat = ledMatRef.current;
    if (ledMat && ledMat.emissive) {
      if (!s.rf.carrierLock) {
        ledPhaseRef.current = advancePulsePhase(ledPhaseRef.current, delta, LED_BLINK_FREQ_HZ, Math.PI);
        const blink = blinkIntensity(ledPhaseRef.current, LED_UNLOCKED_PEAK, LED_UNLOCKED_BASE);
        ledMat.emissive.setHex(COLOR_RED_CRITICAL);
        ledMat.emissiveIntensity = blink;
      } else {
        ledMat.emissive.setHex(COLOR_VEL_VEC_GREEN);
        ledMat.emissiveIntensity = LED_LOCKED_INTENSITY;
      }
    }

    // Thermal False-Color Mode Shaders for Main Bus & Radiator
    if (isThermal) {
      // `??` not `||`: 0 °C is a legitimate reading, not a missing node.
      // W59: `thermalNodeTempC` also folds a NON-FINITE reading to the fallback.
      // That matters because `getThermalColorInto` does NOT fold NaN: `Math.max(0,
      // Math.min(1, NaN))` is NaN, the segment loop finds no stop, and the
      // `setRGB(1, 1, 1)` tail paints the bus WHITE-HOT — a thermal emergency
      // with no data behind it.
      const obcTemp = thermalNodeTempC(s.thermalNodes, 'OBC', THERMAL_FALLBACK_OBC_C);
      const radTemp = thermalNodeTempC(s.thermalNodes, 'PAYLOAD', THERMAL_FALLBACK_PAYLOAD_C);
      if (busMatRef.current && busMatRef.current.color && busMatRef.current.emissive) {
        const c = getThermalColorInto(thermalScratchRef.current, obcTemp);
        busMatRef.current.color.copy(c);
        busMatRef.current.emissive.copy(c);
        busMatRef.current.emissiveIntensity = 0.4;
      }
      if (radiatorMatRef.current && radiatorMatRef.current.color && radiatorMatRef.current.emissive) {
        const c = getThermalColorInto(thermalScratchRef.current, radTemp);
        radiatorMatRef.current.color.copy(c);
        radiatorMatRef.current.emissive.copy(c);
        radiatorMatRef.current.emissiveIntensity = 0.4;
      }
      // B-05 fix: full-spacecraft FLIR — colourise every thermal node, not just
      // bus + radiator. RW-2 uses its dedicated material ref; battery, propulsion,
      // and OBC map to the bus face materials via the same thermal ramp.
      // ID FIX (audit): the engine seeds the node as 'BAT' (not 'BATTERY'), so
      // the battery→radiator tint NEVER fired; and 'PROPULSION' only exists
      // after the twin gained the node (physicsEngine thermal coupling).
      // W59: `thermalNodeTempOrNull` replaces the bare `find(...)`. It is null
      // for BOTH a missing node and a non-finite reading, which the old
      // presence-only test could not express: a NaN temperature passed the
      // `if (batNode)` gate and then painted the radiator through the FLIR
      // ramp, which does NOT fold NaN — `Math.max(0, Math.min(1, NaN))` is
      // NaN, so the segment loop fell through to the `setRGB(1, 1, 1)` tail:
      // WHITE-HOT, the hottest colour on the ramp, from a node with no reading.
      const batNode = thermalNodeTempOrNull(s.thermalNodes, 'BAT');
      const propNode = thermalNodeTempOrNull(s.thermalNodes, 'PROPULSION');
      const rw2Node = thermalNodeTempOrNull(s.thermalNodes, 'RW_BOX');
      if (rw2MatRef.current && rw2Node !== null && rw2MatRef.current.color && rw2MatRef.current.emissive) {
        const c = getThermalColorInto(thermalScratchRef.current, rw2Node);
        rw2MatRef.current.color.copy(c);
        rw2MatRef.current.emissive.copy(c);
        rw2MatRef.current.emissiveIntensity = 0.4;
      }
      if (radiatorMatRef.current && batNode !== null && radiatorMatRef.current.color) {
        // Battery node drives the radiator (both are thermally coupled plates).
        const c = getThermalColorInto(thermalScratchRef.current, batNode);
        radiatorMatRef.current.color.copy(c);
        radiatorMatRef.current.emissive.copy(c);
      }
      if (busMatRef.current && propNode !== null && busMatRef.current.color) {
        // Propulsion node tints the bus (tank sits inside the bus volume).
        const c = getThermalColorInto(thermalScratchRef.current, propNode);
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

        {/* Structural Edge Framing Rails (Anodized Aluminum 6061-T6). NOT a
            permanent cage: this slightly-larger wireframe shell used to be
            hardcoded `wireframe={true}` in every shading mode, so a second
            ghost box floated around the bus in standard/thermal views too.
            It now follows the same shading-mode plumbing as every other bus
            mesh — visible only in wireframe (CAD) mode. */}
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={isCubeSat ? [1.12, 1.12, 1.92] : [1.42, 1.32, 1.82]} />
          <meshStandardMaterial
            color={0x64748b}
            metalness={0.9}
            roughness={0.2}
            wireframe={wireframe}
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
            <mesh position={[0, 0.07, 0]} geometry={RW_HUB_DISC_GEOMETRY}>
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
            <mesh position={[0, 0.07, 0]} geometry={RW_HUB_DISC_GEOMETRY}>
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
            <mesh position={[0, 0.07, 0]} geometry={RW_HUB_DISC_GEOMETRY}>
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
            <mesh position={[0, 0.07, 0]} geometry={RW_HUB_DISC_GEOMETRY}>
              <meshStandardMaterial color={COLOR_SKY_BLUE} metalness={0.9} roughness={0.1} />
            </mesh>
          </mesh>
        </group>

        {/* Report 1 / D-31: Tetrahedral aluminum mount frame connecting the 4
            reaction wheels. Its edge endpoints (`tetraFrameVertices`) are
            authored in BUS-ABSOLUTE coordinates — they ARE the four wheel
            positions above. It used to be mounted INSIDE RW-4's group, so it
            inherited that group's [0.56,-0.2,-0.4] offset and its 45°/45°
            rotation and connected nothing. It is now a sibling of the wheel
            groups, under the untransformed ReactionWheelBay root, so the
            authored coordinates apply unchanged.
            B-07 fix: transforms precomputed in tetraFrameEdges useMemo — no
            per-render allocation.
            2.1(d) audit fix: all six edges share TETRA_FRAME_EDGE_GEOMETRY
            (unit height) with per-edge length via scale [1, len, 1] — see
            the module-level constant for the bit-identical argument. */}
        <group name="RW_TetrahedralFrame">
          {tetraFrameEdges.map((edge, idx) => (
            <mesh
              key={`tetra-edge-${idx}`}
              position={edge.mid}
              quaternion={edge.quat}
              scale={[1, edge.len, 1]}
              geometry={TETRA_FRAME_EDGE_GEOMETRY}
            >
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
      {/* 8+9. GUIDANCE VECTORS + BODY AXES (shared with the GLB)   */}
      {/* ========================================================= */}
      <GuidanceVectors stateRef={liveStateRef} showVectors={showVectors} />
    </group>
  );
});