import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import type { SatelliteState } from '../../types/satellite';
import { SatelliteModel, type ViewShading } from './SatelliteModel';
import { useQualityFeature } from './viewerContexts';
import {
  // W59: the four texture getters and `getMLINormalMap` moved to
  // `satelliteGltfPipeline` with the scene clone/prepare that is their only
  // consumer. `getThermalColorInto` stays: the frame loop's RW-2 thermal
  // shader still paints from it.
  getThermalColorInto,
} from './proceduralTextures';
import {
  COLOR_RW2_HEX_RED,
  COLOR_RED_DEEP,
  COLOR_RW2_HEX_AMBER,
  COLOR_AMBER_900,
  COLOR_RW2_HEX_SLATE,
  COLOR_GREEN_ACTIVE,
  COLOR_INDIGO_RW2_PULSE_BASE,
  COLOR_RW2_HOUSING_HEX,
  COLOR_RED_CRITICAL,
  COLOR_SKY_BLUE,
  COLOR_VEL_VEC_GREEN,
  // W59: COLOR_SOLAR_PANEL_EMISSIVE, COLOR_HEX_WHITE and the three
  // SOLAR_POWER_*_W constants moved to `satelliteGltfPipeline` with
  // `computeWingPower` / `prepareGltfScene`, their only consumers.
  COLOR_HEX_BLACK,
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
  SOLAR_XRAY_BOOST,
  EMISSIVE_HALF,
  RW_ROTATION_FACTOR,
  DISH_SWAY_FREQ_HZ,
  DISH_SWAY_DEG,
  DISH_SWAY_FREQ2_RATIO,
  THERMAL_FALLBACK_OBC_C,
  THERMAL_FALLBACK_PAYLOAD_C,
} from './tuning';
import { useTelemetryStore, selectXray } from '../../state/telemetryStore';
import { GuidanceVectors } from './GuidanceVectors';

/**
 * Subpath-portable asset URLs (vite `base: './'`): prefix with BASE_URL so a
 * build mounted under `/demo/` fetches `/demo/models/...` while root serving
 * is byte-identical (`BASE_URL='/'` in dev). BASE_URL always ends with `/`,
 * so the path here carries no leading slash — the landingMedia idiom.
 */
export const GLB_URL = `${import.meta.env.BASE_URL}models/satellite/satellite.glb`;
/** Audit 3.3 (Wave 52) distant-view LOD, LANE 2: the asset now SHIPS —
 *  3 080 tris vs the hero's 8 266, produced at lower subdivision in Blender.
 *  The HEAD probe below is kept regardless: it is what makes a missing or
 *  corrupt LOD1 fall back to ProceduralLod1Layer instead of a blank canvas. */
export const GLB_LOD1_URL = `${import.meta.env.BASE_URL}models/satellite/satellite-lod1.glb`;

/**
 * W59: the GLB node/material PIPELINE (RW/dish node predicates, the D-30
 * reflector contract, the audit 2.1(c) per-mesh state set, the audit 4.3
 * eclipse wing-power ramp, the scene clone/prepare + disposal pair, and the
 * audit 3.3 LOD1 geometry + swap decision) moved VERBATIM to the sibling
 * `./satelliteGltfPipeline`. None of it needs React — it is three.js
 * scene-graph work plus pure maths — so leaving it here made this module
 * export seventeen non-components and cost the GLB satellite its Fast
 * Refresh hot patch.
 *
 * NOT re-exported: a re-export trips `react/only-export-components` just as
 * hard as the original declaration (the rule flags the export statement, not
 * the definition), so re-exporting would silence nothing. The component's
 * only importer — `Satellite3DViewerR3F.tsx` — wants just the default
 * export, and `tests/unit/gltfPipeline.test.ts` now imports the pipeline
 * symbols from their real home.
 */
import {
  buildLod1ProxyGroup,
  computeWingPower,
  disposePreparedMaterials,
  showLod0At,
  showLod1At,
  prepareGltfScene,
  type GltfParts,
} from './satelliteGltfPipeline';
// W59: the frame loop's PER-FRAME ARITHMETIC is shared with the procedural
// sibling through one three-free module — see satelliteModelMath.ts. Sharing
// it is what makes "both model paths write the SAME attitude convention" a
// checked invariant rather than two implementations that happen to agree today:
// `GuidanceVectorsSun.test.ts` pins the guidance arrow as the exact inverse of
// that convention, and it is only true if BOTH models actually call
// `safeAttitudeRad`.
import {
  advancePulsePhase,
  applyAttitude,
  applyRwThermal,
  applyWingPower as applyWingPowerVisual,
  blinkIntensity,
  pulseIntensity,
  solarArrayYawRad,
  thermalNodeTempC,
  thermalNodeTempOrNull,
  wheelSpinRadDelta,
  wrapAngle,
} from './satelliteModelMath';

