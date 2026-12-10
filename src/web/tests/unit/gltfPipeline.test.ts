import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
/**
 * W59: these symbols now live in the sibling pipeline module — this suite is
 * their only consumer, so it imports them there directly. (They were
 * re-exported from the component module to preserve this path, but a
 * re-export still trips `react/only-export-components`: the rule flags the
 * export statement, not the definition, so re-exporting buys nothing. The
 * component's ONLY importer is `Satellite3DViewerR3F.tsx`, which wants just
 * the default export.)
 */
import {
  isRw1Node,
  isRw2Node,
  isRw3Node,
  isRw4Node,
  dishReflectorNodeRank,
  isDishReflectorNode,
  DISH_REFLECTOR_NODE_NAMES,
  // Wave 52 (audit 2.1(c)/4.3/3.3) additions — additive contract coverage:
  hasPerMeshMaterialState,
  prepareGltfScene,
  computeWingPower,
  COLOR_ECLIPSE_PANEL_ALBEDO,
  GLTF_LOD_SWAP_DISTANCE,
  // Wave 52 follow-up (audit 3.3 closure): procedural LOD1 floor.
  buildLod1ProxyGroup,
  lodSwapDecision,
} from '../../src/components/3d/satelliteGltfPipeline';
import {
  SOLAR_POWER_LOW_W,
  SOLAR_POWER_HIGH_W,
  SOLAR_POWER_BASE_INTENSITY,
  COLOR_SOLAR_PANEL_EMISSIVE,
  COLOR_HEX_BLACK,
  COLOR_HEX_WHITE,
  SOLAR_XRAY_BOOST,
} from '../../src/components/3d/tuning';
import { getThermalColorInto } from '../../src/components/3d/proceduralTextures';
import { useTelemetryStore, selectXray, type TelemetrySnapshot } from '../../src/state/telemetryStore';

/**
 * W104: the Blender glTF pipeline wires fault shaders and real-time telemetry by NODE NAME.
 * These pin the matching contract — a renamed node in Blender silently loses its fault shader
 * or kinematics, so the matcher's behavior is a product contract, not an implementation detail.
 */
describe('W104 glTF node-name contract', () => {
  it('matches RW-1 nodes in documented naming variants', () => {
    for (const name of ['RW_1', 'RW1', 'RW-1', 'RW 1', 'RW_1_HOUSING', 'Bus/RW_1']) {
      expect(isRw1Node(name), name).toBe(true);
    }
    expect(isRw1Node('RW_2')).toBe(false);
    expect(isRw1Node('RW_3')).toBe(false);
    expect(isRw1Node('RW_4')).toBe(false);
  })

  it('matches RW-2 nodes in the documented naming variants', () => {
    for (const name of ['RW_2', 'RW2', 'RW-2', 'RW 2', 'RW_2_housing', 'Bus/RW_2', 'sat.RW_2_body']) {
      expect(isRw2Node(name), name).toBe(true);
    }
  });

  it('does not confuse RW-2 with other wheels or multi-digit ids', () => {
    for (const name of ['RW_1', 'RW_3', 'RW_4', 'RW_20', 'RW_24_HOUSING', 'BUS', 'PANEL_PORT_2']) {
      expect(isRw2Node(name), name).toBe(false);
    }
  });

  it('matches RW-3 nodes', () => {
    for (const name of ['RW_3', 'RW3', 'RW-3', 'RW 3', 'RW_3_HOUSING']) {
      expect(isRw3Node(name), name).toBe(true);
    }
    expect(isRw3Node('RW_1')).toBe(false);
    expect(isRw3Node('RW_2')).toBe(false);
    expect(isRw3Node('RW_4')).toBe(false);
  });

  it('matches RW-4 (the spare) without matching RW-1/2/3', () => {
    expect(isRw4Node('RW_4')).toBe(true);
    expect(isRw4Node('RW_4_HOUSING')).toBe(true);
    expect(isRw4Node('RW_1')).toBe(false);
    expect(isRw4Node('RW_2')).toBe(false);
    expect(isRw4Node('RW_3')).toBe(false);
    expect(isRw4Node('RW_40')).toBe(false);
  });
});

/**
 * D-30: the W102a dish sway must drive the antenna REFLECTOR node only.
 * These pin the exact-name matching contract — `/DISH/i` historically
 * over-matched DISH_FEED_STRUT, DISH_FEED_HORN, DISH_GIMBAL,
 * DISH_TRIPOD_* & every other DISH_* sub-part, so the sway rotated
 * whichever sibling the traversal reached last instead of the reflector.
 */
