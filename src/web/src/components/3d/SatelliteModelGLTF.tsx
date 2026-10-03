import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import type { SatelliteState } from '../../types/satellite';
import { SatelliteModel, type ViewShading } from './SatelliteModel';
import { useQualityFeature } from './ViewerContext';
import {
  getGoldMLITexture,
  getSilverMLITexture,
  getSolarCellTexture,
  getCarbonFiberTexture,
  getMLINormalMap,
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
  COLOR_SOLAR_PANEL_EMISSIVE,
  COLOR_HEX_BLACK,
  COLOR_HEX_WHITE,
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

const GLB_URL = '/models/satellite/satellite.glb';
/** Audit 3.3 (Wave 52): distant-view LOD. The asset is NOT shipped yet (the
 *  export pipeline cannot reduce the flat-shaded source — see
 *  scripts/export-satellite-lod1-glb.mjs). Everything below degrades to
 *  LOD0-only when the file is absent, exactly like today. */
const GLB_LOD1_URL = '/models/satellite/satellite-lod1.glb';

/** Audit 3.3: camera-to-satellite distance at/above which the LOD1 model is
 *  shown (LVLH closeups sit at ~6-14 units, the ECI pullback at ~96). */
export const GLTF_LOD_SWAP_DISTANCE = 25;

const assetProbeCache = new Map<string, Promise<boolean>>();

function checkAssetAvailable(url: string): Promise<boolean> {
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

export function isRw1Node(name: string): boolean {
  return /RW[_\-# ]?1(?!\d)/i.test(name);
}
export function isRw2Node(name: string): boolean {
  return /RW[_\-# ]?2(?!\d)/i.test(name);
}
export function isRw3Node(name: string): boolean {
  return /RW[_\-# ]?3(?!\d)/i.test(name);
}
export function isRw4Node(name: string): boolean {
  return /RW[_\-# ]?4(?!\d)/i.test(name);
}

/**
 * D-30: the W102a dish sway must drive the antenna REFLECTOR, not one of the
 * ~20 nodes the old `/DISH/i` test also matched. In the shipped asset the
 * reflector is the contract node `DISH` (mesh "Cone", material DISH_MESH) and
 * the antenna sub-assembly sits as FLAT siblings in the scene graph, so the
 * regex picked whichever DISH-* node was traversed LAST — `DISH_TRIPOD_FOOT_240`
 * (a floor pad) — because the tripods are the final DISH-* nodes in the file.
 *
 * Preference list, most canonical first. Index 0 is the node name pinned by
 * `tests/unit/gltfPipeline.test.ts`; the rest are the export-pipeline variants
 * seen elsewhere in this contract (Blender `.001` suffixes, `Parent/Child`
 * paths). Deliberately EXCLUDES every `DISH_*` sub-part name.
 */
export const DISH_REFLECTOR_NODE_NAMES = [
  'DISH',
  'DISH_REFLECTOR',
  'DISH_MAIN',
  'DISH_ANTENNA',
  'ANTENNA_DISH',
  'SBAND_DISH',
] as const;

/**
 * Preference rank of a node name for the dish reflector, or -1 when the node
 * is not the reflector. Matching is on whole name segments (`DISH`, or the
 * `DISH` segment of `Bus/DISH` / `DISH.001`) — never a substring, so
 * DISH_FEED_STRUT / DISH_FEED_HORN / DISH_GIMBAL / DISH_TRIPOD_* / DISH_RIM /
 * DISH_SUBREFLECTOR all return -1.
 */
export function dishReflectorNodeRank(name: string): number {
  if (!name) return -1;
  let best = -1;
  for (const segment of name.toUpperCase().split(/[./\\/]+/)) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const idx = (DISH_REFLECTOR_NODE_NAMES as readonly string[]).indexOf(trimmed);
    if (idx >= 0 && (best < 0 || idx < best)) best = idx;
  }
  return best;
}

/** True only for the dish reflector node (see `dishReflectorNodeRank`). */
export function isDishReflectorNode(name: string): boolean {
  return dishReflectorNodeRank(name) >= 0;
}

/** BUG-01 fix: GLTF node/material discoveries from the `prepared` traversal.
 *  Render-scoped values carried on the memo result (useFrame reads them via
 *  its re-registered closure) — replaces the ~16 refs previously written
 *  during render. Not-found nodes stay `null`, so the frame loop's existing
 *  `if (x && rw)` guards keep applying unchanged. */
export interface GltfParts {
  root: THREE.Object3D;
  rw1Mesh: THREE.Object3D | null;
  rw2Mesh: THREE.Object3D | null;
  rw3Mesh: THREE.Object3D | null;
  rw4Mesh: THREE.Object3D | null;
  rw1Mat: THREE.MeshStandardMaterial | null;
  rw2Mat: THREE.MeshStandardMaterial | null;
  rw3Mat: THREE.MeshStandardMaterial | null;
  rw4Mat: THREE.MeshStandardMaterial | null;
  st1Mat: THREE.MeshStandardMaterial | null;
  st2Mat: THREE.MeshStandardMaterial | null;
  solarPort: THREE.Object3D | null;
  solarStarboard: THREE.Object3D | null;
  portPanelMats: THREE.MeshStandardMaterial[];
  starboardPanelMats: THREE.MeshStandardMaterial[];
  beaconMat: THREE.MeshStandardMaterial | null;
  busMat: THREE.MeshStandardMaterial | null;
  radiatorMat: THREE.MeshStandardMaterial | null;
  /** D-30: the antenna REFLECTOR node (`DISH`), resolved by
   *  `dishReflectorNodeRank` — not by traversal order. */
  dishMesh: THREE.Object3D | null;
}

/**
 * Audit 2.1(c) (Wave 52): nodes whose material clone carries PER-MESH runtime
 * state. The frame loop rewrites these clones' color/emissive every frame
 * (RW fault shaders, BUS/RADIATOR thermal tints, star-tracker lock blink,
 * carrier LED, solar power ramp), so their clones can never be shared with
 * another mesh — even when the glTF source material is shared (in the shipped
 * asset RW_1..RW_4 all share the MLI_SILVER material with several static
 * meshes, and RW_2/RW_3 even reference the same mesh). Everything NOT in this
 * set is deduplicated to one clone per source material.
 */
export function hasPerMeshMaterialState(nodeName: string): boolean {
  if (!nodeName) return false;
  const name = nodeName.toUpperCase();
  return (
    name === 'BUS' ||
    name === 'RADIATOR' ||
    /^RW_[1-4]$/.test(name) ||
    /^ST_[12](_LENS)?$/.test(name) ||
    /^PANEL_(PORT|STARBOARD)_[123]$/.test(name) ||
    /LED_BEACON/.test(name)
  );
}

/**
 * Audit 4.3 (Wave 52): solar panels honestly dark in the Earth's umbra. The
 * engine's `inEclipse` flag (types/satellite.ts — written every tick by
 * physicsEngine.ts) is the same eclipse truth the scene's geometric umbra
 * agrees with (RealisticSpaceEnvironment.tsx:515-519). Extracted pure so the
 * sunlit ramp and the umbra override are unit-testable without a canvas.
 */
export interface WingPowerVisual {
  /** emissiveIntensity to apply. */
  intensity: number;
  /** emissive color to apply. */
  emissiveHex: number;
  /** albedo (color) to apply — the panel tint. */
  albedoHex: number;
}

/** Audit 4.3: cool blue earthshine tint for panel albedo while in the umbra. */
export const COLOR_ECLIPSE_PANEL_ALBEDO = 0x8fa8c9;

/**
 * Pure mapping from wing watts + umbra flag to panel visuals.
 * In umbra the wings see no sun: power -> ~0 (emissive killed), and the
 * albedo takes a slight blue earthshine shift. Sunlit behavior is identical
 * to the pre-Wave-52 ramp.
 */
export function computeWingPower(watts: number, inEclipse: boolean, xrayBoost: number): WingPowerVisual {
  if (inEclipse) {
    return { intensity: 0, emissiveHex: COLOR_HEX_BLACK, albedoHex: COLOR_ECLIPSE_PANEL_ALBEDO };
  }
  const t = THREE.MathUtils.clamp(
    (watts - SOLAR_POWER_LOW_W) / (SOLAR_POWER_HIGH_W - SOLAR_POWER_LOW_W),
    0,
    1,
  );
  return {
    intensity: SOLAR_POWER_BASE_INTENSITY * t * xrayBoost,
    emissiveHex: t > 0 ? COLOR_SOLAR_PANEL_EMISSIVE : COLOR_HEX_BLACK,
    albedoHex: COLOR_HEX_WHITE,
  };
}

/**
 * Audit 2.1(c) (Wave 52): clone + prepare the materials of a cloned GLTF scene,
 * DEDUPLICATING clones per SOURCE material (a Map<THREE.Material,
 * THREE.Material>, as the audit prescribes) so the ~45 meshes sharing
 * BOOM_ROD, the ~22 sharing DARK_CARBON, etc. all bind ONE material — one
 * texture upload and one uniform block instead of one per mesh. Meshes with
 * per-mesh runtime state (see `hasPerMeshMaterialState`) deliberately bypass
 * the cache so the fault-shader hot path stays bound per mesh.
 *
 * `normalMapsEnabled` is the software-rasteriser capability flag resolved by
 * the caller's `useQualityFeature()` (ViewerContext.tsx:42-49). The GLB is the
 * PRODUCTION path, so it must honour the same gate the procedural sibling does
 * (SatelliteModel.tsx:239, 510/543) and the one 3d/README.md:90-95 documents.
 * Defaults to `true` so a caller that does not resolve the gate keeps the
 * pre-gate behaviour; every in-app caller passes the resolved value.
 */
export function prepareGltfScene(sourceScene: THREE.Object3D, normalMapsEnabled = true): GltfParts {
  const root = sourceScene.clone(true);
  const parts: GltfParts = {
    root,
    rw1Mesh: null,
    rw2Mesh: null,
    rw3Mesh: null,
    rw4Mesh: null,
    rw1Mat: null,
    rw2Mat: null,
    rw3Mat: null,
    rw4Mat: null,
    st1Mat: null,
    st2Mat: null,
    solarPort: null,
    solarStarboard: null,
    portPanelMats: [],
    starboardPanelMats: [],
    beaconMat: null,
    busMat: null,
    radiatorMat: null,
    dishMesh: null,
  };

  // D-30: best (lowest) reflector rank seen so far. The reflector is chosen
  // by preference rank, never by which candidate the traversal reached last.
  let dishReflectorRank = Number.POSITIVE_INFINITY;

  // Audit 2.1(c): one prepared clone per SOURCE material, shared across all
  // static meshes that use it. Stateful contract nodes bypass this cache.
  const sharedCloneCache = new Map<THREE.Material, THREE.Material>();

  root.traverse((obj: THREE.Object3D) => {
    const name = obj.name;

    if (/SOLAR_ARRAY_PORT/i.test(name)) {
      parts.solarPort = obj;
    } else if (/SOLAR_ARRAY_STARBOARD/i.test(name)) {
      parts.solarStarboard = obj;
    } else {
      const rank = dishReflectorNodeRank(name);
      if (rank >= 0 && rank < dishReflectorRank) {
        dishReflectorRank = rank;
        parts.dishMesh = obj;
      }
    }

    if (name === 'RW_1') parts.rw1Mesh = obj;
    else if (name === 'RW_2') parts.rw2Mesh = obj;
    else if (name === 'RW_3') parts.rw3Mesh = obj;
    else if (name === 'RW_4') parts.rw4Mesh = obj;

    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;

    const apply = (mat: THREE.Material) => {
      const stateful = hasPerMeshMaterialState(name);
      if (!stateful && sharedCloneCache.has(mat)) {
        return sharedCloneCache.get(mat) as THREE.MeshStandardMaterial;
      }
      const m = mat.clone() as THREE.MeshStandardMaterial;
      const matName = m.name.toUpperCase();
      if (matName.startsWith('MLI_GOLD')) {
        m.map = getGoldMLITexture();
        // "Make it real" pass: the GLB shipped with FLAT foil — the
        // procedural model's wrinkled-Kapton normal map was never applied
        // here. Tangent-space relief + IBL response is what turns the
        // painted box into crinkled gold MLI under the sun.
        m.normalMap = normalMapsEnabled ? getMLINormalMap() : null;
        m.normalScale = new THREE.Vector2(0.85, 0.85);
        m.envMapIntensity = 1.35;
        // Kapton is a warm AMBER film, not a dark mirror: the Blender
        // export's metalness 0.88 made the bus read dark olive against
        // the (mostly black) space IBL. Dielectric-ish foil + a warm
        // multiplier on the map restores the gold-leaf look.
        m.metalness = 0.55;
        m.roughness = 0.42;
        m.color = new THREE.Color(0xffe9c4);
        m.needsUpdate = true;
      } else if (matName.startsWith('MLI_SILVER')) {
        m.map = getSilverMLITexture();
        m.normalMap = normalMapsEnabled ? getMLINormalMap() : null;
        m.normalScale = new THREE.Vector2(0.7, 0.7);
        m.envMapIntensity = 1.5;
        m.roughness = 0.26;
      } else if (matName.startsWith('SOLAR_CELL')) {
        m.map = getSolarCellTexture();
        // Glossy coverglass: strong IBL glint, low roughness.
        m.envMapIntensity = 1.15;
        m.roughness = 0.18;
      } else if (matName.startsWith('DARK_CARBON')) {
        m.map = getCarbonFiberTexture();
        m.envMapIntensity = 0.8;
      } else if (matName.startsWith('DISH_MESH')) {
        // Bare aluminium dish picks up the space IBL — subtle but it is
        // what separates "matte sticker" from "hardware in vacuum".
        m.envMapIntensity = 1.2;
      }

      if (m.map) {
        m.color = new THREE.Color(COLOR_HEX_WHITE);
        m.needsUpdate = true;
      }
      if (!stateful) sharedCloneCache.set(mat, m);
      return m;
    };

    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(apply);
    } else if (mesh.material) {
      mesh.material = apply(mesh.material);
    }

    const activeMat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;

    if (name === 'BUS') parts.busMat = activeMat;
    else if (name === 'RADIATOR') parts.radiatorMat = activeMat;
    else if (name === 'RW_1') parts.rw1Mat = activeMat;
    else if (name === 'RW_2') parts.rw2Mat = activeMat;
    else if (name === 'RW_3') parts.rw3Mat = activeMat;
    else if (name === 'RW_4') parts.rw4Mat = activeMat;
    else if (/ST_1_LENS/i.test(name) || name === 'ST_1') parts.st1Mat = activeMat;
    else if (/ST_2_LENS/i.test(name) || name === 'ST_2') parts.st2Mat = activeMat;
    else if (/PANEL_PORT_[123]$/i.test(name)) parts.portPanelMats.push(activeMat);
    else if (/PANEL_STARBOARD_[123]$/i.test(name)) parts.starboardPanelMats.push(activeMat);
    else if (/LED_BEACON/i.test(name)) parts.beaconMat = activeMat;

    mesh.castShadow = false;
  });

  return parts;
}

/**
 * A16-H2: release CLONED MATERIALS once per unique resource when the clone set
 * is replaced or unmounted. R3F does NOT auto-dispose objects handed to
 * <primitive>, so without this every remount leaked a full set of
 * MeshStandardMaterials. Geometries are deliberately NOT disposed — see the
 * cleanup effect below (Object3D.clone() shares geometry with drei's cached
 * source; disposing it would tear down the loader cache's GPU buffers).
 */
export function disposePreparedMaterials(parts: GltfParts): void {
  const seenMaterials = new Set<THREE.Material>();
  parts.root.traverse((obj: THREE.Object3D) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (m && !seenMaterials.has(m)) {
        seenMaterials.add(m);
        m.dispose();
      }
    }
  });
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
    layerRef.current.visible = lodSwapDecision(
      state.camera.position.distanceTo(worldPosScratch)
    ).showLod1;
  });

  return (
    <group ref={layerRef} visible={false}>
      <primitive object={prepared.root} />
    </group>
  );
};

