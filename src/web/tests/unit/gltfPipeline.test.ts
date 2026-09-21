import { describe, expect, it } from 'vitest';
import {
  isRw1Node,
  isRw2Node,
  isRw3Node,
  isRw4Node,
  dishReflectorNodeRank,
  isDishReflectorNode,
  DISH_REFLECTOR_NODE_NAMES,
} from '../../src/components/3d/SatelliteModelGLTF';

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
