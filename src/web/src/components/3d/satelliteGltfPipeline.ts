/**
 * W59 — the GLB node/material PIPELINE, extracted from SatelliteModelGLTF.tsx.
 *
 * WHY this split exists: `SatelliteModelGLTF.tsx` is the GLB satellite component module,
 * and it exported thirteen non-components — the RW node-name predicates, the dish
 * reflector contract names/rank/test, the per-mesh-material-state predicate, the pure wing
 * power mapping, the scene-clone/prepare function, the material disposer, the LOD1 proxy
 * builder, the LOD swap decision and their two supporting interfaces/constants.
 * oxlint's `react(only-export-components)` rule (Vite Fast Refresh) reported every one of
 * them, so the component could not hot-reload cleanly.
 *
 * NONE of this pipeline needs React: it is three.js scene-graph work plus pure maths.
 * It therefore moved into this `.ts` sibling VERBATIM — the D-30 dish contract, the audit
 * 2.1(c) per-mesh material state set, the audit 4.3 eclipse power ramp, the A16-H2 disposal
 * note and the audit 3.3 LOD geometry all travelled unchanged. `tests/unit/gltfPipeline.test.ts`
 * imports these symbols from THIS module (`../../src/components/3d/satelliteGltfPipeline`),
 * and `SatelliteModelGLTF.tsx` deliberately does NOT re-export them — a re-export trips
 * oxlint's `react(only-export-components)` just as hard as the original declarations did.
 *
 * Behaviour is bit-for-bit identical: the module-level caches and geometry singletons below
 * were module scope in the component file before and are module scope here now, so their
 * lifetime is unchanged.
 */
import * as THREE from 'three';
import {
  getGoldMLITexture,
  getSilverMLITexture,
  getSolarCellTexture,
  getCarbonFiberTexture,
  getMLINormalMap,
} from './proceduralTextures';
import {
  COLOR_SOLAR_PANEL_EMISSIVE,
  COLOR_HEX_BLACK,
  COLOR_HEX_WHITE,
  SOLAR_POWER_LOW_W,
  SOLAR_POWER_HIGH_W,
  SOLAR_POWER_BASE_INTENSITY,
} from './tuning';

/** Audit 3.3: camera-to-satellite distance at/above which the LOD1 model is
 *  shown (LVLH closeups sit at ~6-14 units, the ECI pullback at ~96).
 *
 *  W59: this constant moved here WITH `lodSwapDecision` so the decision helper can
 *  keep its original default-parameter form verbatim (a module cycle would be the
 *  only reason to split them). The frame loops read it via `showLod0At`/`showLod1At`
 *  (default threshold, no allocation) — `lodSwapDecision` itself is kept for its
 *  tests. `tests/unit/gltfPipeline.test.ts` imports the constant from this module
 *  and pins the threshold range. */
export const GLTF_LOD_SWAP_DISTANCE = 25;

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

/** Exact beacon-node binding (see the `beaconMat` arm in `prepareGltfScene`):
 * the intended node is the shipped contract node `LED_BEACON` itself
 * (mesh/Sphere.004, material LED_BEACON_MAT), so binding is whole-name
 * equality — the same exact-match style as BUS/RADIATOR/RW_1..4 there. A
 * substring test (`/LED_BEACON/i`) also matches the shipped GLBs' second
 * beacon node `LED_BEACON_COLLAR` (mesh/Torus.009, material DARK_CARBON),
 * which follows `LED_BEACON` in scene-root order, so last-match-wins
 * traversal overwrote `beaconMat` with the collar's private DARK_CARBON
 * clone and the frame-loop blink flashed the collar while the LED sphere's
 * material was never written. Case-sensitive to match the exact-name arms;
 * the census in `tests/unit/gltfPipeline.test.ts` pins this predicate to
 * exactly one shipped node per GLB. */
export function isBeaconNode(name: string): boolean {
  return name === 'LED_BEACON';
}