/** Audit 3.3 closure: the ALWAYS-AVAILABLE LOD1 floor. The simplified GLB
 *  asset cannot be produced without a Blender source (the shipped hero GLB
 *  is flat-shaded fragments MeshoptSimplifier provably cannot reduce), so the
 *  distance swap falls back to a procedural proxy built from shared module
 *  geometries — ~1% of the hero's 8 266 tris, one shared material, no
 *  per-instance disposal. This makes the LOD chain real today; when a real
 *  LOD1 GLB lands at GLB_LOD1_URL the probe flips back to GltfLod1Layer. */
const LOD1_BUS_GEOM = new THREE.BoxGeometry(0.9, 0.9, 0.7);
const LOD1_PANEL_GEOM = new THREE.BoxGeometry(0.9, 0.32, 0.02);
const LOD1_RW_GEOM = new THREE.CylinderGeometry(0.12, 0.12, 0.2, 10);
const LOD1_DISH_GEOM = new THREE.CylinderGeometry(0.26, 0.26, 0.05, 12);
const LOD1_MAT = new THREE.MeshStandardMaterial({ color: 0x9fb1c8, roughness: 0.7, metalness: 0.3 });

export function buildLod1ProxyGroup(): { group: THREE.Group; triCount: number } {
  const group = new THREE.Group();
  group.name = 'lod1-procedural-proxy';
  const meshes: Array<[THREE.BufferGeometry, string, [number, number, number], [number, number, number]?]> = [
    [LOD1_BUS_GEOM, 'LOD1_BUS', [0, 0, 0]],
    [LOD1_PANEL_GEOM, 'LOD1_PANEL_PORT', [-1.35, 0, 0], [0, 0, Math.PI / 2]],
    [LOD1_PANEL_GEOM, 'LOD1_PANEL_STARBOARD', [1.35, 0, 0], [0, 0, Math.PI / 2]],
    [LOD1_RW_GEOM, 'LOD1_RW_1', [0.12, 0.5, 0.2], [Math.PI / 2, 0, 0]],
    [LOD1_RW_GEOM, 'LOD1_RW_2', [0.12, 0.5, -0.2], [Math.PI / 2, 0, 0]],
    [LOD1_RW_GEOM, 'LOD1_RW_3', [-0.12, 0.5, 0.2], [Math.PI / 2, 0, 0]],
    [LOD1_RW_GEOM, 'LOD1_RW_4', [-0.12, 0.5, -0.2], [Math.PI / 2, 0, 0]],
    [LOD1_DISH_GEOM, 'LOD1_DISH', [0, 0, 0.9], [Math.PI / 2, 0, 0]],
  ];
  let triCount = 0;
  for (const [geometry, name, position, rotation] of meshes) {
    const mesh = new THREE.Mesh(geometry, LOD1_MAT);
    mesh.name = name;
    mesh.position.set(...position);
    if (rotation) mesh.rotation.set(...rotation);
    group.add(mesh);
    triCount += geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3;
  }
  return { group, triCount };
}

