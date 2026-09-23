/**
 * C07 (2026-09-19): CommandEchoLayer — command echo on the 3D twin.
 *
 * When the telecommand console confirms an executed uplink (OK), it emits
 * the COMMAND_ECHO_EVENT DOM bridge (same CustomEvent pattern the viewer
 * already uses for 'orbitdeck-voice-command'). This layer listens and
 * flashes a short visual confirmation ON the spacecraft: an expanding
 * billboarded emerald pulse ring + a decaying point-light spark, riding
 * with the satellite (mount it inside OrbitalMotionRig's subtree).
 *
 * Honesty contract: the console only emits for confirmed-OK uplinks
 * (commandConsoleLogic.commandEchoDetail gate), so a CMD REJ / gateway
 * rejection can never produce a twin-side "success" flash.
 *
 * D-35 fix — cost model: the layer allocates its ring geometry, the
 * MAX_ECHOS slot materials and ONE pooled point light ONCE at layer scope
 * (per layer instance, not per echo, and no module-global id counter) and
 * drives them imperatively from `useFrame` via ref-held slot bookkeeping.
 * React state is never touched between echoes — no setState mid-frame, no
 * remount-driven shader recompiles. The single persistent light idles at
 * intensity 0; the old per-echo mount/unmount churn recompiled every lit
 * material in the scene on each flash. Steady-state cost remains zero.
 */
import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { COMMAND_ECHO_EVENT, type CommandEchoDetail } from '../mcc/commandConsoleLogic';

/** Full lifetime of one pulse, ms. */
const ECHO_LIFE_MS = 1_600;
/** Concurrent-pulse cap — rapid-fire uplinks reuse the oldest slot. */
const MAX_ECHOS = 4;
/** Ring radii in model-local units (satellite body is ~1 unit across). */
const RING_INNER = 0.5;
const RING_OUTER = 0.56;
const RING_SEGMENTS = 48;
/** Pulse tint + spark color. */
const ECHO_COLOR = '#34d399';
/** Peak spark intensity and offset (brief emerald light off-nadir of the bus). */
const ECHO_LIGHT_INTENSITY = 6;
const ECHO_LIGHT_POSITION: [number, number, number] = [0.4, 0.5, 0.6];
/** Audit 2.1(g): mount-time prewarm intensity for the pooled light. The first
 *  time the light's intensity exceeds 0 the renderer has to compile the
 *  lit-material shader variant that INCLUDES this point light — if that first
 *  moment is a command pulse, the pulse is the frame that hitches (the D-35
 *  enemy). Holding 0.0001 for exactly the layer's first rendered frame pays
 *  the compile at mount instead; visually indistinguishable from the idle 0. */
const ECHO_LIGHT_PREWARM_INTENSITY = 0.0001;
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

/**
 * Listens for confirmed-OK command echoes and drives the pulse pool.
 * Rendered as a plain group inside the satellite's motion rig so every
 * pulse rides with the model through the orbit.
 */
const CommandEchoLayer: React.FC = () => {
  // Per-layer pool: geometry, slot materials and the id counter are owned by
  // this instance only (D-35 — the old code shared a module-global counter).
  const pool = useMemo(() => createEchoPool(), []);
  const lightRef = useRef<THREE.PointLight>(null);
  // Audit 2.1(g): 2 → 1 on the first frame (render it at the prewarm
  // intensity), 1 → 0 on the second (restore the intended energy-driven
  // value). Exactly ONE rendered frame carries 0.0001 — the lit-material
  // shader variant with this point light compiles at mount, not mid-pulse.
  const prewarmFramesRef = useRef(2);

  useEffect(() => () => pool.dispose(), [pool]);

  useEffect(() => {
    const onEcho = (e: Event) => {
      const detail = (e as CustomEvent<CommandEchoDetail>).detail;
      if (!detail || typeof detail.command !== 'string') return;
      pool.spawn(); // ref bookkeeping — no React state, no mid-frame render
    };
    window.addEventListener(COMMAND_ECHO_EVENT, onEcho);
    return () => window.removeEventListener(COMMAND_ECHO_EVENT, onEcho);
  }, [pool]);

  useFrame(({ camera, clock }) => {
    const energy = pool.tick(clock.elapsedTime * 1000, camera.quaternion);
    if (!lightRef.current) return;
    if (prewarmFramesRef.current > 0) {
      prewarmFramesRef.current -= 1;
      lightRef.current.intensity =
        prewarmFramesRef.current === 0
          ? ECHO_LIGHT_INTENSITY * energy // restore the intended value
          : ECHO_LIGHT_PREWARM_INTENSITY; // first rendered frame: force the variant on
      return;
    }
    lightRef.current.intensity = ECHO_LIGHT_INTENSITY * energy;
  });

  return (
    <group>
      {pool.meshes.map((mesh, i) => (
        <primitive key={i} object={mesh} />
      ))}
      {/* ONE pooled spark lighting the bus from just off-nadir; idles at 0. */}
      <pointLight
        ref={lightRef}
        position={ECHO_LIGHT_POSITION}
        color={ECHO_COLOR}
        intensity={0}
        distance={4}
        decay={2}
      />
    </group>
  );
};

export default React.memo(CommandEchoLayer);
