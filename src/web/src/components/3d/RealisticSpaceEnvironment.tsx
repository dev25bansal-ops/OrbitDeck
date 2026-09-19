import React, { useRef, useMemo, useEffect, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Stars } from '@react-three/drei';
import * as THREE from 'three';
import {
  getEarthTexture,
  getEarthRoughnessMap,
  getEarthNightLights,
  getEarthClouds,
  getSpaceEnvironmentMap,
  getSunGlareTexture,
} from './proceduralTextures';
import { useQualityFeature } from './ViewerContext';
import { FrameMode } from './OrbitalMotionRig';
import {
  EARTH_RADIUS_KM,
  SCENE_EARTH_RADIUS,
  ORBITAL_PERIOD_FLOOR_S,
  EARTH_GROUP_POSITION,
  COLOR_SKY_BLUE,
} from './tuning';

/**
 * A16-L3: module-scope normalScale instances. R3F's applyProps COPIES a
 * Vector2-typed prop into the material's own normalScale (it never keeps the
 * reference or mutates the prop), so sharing one immutable-by-convention
 * instance across renders is safe and removes the per-render
 * `new THREE.Vector2(...)` allocation the JSX used to make.
 */
const EARTH_NORMAL_SCALE = new THREE.Vector2(0.85, 0.85);

interface RealisticSpaceEnvironmentProps {
  inEclipse: boolean;
  orbitalPeriodMin: number;
  frameMode: FrameMode;
  /** Optional — when provided, draws the ECI orbital ring at the correct radius. */
  altitudeKm?: number;
  /** Optional — when provided, tilts the ECI orbital ring about the X axis. */
  inclinationDeg?: number;
  /** W101: scales Earth's LVLH relative spin so it stays coherent with the
   *  compressed orbital phase in OrbitalMotionRig. */
  timeCompression?: number;
  /** ENH-02 tier controls (default: everything on = legacy full detail). */
  cloudLayer?: boolean;
  nightLights?: boolean;
  starCount?: number;
}

/** Imperative three.js interop — the single owner of the `scene.environment`
 *  field write. Module scope (outside React's render/memoization path), so the
 *  React Compiler never has to reason about it. */
function setSceneEnvironment(scene: THREE.Scene, envMap: THREE.Texture | null) {
  scene.environment = envMap;
}

/**
 * BUG-05 fix: dedicated hook that owns the IBL env-map lifecycle:
 *   1. acquire — build the PMREM space environment map once per renderer,
 *      deferred via requestIdleCallback so the first 3D frame paints
 *      immediately (the IBL upgrade applies on the next idle frame);
 *   2. attach — set scene.environment with an ownership guard;
 *   3. cleanup — release it on unmount, but only if still ours, so two
 *      simultaneous viewers never clobber each other's environment map.
 * Skipped on software rasterisers (PMREM shader fails and kills the canvas).
 *
 * Kept module-local (not exported) so this file stays fast-refresh-clean.
 */
function useSpaceEnvironmentMap(supportsIbl: boolean): THREE.Texture | null {
  const { gl, scene } = useThree();
  const [envMap, setEnvMap] = useState<THREE.Texture | null>(null);

  useEffect(() => {
    if (!supportsIbl) return;
    let handle: number | undefined;
    try {
      handle = (window as unknown as {
        requestIdleCallback?: (
          cb: IdleRequestCallback,
          opts?: { timeout: number }
        ) => number;
      }).requestIdleCallback?.(
        () => {
          try {
            const tex = getSpaceEnvironmentMap(gl);
            setEnvMap(tex);
          } catch {
            setEnvMap(null);
          }
        },
        { timeout: 1500 }
      ) as number | undefined;
    } catch {
      // Fall back to a microtask so we still set state even if the host lacks rIC.
      setEnvMap(null);
    }
    return () => {
      if (handle !== undefined) {
        (window as unknown as {
          cancelIdleCallback?: (h: number) => void;
        }).cancelIdleCallback?.(handle);
      }
    };
  }, [gl, supportsIbl]);

  useEffect(() => {
    if (!envMap) return;
    setSceneEnvironment(scene, envMap);
    return () => {
      // Only clear if it is still ours (prevents clobbering on switch).
      // Defensive try wrapper: scene/environment may have been torn down.
      try {
        if (scene.environment === envMap) setSceneEnvironment(scene, null);
      } catch {
        // no-op: scene disposal in flight
      }
    };
  }, [envMap, scene]);

  return envMap;
}

