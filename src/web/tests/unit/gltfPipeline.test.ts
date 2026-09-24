import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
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
} from '../../src/components/3d/SatelliteModelGLTF';
import {
  SOLAR_POWER_LOW_W,
  SOLAR_POWER_HIGH_W,
  SOLAR_POWER_BASE_INTENSITY,
  COLOR_SOLAR_PANEL_EMISSIVE,
  COLOR_HEX_BLACK,
  COLOR_HEX_WHITE,
} from '../../src/components/3d/tuning';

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
    if (!fs.existsSync(glbPath)) return;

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
    if (lod0) {
      expect(lod0.extensionsUsed?.includes('EXT_meshopt_compression') ?? false).toBe(false);
    }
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
    if (!lod1) return; // tolerated-missing LOD1: export intentionally deferred (see Wave 52 report)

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
