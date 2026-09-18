import { describe, expect, it } from 'vitest';
import {
  isRw1Node,
  isRw2Node,
  isRw3Node,
  isRw4Node,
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