const assetProbeCache = new Map<string, Promise<boolean>>();

/**
 * W63: the audit-4.3 wing-power ramp applied to a wing's panel materials.
 *
 * Hoisted to MODULE SCOPE (not declared inside the `useFrame` body) because an
 * inline `const f = (…) => {…}` allocates a fresh function object on EVERY
 * frame at the ~60 Hz display refresh — the exact per-frame-allocation
 * regression W59 removed from the procedural sibling, whose
 * `applyPanelEmissive` was hoisted for the same reason and is pinned by
 * `satelliteModelFrameContract.test.ts`. `inEclipse` and `xrayBoost` are the
 * two values the old closure captured; passing them as parameters makes the
 * hoist behaviour-identical. The arithmetic itself is the shared
 * `computeWingPower` (satelliteGltfPipeline.ts) — this helper only writes the
 * result onto the materials.
 */
function applyWingPower(
  mats: THREE.MeshStandardMaterial[],
  watts: number | undefined,
  inEclipse: boolean,
  xrayBoost: number,
): void {
  if (!mats.length || watts === undefined) return;
  applyWingPowerVisual(mats, computeWingPower(watts, inEclipse, xrayBoost));
}

/**
 * Exported for testability (SatelliteModelGLTF.test.ts): the probe is the only
 * runtime consumer of GLB_URL/GLB_LOD1_URL besides drei's useGLTF cache, and
 * the canvas component cannot render under jsdom — without this export the
 * "probe URLs carry the subpath" pin asserted over whatever an import fetched
 * (an empty set: vacuous). It stays in this module rather than moving to a
 * sibling because the probe cache + fetch must share this module's lifetime
 * with the two effects that call it; moving just the function to silence
 * `react/only-export-components` would split that state for a lint warning.
 */
export function checkAssetAvailable(url: string): Promise<boolean> {
  let probe = assetProbeCache.get(url);
  if (!probe) {
    probe = fetch(url, { method: 'HEAD' })
      .then((res) => res.ok)
      .catch(() => false);
    assetProbeCache.set(url, probe);
  }
  return probe;
}

interface SatelliteModelProps {
  /** Snapshot for the initial render (seed only). Live telemetry flows via
   *  `stateRef` — see useTwinStateRef — so the canvas never re-renders. */
  state?: SatelliteState;
  /** ENH-01: live store ref. When provided, the useFrame loop reads
   *  `stateRef.current` so 10 Hz telemetry flows WITHOUT React re-renders
   *  (the `state` prop then only seeds the initial render). */
  stateRef: React.MutableRefObject<SatelliteState>;
  shadingMode: ViewShading;
  showVectors: boolean;
  onSelect: (id: string) => void;
}

/**
 * Audit 3.3 (Wave 52): the distant-view LOD. Mounted only after a successful
 * HEAD probe of the LOD1 asset (see GltfSatellite), and wrapped in its own
 * boundary + Suspense there, so a missing/corrupt LOD1 degrades to the
 * ProceduralLod1Layer — never to a blank canvas. Prepares a clone of its own
 * with the same material pipeline as LOD0 and toggles its visibility by
 * camera distance.
 */
const GltfLod1Layer: React.FC = () => {
  const { scene } = useGLTF(GLB_LOD1_URL);
  const { normalMaps: normalMapsEnabled } = useQualityFeature();
  const prepared = useMemo<GltfParts>(
    () => prepareGltfScene(scene, normalMapsEnabled),
    [scene, normalMapsEnabled]
  );
  const layerRef = useRef<THREE.Group>(null);
  const worldPosScratch = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => () => disposePreparedMaterials(prepared), [prepared]);

  useFrame((state) => {
    if (!layerRef.current) return;
    // updateWorldMatrix: the group's matrix may be stale on its first frame
    // (it mounts hidden), so compute the world position explicitly.
    layerRef.current.updateWorldMatrix(false, false);
    layerRef.current.getWorldPosition(worldPosScratch);
    // W59: showLod1At, not lodSwapDecision — the latter allocates a fresh
    // { showLod0, showLod1 } literal on EVERY frame of a 60 Hz loop, for a
    // pair of booleans that is immediately unpacked.
    layerRef.current.visible = showLod1At(state.camera.position.distanceTo(worldPosScratch));
  });

  return (
    <group ref={layerRef} visible={false}>
      <primitive object={prepared.root} />
    </group>
  );
};