describe('D-30 DISH reflector node-name contract', () => {
  it('matches the reflector node DISH exactly (rank 0, the shipped asset node)', () => {
    expect(dishReflectorNodeRank('DISH')).toBe(0);
    expect(isDishReflectorNode('DISH')).toBe(true);
    expect(DISH_REFLECTOR_NODE_NAMES[0]).toBe('DISH');
  });

  it('matches the DISH segment of hierarchy paths and Blender .001 suffixes, not substrings', () => {
    expect(dishReflectorNodeRank('Bus/DISH')).toBe(0);
    expect(dishReflectorNodeRank('DISH.001')).toBe(0);
    expect(dishReflectorNodeRank('dish')).toBe(0); // case-insensitive
    expect(dishReflectorNodeRank('SBAND_DISH')).toBeGreaterThanOrEqual(0);
  });

  it('rejects every DISH_* sub-part name present in the shipped satellite.glb', () => {
    for (const name of [
      'DISH_FEED_STRUT',
      'DISH_FEED_HORN',
      'DISH_GIMBAL',
      'DISH_GIMBAL_AZ_DRIVE',
      'DISH_HOOP_1',
      'DISH_HOOP_2',
      'DISH_HUB',
      'DISH_MESH',
      'DISH_RF_CABLE_1',
      'DISH_RF_CABLE_5',
      'DISH_RIB_1',
      'DISH_RIB_8',
      'DISH_RIM',
      'DISH_SUBREFLECTOR',
      'DISH_TRIPOD_0',
      'DISH_TRIPOD_120',
      'DISH_TRIPOD_240',
      'DISH_TRIPOD_FOOT_0',
      'DISH_TRIPOD_FOOT_120',
      'DISH_TRIPOD_FOOT_240',
      'DISH_WAVEGUIDE',
    ]) {
      expect(dishReflectorNodeRank(name), name).toBe(-1);
      expect(isDishReflectorNode(name), name).toBe(false);
    }
  });

  it('never matches plain substrings embedded in a single name segment', () => {
    expect(dishReflectorNodeRank('MY_DISH_FEED_STRUT')).toBe(-1);
    expect(dishReflectorNodeRank('XL_DISH_TRIPOD_FOOT_240_A')).toBe(-1);
    expect(dishReflectorNodeRank('DISH_FEED_STRUT/DISH')).toBe(0); // last segment IS the reflector
  });

  it('rejects empty names', () => {
    expect(dishReflectorNodeRank('')).toBe(-1);
    expect(dishReflectorNodeRank('   ')).toBe(-1);
  });
});

describe('W104 glTF binary asset node-contract verification', () => {
  it('satellite.glb contains all required subsystem contract nodes', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const glbPath = path.resolve(__dirname, '../../public/models/satellite/satellite.glb');
    // K5-16: the old line returned silently, so a deleted or relocated
    // satellite.glb shipped a green suite. satellite.glb is the HERO asset the
    // whole 3D layer loads, so its absence is a hard failure.
    expect(
      fs.existsSync(glbPath),
      `hero asset missing at ${glbPath} — the 3D layer would render with no model`,
    ).toBe(true);

    const buf = fs.readFileSync(glbPath);
    expect(buf.length).toBeGreaterThan(1000);
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
    const nodeNames = new Set((gltf.nodes || []).map((n: { name?: string }) => n.name));

    const requiredContractNodes = [
      'BUS',
      'RADIATOR',
      'RW_1',
      'RW_2',
      'RW_3',
      'RW_4',
      'SOLAR_ARRAY_PORT',
      'SOLAR_ARRAY_STARBOARD',
      'ST_1_LENS',
      'ST_2_LENS',
      'DISH',
      'LED_BEACON',
    ];

    for (const node of requiredContractNodes) {
      expect(nodeNames.has(node), `Required contract node '${node}' not found in satellite.glb`).toBe(true);
    }
  });
});

/** Raw-GLB triangle count: sums indices (or POSITION) counts over primitives. */
function countGlbTriangles(gltf: {
  meshes?: Array<{ primitives?: Array<{ indices?: number; attributes?: Record<string, number> }> }>;
  accessors?: Array<{ count: number }>;
}): number {
  let tris = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const accessorIndex = prim.indices ?? prim.attributes?.POSITION;
      const accessor = accessorIndex === undefined ? undefined : gltf.accessors?.[accessorIndex];
      if (!accessor) continue;
      tris += accessor.count / 3;
    }
  }
  return Math.round(tris);
}

/**
 * Wave 52 — audit 2.1(c): GLB material-clone dedupe.
 * Static meshes sharing a glTF source material must share ONE prepared clone
 * (one texture binding / uniform block); nodes carrying per-mesh runtime state
 * (fault shaders, thermal tints, panel ramp, LED) must keep private clones.
 */
