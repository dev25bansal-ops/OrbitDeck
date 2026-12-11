/**
 * Neighbourhood backdrop — THREE.Points renderer (Eye-of-Horus-style pilot).
 *
 * Renders the estimated neighbourhood from CelesTrak's live GP catalogue as
 * soft round points around the Earth, propagated off-thread by
 * neighbourhoodBackdrop.worker.ts. Labelled everywhere as
 * "estimated backdrop — not twin truth" (the loader's badge); this layer is
 * context scenery and must never read as twin data.
 *
 * MOUNT: sibling under the Earth group at EARTH_GROUP_POSITION (the debris
 * precedent, RealisticSpaceEnvironment.tsx:1307) — NOT inside the spinning
 * earth mesh, because ECI points are inertial in scene axes. The Points
 * object itself sits at the origin; the GROUP carries the offset, so the
 * GPU buffers hold Earth-relative scene units.
 *
 * ECI→SCENE: reuses the OrbitalMotionRig axes via `eciKmToSceneUnits`
 * (earthFrameMath) — scene = (eci.x, eci.z, eci.y) / kmPerUnit — so the
 * backdrop shares the satellite's and the orbit ring's frame by construction.
 *
 * RENDERER: THREE.Points + ShaderMaterial following the atmosphere precedent
 * (RealisticSpaceEnvironment.tsx:1262-1300): preallocated BufferAttribute
 * (trail pattern :821-840), frustumCulled=false (bounding-sphere culling over
 * the globe would pop the field). Failed propagations arrive as NaN triples
 * and are mapped to a degenerate position far off-screen in JS
 * (applyBackdropTick → HIDDEN_POSITION) — the shader does NOT discard
 * non-finite positions (GLSL comparisons against NaN are false, so a NaN
 * would reach the GPU untested); hiding happens entirely in JS before the
 * buffer upload. dt smoothing is clamped in JS to ≤2.0 s — a tab
 * returning from background must step, never lurch (stated choice: JS clamp,
 * so the shader stays a pure size/alpha function).
 *
 * LIFECYCLE: geometry/material created once per mount, disposed on unmount
 * (debris pattern). Points only render while the loader reports `live`;
 * in every other state the component renders null — no fabricated points on
 * any failure, ever.
 */

import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { EARTH_GROUP_POSITION, EARTH_RADIUS_KM, SCENE_EARTH_RADIUS } from './tuning';
import { applyBackdropTick } from './earthFrameMath';
import { BACKDROP_MAX_OBJECTS } from './csvToOmm';
import {
  ensureBackdrop,
  getBackdropSnapshot,
  subscribeBackdrop,
  subscribeBackdropTicks,
  disposeBackdrop,
} from './neighbourhoodBackdropLoader';
import { useQuality } from './viewerContexts';
import { useSyncExternalStore } from 'react';

/** JS-side dt clamp lives in earthFrameMath (applyBackdropTick contract). */

/** Off-screen parking spot for hidden (NaN-propagation) points. */
const HIDDEN_POSITION = 1e6;

const VERTEX_SHADER = /* glsl */ `
  uniform float uSize;
  uniform float uPixelRatio;
  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float dist = max(-mvPosition.z, 0.001);
    float size = uSize * uPixelRatio * (180.0 / dist);
    gl_PointSize = clamp(size, 1.0, 9.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;
    float falloff = smoothstep(0.5, 0.08, d);
    gl_FragColor = vec4(uColor, uOpacity * falloff);
  }
`;

export function NeighbourhoodBackdrop() {
  const quality = useQuality();
  // Fail-closed while the GPU probe is unresolved (quality === null):
  // defaulting to tier 2 assumed Full and started the IDB read + fetch +
  // worker spawn on software rasterisers (tier 0) before the probe landed.
  // Tier 0 returns early in the loader BEFORE the ensured latch, and the
  // effect dep below is boolean, so the effect re-runs correctly when the
  // probe resolves to a non-zero tier.
  const tier = quality?.tier ?? 0;
  const snapshot = useSyncExternalStore(
    subscribeBackdrop,
    getBackdropSnapshot,
    getBackdropSnapshot,
  );

  const pointsRef = useRef<THREE.Points | null>(null);
  const posAttrRef = useRef<THREE.BufferAttribute | null>(null);
  const lastTickRef = useRef<{ epochMs: number; seq: number } | null>(null);

  const { points } = useMemo(() => {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(BACKDROP_MAX_OBJECTS * 3);
    positions.fill(HIDDEN_POSITION);
    const attr = new THREE.BufferAttribute(positions, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', attr);
    geometry.setDrawRange(0, 0);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0x9fc4e8) },
        uOpacity: { value: 0.55 },
        uSize: { value: 26.0 },
        uPixelRatio: { value: 1.0 },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const pts = new THREE.Points(geometry, material);
    pts.frustumCulled = false;
    pts.renderOrder = 1;
    pointsRef.current = pts;
    posAttrRef.current = attr;
    return { points: pts };
  }, []);

  // Dispose geometry/material on unmount (audited debris pattern).
  useEffect(
    () => () => {
      try {
        points.geometry.dispose();
      } catch {
        /* already freed */
      }
      try {
        (points.material as THREE.Material).dispose();
      } catch {
        /* already freed */
      }
    },
    [points],
  );

  // Drive the loader state machine while mounted; dispose on unmount.
  // The dep is the BOOLEAN (flag+tier allow) crossing, not the raw tier:
  // a 1↔2 toggle must not dispose + re-run the whole machine (which also
  // re-fetched when the IDB put had failed). The worker stays alive across
  // 1↔2; only the on/off crossing starts/stops it.
  const backdropEnabled = tier > 0;
  useEffect(() => {
    if (!backdropEnabled) return;
    void ensureBackdrop({ tier });
    return () => {
      disposeBackdrop();
    };
    // tier is intentionally excluded: ensured by the boolean crossing above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backdropEnabled]);

  // Worker tick → buffer: ECI km triples (NaN = hidden) are mapped through
  // the rig's axis convention into the preallocated attribute, then flagged.
  // dt is clamped in JS (≤2.0 s) by applyBackdropTick's contract — a hidden
  // tab returning steps to the propagated epoch instead of lerping across
  // the globe.
  useEffect(() => {
    const attr = posAttrRef.current;
    if (!attr) return;
    return subscribeBackdropTicks((positions, epochMs, seq) => {
      const arr = attr.array as Float32Array;
      const count = Math.min(snapshot.count, positions.length / 3, BACKDROP_MAX_OBJECTS);
      const prev = lastTickRef.current;
      const dtSec = prev ? (epochMs - prev.epochMs) / 1000 : 0;
      applyBackdropTick(arr, positions, count, dtSec, EARTH_RADIUS_KM / SCENE_EARTH_RADIUS, HIDDEN_POSITION);
      lastTickRef.current = { epochMs, seq };
      points.geometry.setDrawRange(0, count);
      attr.needsUpdate = true;
    });
    // snapshot.count gates the copy length; re-subscribe when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.count, points]);

  if (snapshot.status !== 'live') return null;

  return (
    <group position={EARTH_GROUP_POSITION}>
      <primitive object={points} />
    </group>
  );
}
