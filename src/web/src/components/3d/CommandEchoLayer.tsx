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
 * Cost model: echoes are operator-rate events (not 10 Hz telemetry), the
 * list is capped at MAX_ECHOS, and each pulse self-removes after its
 * lifetime — zero steady-state cost, zero React renders between echoes
 * beyond the event itself.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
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

let nextEchoId = 1;

/** One self-animating, self-removing pulse anchored at the satellite. */
const EchoPulse: React.FC<{ id: number; onDone: (id: number) => void }> = ({ id, onDone }) => {
  const ringRef = useRef<THREE.Mesh>(null);
  const lightRef = useRef<THREE.PointLight>(null);
  const startRef = useRef<number>(-1);
  const doneRef = useRef(false);

  useFrame(({ camera, clock }) => {
    const nowMs = clock.elapsedTime * 1000;
    if (startRef.current < 0) startRef.current = nowMs;
    const p = Math.min(1, (nowMs - startRef.current) / ECHO_LIFE_MS);

    const ring = ringRef.current;
    if (ring) {
      // Billboard: face the camera so the ring reads as a flash from any view.
      ring.quaternion.copy(camera.quaternion);
      ring.scale.setScalar(0.35 + 1.65 * p);
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.9 * (1 - p);
    }
    const light = lightRef.current;
    if (light) light.intensity = 6 * (1 - p) * (1 - p);

    if (p >= 1 && !doneRef.current) {
      doneRef.current = true;
      onDone(id);
    }
  });

  return (
    <group>
      <mesh ref={ringRef} renderOrder={10}>
        <ringGeometry args={[RING_INNER, RING_OUTER, RING_SEGMENTS]} />
        <meshBasicMaterial
          color="#34d399"
          transparent
          opacity={0.9}
          side={THREE.DoubleSide}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
      {/* Brief emerald spark lighting the bus from just off-nadir. */}
      <pointLight ref={lightRef} position={[0.4, 0.5, 0.6]} color="#34d399" intensity={6} distance={4} decay={2} />
    </group>
  );
};

/**
 * Listens for confirmed-OK command echoes and spawns pulses. Rendered as a
 * plain group inside the satellite's motion rig so every pulse rides with
 * the model through the orbit.
 */
const CommandEchoLayer: React.FC = () => {
  const [echoes, setEchoes] = useState<Array<{ id: number; detail: CommandEchoDetail }>>([]);

  useEffect(() => {
    const onEcho = (e: Event) => {
      const detail = (e as CustomEvent<CommandEchoDetail>).detail;
      if (!detail || typeof detail.command !== 'string') return;
      setEchoes((prev) => [...prev.slice(-(MAX_ECHOS - 1)), { id: nextEchoId++, detail }]);
    };
    window.addEventListener(COMMAND_ECHO_EVENT, onEcho);
    return () => window.removeEventListener(COMMAND_ECHO_EVENT, onEcho);
  }, []);

  const remove = useCallback((id: number) => {
    setEchoes((prev) => (prev.some((x) => x.id === id) ? prev.filter((x) => x.id !== id) : prev));
  }, []);

  return (
    <group>
      {echoes.map((x) => (
        <EchoPulse key={x.id} id={x.id} onDone={remove} />
      ))}
    </group>
  );
};

export default React.memo(CommandEchoLayer);