describe('Wave 52 material-clone dedupe contract (audit 2.1(c))', () => {
  const buildSharedScene = (materialName: string) => {
    const scene = new THREE.Scene();
    const shared = new THREE.MeshStandardMaterial({ name: materialName });
    const mk = (name: string) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shared);
      mesh.name = name;
      scene.add(mesh);
      return mesh;
    };
    return { scene, shared, mk };
  };

  const findMesh = (parts: ReturnType<typeof prepareGltfScene>, name: string) => {
    // Collect into an array: TS control-flow analysis excludes closure
    // assignments to a captured `let` when the invoking function sits inside
    // an `it()` callback, which narrows `found` to `null` at the return.
    const matches: THREE.Mesh[] = [];
    parts.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.name === name) matches.push(mesh);
    });
    return matches[0] ?? null;
  };

  it('static meshes sharing a source material share one prepared clone', () => {
    const { scene, shared, mk } = buildSharedScene('BOOM_ROD');
    // Branch-free material name: BOOM_ROD hits no texture branch in
    // prepareGltfScene, so the unit test never touches procedural canvas
    // texture generation.
    mk('HULL_A');
    mk('HULL_B');
    mk('HULL_C');
    const parts = prepareGltfScene(scene);

    const a = findMesh(parts, 'HULL_A');
    const b = findMesh(parts, 'HULL_B');
    const c = findMesh(parts, 'HULL_C');
    expect(a).not.toBeNull();
    expect(a!.material).toBe(b!.material);
    expect(a!.material).toBe(c!.material);
    expect(a!.material).not.toBe(shared); // still a fresh clone, not the source
  });

  it('per-mesh-state contract nodes keep PRIVATE clones even on a shared source material', () => {
    const { scene, shared, mk } = buildSharedScene('PLAIN_MAT');
    mk('HULL_A');
    mk('RW_2');
    // RW_2 and RW_3 share the SAME mesh in the shipped asset; mirror that
    // with two nodes on one material — both must stay independently writable.
    mk('RW_3');
    const parts = prepareGltfScene(scene);

    const hull = findMesh(parts, 'HULL_A');
    const rw2 = findMesh(parts, 'RW_2');
    const rw3 = findMesh(parts, 'RW_3');
    expect(hull!.material).not.toBe(rw2!.material);
    expect(rw2!.material).not.toBe(rw3!.material);
    expect(rw2!.material).not.toBe(shared);
    // the fault-shader hot path binds to the discovered per-mesh clone
    expect(parts.rw2Mat).toBe(rw2!.material);
    expect(parts.rw3Mat).toBe(rw3!.material);
  });

  it('hasPerMeshMaterialState marks exactly the runtime-state node set', () => {
    const stateful = [
      'BUS',
      'RADIATOR',
      'RW_1',
      'RW_2',
      'RW_3',
      'RW_4',
      'ST_1',
      'ST_2',
      'ST_1_LENS',
      'ST_2_LENS',
      'PANEL_PORT_1',
      'PANEL_PORT_2',
      'PANEL_PORT_3',
      'PANEL_STARBOARD_1',
      'PANEL_STARBOARD_2',
      'PANEL_STARBOARD_3',
      'LED_BEACON',
      // the /LED_BEACON/ predicate is deliberately conservative: the collar
      // shares the LED family of names and a spare private clone costs
      // nothing, so it is treated as stateful too.
      'LED_BEACON_COLLAR',
    ];
    const staticNames = ['HULL_A', 'RW_2_HOUSING', 'RW_20', 'DISH', 'DISH_RIB_1', 'PANEL_PORT_BUSBAR_1_1', ''];
    for (const name of stateful) expect(hasPerMeshMaterialState(name), name).toBe(true);
    for (const name of staticNames) expect(hasPerMeshMaterialState(name), name).toBe(false);
  });
});

/**
 * A1(b) (2026-12-10): RW discovery is exact-name first, regex fallback second,
 * per slot. The shipped asset carries the exact `RW_1..RW_4` names, so an
 * exact match must keep winning even when a regex-only sibling (e.g.
 * `Bus/RW_2`) is traversed first; the `isRw*Node` variants are used ONLY
 * when no exact-name node exists for that slot. Housing/suffix sub-parts
 * (`RW_2_HOUSING` …) match the raw `isRw*Node` regexes but must NEVER become
 * the stateful rotor — the pin at :301 (`RW_2_HOUSING` non-stateful) is part
 * of the shipped contract.
 */