/** Audit 3.3 closure: the ALWAYS-AVAILABLE LOD1 floor. While no LOD1 GLB
 *  existed at GLB_LOD1_URL, the distance swap fell back to a procedural proxy
 *  built from shared module geometries — ~1% of the hero's 8 266 tris, one
 *  shared material, no per-instance disposal.
 *
 *  LANE 2: a real LOD1 now ships (3 080 tris, 37% of LOD0, 178 KiB), produced
 *  at LOWER SUBDIVISION in Blender via ORBITDECK_LOD_SCALE rather than by
 *  post-hoc decimation — see tools/blender/build_satellite.py and the header of
 *  scripts/export-satellite-lod1-glb.mjs for why the node-side simplifier could
 *  never have worked on this flat-shaded asset. So GltfLod1Layer is now the path
 *  actually taken at distance.
 *
 *  This proxy is KEPT as the fallback, not deleted: it is what keeps a missing
 *  or corrupt LOD1 degrading to a cheaper model rather than to a blank canvas,
 *  which is the whole point of the HEAD probe above. */
//
// W59: the five LOD1_* geometry/material singletons moved with
// `buildLod1ProxyGroup` into `satelliteGltfPipeline.ts`, where the proxy is
// actually assembled. They stay module scope, so their lifetime is unchanged.
const ProceduralLod1Layer: React.FC = () => {
  const { group } = useMemo(() => buildLod1ProxyGroup(), []);
  const layerRef = useRef<THREE.Group>(null);
  const worldPosScratch = useMemo(() => new THREE.Vector3(), []);

  useFrame((state) => {
    if (!layerRef.current) return;
    layerRef.current.updateWorldMatrix(false, false);
    layerRef.current.getWorldPosition(worldPosScratch);
    // W59: showLod1At, not lodSwapDecision — the latter allocates a fresh
    // { showLod0, showLod1 } literal on EVERY frame of a 60 Hz loop, for a
    // pair of booleans that is immediately unpacked.
    layerRef.current.visible = showLod1At(state.camera.position.distanceTo(worldPosScratch));
  });

  return (
    <group ref={layerRef} visible={false}>
      <primitive object={group} />
    </group>
  );
};