/** Pure swap decision shared by the LOD0/GLB-LOD1/procedural-LOD1 frame
 *  loops — pinned by a unit test so the three layers can never disagree. */
export function lodSwapDecision(
  dist: number,
  threshold: number = GLTF_LOD_SWAP_DISTANCE
): { showLod0: boolean; showLod1: boolean } {
  return { showLod0: dist < threshold, showLod1: dist >= threshold };
}

const ProceduralLod1Layer: React.FC = () => {
  const { group } = useMemo(() => buildLod1ProxyGroup(), []);
  const layerRef = useRef<THREE.Group>(null);
  const worldPosScratch = useMemo(() => new THREE.Vector3(), []);

  useFrame((state) => {
    if (!layerRef.current) return;
    layerRef.current.updateWorldMatrix(false, false);
    layerRef.current.getWorldPosition(worldPosScratch);
    layerRef.current.visible = lodSwapDecision(
      state.camera.position.distanceTo(worldPosScratch)
    ).showLod1;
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
  // getThermalColorInto(new THREE.Color(), tempC) (thermalPalette.ts:72) -
  // six short-lived THREE.Color allocations per frame, 60x a second, for
  // values that are copied into a material and immediately dropped. The
  // procedural sibling was already fixed for exactly this
  // (SatelliteModel.tsx:158); the GLB path is the PRODUCTION path and was
  // missed. ONE scratch ref serves all six sites - each colour is consumed
  // by the material copy() before the next call overwrites it.
  const thermalScratchRef = useRef<THREE.Color>(new THREE.Color());

  // Audit 3.3: probe the LOD1 asset once — the swap machinery stays dormant
  // (LOD0 always visible) until the file actually exists. The probe only
  // ever flips false->true (asset appearing), so no flicker from re-probes.
  const [lod1GlbAvailable, setLod1GlbAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    checkAssetAvailable(GLB_LOD1_URL).then((ok) => {
      if (!cancelled) setLod1GlbAvailable(ok);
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
    // Seed first, then subscribe - exactly as SatelliteModel.tsx:481-490 does.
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
    if (groupRef.current) {
      groupRef.current.rotation.x = (s.attitude.pitchDeg * Math.PI) / 180;
      groupRef.current.rotation.y = (s.attitude.yawDeg * Math.PI) / 180;
      groupRef.current.rotation.z = (s.attitude.rollDeg * Math.PI) / 180;
    }

    // 2. Reaction wheels spin
    const rw1 = s.reactionWheels.find(w => w.id === 1);
    const rw2 = s.reactionWheels.find(w => w.id === 2);
    const rw3 = s.reactionWheels.find(w => w.id === 3);
    const rw4 = s.reactionWheels.find(w => w.id === 4);

    if (prepared.rw1Mesh && rw1) prepared.rw1Mesh.rotation.y += (rw1.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;
    if (prepared.rw2Mesh && rw2) prepared.rw2Mesh.rotation.y += (rw2.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;
    if (prepared.rw3Mesh && rw3) prepared.rw3Mesh.rotation.y += (rw3.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;
    if (prepared.rw4Mesh && rw4) prepared.rw4Mesh.rotation.y += (rw4.speedRpm / 60) * Math.PI * 2 * delta * RW_ROTATION_FACTOR;

    // 3. Solar array sun tracking
    const sa0 = s.solarArrays[0];
    if (sa0) {
      const sunRad = (sa0.sunAngleDeg * Math.PI) / 180;
      if (prepared.solarPort) prepared.solarPort.rotation.y = Math.PI - sunRad;
      if (prepared.solarStarboard) prepared.solarStarboard.rotation.y = Math.PI - sunRad;
    }

    // 4. Solar panel power ramp — audit 4.3: in the Earth's umbra the wings
    // see no sun. The engine's `inEclipse` (types/satellite.ts, written each
    // tick by physicsEngine.ts) is the same eclipse truth the scene's
    // geometric umbra agrees with. `computeWingPower` kills the emissive and
    // shifts the albedo to a cool earthshine blue while occluded.
    const inEclipse = s.inEclipse === true;
    const portWing = s.solarArrays.find(w => w.panel === 'Port');
    const stbdWing = s.solarArrays.find(w => w.panel === 'Starboard');
    const applyWingPower = (mats: THREE.MeshStandardMaterial[], watts: number | undefined) => {
      if (!mats.length || watts === undefined) return;
      const visual = computeWingPower(watts, inEclipse, xrayBoostRef.current);
      for (const m of mats) {
        m.emissiveIntensity = visual.intensity;
        m.emissive.setHex(visual.emissiveHex);
        m.color.setHex(visual.albedoHex);
      }
    };
    applyWingPower(prepared.portPanelMats, portWing?.powerWatts);
    applyWingPower(prepared.starboardPanelMats, stbdWing?.powerWatts);

    // 5. RW-2 Bearing Anomaly Thermal Shader & Status
    const rw2Mat = prepared.rw2Mat;
    if (rw2Mat && rw2) {
      if (isThermal) {
        const c = getThermalColorInto(thermalScratchRef.current, rw2.temperatureC);
        rw2Mat.color.copy(c);
        rw2Mat.emissive.copy(c);
        rw2Mat.emissiveIntensity = EMISSIVE_HALF;
      } else if (rw2.status === 'critical') {
        rw2Mat.color.setHex(COLOR_RW2_HEX_RED);
        rw2Mat.emissive.setHex(COLOR_RED_DEEP);
        rw2PhaseRef.current += delta * RW2_PULSE_FREQ_HZ;
        rw2Mat.emissiveIntensity = RW2_PULSE_BASE + Math.sin(rw2PhaseRef.current) * RW2_PULSE_AMP;
      } else if (rw2.status === 'warning') {
        rw2Mat.color.setHex(COLOR_RW2_HEX_AMBER);
        rw2Mat.emissive.setHex(COLOR_AMBER_900);
        rw2Mat.emissiveIntensity = EMISSIVE_HALF;
      } else {
        rw2Mat.color.setHex(COLOR_RW2_HEX_SLATE);
        rw2Mat.emissive.setHex(COLOR_HEX_BLACK);
        rw2Mat.emissiveIntensity = 0;
      }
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
        st1PhaseRef.current += delta * ST1_PULSE_FREQ;
        st1Mat.emissiveIntensity = ST1_PULSE_BASE + Math.sin(st1PhaseRef.current) * ST1_PULSE_AMP;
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
        st2PhaseRef.current += delta * ST1_PULSE_FREQ;
        st2Mat.emissiveIntensity = ST1_PULSE_BASE + Math.sin(st2PhaseRef.current) * ST1_PULSE_AMP;
      } else {
        st2Mat.emissive.setHex(COLOR_SKY_BLUE);
        st2Mat.emissiveIntensity = 0.3;
      }
    }

    // 8. S-Band Dish Lissajous Sway (W102a) — D-30: `prepared.dishMesh` is the
    //    reflector node, resolved by name rank (see dishReflectorNodeRank).
    const dish = prepared.dishMesh;
    if (dish && s.rf.carrierLock) {
      dishPhaseRef.current += delta * DISH_SWAY_FREQ_HZ * Math.PI * 2;
      const swayRad = THREE.MathUtils.degToRad(DISH_SWAY_DEG);
      dish.rotation.x = Math.sin(dishPhaseRef.current) * swayRad;
      dish.rotation.y = Math.sin(dishPhaseRef.current * DISH_SWAY_FREQ2_RATIO) * swayRad;
    }

    // 9. Carrier Lock LED Beacon
    const beaconMat = prepared.beaconMat;
    if (beaconMat && beaconMat.emissive) {
      if (!s.rf.carrierLock) {
        ledPhaseRef.current += delta * LED_BLINK_FREQ_HZ * Math.PI;
        const blink = Math.sin(ledPhaseRef.current) > 0 ? LED_UNLOCKED_PEAK : LED_UNLOCKED_BASE;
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
      const obcTemp = s.thermalNodes.find(n => n.id === 'OBC')?.temperatureC ?? THERMAL_FALLBACK_OBC_C;
      const radTemp = s.thermalNodes.find(n => n.id === 'PAYLOAD')?.temperatureC ?? THERMAL_FALLBACK_PAYLOAD_C;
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
      const batNode = s.thermalNodes.find(n => n.id === 'BAT');
      if (prepared.radiatorMat && batNode) {
        const c = getThermalColorInto(thermalScratchRef.current, batNode.temperatureC);
        prepared.radiatorMat.color.copy(c);
        prepared.radiatorMat.emissive.copy(c);
      }
      const propNode = s.thermalNodes.find(n => n.id === 'PROPULSION');
      if (prepared.busMat && propNode) {
        const c = getThermalColorInto(thermalScratchRef.current, propNode.temperatureC);
        prepared.busMat.color.copy(c);
        prepared.busMat.emissive.copy(c);
      }
      const rwBoxNode = s.thermalNodes.find(n => n.id === 'RW_BOX');
      if (prepared.rw2Mat && rwBoxNode) {
        const c = getThermalColorInto(thermalScratchRef.current, rwBoxNode.temperatureC);
        prepared.rw2Mat.color.copy(c);
        prepared.rw2Mat.emissive.copy(c);
        prepared.rw2Mat.emissiveIntensity = 0.45;
      }
    }

    // 10. Audit 3.3: distance-based LOD swap. LOD0 hides only when the LOD1
    // 10. Audit 3.3: distance-based LOD swap. LOD1 is ALWAYS available now —
    //     the glTF asset when the probe found one, else the procedural proxy
    //     (audit 3.3 closure) — so LOD0 hides exactly at the swap threshold
    //     and the shared lodSwapDecision helper keeps both layers coherent.
    if (lod0GroupRef.current && groupRef.current) {
      groupRef.current.updateWorldMatrix(false, false);
      groupRef.current.getWorldPosition(lodDistanceScratch);
      lod0GroupRef.current.visible = lodSwapDecision(
        state.camera.position.distanceTo(lodDistanceScratch)
      ).showLod0;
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
              already-resolved LOD0 above keeps rendering. A corrupt/failed
              LOD1 falls back to the procedural proxy inside the boundary. */}
          <Suspense fallback={null}>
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
 * `useGLTF` promise rejections, logs at info level, and falls back to the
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
    console.info('[OrbitDeck] GLB model failed to load — using procedural model:', error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export const SatelliteModelGltfOrProcedural: React.FC<SatelliteModelProps> = (props) => {
  const [glbOk, setGlbOk] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    checkAssetAvailable(GLB_URL).then((ok) => {
      if (!cancelled) setGlbOk(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (glbOk === null || glbOk === false) {
    return <SatelliteModel {...props} />;
  }
  return (
    <GltfLoadBoundary fallback={<SatelliteModel {...props} />}>
      {/* AUDIT FIX: the Suspense fallback used to mount the FULL procedural
          model — on first paint the app built 30+ primitives, every PBR
          texture and the Kapton worker request, then immediately unmounted
          it when the GLB resolved (double heavy work on the critical path).
          A blank frame while the cached 283 KB GLB parses is honest and
          nearly free; the boundary fallback (procedural) still covers a
          genuine load failure. */}
      <Suspense fallback={null}>
        <GltfSatellite {...props} />
      </Suspense>
    </GltfLoadBoundary>
  );
};

export default SatelliteModelGltfOrProcedural;