/**
 * A1(b) (2026-12-10): per-slot DISCOVERY predicates, used only as a FALLBACK
 * when no exact-name `RW_1..RW_4` node exists for that slot (see
 * `prepareGltfScene`).
 *
 * WHOLE-SEGMENT rule (modelled on `dishReflectorNodeRank` below): the name
 * is split on `/`, `\`, `.` and each segment must be EXACTLY a rotor token
 * `RW[_\-# ]?<slot>` — `RW1`, `RW-1`, `RW 1`, `RW#1`, `RW_1`, or that token
 * as one path segment of `Bus/RW_1` / `RW_1.001`. Any extra `_SEGMENT`
 * after the slot token disqualifies the name: the shipped GLBs carry, per
 * slot, `RW_N_HOUSING`, `RW_N_FIN`, `RW_N_FIN_SPOKE_1..8`, `RW_N_HUB`,
 * `RW_N_HUB_BOLT_1..6`, `RW_N_CONNECTOR`, `RW_N_ISOLATOR_1..3` around the
 * rotor, and EVERY one of those is a non-stateful sub-part (the raw
 * `isRw*Node` regexes match them all). Excluding only `_HOUSING` would
 * silently make every other sub-part stateful — private material clones on
 * the shipped asset — so the rule is "whole segment or nothing", not a
 * suffix denylist.
 *
 * Why this is safe on the shipped asset: every shipped slot has its exact
 * `RW_N` node, so the fallback never changes discovery there; and where it
 * could fire (an asset without exact names), a sub-part can never be
 * chosen — the worst case is "slot undiscovered", which is today's
 * behaviour.
 */
function isRwFallbackNode(name: string, slot: 1 | 2 | 3 | 4): boolean {
  const rotorToken = new RegExp(`^RW[_\\-# ]?${slot}$`, 'i');
  for (const segment of name.split(/[./\\]+/)) {
    const trimmed = segment.trim();
    if (trimmed && rotorToken.test(trimmed)) return true;
  }
  return false;
}

/** A1(b): is `name` the stateful rotor for `slot`? Exact `RW_<slot>` always;
 *  otherwise the whole-segment fallback predicate above. */
function isStatefulRwNode(name: string, slot: 1 | 2 | 3 | 4): boolean {
  return name === `RW_${slot}` || isRwFallbackNode(name, slot);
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
    // A1(b): a whole-segment regex-fallback rotor node (no exact `RW_N` in
    // its asset) is still stateful or its fault shader would bind to a
    // shared clone. This arm only ADDS whole-segment rotor names the exact
    // pin above rejects; every suffixed sub-part (`_HOUSING`, `_FIN`,
    // `_HUB`, `_CONNECTOR`, `_ISOLATOR_*`, …) stays static because
    // `isRwFallbackNode` requires a whole-segment match.
    isStatefulRwNode(name, 1) ||
    isStatefulRwNode(name, 2) ||
    isStatefulRwNode(name, 3) ||
    isStatefulRwNode(name, 4) ||
    /^ST_[12](_LENS)?$/.test(name) ||
    /^PANEL_(PORT|STARBOARD)_[123]$/.test(name) ||
    /LED_BEACON/.test(name)
  );
}

/**
 * Audit 4.3 (Wave 52): solar panels honestly dark in the Earth's umbra. The
 * engine's `inEclipse` flag (types/satellite.ts — written every tick by
 * physicsEngine.ts) is the same eclipse truth the scene's geometric umbra
 * agrees with (the `isInEarthUmbra` call in RealisticSpaceEnvironment's
 * useFrame). Extracted pure so the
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
 * Pure mapping from wing watts + umbra flag to panel visuals. In umbra the wings see no
 * sun: power -> ~0 (emissive killed), and the albedo takes a slight blue earthshine shift.
 * Sunlit behavior is identical to the pre-Wave 52 ramp.
 *
 * THE GUARD ON WATTS: the physics engine produces wattage from `voltageV * currentAmps`, both
 * finite (`voltageV` clamped to [31.8, 32.2]; `currentAmps` bounded by cos/scale). A malformed
 * downstream state would propagate a non-finite value, so this guard mirrors the
 * `computePanelEmissive` helper's defense (satelliteModelMath.ts). If a non-finite watts
 * leaks through, the output degrades to zero emissive with black hex (the safe fallback for
 * any unusable power value), matching how three.js `THREE.MathUtils.clamp(NaN)` behaves.
 *
 * This guard is DEFENSIVE-NOT-DEMONSTRATED: there is no observed path for non-finite watts to
 * reach this function via the engine's published telemetry. The guard is here because a NaN
 * here would produce a NaN emissiveIntensity that three interprets as an invisible material,
 * just like the hazard model forbids everywhere else in the 3D layer.
 */
