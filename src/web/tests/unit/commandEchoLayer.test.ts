import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { createEchoPool } from '../../src/components/3d/CommandEchoLayer';

/**
 * D-35 regression contract: the command-echo pulse pool.
 *
 * Pins the fix that replaced per-echo geometry/material/pointLight mounts +
 * the module-global `nextEchoId` with a per-instance fixed pool of 4 slots:
 *   - one shared RingGeometry and MAX_ECHOS materials allocated ONCE,
 *   - id/recycle bookkeeping scoped to the pool instance (no module global),
 *   - all frame-loop updates imperative (the layer never touches React state).
 */

/** Matches ECHO_LIFE_MS in CommandEchoLayer (kept local; the layer exports
 *  the pool, not its tuning constants — assert via behavior, not internals). */
const ECHO_LIFE_MS = 1_600;
const MAX_ECHOS = 4;

describe('createEchoPool — allocation contract (D-35)', () => {
  it('pre-allocates MAX_ECHOS slots sharing ONE ring geometry', () => {
    const pool = createEchoPool();
    expect(pool.meshes).toHaveLength(MAX_ECHOS);
    // One geometry for the whole pool — no per-echo RingGeometry calls.
    expect(pool.meshes[0].geometry).toBe(pool.meshes[1].geometry);
    expect((pool.meshes[0].geometry as THREE.BufferGeometry).type).toBe('RingGeometry');
    // Each slot keeps its own material (opacity is animated independently).
    expect(pool.meshes[0].material).not.toBe(pool.meshes[1].material);
    // Everything idles invisible until spawned.
    expect(pool.meshes.every((m) => !m.visible)).toBe(true);
    expect(pool.activeCount()).toBe(0);
    pool.dispose();
  });

  it('allocates once per pool — two pools are fully independent (no shared id counter)', () => {
    const a = createEchoPool();
    const b = createEchoPool();
    a.spawn();
    a.spawn();
    b.spawn();
    expect(a.activeCount()).toBe(2);
    expect(b.activeCount()).toBe(1);
    // Recycling in A must never touch B's bookkeeping.
    a.spawn();
    a.spawn();
    a.spawn();
    expect(a.activeCount()).toBe(MAX_ECHOS);
    expect(b.activeCount()).toBe(1);
    a.dispose();
    b.dispose();
  });
});

describe('createEchoPool — spawn/tick lifecycle (D-35)', () => {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 1, 0));

  it('caps concurrent pulses at MAX_ECHOS, recycling the oldest slot', () => {
    const pool = createEchoPool();
    for (let i = 0; i < MAX_ECHOS; i++) pool.spawn();
    expect(pool.activeCount()).toBe(MAX_ECHOS);
    expect(pool.meshes.every((m) => m.visible)).toBe(true);

    // Anchor all four at t=200, then push a fifth — the oldest is recycled.
    pool.tick(200, q);
    pool.spawn();
    expect(pool.activeCount()).toBe(MAX_ECHOS);

    // At t=200+800 the three survivors sit at p=0.5 (opacity 0.45) while the
    // recycled slot restarts at p=0 (opacity 0.9). Exactly one fresh pulse.
    pool.tick(1000, q);
    const fresh = pool.meshes.filter(
      (m) => (m.material as THREE.MeshBasicMaterial).opacity > 0.8
    ).length;
    expect(fresh).toBe(1);
    pool.dispose();
  });

  it('anchors on first tick, animates opacity/scale and expires after ECHO_LIFE_MS', () => {
    const pool = createEchoPool();
    pool.spawn();
    const mesh = pool.meshes[0];
    const mat = mesh.material as THREE.MeshBasicMaterial;

    // First tick anchors startMs and lands the pulse at p=0 (full strength).
    const energyAtStart = pool.tick(0, q);
    expect(energyAtStart).toBeCloseTo(1, 10);
    expect(mat.opacity).toBeCloseTo(0.9, 10);
    expect(mesh.scale.x).toBeCloseTo(0.35, 10);
    expect(mesh.quaternion.x).toBeCloseTo(q.x, 10);
    expect(mesh.quaternion.y).toBeCloseTo(q.y, 10);

    // Mid-life: progress p=0.5.
    pool.tick(ECHO_LIFE_MS / 2, q);
    expect(mat.opacity).toBeCloseTo(0.45, 10);
    expect(mesh.scale.x).toBeCloseTo(0.35 + 1.65 * 0.5, 10);

    // End of life: deactivated, hidden, zero energy contribution.
    const energyAtEnd = pool.tick(ECHO_LIFE_MS, q);
    expect(energyAtEnd).toBeCloseTo(0, 10);
    expect(pool.activeCount()).toBe(0);
    expect(mesh.visible).toBe(false);
    expect(mat.opacity).toBe(0);
    pool.dispose();
  });

  it('sums quadratic light energy across active pulses (single pooled light)', () => {
    const pool = createEchoPool();
    pool.spawn();
    pool.spawn();
    pool.spawn();
    // Three pulses at p=0 → energy 3; the layer feeds ONE pointLight from it.
    const energy = pool.tick(0, q);
    expect(energy).toBeCloseTo(3, 10);
    // Half-life across all three: 3 * (1-0.5)^2 = 0.75.
    expect(pool.tick(ECHO_LIFE_MS / 2, q)).toBeCloseTo(0.75, 10);
    pool.dispose();
  });
});

describe('createEchoPool — disposal (D-35)', () => {
  it('dispose releases the shared geometry and every slot material', () => {
    const pool = createEchoPool();
    const geometry = pool.meshes[0].geometry as THREE.BufferGeometry;
    const geoSpy = vi.spyOn(geometry, 'dispose');
    const matSpies = pool.meshes.map((m) => vi.spyOn(m.material as THREE.Material, 'dispose'));

    pool.dispose();
    expect(geoSpy).toHaveBeenCalledTimes(1);
    matSpies.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
  });
});