describe('A1(b) RW exact-name discovery with regex fallback', () => {
  const buildScene = (names: string[]) => {
    const scene = new THREE.Scene();
    const shared = new THREE.MeshStandardMaterial({ name: 'PLAIN_MAT' });
    for (const name of names) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shared);
      mesh.name = name;
      scene.add(mesh);
    }
    return scene;
  };

  // prepareGltfScene clones the scene, so prepared materials live on the
  // CLONED root — read them there (house pattern, see findMesh above).
  const findRootMesh = (parts: ReturnType<typeof prepareGltfScene>, name: string) => {
    const matches: THREE.Mesh[] = [];
    parts.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.name === name) matches.push(mesh);
    });
    return matches[0] ?? null;
  };

  it('exact-name RW_2 keeps winning over a regex-only sibling traversed first', () => {
    const parts = prepareGltfScene(buildScene(['HULL_A', 'Bus/RW_2', 'RW_2']));

    expect(parts.rw2Mesh?.name).toBe('RW_2');
    expect(parts.rw2Mat).toBe(findRootMesh(parts, 'RW_2')!.material);
    // The regex-only sibling stays a static clone; it never takes the slot
    // and its clone is not the rotor's private stateful clone.
    expect(findRootMesh(parts, 'Bus/RW_2')!.material).not.toBe(parts.rw2Mat);
  });

  it('regex-only rotor variants are discovered when no exact-name node exists', () => {
    const parts = prepareGltfScene(buildScene(['RW1', 'RW-2', 'RW 3', 'RW#4']));

    expect(parts.rw1Mesh?.name).toBe('RW1');
    expect(parts.rw2Mesh?.name).toBe('RW-2');
    expect(parts.rw3Mesh?.name).toBe('RW 3');
    expect(parts.rw4Mesh?.name).toBe('RW#4');
    expect(parts.rw1Mat).toBe(findRootMesh(parts, 'RW1')!.material);
    expect(parts.rw2Mat).toBe(findRootMesh(parts, 'RW-2')!.material);
    expect(parts.rw3Mat).toBe(findRootMesh(parts, 'RW 3')!.material);
    expect(parts.rw4Mat).toBe(findRootMesh(parts, 'RW#4')!.material);
    // Fallback-discovered rotors are stateful: private clones, like exact.
    const mats = [parts.rw1Mat, parts.rw2Mat, parts.rw3Mat, parts.rw4Mat];
    expect(new Set(mats).size).toBe(4);
  });

  it('fallback is per-slot: exact RW_1 present does not block regex RW-2 discovery', () => {
    const parts = prepareGltfScene(buildScene(['RW_1', 'RW-2']));

    expect(parts.rw1Mesh?.name).toBe('RW_1');
    expect(parts.rw2Mesh?.name).toBe('RW-2');
    expect(parts.rw2Mat).not.toBeNull();
  });

  it('RW_2_HOUSING never becomes the stateful rotor when exact RW_2 exists', () => {
    const parts = prepareGltfScene(buildScene(['HULL_A', 'RW_2_HOUSING', 'RW_2']));

    expect(parts.rw2Mesh?.name).toBe('RW_2');
    expect(parts.rw2Mat).toBe(findRootMesh(parts, 'RW_2')!.material);
    // Housing stays on the shared static clone (the :301 pin): same clone
    // as another static mesh on the same source material, never private.
    expect(findRootMesh(parts, 'RW_2_HOUSING')!.material).toBe(
      findRootMesh(parts, 'HULL_A')!.material,
    );
    expect(findRootMesh(parts, 'RW_2_HOUSING')!.material).not.toBe(parts.rw2Mat);
  });

  it('a housing-only scene leaves the slot undiscovered', () => {
    const parts = prepareGltfScene(buildScene(['RW_2_HOUSING']));

    expect(parts.rw2Mesh).toBeNull();
    expect(parts.rw2Mat).toBeNull();
  });

  // A1(b) correction (2026-12-10, commander-caught): the shipped GLBs carry,
  // per slot, RW_N_HOUSING / RW_N_FIN / RW_N_FIN_SPOKE_1..8 / RW_N_HUB /
  // RW_N_HUB_BOLT_1..6 / RW_N_CONNECTOR / RW_N_ISOLATOR_1..3 around the rotor.
  // The raw isRw*Node regexes match every one of those names, so the fallback
  // must be WHOLE-SEGMENT only — "no extra _SEGMENT after the slot token" —
  // or every shipped sub-part silently becomes stateful (private material
  // clone instead of the shared static clone) and shipped behaviour changes.
  it('shipped RW sub-part families are never stateful (all four slots)', () => {
    const subParts = [
      'RW_1_FIN', 'RW_1_FIN_SPOKE_1', 'RW_1_HUB', 'RW_1_HUB_BOLT_1',
      'RW_1_CONNECTOR', 'RW_1_ISOLATOR_1',
      'RW_2_FIN', 'RW_2_FIN_SPOKE_1', 'RW_2_HUB', 'RW_2_HUB_BOLT_1',
      'RW_2_CONNECTOR', 'RW_2_ISOLATOR_1', 'RW_2_HOUSING',
      'RW_3_FIN', 'RW_3_FIN_SPOKE_1', 'RW_3_HUB', 'RW_3_HUB_BOLT_1',
      'RW_3_CONNECTOR', 'RW_3_ISOLATOR_1',
      'RW_4_FIN', 'RW_4_FIN_SPOKE_1', 'RW_4_HUB', 'RW_4_HUB_BOLT_1',
      'RW_4_CONNECTOR', 'RW_4_ISOLATOR_1',
      'RW_20', 'Bus/RW_1_HUB',
    ];
    for (const name of subParts) {
      expect(hasPerMeshMaterialState(name), name).toBe(false);
    }
  });

  it('RW sub-parts keep the shared static clone while exact RW_2 wins', () => {
    const parts = prepareGltfScene(
      buildScene(['HULL_A', 'RW_2_FIN', 'RW_2_HUB', 'RW_2_CONNECTOR', 'RW_2_ISOLATOR_1', 'RW_2']),
    );

    expect(parts.rw2Mesh?.name).toBe('RW_2');
    expect(parts.rw2Mat).toBe(findRootMesh(parts, 'RW_2')!.material);
    const sharedStatic = findRootMesh(parts, 'HULL_A')!.material;
    for (const name of ['RW_2_FIN', 'RW_2_HUB', 'RW_2_CONNECTOR', 'RW_2_ISOLATOR_1']) {
      expect(findRootMesh(parts, name)!.material, name).toBe(sharedStatic);
      expect(findRootMesh(parts, name)!.material, name).not.toBe(parts.rw2Mat);
    }
  });

  it('a sub-parts-only scene leaves the slot undiscovered', () => {
    const parts = prepareGltfScene(buildScene(['RW_2_FIN', 'RW_2_HUB']));

    expect(parts.rw2Mesh).toBeNull();
    expect(parts.rw2Mat).toBeNull();
  });
});