/**
 * Realistic Orbital Space Environment (High-Res Earth, Atmosphere, Starfield & Sun)
 * Uses PMREM image-based lighting (IBL) so the gold MLI foil and solar glass
 * reflect the Earth albedo and sun for physically-based realism.
 */
export default function RealisticSpaceEnvironment({
  inEclipse,
  orbitalPeriodMin,
  frameMode,
  altitudeKm,
  inclinationDeg,
  timeCompression = 1,
  cloudLayer = true,
  nightLights = true,
  starCount = 1500,
}: RealisticSpaceEnvironmentProps) {
  // A16-M1: gate IBL + normal maps on the resolved quality tier, falling
  // back to the raw GPU probe before the tier is published.
  const { ibl: iblEnabled, normalMaps: normalMapsEnabled } = useQualityFeature();
  const earthRef = useRef<THREE.Mesh>(null);
  const atmosphereRef = useRef<THREE.Mesh>(null);
  const cloudSphereRef = useRef<THREE.Mesh>(null);
  const earthTexture = useMemo(() => getEarthTexture(), []);
  const earthRough = useMemo(() => getEarthRoughnessMap(), []);
  // ENH-02 tier 0 skips heavy procedural texture generation entirely.
  const earthNight = useMemo(() => (nightLights ? getEarthNightLights() : null), [nightLights]);
  const earthClouds = useMemo(() => (cloudLayer ? getEarthClouds() : null), [cloudLayer]);

  // Photorealistic NASA Blue Marble 2K Earth textures pipeline
  const [photoEarthMap, setPhotoEarthMap] = useState<THREE.Texture | null>(null);
  const [photoCloudsMap, setPhotoCloudsMap] = useState<THREE.Texture | null>(null);
  const [photoRoughMap, setPhotoRoughMap] = useState<THREE.Texture | null>(null);
  const [photoNormalMap, setPhotoNormalMap] = useState<THREE.Texture | null>(null);
  const [photoLightsMap, setPhotoLightsMap] = useState<THREE.Texture | null>(null);

  // A16-H4 fix: the photo-Earth textures were loaded and then leaked — the
  // effect only flipped a `cancelled` flag, so every quality-tier switch
  // (cloudLayer/nightLights) and every unmount orphaned up to five 2K
  // textures (GPU + Image memory). Each run now tracks the textures it
  // loaded and disposes them on replacement/unmount; loads that arrive
  // AFTER teardown are disposed in the cancelled branch instead.
  useEffect(() => {
    let cancelled = false;
    const loaded: THREE.Texture[] = [];
    const loader = new THREE.TextureLoader();

    const load = (
      url: string,
      configure: (tex: THREE.Texture) => void,
      setter: (tex: THREE.Texture) => void
    ) => {
      loader.load(
        url,
        (tex) => {
          if (cancelled) {
            // Late arrival after cleanup — release it right here.
            try { tex.dispose(); } catch { /* ignore */ }
            return;
          }
          configure(tex);
          loaded.push(tex);
          setter(tex);
        },
        undefined,
        () => { /* asset missing → keep the procedural fallback, by design */ }
      );
    };

    load(
      '/textures/earth/earth_atmos_2048.jpg',
      (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; },
      setPhotoEarthMap
    );

    // ENH-02: skip fetching textures for layers the tier does not render.
    if (cloudLayer) load(
      '/textures/earth/earth_clouds_2048.png',
      (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; },
      setPhotoCloudsMap
    );

    load(
      '/textures/earth/earth_roughness_2048.jpg',
      (t) => { t.anisotropy = 8; },
      setPhotoRoughMap
    );

    load(
      '/textures/earth/earth_normal_2048.jpg',
      (t) => { t.anisotropy = 8; },
      setPhotoNormalMap
    );

    if (nightLights) load(
      '/textures/earth/earth_lights_2048.png',
      (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; },
      setPhotoLightsMap
    );

    return () => {
      cancelled = true;
      for (const tex of loaded) {
        try { tex.dispose(); } catch { /* already disposed */ }
      }
      loaded.length = 0;
      // Drop the disposed textures from state so no material keeps sampling
      // a released GPU resource; the procedural fallbacks take over until
      // the next run's loads land.
      setPhotoEarthMap(null);
      setPhotoCloudsMap(null);
      setPhotoRoughMap(null);
      setPhotoNormalMap(null);
      setPhotoLightsMap(null);
    };
  }, [cloudLayer, nightLights]);

  // Earth's apparent rotation in the LVLH frame is one revolution per orbit.
  // Previously hardcoded at 0.012 rad/s; now derived from the real orbital
  // period so a 95-minute orbit visibly differs from a 24-hour one.
  // W101: scaled by the simulation-speed compression so the LVLH ground motion
  // stays coherent with the compressed orbital phase in OrbitalMotionRig.
  const earthSpinRate = useMemo(() => {
    const periodSec = Math.max(ORBITAL_PERIOD_FLOOR_S, orbitalPeriodMin * 60);
    return ((2 * Math.PI) / periodSec) * timeCompression;
  }, [orbitalPeriodMin, timeCompression]);

  // ECI orbital ring geometry — derived once per (altitude, inclination) change.
  // Real orbit radius computed from altitude in scene units (KM_PER_UNIT = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS).
  const orbitRingRadius = useMemo(() => {
    if (altitudeKm === undefined) return SCENE_EARTH_RADIUS + 7.8; // legacy default
    const KM_PER_UNIT = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS;
    return SCENE_EARTH_RADIUS + altitudeKm / KM_PER_UNIT;
  }, [altitudeKm]);

  // T3D-2 fix: tilt the ring about the X axis to match the inclined orbital
  // path that OrbitalMotionRig now traces (x = r·cosθ, y = r·sinθ·sin(inc),
  // z = r·sinθ·cos(inc)). A ringGeometry lies in the XY plane, so the base
  // planar ring needs rotation.x = π/2 to land in XZ; subtracting inc tilts it
  // exactly onto the inclined path. (The prop was documented to do this but
  // was previously never applied.)
  const orbitRingTiltX = useMemo(
    () => Math.PI / 2 - THREE.MathUtils.degToRad(inclinationDeg ?? 0),
    [inclinationDeg]
  );

  // Build the IBL environment once per renderer and attach to the scene.
  // BUG-05 fix: env-map ownership (acquire → attach with ownership-guard →
  // cleanup) lives in the dedicated `useSpaceEnvironmentMap` hook above, so
  // this component no longer mutates `scene.environment` from render scope.
  // The map itself is not consumed here — the hook attaches it to the scene.
  useSpaceEnvironmentMap(iblEnabled);

  useFrame((_, delta) => {
    // In ECI the Earth is the fixed reference, so it must not counter-rotate.
    if (frameMode === 'eci') return;
    if (earthRef.current) earthRef.current.rotation.y += delta * earthSpinRate;
    if (atmosphereRef.current) atmosphereRef.current.rotation.y += delta * earthSpinRate * 1.05;
    if (cloudSphereRef.current) cloudSphereRef.current.rotation.y += delta * earthSpinRate * 1.12;
  });

  return (
    <group>
      <Stars radius={160} depth={80} count={starCount} factor={6} saturation={0.5} fade speed={0.3} />

      <directionalLight
        position={inEclipse ? [-20, -10, -20] : [15, 12, 18]}
        intensity={inEclipse ? 0.06 : 3.4}
        color={0xfffaf0}
        castShadow
      />

      <directionalLight position={[-12, -8, -12]} intensity={0.45} color={0x0284c7} />
      <ambientLight intensity={inEclipse ? 0.12 : 0.65} color={0x7dd3fc} />

      {/* Sun glare sprite — additive bloom at the sun's apparent position */}
      {!inEclipse && (
        <sprite position={[15, 12, 18]} scale={[7, 7, 1]}>
          <spriteMaterial
            map={getSunGlareTexture()}
            blending={THREE.AdditiveBlending}
            transparent
            depthWrite={false}
            opacity={0.9}
          />
        </sprite>
      )}

      {/* T3D-2 fix: position now comes from the shared EARTH_GROUP_POSITION
          constant so OrbitalMotionRig can offset its ECI path by the exact
          same value and stay concentric with the ring drawn below. */}
      <group position={EARTH_GROUP_POSITION}>
        {/* Orbital ground track ring — only meaningful in ECI where the sat moves */}
        {frameMode === 'eci' && (
          <mesh rotation={[orbitRingTiltX, 0, 0]}>
            <ringGeometry args={[orbitRingRadius - 0.2, orbitRingRadius + 0.2, 128]} />
            <meshBasicMaterial
              color={COLOR_SKY_BLUE}
              transparent
              opacity={0.55}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
        )}
        {/* Earth surface: authentic NASA Blue Marble albedo + PBR ocean roughness + elevation normal + city-light emission */}
        <mesh ref={earthRef}>
          <sphereGeometry args={[36, 64, 64]} />
          <meshStandardMaterial
            map={photoEarthMap || earthTexture}
            roughnessMap={photoRoughMap || earthRough}
            normalMap={normalMapsEnabled ? (photoNormalMap || null) : null}
            normalScale={EARTH_NORMAL_SCALE}
            emissiveMap={photoLightsMap || earthNight || undefined}
            emissive={0xffd27a}
            emissiveIntensity={inEclipse ? 1.25 : 0.0}
            roughness={photoRoughMap ? 0.90 : 1.0}
            metalness={0.05}
            envMapIntensity={0.65}
          />
        </mesh>
        {/* Photorealistic drifting cloud layer: semi-transparent true satellite cloud cover.
            ENH-02 tier 0/1: the whole 64×64 transparent overdraw sphere is skipped. */}
        {cloudLayer && (
        <mesh ref={cloudSphereRef} scale={1.008}>
          <sphereGeometry args={[36, 64, 64]} />
          <meshStandardMaterial
            map={photoCloudsMap || earthClouds || undefined}
            color={0xffffff}
            transparent
            opacity={photoCloudsMap ? 0.52 : 0.45}
            depthWrite={false}
            roughness={1}
            metalness={0}
          />
        </mesh>
        )}
        {/* Rayleigh scattering limb: subtle blue horizon glow */}
        <mesh ref={atmosphereRef} scale={1.035}>
          <sphereGeometry args={[36, 32, 32]} />
          <shaderMaterial
            transparent
            side={THREE.BackSide}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            uniforms={{
              uHaze: { value: new THREE.Color(0x38bdf8) },
              uMid: { value: new THREE.Color(0x0ea5e9) },
              uGlow: { value: new THREE.Color(0x0284c7) },
            }}
            vertexShader={`
              varying vec3 vNormal;
              varying vec3 vViewPosition;
              void main() {
                vNormal = normalize(normalMatrix * normal);
                vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                vViewPosition = -mvPosition.xyz;
                gl_Position = projectionMatrix * mvPosition;
              }
            `}
            fragmentShader={`
              uniform vec3 uHaze;
              uniform vec3 uMid;
              uniform vec3 uGlow;
              varying vec3 vNormal;
              varying vec3 vViewPosition;
              void main() {
                vec3 viewDir = normalize(vViewPosition);
                // BackSide normal: dot with viewDir is 0 at grazing limb, 1 at center
                float rim = 1.0 - clamp(abs(dot(vNormal, viewDir)), 0.0, 1.0);
                float intensity = pow(rim, 2.2) * 0.95;
                vec3 col = mix(uHaze, uMid, smoothstep(0.0, 0.45, rim));
                col = mix(col, uGlow, smoothstep(0.45, 1.0, rim));
                gl_FragColor = vec4(col, intensity);
              }
            `}
          />
        </mesh>
      </group>
    </group>
  );
}