export function computeWingPower(watts: number, inEclipse: boolean, xrayBoost: number): WingPowerVisual {
  if (!Number.isFinite(watts)) {
    return { intensity: 0, emissiveHex: COLOR_HEX_BLACK, albedoHex: COLOR_HEX_WHITE };
  }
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
 * the caller's `useQualityFeature()` (viewerContexts.ts). The GLB is the
 * PRODUCTION path, so it must honour the same gate the procedural sibling does
 * (its `normalMap={… normalMapsEnabled ? … : null}` sites) and the one
 * 3d/README.md documents. Defaults to `true` so a caller that does not resolve
 * the gate keeps the pre-gate behaviour; every in-app caller passes the
 * resolved value.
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

  // A1(b): regex-fallback RW candidates, held aside until the traversal
  // ends. An exact `RW_<slot>` node ANYWHERE in the scene must win over a
  // regex-only sibling traversed earlier, so a fallback can only be
  // resolved once we know the slot has no exact node (per-slot, below).
  const rwFallbackMesh: Record<1 | 2 | 3 | 4, THREE.Object3D | null> = {
    1: null,
    2: null,
    3: null,
    4: null,
  };
  const rwFallbackMat: Record<1 | 2 | 3 | 4, THREE.MeshStandardMaterial | null> = {
    1: null,
    2: null,
    3: null,
    4: null,
  };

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
    else if (isRwFallbackNode(name, 1)) rwFallbackMesh[1] = obj;
    else if (isRwFallbackNode(name, 2)) rwFallbackMesh[2] = obj;
    else if (isRwFallbackNode(name, 3)) rwFallbackMesh[3] = obj;
    else if (isRwFallbackNode(name, 4)) rwFallbackMesh[4] = obj;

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
    else if (isRwFallbackNode(name, 1)) rwFallbackMat[1] = activeMat;
    else if (isRwFallbackNode(name, 2)) rwFallbackMat[2] = activeMat;
    else if (isRwFallbackNode(name, 3)) rwFallbackMat[3] = activeMat;
    else if (isRwFallbackNode(name, 4)) rwFallbackMat[4] = activeMat;
    else if (/ST_1_LENS/i.test(name) || name === 'ST_1') parts.st1Mat = activeMat;
    else if (/ST_2_LENS/i.test(name) || name === 'ST_2') parts.st2Mat = activeMat;
    else if (/PANEL_PORT_[123]$/i.test(name)) parts.portPanelMats.push(activeMat);
    else if (/PANEL_STARBOARD_[123]$/i.test(name)) parts.starboardPanelMats.push(activeMat);
    else if (isBeaconNode(name)) parts.beaconMat = activeMat;

    mesh.castShadow = false;
  });

  // A1(b): resolve held-back regex fallbacks — per slot, ONLY when no
  // exact-name node was seen anywhere in the traversal. On the shipped
  // asset every slot has its exact node, so this block assigns nothing and
  // discovery is byte-identical to the exact-name-only behaviour.
  if (parts.rw1Mesh === null) parts.rw1Mesh = rwFallbackMesh[1];
  if (parts.rw2Mesh === null) parts.rw2Mesh = rwFallbackMesh[2];
  if (parts.rw3Mesh === null) parts.rw3Mesh = rwFallbackMesh[3];
  if (parts.rw4Mesh === null) parts.rw4Mesh = rwFallbackMesh[4];
  if (parts.rw1Mat === null) parts.rw1Mat = rwFallbackMat[1];
  if (parts.rw2Mat === null) parts.rw2Mat = rwFallbackMat[2];
  if (parts.rw3Mat === null) parts.rw3Mat = rwFallbackMat[3];
  if (parts.rw4Mat === null) parts.rw4Mat = rwFallbackMat[4];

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