/**
 * Wave 52 — audit 4.3: eclipse-driven solar-panel shading. In the Earth's
 * umbra the wings see no sun: power ramp collapses, emissive dies, albedo
 * takes a slight blue earthshine shift. Sunlit behavior is the pre-Wave-52
 * ramp, bit for bit.
 */
describe('Wave 52 eclipse panel-shading contract (audit 4.3)', () => {
  it('sunlit wings reproduce the pre-Wave-52 power ramp', () => {
    const full = computeWingPower(SOLAR_POWER_HIGH_W, false, 1);
    expect(full.emissiveHex).toBe(COLOR_SOLAR_PANEL_EMISSIVE);
    expect(full.albedoHex).toBe(COLOR_HEX_WHITE);
    expect(full.intensity).toBeCloseTo(SOLAR_POWER_BASE_INTENSITY, 6);

    const idle = computeWingPower(SOLAR_POWER_LOW_W, false, 1);
    expect(idle.intensity).toBe(0);
    expect(idle.emissiveHex).toBe(COLOR_HEX_BLACK);
    expect(idle.albedoHex).toBe(COLOR_HEX_WHITE);
  });

  it('umbra (inEclipse) kills the ramp and blue-shifts the albedo', () => {
    const occluded = computeWingPower(SOLAR_POWER_HIGH_W, true, 1);
    expect(occluded.intensity).toBe(0);
    expect(occluded.emissiveHex).toBe(COLOR_HEX_BLACK);
    expect(occluded.albedoHex).toBe(COLOR_ECLIPSE_PANEL_ALBEDO);
    expect(COLOR_ECLIPSE_PANEL_ALBEDO).not.toBe(COLOR_HEX_WHITE);
  });

  it('umbra beats the X-flare boost — no sun, no glow', () => {
    const occludedFlare = computeWingPower(SOLAR_POWER_HIGH_W, true, 3);
    expect(occludedFlare.intensity).toBe(0);
    const sunlitFlare = computeWingPower(SOLAR_POWER_HIGH_W, false, 3);
    expect(sunlitFlare.intensity).toBeCloseTo(SOLAR_POWER_BASE_INTENSITY * 3, 6);
  });
});

/**
 * Wave 52 — audit 3.3: two-level glTF LOD chain. The LOD0 node-name contract
 * is enforced above; here we pin (a) the swap threshold's design window and
 * (b) the LOD1 asset's contract for whenever the deferred export lands:
 * same required nodes, FEWER triangles than LOD0, and no EXT_meshopt (the
 * viewer wires no meshopt decoder into GLTFLoader).
 */
