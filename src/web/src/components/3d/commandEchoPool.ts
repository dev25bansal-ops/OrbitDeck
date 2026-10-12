/**
 * W59 — the command-echo PULSE POOL, extracted from CommandEchoLayer.tsx.
 *
 * WHY this split exists: `createEchoPool` was exported from a React component module, so
 * oxlint's `react(only-export-components)` rule (Vite Fast Refresh) reported it and
 * blocked clean hot-reload of the layer. The pool is a plain three.js object with a
 * command interface (`spawn` / `tick` / `activeCount` / `dispose`) and zero React in it,
 * so it now lives in this `.ts` sibling together with the tunables it reads and the
 * `EchoPool` interface it returns.
 *
 * The D-35 cost model is preserved exactly: the ring geometry, the `MAX_ECHOS` slot
 * materials and the per-pool spawn counter are created ONCE per pool (i.e. once per layer
 * instance), `tick` only mutates transforms/opacities, and nothing here ever triggers a
 * React render. The code moved VERBATIM, tunables included.
 */
import * as THREE from 'three';

/** Full lifetime of one pulse, ms. */
const ECHO_LIFE_MS = 1_600;
/** Concurrent-pulse cap — rapid-fire uplinks reuse the oldest slot. */
const MAX_ECHOS = 4;
/** Ring radii in model-local units (satellite body is ~1 unit across). */
const RING_INNER = 0.5;
const RING_OUTER = 0.56;
const RING_SEGMENTS = 48;
/** Pulse tint + spark color. */
// W59: exported because the component's <pointLight> still reads both directly.
// They travelled with the pool so the emissive colour lives in ONE place — a
// second literal here would be exactly the drift this extraction prevents.
export const ECHO_COLOR = '#34d399';
export const ECHO_LIGHT_POSITION: [number, number, number] = [0.4, 0.5, 0.6];
/** Ring scale/opacity animation envelope. */
const RING_SCALE_FROM = 0.35;
const RING_SCALE_TO = 2.0;
const RING_OPACITY_START = 0.9;

/** One pooled pulse: a pre-built mesh whose lifetime is ref bookkeeping. */
interface EchoSlot {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  active: boolean;
  /** clock.elapsedTime*1000 of the pulse start; -1 = arm on next frame. */
  startMs: number;
  /** Monotonic per-pool spawn counter (replaces the old module global). */
  seq: number;
}

/**
 * Fixed pool of billboarded ring meshes sharing ONE geometry. `tick` mutates
 * transforms/opacities only — it never allocates and never triggers a React
 * render. Exported for unit tests; the component is its only runtime user.
 */
export interface EchoPool {
  meshes: THREE.Mesh[];
  /** Claim a slot for a new pulse (idle first, else recycle the oldest). */
  spawn(): void;
  /** Advance every active pulse; returns sum of (1-p)^2 over active echoes. */
  tick(nowMs: number, cameraQuat: THREE.Quaternion): number;
  activeCount(): number;
  dispose(): void;
}

export function createEchoPool(max: number = MAX_ECHOS): EchoPool {
  const geometry = new THREE.RingGeometry(RING_INNER, RING_OUTER, RING_SEGMENTS);
  const slots: EchoSlot[] = Array.from({ length: max }, () => {
    const material = new THREE.MeshBasicMaterial({
      color: ECHO_COLOR,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.visible = false;
    mesh.renderOrder = 10;
    return { mesh, material, active: false, startMs: -1, seq: 0 };
  });
  let spawnSeq = 0;

  return {
    meshes: slots.map((s) => s.mesh),
    spawn() {
      let slot = slots.find((s) => !s.active);
      if (!slot) slot = slots.reduce((a, b) => (a.seq < b.seq ? a : b));
      slot.active = true;
      slot.startMs = -1; // anchored to the first frame after the event
      slot.seq = ++spawnSeq;
      slot.mesh.visible = true;
    },
    tick(nowMs, cameraQuat) {
      let lightEnergy = 0;
      for (const slot of slots) {
        if (!slot.active) continue;
        if (slot.startMs < 0) slot.startMs = nowMs;
        const p = Math.min(1, (nowMs - slot.startMs) / ECHO_LIFE_MS);

        // Billboard: face the camera so the ring reads as a flash from any view.
        slot.mesh.quaternion.copy(cameraQuat);
        slot.mesh.scale.setScalar(RING_SCALE_FROM + (RING_SCALE_TO - RING_SCALE_FROM) * p);
        slot.material.opacity = RING_OPACITY_START * (1 - p);
        lightEnergy += (1 - p) * (1 - p);

        if (p >= 1) {
          slot.active = false;
          slot.mesh.visible = false;
          slot.material.opacity = 0;
        }
      }
      return lightEnergy;
    },
    activeCount() {
      return slots.filter((s) => s.active).length;
    },
    dispose() {
      geometry.dispose();
      slots.forEach((s) => s.material.dispose());
    },
  };
}