// AUDIT FIX: `showVectors` used to be accepted in the props type and then
// silently dropped here — with the shipped GLB (the production path) the
// viewer's "Toggle Orbital Guidance Vectors" button was a no-op. It is now
// destructured and drives the shared <GuidanceVectors/> mounted below.
const GltfSatellite: React.FC<SatelliteModelProps> = ({ stateRef: liveStateRef, shadingMode, showVectors, onSelect }) => {
  const { scene } = useGLTF(GLB_URL);

  const groupRef = useRef<THREE.Group>(null);
  // BUG-01 fix: no local mirror + no render-time write. The frame loop reads
  // the live store ref directly (and the seeded `state` prop only mattered
  // pre-subscription), so there is no second ref to keep in sync.

  // BUG-01 fix (rule 1): the GLTF node/material discoveries written into ~16
  // refs during the `prepared` render below now live on the memo result
  // itself. The useFrame loop closes over that render-scoped value (R3F
  // re-registers the callback every render), so there is no mirror ref to
  // tear under concurrent rendering.

  const rw2PhaseRef = useRef(0);
  const st1PhaseRef = useRef(0);
  // AUDIT FIX: ST-2's pulse borrowed ST-1's accumulator, so an unlocked ST-2
  // with a LOCKED ST-1 sat at a frozen intensity instead of blinking. Each
  // tracker owns its phase now.
  const st2PhaseRef = useRef(0);
  const ledPhaseRef = useRef(0);
  const dishPhaseRef = useRef(0);
  const xrayBoostRef = useRef(1);

  // K4-26: the FLIR thermal pass writes six materials every frame. It called
  // getThermalColor() at each site, and that helper is literally
  // getThermalColorInto(new THREE.Color(), tempC) (thermalPalette.ts) -
  // six short-lived THREE.Color allocations per frame, 60x a second, for
  // values that are copied into a material and immediately dropped. The
  // procedural sibling was already fixed for exactly this
  // (its own `thermalScratchRef`); the GLB path is the PRODUCTION path and was
  // missed. ONE scratch ref serves all six sites - each colour is consumed
  // by the material copy() before the next call overwrites it.
  const thermalScratchRef = useRef<THREE.Color>(new THREE.Color());

  // Audit 3.3: probe the LOD1 asset once per session — checkAssetAvailable
  // caches the probe promise in a module-level Map keyed by URL, so the
  // result is decided on first mount and NEVER re-probed. A transient HEAD
  // failure (or a host that refuses HEAD with 405) therefore pins this
  // session to the procedural proxy even if the GLB would have loaded; there
  // is deliberately no retry, because the proxy is the always-available
  // floor. Until the probe resolves the swap machinery stays dormant (LOD0
  // always visible, procedural proxy as the distant layer).
  const [lod1GlbAvailable, setLod1GlbAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    checkAssetAvailable(GLB_LOD1_URL).then((ok) => {
      if (cancelled) return;
      // Warm drei's cache as soon as the probe confirms the asset exists, so
      // the LOD1 layer below usually mounts already-parsed. Gated on the
      // probe (unlike the hero's parallel preload in
      // SatelliteModelGltfOrProcedural) so a missing asset never caches a
      // rejection here; while the parse is still in flight the Suspense
      // fallback below renders the procedural proxy, never a blank gap.
      // Guarded like the hero preload: test mocks may lack .preload.
      if (ok && typeof useGLTF.preload === 'function') useGLTF.preload(GLB_LOD1_URL);
      setLod1GlbAvailable(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const lod0GroupRef = useRef<THREE.Group>(null);
  const lodDistanceScratch = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    // X-ray snapshot shape is { latest: { fluxClass, ... }, history, fetchedAt } -
    // the class lives on .latest (and history entries), matching SatelliteModel.tsx
    // own flare-boost subscription.
    const applyXray = (xray: ReturnType<typeof selectXray>) => {
      const fluxClass = xray?.latest?.fluxClass ?? '';
      xrayBoostRef.current = fluxClass.toUpperCase().startsWith('X') ? SOLAR_XRAY_BOOST : 1.0;
    };
    // K4-41: zustand subscribe() does NOT replay current state. Without this
    // seed the ref kept its useRef(1) initial value until the first telemetry
    // poll landed (TELEMETRY_POLL_MS = 5000), so an X-class flare already in
    // the store at mount rendered the solar wings unboosted for up to 5 s.
    // Seed first, then subscribe - exactly as the procedural SatelliteModel
    // does for its own xray subscription.
    applyXray(selectXray(useTelemetryStore.getState()));
    return useTelemetryStore.subscribe((snap) => applyXray(selectXray(snap)));
  }, []);

  const isThermal = shadingMode === 'thermal';
  const wireframe = shadingMode === 'wireframe';

  // A16-M1 parity: the MLI normal map is a software-rasteriser-gated
  // feature (3d/README.md:90-95). The shipped GLB is the PRODUCTION path, so
  // it resolves the same `useQualityFeature().normalMaps` the procedural
  // sibling gates on. `prepareGltfScene` is pure, so the resolved capability is
  // passed in as an argument; the memo depends on it because a tier change must
  // re-prepare, and the `[prepared]` disposal effect below releases the
  // superseded clones.
  const { normalMaps: normalMapsEnabled } = useQualityFeature();
  const prepared = useMemo<GltfParts>(
    () => prepareGltfScene(scene, normalMapsEnabled),
    [scene, normalMapsEnabled]
  );
  // A16-H2 fix: the memo must NOT depend on `wireframe`. Re-cloning the
  // whole GLTF scene (materials + node discovery) on every wireframe
  // toggle leaked every previous clone's materials — the old clones were
  // never disposed. Wireframe is now applied imperatively over the stable
  // clone set in the effect below.

  // A16-H2: wireframe is a per-material flag — toggle it on the stable clone
  // set instead of rebuilding the set.
  useEffect(() => {
    prepared.root.traverse((obj: THREE.Object3D) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        // m01 (A12 gate unblock, type-only): base THREE.Material has no `wireframe` —
        // GLTF meshes carry MeshStandardMaterial which does. No runtime change.
        if (m) (m as THREE.MeshStandardMaterial).wireframe = wireframe;
      }
    });
  }, [prepared, wireframe]);

  // A16-H2: release the CLONED MATERIALS once per unique resource when the
  // clone set is replaced or unmounted. R3F does NOT auto-dispose objects
  // handed to <primitive>, so without this every remount leaked a full set
  // of MeshStandardMaterials.
  //
  // AUDIT FIX: this effect used to ALSO dispose the clone's geometries —
  // but Object3D.clone() SHARES geometry with the source scene (three's
  // Mesh.copy assigns `this.geometry = source.geometry`), and the source is
  // drei's module-level useGLTF cache. Disposing it from a clone tore down
  // the GPU buffers of the cached asset on every unmount (re-upload hitch on
  // remount; blank twin if two viewers ever coexist). Geometries belong to
  // the loader cache — this component must not touch them.
  useEffect(() => {
    return () => disposePreparedMaterials(prepared);
  }, [prepared]);

  useFrame((state, delta) => {
    // BUG-01 fix: read the live store ref directly. The per-frame sync line
    // (`if (liveStateRef) stateRef.current = ...`) wrote a ref outside an
    // event/effect — that write is now a READ of the single source of truth.
    const s = liveStateRef.current;

    // 1. Attitude Kinematics
    // W59: same `safeAttitudeRad` the procedural sibling calls — one
    // definition of X=pitch / Y=yaw / Z=roll, with the same non-finite
    // fallback to a level attitude (a NaN in `rotation` writes an all-NaN
    // `matrixWorld` that hides the entire satellite subtree silently).
    if (groupRef.current) {
      applyAttitude(groupRef.current.rotation, s.attitude);
    }

    // 2. Reaction wheels spin
    const rw1 = s.reactionWheels.find(w => w.id === 1);
    const rw2 = s.reactionWheels.find(w => w.id === 2);
    const rw3 = s.reactionWheels.find(w => w.id === 3);
    const rw4 = s.reactionWheels.find(w => w.id === 4);

    // W59: `react(immutability)` flags the wheel-spinning writes below because
    // `prepared` was handed to `useMemo`. SUPPRESSED WITH REASON — it is a
    // false positive on the R3F imperative idiom, and the rule's suggested
    // fix would break the twin.
    //
    // Why it is safe: `prepared` is a `useMemo` over `(scene, normalMapsEnabled)`
    // — a NEW clone set per dependency change, never mutated in place, and
    // React only reads it when those deps change. The frame loop then animates
    // the three.js objects that set CONTAINS. That is not "mutating a value
    // after render" in any sense the rule protects: nothing renders FROM
    // `prepared` except `<primitive object={prepared.root} />`, whose identity
    // is the memo's identity. A rotation written here is the three.js
    // transform the renderer reads on the next draw — putting it in state
    // would re-render React 60x a second to move a mesh, and would not make
    // the value any less "mutated". This is the same contract the sibling
    // `GroundStationBeams` and `StripChart` rAF loops have.
    //
    // The audit 2.1(c) `hasPerMeshMaterialState` set is what makes this
    // safe rather than a shared-material aliasing bug: every clone the frame
    // loop writes (RW_1..4, ST_1/2, panels, bus, radiator) deliberately BYPASSES
    // the dedup cache, so no two meshes share a mutated material.
    // oxlint-disable-next-line react/immutability
    if (prepared.rw1Mesh && rw1) prepared.rw1Mesh.rotation.y = wrapAngle(prepared.rw1Mesh.rotation.y + wheelSpinRadDelta(rw1.speedRpm, delta, RW_ROTATION_FACTOR));
    // oxlint-disable-next-line react/immutability
    if (prepared.rw2Mesh && rw2) prepared.rw2Mesh.rotation.y = wrapAngle(prepared.rw2Mesh.rotation.y + wheelSpinRadDelta(rw2.speedRpm, delta, RW_ROTATION_FACTOR));
    // oxlint-disable-next-line react/immutability
    if (prepared.rw3Mesh && rw3) prepared.rw3Mesh.rotation.y = wrapAngle(prepared.rw3Mesh.rotation.y + wheelSpinRadDelta(rw3.speedRpm, delta, RW_ROTATION_FACTOR));
    // oxlint-disable-next-line react/immutability
    if (prepared.rw4Mesh && rw4) prepared.rw4Mesh.rotation.y = wrapAngle(prepared.rw4Mesh.rotation.y + wheelSpinRadDelta(rw4.speedRpm, delta, RW_ROTATION_FACTOR));

    // 3. Solar array sun tracking
    // W59: `solarArrayYawRad` — one drive angle for both rigidly yoked wings,
    // and a non-finite sun angle leaves them where they are instead of
    // snapping to a fabricated hinge angle.
    const sa0 = s.solarArrays[0];
    const wingYaw = solarArrayYawRad(sa0?.sunAngleDeg);
    if (wingYaw !== null) {
      if (prepared.solarPort) prepared.solarPort.rotation.y = wingYaw;
      if (prepared.solarStarboard) prepared.solarStarboard.rotation.y = wingYaw;
    }

    // 4. Solar panel power ramp — audit 4.3: in the Earth's umbra the wings
    // see no sun. The engine's `inEclipse` (types/satellite.ts, written each
    // tick by physicsEngine.ts) is the same eclipse truth the scene's
    // geometric umbra agrees with. `computeWingPower` kills the emissive and
    // shifts the albedo to a cool earthshine blue while occluded.
    const inEclipse = s.inEclipse === true;
    const portWing = s.solarArrays.find(w => w.panel === 'Port');
    const stbdWing = s.solarArrays.find(w => w.panel === 'Starboard');
    applyWingPower(prepared.portPanelMats, portWing?.powerWatts, inEclipse, xrayBoostRef.current);
    applyWingPower(prepared.starboardPanelMats, stbdWing?.powerWatts, inEclipse, xrayBoostRef.current);

    // 5. RW-2 Bearing Anomaly Thermal Shader & Status
    {
      const rw2Mat = prepared.rw2Mat;
      const { nextPhase } = applyRwThermal(
        rw2Mat,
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

    // 6. Spare RW-4 Active Indicator
    const rw4Mat = prepared.rw4Mat;
    if (rw4Mat && rw4) {
      if (rw4.isActive) {
        rw4Mat.color.setHex(COLOR_GREEN_ACTIVE);
        rw4Mat.emissive.setHex(COLOR_INDIGO_RW2_PULSE_BASE);
        rw4Mat.emissiveIntensity = 0.6;
      } else {
        rw4Mat.color.setHex(COLOR_RW2_HOUSING_HEX);
        rw4Mat.emissive.setHex(COLOR_HEX_BLACK);
        rw4Mat.emissiveIntensity = 0;
      }
    }

    // 7. Star Tracker 1 & 2 Lock Loss Alert
    const st1 = s.starTrackers.find(st => st.id === 1);
    const st1Mat = prepared.st1Mat;
    if (st1Mat && st1 && st1Mat.emissive) {
      if (!st1.locked) {
        st1Mat.emissive.setHex(COLOR_RED_CRITICAL);
        st1PhaseRef.current = advancePulsePhase(st1PhaseRef.current, delta, ST1_PULSE_FREQ, Math.PI * 2);
        st1Mat.emissiveIntensity = pulseIntensity(st1PhaseRef.current, ST1_PULSE_BASE, ST1_PULSE_AMP);
      } else {
        st1Mat.emissive.setHex(COLOR_SKY_BLUE);
        st1Mat.emissiveIntensity = 0.3;
      }
    }

    const st2 = s.starTrackers.find(st => st.id === 2);
    const st2Mat = prepared.st2Mat;
    if (st2Mat && st2 && st2Mat.emissive) {
      if (!st2.locked) {
        st2Mat.emissive.setHex(COLOR_RED_CRITICAL);
        // AUDIT FIX (this file): ST-2 owns its phase accumulator — the old code
        // advanced st1PhaseRef here, so an unlocked ST-2 with a LOCKED ST-1 sat
        // at a frozen intensity instead of blinking.
        st2PhaseRef.current = advancePulsePhase(st2PhaseRef.current, delta, ST1_PULSE_FREQ, Math.PI * 2);
        st2Mat.emissiveIntensity = pulseIntensity(st2PhaseRef.current, ST1_PULSE_BASE, ST1_PULSE_AMP);
      } else {
        st2Mat.emissive.setHex(COLOR_SKY_BLUE);
        st2Mat.emissiveIntensity = 0.3;
      }
    }

    // 8. S-Band Dish Lissajous Sway (W102a) — D-30: `prepared.dishMesh` is the
    //    reflector node, resolved by name rank (see dishReflectorNodeRank).
    const dish = prepared.dishMesh;
    if (dish && s.rf.carrierLock) {
      // W63: the phase goes through `advancePulsePhase` (like every other
      // pulse in both model paths) instead of a bare `+=`, so a poisoned
      // (non-finite) delta holds the last pose rather than writing NaN into
      // dish.rotation.x/y — the all-NaN matrixWorld three never recomputes
      // from finite numbers again.
      //
      // Deliberately NOT `wrapAngle`-wrapped: the y term is
      // `sin(phase * DISH_SWAY_FREQ2_RATIO)` with an IRRATIONAL ratio (1.618),
      // so a 2π wrap of `phase` would shift `phase * 1.618` by a non-multiple
      // of 2π and snap the y-sway every ~3.6 s. The phase must stay unwrapped
      // for the Lissajous figure to remain continuous. The unbounded growth is
      // benign here — at 0.14 Hz the phase advances ~0.88 rad/s, far below the
      // magnitude where `Math.sin` loses perceptible precision for a 3° sway.
      dishPhaseRef.current = advancePulsePhase(
        dishPhaseRef.current,
        delta,
        DISH_SWAY_FREQ_HZ,
        Math.PI * 2,
      );
      const swayRad = THREE.MathUtils.degToRad(DISH_SWAY_DEG);
      dish.rotation.x = Math.sin(dishPhaseRef.current) * swayRad;
      dish.rotation.y = Math.sin(dishPhaseRef.current * DISH_SWAY_FREQ2_RATIO) * swayRad;
    }

    // 9. Carrier Lock LED Beacon
    const beaconMat = prepared.beaconMat;
    if (beaconMat && beaconMat.emissive) {
      if (!s.rf.carrierLock) {
        ledPhaseRef.current = advancePulsePhase(ledPhaseRef.current, delta, LED_BLINK_FREQ_HZ, Math.PI);
        const blink = blinkIntensity(ledPhaseRef.current, LED_UNLOCKED_PEAK, LED_UNLOCKED_BASE);
        beaconMat.emissive.setHex(COLOR_RED_CRITICAL);
        beaconMat.emissiveIntensity = blink;
      } else {
        beaconMat.emissive.setHex(COLOR_VEL_VEC_GREEN);
        beaconMat.emissiveIntensity = LED_LOCKED_INTENSITY;
      }
    }

    // 9. FLIR False-Color Thermal Mode — parity with the procedural model's
    // B-05 full-spacecraft ramp (AUDIT FIX: this path used ad-hoc `|| 24` /
    // `|| 18` fallbacks that disagreed with tuning.ts, and `||` treated a
    // legitimate 0 °C reading as missing).
    if (isThermal) {
      const obcTemp = thermalNodeTempC(s.thermalNodes, 'OBC', THERMAL_FALLBACK_OBC_C);
      const radTemp = thermalNodeTempC(s.thermalNodes, 'PAYLOAD', THERMAL_FALLBACK_PAYLOAD_C);
      if (prepared.busMat) {
        const c = getThermalColorInto(thermalScratchRef.current, obcTemp);
        prepared.busMat.color.copy(c);
        prepared.busMat.emissive.copy(c);
        prepared.busMat.emissiveIntensity = 0.45;
      }
      if (prepared.radiatorMat) {
        const c = getThermalColorInto(thermalScratchRef.current, radTemp);
        prepared.radiatorMat.color.copy(c);
        prepared.radiatorMat.emissive.copy(c);
        prepared.radiatorMat.emissiveIntensity = 0.45;
      }
      // Battery node drives the radiator (thermally coupled plates) and the
      // propulsion node tints the bus (tank inside the bus volume) — same
      // coupling the procedural model applies. Node ids must match the
      // engine's roster ('BAT', not 'BATTERY').
      //
      // W59: `thermalNodeTempOrNull` (not a bare `find`) so a node that exists
      // but reads NaN cannot paint a plate through the FLIR ramp — the ramp
      // does NOT fold NaN: `Math.max(0, Math.min(1, NaN))` is NaN, the segment
      // loop finds nothing, and the tail renders WHITE-HOT, the hottest colour.
      const batNode = thermalNodeTempOrNull(s.thermalNodes, 'BAT');
      if (prepared.radiatorMat && batNode !== null) {
        const c = getThermalColorInto(thermalScratchRef.current, batNode);
        prepared.radiatorMat.color.copy(c);
        prepared.radiatorMat.emissive.copy(c);
      }
      const propNode = thermalNodeTempOrNull(s.thermalNodes, 'PROPULSION');
      if (prepared.busMat && propNode !== null) {
        const c = getThermalColorInto(thermalScratchRef.current, propNode);
        prepared.busMat.color.copy(c);
        prepared.busMat.emissive.copy(c);
      }
      const rwBoxNode = thermalNodeTempOrNull(s.thermalNodes, 'RW_BOX');
      if (prepared.rw2Mat && rwBoxNode !== null) {
        const c = getThermalColorInto(thermalScratchRef.current, rwBoxNode);
        prepared.rw2Mat.color.copy(c);
        prepared.rw2Mat.emissive.copy(c);
        prepared.rw2Mat.emissiveIntensity = 0.45;
      }
    }

    // 10. Audit 3.3: distance-based LOD swap. LOD1 is ALWAYS available —
    //     the glTF asset when the probe found one, else the procedural proxy
    //     (audit 3.3 closure) — so LOD0 hides exactly at the swap threshold.
    //     W59: the allocation-free `showLod0At`/`showLod1At` halves of
    //     `lodSwapDecision` (see satelliteGltfPipeline.ts) — one boolean per
    //     layer instead of a fresh `{ showLod0, showLod1 }` literal per frame.
    if (lod0GroupRef.current && groupRef.current) {
      groupRef.current.updateWorldMatrix(false, false);
      groupRef.current.getWorldPosition(lodDistanceScratch);
      // W59: showLod0At for the same allocation reason as the LOD1 layers.
      lod0GroupRef.current.visible = showLod0At(
        state.camera.position.distanceTo(lodDistanceScratch)
      );
    }
  });

  return (
    <group ref={groupRef} onClick={(e) => { e.stopPropagation(); onSelect('Satellite'); }}>
      <group ref={lod0GroupRef}>
        <primitive object={prepared.root} />
      </group>
      {lod1GlbAvailable ? (
        <GltfLoadBoundary fallback={<ProceduralLod1Layer />}>
          {/* Inner Suspense: a LOD1 (re)load suspends ONLY this layer — the
              already-resolved LOD0 above keeps rendering. The proxy is the
              Suspense FALLBACK (not null) because at distance ≥25 LOD0 is
              hidden by showLod0At in the frame loop: a null fallback left
              the satellite INVISIBLE until the LOD1 parse finished on slow
              networks. A corrupt/failed LOD1 falls back to the same proxy
              via the boundary. */}
          <Suspense fallback={<ProceduralLod1Layer />}>
            <GltfLod1Layer />
          </Suspense>
        </GltfLoadBoundary>
      ) : (
        <ProceduralLod1Layer />
      )}
      {/* Guidance arrows + body axes — the shared component the GLB path
          used to omit entirely (the dead-toggle bug). Sits inside the
          attitude group so the arrows ride the same rotation as the model. */}
      <GuidanceVectors stateRef={liveStateRef} showVectors={showVectors} />
    </group>
  );
};

/**
 * A16-L6 fix: GLB-load failures used to bubble all the way to the
 * viewer-wide ErrorBoundary (killing the whole 3D twin) whenever
 * `checkAssetAvailable`'s HEAD probe lied about — or raced — the actual
 * parse. This narrow boundary sits ABOVE the Suspense so it also catches
 * `useGLTF` promise rejections, logs at warn level, and falls back to the
 * procedural model instead of the blank-canvas boundary state.
 */
class GltfLoadBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn('[OrbitDeck] GLB model failed to load — using procedural model:', error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export const SatelliteModelGltfOrProcedural: React.FC<SatelliteModelProps> = (props) => {
  const [glbOk, setGlbOk] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    // Preload in PARALLEL with the probe: the HEAD round-trip used to gate the
    // real fetch, so the GLB only STARTED downloading after the probe
    // resolved — dead network time on the critical path. preload() is
    // fire-and-forget (it just warms drei's cache; a 404 caches a rejection
    // that the boundary below then handles as the procedural fallback).
    // Guarded: drei's preload is a static on the real useGLTF, but test
    // mocks replace the module with a bare hook (no .preload) — a missing
    // preload degrades to the old probe-gated fetch instead of throwing.
    if (typeof useGLTF.preload === 'function') useGLTF.preload(GLB_URL);
    checkAssetAvailable(GLB_URL).then((ok) => {
      if (!cancelled) setGlbOk(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // glbOk === null (probe pending): keep the procedural model MOUNTED as the
  // Suspense fallback instead of swapping it out for an Html loading box and
  // then popping the GLB in — the old three-state flicker (procedural ->
  // loading box -> GLB). With the preload racing the probe, the GLB is
  // usually already parsed by the time the probe resolves, so the swap is
  // invisible; while it is not, the procedural model simply stays on screen.
  if (glbOk === false) {
    return <SatelliteModel {...props} />;
  }
  return (
    <GltfLoadBoundary fallback={<SatelliteModel {...props} />}>
      <Suspense fallback={<SatelliteModel {...props} />}>
        <GltfSatellite {...props} />
      </Suspense>
    </GltfLoadBoundary>
  );
};

export default SatelliteModelGltfOrProcedural;