/** Audit 3.3 (Wave 52): the distant-view LOD. The simplified GLB asset cannot
 *  be produced without a Blender source (the shipped hero GLB is flat-shaded
 *  fragments MeshoptSimplifier provably cannot reduce), so the distance swap
 *  falls back to a procedural proxy built from shared module geometries — ~1%
 *  of the hero's 8 266 tris, one shared material, no per-instance disposal.
 *  A real LOD1 GLB now ships and is the path taken at distance when its asset
 *  probe succeeds; this proxy remains the always-available fallback layer.
 *
 *  LOD selection here is purely by camera distance: the frame loops show LOD1
 *  at distance >= `GLTF_LOD_SWAP_DISTANCE` (25) via `showLod1At`/`showLod0At`.
 *  The quality tiers deliberately do not wire into LOD — qualityTiers.ts tiers
 *  degrade DPR/IBL/normal maps/clouds/night lights/stars, never the satellite model, so even
 *  tier 0 ("safe") still downloads both GLBs (hero + LOD1) and distance-swaps
 *  between them. Whether the LOD1 GLB layer mounts at all is decided by the
 *  call site's one-time HEAD probe in SatelliteModelGLTF.tsx
 *  (`checkAssetAvailable`), whose result is cached forever in a module-level
 *  Map — a failed probe pins the session to this proxy with no retry. */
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

/**
 * Pure swap decision: shows LOD0 below the threshold and LOD1 at/above it
 * (default `GLTF_LOD_SWAP_DISTANCE` = 25). Kept for its tests —
 * `tests/unit/gltfPipeline.test.ts` asserts on the `{ showLod0, showLod1 }`
 * shape with `toEqual`, and `satelliteModelFrameContract.test.ts` asserts the
 * allocation-free halves agree with it. The frame loops do NOT call this:
 * they use `showLod0At`/`showLod1At` (below), one boolean per layer, so a
 * 60 Hz frame loop allocates no `{ showLod0, showLod1 }` literal.
 */
export function lodSwapDecision(
  dist: number,
  threshold: number = GLTF_LOD_SWAP_DISTANCE
): { showLod0: boolean; showLod1: boolean } {
  return { showLod0: dist < threshold, showLod1: dist >= threshold };
}

/**
 * W59: the allocation-free half of `lodSwapDecision`.
 *
 * All THREE LOD layers run `useFrame` and each was calling `lodSwapDecision`
 * every frame, which returns a fresh `{ showLod0, showLod1 }` literal — 60
 * short-lived objects a second, per layer, for a pair of booleans the render
 * loop immediately unpacks. This returns the boolean directly so the frame
 * loops can hoist nothing and allocate nothing.
 *
 * `lodSwapDecision` remains the tested single source of the THRESHOLD and the
 * boundary semantics; this is the same predicate, and
 * `satelliteModelFrameContract.test.ts` asserts the two agree at the
 * threshold and on both sides of it — so a future change to one that missed
 * the other fails loudly.
 */
export function showLod1At(
  dist: number,
  threshold: number = GLTF_LOD_SWAP_DISTANCE
): boolean {
  return dist >= threshold;
}

/**
 * W59: the allocation-free `showLod0` half (the exact complement, written out
 * rather than as `!showLod1At(...)` so the float-NaN case is explicit: with a
 * NaN distance `showLod1At` is false, and so is `showLod0At`, which is what
 * `lodSwapDecision` also returns for NaN — `NaN < threshold` is false).
 */
export function showLod0At(
  dist: number,
  threshold: number = GLTF_LOD_SWAP_DISTANCE
): boolean {
  return dist < threshold;
}