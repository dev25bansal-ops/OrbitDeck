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
// W59: the pulse POOL (factory + interface + its tunables) moved to a sibling `.ts`
// module so this component module exports only components — Fast Refresh
// (`react/only-export-components`) cannot hot-reload a file that mixes the two. Plain
// three.js object with a command interface, zero React; code moved verbatim, so the
// D-35 cost model (one geometry + one material per slot, allocated once per layer) holds.
import { createEchoPool, ECHO_COLOR } from './commandEchoPool';
// W59: the `export type { EchoPool }` re-export the earlier pass left here is
// gone. It existed only to back `export { createEchoPool }` (a type-only
// re-export does not put the binding in this module's scope, so it was never
// used locally either). `tests/unit/commandEchoLayer.test.ts` now imports
// `createEchoPool` from `commandEchoPool` directly.

/**
 * Peak spark intensity and offset (brief emerald light off-nadir of the bus).
 *
 * W59: ECHO_LIFE_MS, MAX_ECHOS, the ring radii/segments, ECHO_COLOR, RING_SCALE_FROM,
 * RING_SCALE_TO, RING_OPACITY_START and the `EchoSlot` interface moved verbatim to
 * ./commandEchoPool with the pool that consumes them. The light constants below stay here
 * because they are read by the COMPONENT's pooled PointLight, not by the pool itself.
 */
const ECHO_LIGHT_INTENSITY = 6;
const ECHO_LIGHT_POSITION: [number, number, number] = [0.4, 0.5, 0.6];
/** Audit 2.1(g): mount-time prewarm intensity for the pooled light. The first
 *  time the light's intensity exceeds 0 the renderer has to compile the
 *  lit-material shader variant that INCLUDES this point light — if that first
 *  moment is a command pulse, the pulse is the frame that hitches (the D-35
 *  enemy). Holding 0.0001 for exactly the layer's first rendered frame pays
 *  the compile at mount instead; visually indistinguishable from the idle 0. */
const ECHO_LIGHT_PREWARM_INTENSITY = 0.0001;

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