describe('Wave 52 glTF LOD chain contract (audit 3.3)', () => {
  it('swap distance sits between LVLH closeups and the ECI pullback', () => {
    // LVLH user zoom is capped at maxDistance 14 and the ECI preset sits
    // ~96 units out (Satellite3DViewerR3F) — the LOD1 swap threshold must
    // live strictly between those regimes.
    expect(GLTF_LOD_SWAP_DISTANCE).toBeGreaterThan(14);
    expect(GLTF_LOD_SWAP_DISTANCE).toBeLessThan(96);
  });

  it('shipped GLB assets carry no EXT_meshopt (decoder-less GLTFLoader contract)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const read = (name: string) => {
      const p = path.resolve(__dirname, '../../public/models/satellite', name);
      if (!fs.existsSync(p)) return null;
      const buf = fs.readFileSync(p);
      const jsonLen = buf.readUInt32LE(12);
      return JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as { extensionsUsed?: string[] };
    };
    const lod0 = read('satellite.glb');
    // AUDIT: this used to be `if (lod0) { ... }` — an unguarded skip. The LOD0
    // hero asset is REQUIRED for the suite to mean anything (the node-contract
    // cases above read it), so its absence must be RED, not silent.
    expect(lod0, 'public/models/satellite/satellite.glb must exist (LOD0 hero asset)').not.toBeNull();
    expect(lod0!.extensionsUsed?.includes('EXT_meshopt_compression') ?? false).toBe(false);
    // when the deferred LOD1 export lands it must obey the same constraint
    const lod1 = read('satellite-lod1.glb');
    if (lod1) {
      expect(lod1.extensionsUsed?.includes('EXT_meshopt_compression') ?? false).toBe(false);
    }
  });

  it('satellite-lod1.glb (when shipped) keeps the full node contract at fewer triangles than LOD0', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const read = (name: string) => {
      const p = path.resolve(__dirname, '../../public/models/satellite', name);
      if (!fs.existsSync(p)) return null;
      const buf = fs.readFileSync(p);
      const jsonLen = buf.readUInt32LE(12);
      return JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
    };
    const lod1 = read('satellite-lod1.glb');

    // AUDIT: the body used to be `if (!lod1) return;` — a bare early return with
    // ZERO assertions on the deferred-export path. `satellite-lod1.glb` is NOT
    // in the tree today, so that single `return` was the ONLY code path taken and
    // this "contract" test asserted nothing at all, permanently. The case now
    // either (a) really runs the contract against a shipped LOD1, or (b) proves
    // the deferred state explicitly instead of silently returning green.
    if (!lod1) {
      // Deferral is a real, documented state — so pin THAT, and pin the
      // procedural floor that actually covers the swap today. If an LOD1 export
      // lands without the node/triangle contract being met, case (a) takes over.
      expect(
        fs.existsSync(path.resolve(__dirname, '../../public/models/satellite/satellite-lod1.glb')),
        'satellite-lod1.glb absent: this case is asserting the documented deferral, not the LOD1 contract',
      ).toBe(false);
      const { triCount } = buildLod1ProxyGroup();
      // The deferral is only safe while the procedural proxy stays the fallback:
      // it must exist and be cheaper than LOD0, or the swap has nothing to swap to.
      expect(triCount).toBeGreaterThan(0);
      expect(countGlbTriangles(read('satellite.glb')!)).toBeGreaterThan(triCount);
      return;
    }

    const requiredContractNodes = [
      'BUS',
      'RADIATOR',
      'RW_1',
      'RW_2',
      'RW_3',
      'RW_4',
      'SOLAR_ARRAY_PORT',
      'SOLAR_ARRAY_STARBOARD',
      'ST_1_LENS',
      'ST_2_LENS',
      'DISH',
      'LED_BEACON',
    ];
    const nodeNames = new Set((lod1.nodes || []).map((n: { name?: string }) => n.name));
    for (const node of requiredContractNodes) {
      expect(nodeNames.has(node), `Required contract node '${node}' not found in satellite-lod1.glb`).toBe(true);
    }

    const lod0 = read('satellite.glb')!;
    expect(countGlbTriangles(lod1)).toBeLessThan(countGlbTriangles(lod0));
  });
});

describe('Wave 52 follow-up — procedural LOD1 floor (audit 3.3 closure)', () => {
  it('the always-available LOD1 proxy is a small fraction of the hero tri count', () => {
    const { group, triCount } = buildLod1ProxyGroup();

    // The shipped hero GLB is 8 266 tris (measured by the Wave 52 audit).
    // The procedural floor must cost ~1% of that so the distance swap keeps
    // its documented benefit even without a simplified glTF asset.
    expect(triCount).toBeLessThan(1000);
    expect(triCount).toBeGreaterThan(0);
    // Bus + 2 panels + 4 reaction wheels + dish = 8 proxy meshes.
    expect(group.children.length).toBe(8);
    for (const child of group.children) {
      expect((child as THREE.Mesh).isMesh).toBe(true);
      // Shared module geometries: the proxy must never hold per-instance
      // resources it might dispose (GroundStationCones precedent).
      expect(child.name).toMatch(/^LOD1_/);
    }
  });

  it('the single lodSwapDecision helper flips exactly at the threshold (all three layers share it)', () => {
    expect(lodSwapDecision(GLTF_LOD_SWAP_DISTANCE - 0.1)).toEqual({ showLod0: true, showLod1: false });
    expect(lodSwapDecision(GLTF_LOD_SWAP_DISTANCE)).toEqual({ showLod0: false, showLod1: true });
    expect(lodSwapDecision(GLTF_LOD_SWAP_DISTANCE + 0.1)).toEqual({ showLod0: false, showLod1: true });
    // Custom threshold path (per-frame callers pass the constant explicitly).
    expect(lodSwapDecision(7, 7)).toEqual({ showLod0: false, showLod1: true });
  });
});

