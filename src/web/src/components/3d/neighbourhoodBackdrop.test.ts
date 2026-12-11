/**
 * Neighbourhood backdrop — component pure helpers.
 *
 * The worker-in-jsdom harness (tests/helpers/workerHarness) loads REAL
 * worker modules against a fake `self`; the propagation CORE is covered
 * directly in csvToOmm.test.ts. What remains component-side — and needs no
 * WebGL to verify — is the tick application contract: ECI km → scene units
 * through the rig's axes, NaN → hidden (never (0,0,0)), and the JS dt clamp.
 */
import { describe, it, expect } from 'vitest';
import { applyBackdropTick } from './earthFrameMath';
import { EARTH_RADIUS_KM, SCENE_EARTH_RADIUS } from './tuning';

const K = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS;
const HIDDEN = 1e6;

describe('applyBackdropTick', () => {
  it('maps ECI km to scene units on the rig axes: (x, z, y) / kmPerUnit', () => {
    const target = new Float32Array(3);
    const hidden = applyBackdropTick(target, new Float32Array([K * 2, K * 3, K * 5]), 1, 1, K, HIDDEN);
    expect(hidden).toBe(0);
    // scene.x = eci.x/K = 2, scene.y = eci.z/K = 5, scene.z = eci.y/K = 3
    expect(target[0]).toBeCloseTo(2);
    expect(target[1]).toBeCloseTo(5);
    expect(target[2]).toBeCloseTo(3);
  });

  it('hides NaN propagations far off-screen — never (0,0,0)', () => {
    const target = new Float32Array([1, 2, 3]);
    const hidden = applyBackdropTick(target, new Float32Array([NaN, NaN, NaN]), 1, 1, K, HIDDEN);
    expect(hidden).toBe(1);
    expect(target[0]).toBeGreaterThan(1000);
    expect(target[1]).toBeGreaterThan(1000);
    expect(target[2]).toBeGreaterThan(1000);
  });

  it('hides a partially-finite triple as a whole', () => {
    const target = new Float32Array(3);
    const hidden = applyBackdropTick(target, new Float32Array([7000, NaN, 100]), 1, 1, K, HIDDEN);
    expect(hidden).toBe(1);
  });

  it('mixed ticks: finite points placed, failed points hidden', () => {
    const target = new Float32Array(6);
    const eci = new Float32Array([K, 0, 0, NaN, NaN, NaN]);
    const hidden = applyBackdropTick(target, eci, 2, 0.5, K, HIDDEN);
    expect(hidden).toBe(1);
    expect(target[0]).toBeCloseTo(1);
    expect(target[3]).toBeGreaterThan(1000);
  });

  it('dt clamp: a huge gap and a NaN gap both stay finite (no lurch, no NaN)', () => {
    const target = new Float32Array(3);
    const eci = new Float32Array([K, K, K]);
    expect(() => applyBackdropTick(target, eci, 1, 3600, K, HIDDEN)).not.toThrow();
    expect(Number.isFinite(target[0])).toBe(true);
    const t2 = new Float32Array(3);
    expect(() => applyBackdropTick(t2, eci, 1, Number.NaN, K, HIDDEN)).not.toThrow();
    expect(Number.isFinite(t2[0])).toBe(true);
  });
});