/** Raw component source, read the same way the GLB contract tests above. */
const readComponentSource = async (): Promise<string> => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  return fs.readFileSync(
    path.resolve(__dirname, '../../src/components/3d/SatelliteModelGLTF.tsx'),
    'utf8',
  );
};

/**
 * Blanks out line comments before any call-site counting, so prose that
 * NAMES a helper is never mistaken for an invocation of it. The component
 * has no string literal containing a // sequence, so trimming there is safe.
 */
const stripLineComments = (src: string): string =>
  src
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return '';
      return line.split('//')[0];
    })
    .join('\n');

/**
 * K4-26 (MEDIUM): the GLB path is the PRODUCTION satellite and its FLIR
 * thermal pass called the ALLOCATING helper at six frame-loop sites. That
 * helper is literally getThermalColorInto(new THREE.Color(), tempC)
 * (thermalPalette.ts:72), so every frame churned six short-lived THREE.Color
 * objects for values copied into a material and immediately dropped. The
 * procedural sibling was already fixed for exactly this
 * (SatelliteModel.tsx:158); the GLB path had been missed.
 */
describe('K4-26 GLB thermal pass must not allocate a THREE.Color per node per frame', () => {
  it('routes all six frame-loop thermal writes through one shared scratch ref', async () => {
    const code = stripLineComments(await readComponentSource());
    // The allocating helper must not be invoked anywhere in the component.
    // The required paren keeps getThermalColorInto( out of this match.
    expect(code.match(/\bgetThermalColor\s*\(/g) ?? []).toHaveLength(0);
    // FIVE direct write sites in the frame loop, every one fed by the same
    // per-component ref. This count was six before commit ee81463a extracted
    // the RW-2 thermal branch into satelliteModelMath's `applyRwThermal`;
    // the sixth write now happens inside that helper, through the
    // `thermalInto` callback the component builds around getThermalColorInto.
    // The K4-26 invariant is unchanged: SIX frame-loop thermal writes, all
    // fed by the SAME scratch, no per-frame allocation.
    expect(code.match(/getThermalColorInto\(thermalScratchRef\.current,/g) ?? []).toHaveLength(5);
    // The extraction is exactly one helper call…
    expect(code.match(/applyRwThermal\(/g) ?? []).toHaveLength(1);
    // …and it receives the SAME scratch as an argument: five direct uses plus
    // this one argument is the sixth of the six frame-loop writes.
    expect(code.match(/thermalScratchRef\.current,/g) ?? []).toHaveLength(6);
    // One scratch for the whole component - not one per site.
    expect(code.match(/useRef<THREE\.Color>\(new THREE\.Color\(\)\)/g) ?? []).toHaveLength(1);
  });

  it('one shared scratch stays correct: each colour is copied before the next call', () => {
    // Replays the component write ORDER against real materials:
    //   rw2 <- RW_2, bus <- OBC, radiator <- PAYLOAD, radiator <- BAT,
    //   bus <- PROPULSION, rw2 <- RW_BOX.
    // The shared scratch is only safe because every site consumes it via
    // copy() before the following call overwrites it. A hoisted scratch that
    // aliased or deferred the copy would smear one temperature over all.
    const scratch = new THREE.Color();
    const scratchIdentity = scratch;
    const rw2Mat = new THREE.MeshStandardMaterial();
    const busMat = new THREE.MeshStandardMaterial();
    const radiatorMat = new THREE.MeshStandardMaterial();

    const TEMPS = { rw2: 42, obc: 18, payload: -5, bat: 31, prop: 65, rwBox: 88 };
    const expectedHex = (tempC: number) => getThermalColorInto(new THREE.Color(), tempC).getHex();

    const write = (mat: THREE.MeshStandardMaterial, tempC: number) => {
      const c = getThermalColorInto(scratch, tempC);
      mat.color.copy(c);
      mat.emissive.copy(c);
    };

    write(rw2Mat, TEMPS.rw2);
    write(busMat, TEMPS.obc);
    write(radiatorMat, TEMPS.payload);
    write(radiatorMat, TEMPS.bat);
    write(busMat, TEMPS.prop);
    write(rw2Mat, TEMPS.rwBox);

    // Last writer wins per material - the component relies on exactly this.
    expect(rw2Mat.color.getHex()).toBe(expectedHex(TEMPS.rwBox));
    expect(busMat.color.getHex()).toBe(expectedHex(TEMPS.prop));
    expect(radiatorMat.color.getHex()).toBe(expectedHex(TEMPS.bat));
    // The six temperatures map to six DISTINCT colours, so a smeared
    // scratch could not accidentally satisfy the three assertions above.
    expect(new Set(Object.values(TEMPS).map(expectedHex)).size).toBe(6);
    // emissive tracks color at every site.
    expect(rw2Mat.emissive.getHex()).toBe(rw2Mat.color.getHex());
    expect(busMat.emissive.getHex()).toBe(busMat.color.getHex());
    expect(radiatorMat.emissive.getHex()).toBe(radiatorMat.color.getHex());
    // No material aliases the scratch, and the scratch is the reused instance.
    for (const mat of [rw2Mat, busMat, radiatorMat]) {
      expect(mat.color).not.toBe(scratch);
      expect(mat.emissive).not.toBe(scratch);
    }
    expect(scratch).toBe(scratchIdentity);
    expect(scratch.getHex()).toBe(expectedHex(TEMPS.rwBox));
  });
});

/**
 * K4-41 (LOW): the GLB path subscribed to the telemetry store for the X-ray
 * flare boost but never seeded xrayBoostRef from the CURRENT store state,
 * so the ref held its useRef(1) default until the first poll
 * (TELEMETRY_POLL_MS = 5000). An X-class flare already in the store at mount
 * therefore rendered the solar wings unboosted for up to 5 s. The procedural
 * sibling already seeds (SatelliteModel.tsx:481-490); the GLB path had not.
 */
describe('K4-41 X-ray boost ref must be seeded from the store on mount', () => {
  it('seeds from getState() before registering the subscription', async () => {
    const code = stripLineComments(await readComponentSource());
    const seedAt = code.indexOf('selectXray(useTelemetryStore.getState())');
    const subscribeAt = code.indexOf('useTelemetryStore.subscribe');
    expect(subscribeAt).toBeGreaterThan(-1);
    expect(seedAt).toBeGreaterThan(-1);
    // Order matters: a seed evaluated AFTER subscribe would still leave the
    // first frames reading the unseeded useRef(1) value.
    expect(seedAt).toBeLessThan(subscribeAt);
  });

  it('an X-class flare already in the store: pre-fix shape stays 1.0, fixed shape boosts at mount', () => {
    const store = useTelemetryStore;
    const stamp = '2026-09-30T00:00:00.000Z';
    const withClass = (fluxClass: string): TelemetrySnapshot => ({
      version: 42,
      kp: null,
      solarWind: null,
      f107: null,
      tles: null,
      fetchedAt: stamp,
      xray: {
        latest: { fluxClass, fluxMagnitude: 4, timestamp: stamp },
        history: [],
        fetchedAt: stamp,
      },
    });

    const applyXray = (boost: { current: number }, xray: ReturnType<typeof selectXray>) => {
      const fluxClass = xray?.latest?.fluxClass ?? '';
      boost.current = fluxClass.toUpperCase().startsWith('X') ? SOLAR_XRAY_BOOST : 1.0;
    };

    try {
      store.getState()._setSnapshot(withClass('X2.7'));

      // PRE-FIX shape: ref starts at 1, subscription only, no seed. The
      // store ALREADY holds the flare, yet the ref never learns about it.
      const preFix = { current: 1 };
      const unsubPre = store.subscribe((snap) => applyXray(preFix, selectXray(snap)));
      const preFixAtMount = preFix.current;
      unsubPre();
      expect(preFixAtMount).toBe(1.0);
      expect(preFixAtMount).not.toBe(SOLAR_XRAY_BOOST);

      // FIXED shape: seed from getState() first, then subscribe.
      const fixed = { current: 1 };
      applyXray(fixed, selectXray(store.getState()));
      const unsubFixed = store.subscribe((snap) => applyXray(fixed, selectXray(snap)));
      try {
        expect(fixed.current).toBe(SOLAR_XRAY_BOOST);
        // Still tracks later emissions - the seed replaces nothing.
        store.getState()._setSnapshot(withClass('C1.0'));
        expect(fixed.current).toBe(1.0);
        // Lowercase x still boosts (the derivation uppercases first).
        store.getState()._setSnapshot(withClass('x1.4'));
        expect(fixed.current).toBe(SOLAR_XRAY_BOOST);
      } finally {
        unsubFixed();
      }
    } finally {
      store.getState()._reset();
    }
  });
});
