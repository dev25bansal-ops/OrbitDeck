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
  disposeSpaceEnvironmentMap,
} from './proceduralTextures';
import { useQualityFeature } from './ViewerContext';
import { FrameMode } from './OrbitalMotionRig';
import type { SatelliteState } from '../../types/satellite';
import {
  texUnitVector,
  solarDeclinationDeg,
  subsolarLongitudeDeg,
  sceneLongitude,
} from '../../utils/sunGeometry';
import {
  EARTH_RADIUS_KM,
  SCENE_EARTH_RADIUS,
  ORBITAL_PERIOD_FLOOR_S,
  EARTH_GROUP_POSITION,
  COLOR_SKY_BLUE,
  COLOR_OCEAN_BLUE,
  COLOR_DEEP_BLUE,
  COLOR_DEEP_SPACE_BG,
} from './tuning';

/**
 * A16-L3: module-scope normalScale instances. R3F's applyProps COPIES a
 * Vector2-typed prop into the material's own normalScale (it never keeps the
 * reference or mutates the prop), so sharing one immutable-by-convention
 * instance across renders is safe and removes the per-render
 * `new THREE.Vector2(...)` allocation the JSX used to make.
 */
const EARTH_NORMAL_SCALE = new THREE.Vector2(0.85, 0.85);

/**
 * ARCHITECTURE PASS: three shared fixes for the Earth layer —
 *  1. THREE.Cache is no longer enabled at module scope (D-33): that pinned
 *     the decoded ~12 MB of 2K photo-Earth images for the tab's life. The
 *     cache is now enabled only inside the photo-load effect below, and
 *     every URL it loads is removed from THREE.Cache in that effect's
 *     teardown, so texture memory is reclaimable on unmount/tier switches
 *     while the browser HTTP cache still absorbs re-fetches.
 *  2. Atmosphere uniforms hoisted to a module constant. They used to be an
 *     inline object literal — a fresh uniforms object + 3 THREE.Colors on
 *     EVERY render of this component (eclipse flips + tier changes), which
 *     R3F wrote onto the material each time.
 *  3. The palette literals (0x38bdf8/0x0ea5e9/0x0284c7) duplicated the
 *     tuning.ts COLOR_* exports verbatim behind a "keep in sync" comment —
 *     they now ARE the tuning constants (single source).
 */

/**
 * D-32: LIVE scene sun direction — the single source shared with the
 * guidance arrows. Written every frame by this component's useFrame (the
 * same vector that lights the globe and draws the terminator), so the
 * GuidanceVectors sun arrow can never contradict the rendered scene.
 * `live` flips true on the first frame write; before that, or when this
 * environment is not mounted, consumers derive their own fallback from
 * utils/sunGeometry (the same shared source). Seeded via the shared
 * sunGeometry helpers — no magic constant to drift.
 */
export const sceneSunState: { dir: THREE.Vector3; live: boolean } = {
  dir: new THREE.Vector3(...texUnitVector(solarDeclinationDeg(Date.now()), 0)),
  live: false,
};

const ATMOSPHERE_UNIFORMS = {
  uHaze: { value: new THREE.Color(COLOR_SKY_BLUE) },
  uMid: { value: new THREE.Color(COLOR_OCEAN_BLUE) },
  uGlow: { value: new THREE.Color(COLOR_DEEP_BLUE) },
  /** Day/night limb attenuation (see uSunFactor in the fragment shader). */
  uSunFactor: { value: 1.0 },
};

interface RealisticSpaceEnvironmentProps {
  orbitalPeriodMin: number;
  frameMode: FrameMode;
  /** LIVE twin state ref (read inside useFrame — zero React renders): the
   *  scene sun direction, terminator and Earth geography are driven from
   *  the real mission clock + ground track (utils/sunGeometry). */
  stateRef: React.MutableRefObject<SatelliteState>;
  /** ECI follow position of the rig (world space) — the globe's sub-
   *  satellite point must face the ACTUAL satellite position there, not
   *  the stylized +Y of the LVLH diorama. */
  satelliteWorldPosRef?: React.MutableRefObject<THREE.Vector3 | null>;
  /** Group carrying the ground-station footprint cones: the environment
   *  copies the Earth's live orientation onto it every frame so station
   *  discs ride the rotating globe instead of drifting off their geography. */
  earthSpinSyncRef?: React.MutableRefObject<THREE.Group | null>;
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
 *   3. cleanup — clear it on unmount (only if still ours, so two
 *      simultaneous viewers never clobber each other's environment map)
 *      and dispose the PMREM render target + cubemap texture (D-33: the
 *      old hook dropped the reference and leaked the GPU resources).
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
      // D-33: release the PMREM render target + cubemap texture through
      // this hook's own unmount/replace cleanup (ownership-guarded inside).
      try {
        disposeSpaceEnvironmentMap(gl, envMap);
      } catch {
        // no-op: renderer disposal in flight
      }
    };
  }, [envMap, scene, gl]);

  return envMap;
}

/**
 * Realistic Orbital Space Environment (High-Res Earth, Atmosphere, Starfield & Sun)
 * Uses PMREM image-based lighting (IBL) so the gold MLI foil and solar glass
 * reflect the Earth albedo and sun for physically-based realism.
 */
export default function RealisticSpaceEnvironment({
  orbitalPeriodMin,
  frameMode,
  stateRef,
  satelliteWorldPosRef,
  earthSpinSyncRef,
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
  // Live sun rig (all writes imperative inside useFrame — no React renders):
  const sunRef = useRef<THREE.DirectionalLight>(null);
  const fillRef = useRef<THREE.DirectionalLight>(null);
  const ambientRef = useRef<THREE.AmbientLight>(null);
  const glareRef = useRef<THREE.Sprite>(null);
  const earthMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const cloudDriftRef = useRef(0);
  // Ground-track anchor: live SGP4 longitude is real-time; the scene runs at
  // preview speed, so geography is extrapolated from this anchor. Re-armed
  // whenever the spacecraft model or the compression factor changes.
  const lonAnchorRef = useRef(0);
  const anchorKeyRef = useRef('');
  // Sub-solar anchor: mission start is local noon at the anchor longitude
  // (the engine's phase-0 convention); the sun then walks west at 15°/hour
  // of SCENE time. Re-armed with the CURRENT sun longitude on anchor change
  // so the terminator never jumps when the user switches preview speed.
  const sunAnchorRef = useRef({ lonDeg: 0, tSceneS: 0 });
  // Scratch objects (P-01 discipline: zero per-frame allocation).
  const scratch = useMemo(() => ({
    vSub: new THREE.Vector3(),
    vDir: new THREE.Vector3(),
    vPole: new THREE.Vector3(),
    q: new THREE.Quaternion(),
    qRoll: new THREE.Quaternion(),
    up: new THREE.Vector3(0, 1, 0),
    earthCenter: new THREE.Vector3(...EARTH_GROUP_POSITION),
  }), []);
  // The diorama places the Earth group at EARTH_GROUP_POSITION; the umbra
  // test is "is the sun behind the globe's angular disk as seen from the
  // satellite" — pure geometry of that arrangement.
  const { earthCenterDir, umbraCos } = useMemo(() => {
    const d = new THREE.Vector3(...EARTH_GROUP_POSITION);
    const dist = d.length();
    const dir = d.normalize();
    const rho = Math.asin(Math.min(1, SCENE_EARTH_RADIUS / dist));
    return { earthCenterDir: dir, umbraCos: Math.cos(rho) };
  }, []);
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
  //
  // D-33: THREE.Cache is enabled for this load window only and every URL
  // this effect loads is removed from it in teardown, so the decoded
  // ~12 MB of 2K images are reclaimable (the old module-scope
  // `THREE.Cache.enabled = true` pinned them for the tab's life).
  useEffect(() => {
    let cancelled = false;
    const loaded: THREE.Texture[] = [];
    const loadedUrls: string[] = [];
    THREE.Cache.enabled = true;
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
            try { THREE.Cache.remove(url); } catch { /* ignore */ }
            return;
          }
          configure(tex);
          loaded.push(tex);
          loadedUrls.push(url);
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

    // AUDIT FIX: the 329 KB normal map was fetched at EVERY tier — provably
    // never bound when normalMapsEnabled is false (the material nulls the
    // slot at :332+). Gate it and add the flag to the effect deps.
    if (normalMapsEnabled) load(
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
      // D-33: drop our URLs from THREE.Cache so the decoded Image elements
      // are reclaimable (the cache entry outlives the disposed texture).
      for (const url of loadedUrls) {
        try { THREE.Cache.remove(url); } catch { /* already removed */ }
      }
      loadedUrls.length = 0;
      // Drop the disposed textures from state so no material keeps sampling
      // a released GPU resource; the procedural fallbacks take over until
      // the next run's loads land.
      setPhotoEarthMap(null);
      setPhotoCloudsMap(null);
      setPhotoRoughMap(null);
      setPhotoNormalMap(null);
      setPhotoLightsMap(null);
    };
  }, [cloudLayer, nightLights, normalMapsEnabled]);

  // ARCHITECTURE PASS ("make it real"): the old open-loop earthSpinRate
  // accumulator is gone — the globe is now ORIENTED every frame from the
  // live sub-satellite point (see useFrame below), which subsumes spin
  // rate, phase and geography alignment in one transform.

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

  // W50: deep-space background lift. The canvas cleared to pure WebGL black
  // (alpha:false, no clear colour) which clashed with the navy MCC surfaces
  // around it; one imperative clear-colour set on mount, restored on unmount.
  const { gl: bgGl } = useThree();
  useEffect(() => {
    const prev = bgGl.getClearColor(new THREE.Color());
    bgGl.setClearColor(new THREE.Color(COLOR_DEEP_SPACE_BG));
    return () => {
      bgGl.setClearColor(prev);
    };
  }, [bgGl]);

  /**
   * LIVE SUN & GEOGRAPHY (the "make it real" pass).
   *
   * Before: a fixed directional light at [15,12,18] + a strong sky-blue
   * ambient + an Earth mesh spinning from an arbitrary phase. The night
   * side glowed flat cyan, the terminator never matched the eclipse
   * physics, and the continents under the spacecraft had nothing to do
   * with the ground track the 2D map was drawing.
   *
   * Now (all imperative, zero React renders at 10 Hz):
   *  - sun direction from utils/sunGeometry against the SCENE clock
   *    (compressed preview time), consistent with the engine's
   *    noon-at-phase-0 / eclipse-at-phase-0.5 model;
   *  - the globe rotates so the live sub-satellite longitude sits under
   *    the spacecraft — what you see below the twin IS where the twin is;
   *  - ambient cut to a near-vacuum level so the unlit hemisphere goes
   *    genuinely dark and the city lights (emissive map) come alive on the
   *    night side;
   *  - the sun glare sprite rides the sun direction;
   *  - the Rayleigh limb dims with the scene's own umbra state (the shader
   *    uSunFactor uniform, shared module constant).
   */
  useFrame((_, delta) => {
    const s = stateRef.current;
    const periodMin = s.orbitalPeriodMin || orbitalPeriodMin;

    // (Re-)anchor the geography + sun extrapolation on model/compression
    // change — the live SGP4 longitude is real-time, the scene is not. The
    // sun anchor re-arms at the CURRENT sun longitude so the terminator
    // never jumps when preview speed changes.
    const tScene = s.missionTimeSeconds * timeCompression;
    const anchorKey = `${s.spacecraftModel.id}|${timeCompression}`;
    if (anchorKeyRef.current !== anchorKey) {
      const prev = anchorKeyRef.current !== '';
      anchorKeyRef.current = anchorKey;
      lonAnchorRef.current = s.longitudeDeg;
      if (prev) {
        // keep continuity: current sun lon = old anchor drifted to now
        sunAnchorRef.current = {
          lonDeg: subsolarLongitudeDeg(sunAnchorRef.current.lonDeg, tScene - sunAnchorRef.current.tSceneS),
          tSceneS: tScene,
        };
      } else {
        // first frame: mission start is local noon at the satellite
        sunAnchorRef.current = { lonDeg: s.longitudeDeg, tSceneS: tScene };
      }
    }
    const lon = sceneLongitude(lonAnchorRef.current, s.missionTimeSeconds, periodMin, timeCompression);
    const lat = s.latitudeDeg;

    // ── Earth ORIENTATION (not "spin"): point the true sub-satellite
    //    texture position at the spacecraft. LVLH diorama: satellite sits
    //    above the globe at scene +Y. ECI: face the rig's live world
    //    position. setFromUnitVectors is the minimum-twist rotation —
    //    geography lands exactly under the twin, north roughly up. ──
    const [px, py, pz] = texUnitVector(lat, lon);
    scratch.vSub.set(px, py, pz).normalize();
    if (frameMode === 'eci' && satelliteWorldPosRef?.current) {
      scratch.vDir
        .copy(satelliteWorldPosRef.current)
        .sub(scratch.earthCenter)
        .normalize();
    } else {
      scratch.vDir.copy(scratch.up);
    }
    scratch.q.setFromUnitVectors(scratch.vSub, scratch.vDir);

    // Roll correction (LVLH): minimum twist can leave the north pole
    // sideways; rotate about the view axis so the pole projects toward
    // the camera hemisphere — geography reads "north up" on screen.
    if (frameMode !== 'eci' && earthRef.current) {
      scratch.vPole.set(0, 1, 0).applyQuaternion(scratch.q); // where north went
      const roll = Math.atan2(-scratch.vPole.x, scratch.vPole.z);
      scratch.qRoll.setFromAxisAngle(scratch.up, roll);
      scratch.q.premultiply(scratch.qRoll);
    }

    earthRef.current?.quaternion.copy(scratch.q);
    cloudDriftRef.current += delta * 0.01; // weather creeps east of the surface
    if (cloudSphereRef.current) {
      cloudSphereRef.current.quaternion.copy(scratch.q);
      cloudSphereRef.current.rotateOnAxis(scratch.up, cloudDriftRef.current);
    }
    // Ground-station footprint discs ride the same orientation.
    earthSpinSyncRef?.current?.quaternion.copy(scratch.q);

    // ── Sun: the sub-solar point (δ today, λ☉ drifting west at 15°/hour
    //    of scene time) transformed through the SAME quaternion — the
    //    terminator is geographically exact and the satellite is lit by
    //    the same sun that lights the globe. ──
    const decl = solarDeclinationDeg(Date.now());
    const sunLon = subsolarLongitudeDeg(sunAnchorRef.current.lonDeg, tScene - sunAnchorRef.current.tSceneS);
    const [sx, sy, sz] = texUnitVector(decl, sunLon);
    scratch.vSub.set(sx, sy, sz).applyQuaternion(scratch.q).normalize();
    // D-32: publish the live sun vector as the single source for the
    // guidance arrows — same vector that lights the globe, zero drift.
    sceneSunState.dir.copy(scratch.vSub);
    sceneSunState.live = true;
    if (sunRef.current) sunRef.current.position.copy(scratch.vSub).multiplyScalar(220);
    if (fillRef.current) fillRef.current.position.copy(scratch.vSub).multiplyScalar(-120);
    if (glareRef.current) glareRef.current.position.copy(scratch.vSub).multiplyScalar(340);

    // Geometric umbra: sun hidden behind the globe's angular disk as seen
    // from the satellite. Falls out of the scene arrangement and agrees
    // with the engine's eclipse physics (noon-at-start, eclipse ~half
    // orbit later, shallower/absent at high |declination − latitude|).
    const umbra = scratch.vSub.dot(earthCenterDir) < -umbraCos;

    if (sunRef.current) sunRef.current.intensity = umbra ? 0.05 : 3.4;
    if (fillRef.current) fillRef.current.intensity = umbra ? 0.1 : 0.12;
    if (ambientRef.current) ambientRef.current.intensity = umbra ? 0.05 : 0.14;
    if (glareRef.current) glareRef.current.visible = !umbra;
    // City lights: always on — the day side simply overwhelms them with
    // sunlight; the night side shows them (that is how the real Earth
    // looks from orbit). Boosted in the umbra, where the whole visible
    // face is night.
    if (earthMatRef.current) earthMatRef.current.emissiveIntensity = umbra ? 1.5 : 0.7;
    // Rayleigh limb dims in the umbra (module uniform — see shader).
    ATMOSPHERE_UNIFORMS.uSunFactor.value = umbra ? 0.18 : 1.0;
  });

  return (
    <group>
      <Stars radius={160} depth={80} count={starCount} factor={6} saturation={0.5} fade speed={0.3} />

      {/* KEY SUN — position/intensity are driven every frame by the live
          sun model (useFrame above). The literals here are only the
          pre-first-frame seed. */}
      <directionalLight ref={sunRef} position={[15, 12, 18]} intensity={3.4} color={0xfff8e7} />
      {/* Weak anti-sun fill (starlight/earthshine stand-in) — was a 0.45
          cyan light that washed the night side; now 12% and neutral. */}
      <directionalLight ref={fillRef} position={[-12, -8, -12]} intensity={0.12} color={0x93b4d6} />
      {/* Near-vacuum ambient: space is DARK — the old 0.65 sky-blue ambient
          is what made the unlit hemisphere read as a flat cyan balloon. */}
      <ambientLight ref={ambientRef} intensity={0.14} color={0x8fa8c4} />

      {/* Sun glare sprite — rides the live sun direction; visibility is
          toggled imperatively in the umbra branch. */}
      <sprite ref={glareRef} position={[15, 12, 18]} scale={[7, 7, 1]}>
        <spriteMaterial
          map={getSunGlareTexture()}
          blending={THREE.AdditiveBlending}
          transparent
          depthWrite={false}
          opacity={0.9}
        />
      </sprite>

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
        {/* Earth surface: authentic NASA Blue Marble albedo + PBR ocean roughness + elevation normal + city-light emission.
            AUDIT FIX: the radius literal `36` was triplicated here while
            SCENE_EARTH_RADIUS (the value GroundStationCones and
            OrbitalMotionRig actually scale by) was already imported — one
            edit away from cones floating off the surface. */}
        <mesh ref={earthRef}>
          <sphereGeometry args={[SCENE_EARTH_RADIUS, 64, 64]} />
          <meshStandardMaterial
            ref={earthMatRef}
            map={photoEarthMap || earthTexture}
            roughnessMap={photoRoughMap || earthRough}
            normalMap={normalMapsEnabled ? (photoNormalMap || null) : null}
            normalScale={EARTH_NORMAL_SCALE}
            emissiveMap={photoLightsMap || earthNight || undefined}
            emissive={0xffd27a}
            emissiveIntensity={0}
            roughness={photoRoughMap ? 0.90 : 1.0}
            metalness={0.05}
            envMapIntensity={0.65}
          />
        </mesh>
        {/* Photorealistic drifting cloud layer: semi-transparent true satellite cloud cover.
            ENH-02 tier 0/1: the whole 64×64 transparent overdraw sphere is skipped. */}
        {cloudLayer && (
        <mesh ref={cloudSphereRef} scale={1.008}>
          <sphereGeometry args={[SCENE_EARTH_RADIUS, 64, 64]} />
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
          <sphereGeometry args={[SCENE_EARTH_RADIUS, 32, 32]} />
          <shaderMaterial
            transparent
            side={THREE.BackSide}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            uniforms={ATMOSPHERE_UNIFORMS}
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
              uniform float uSunFactor;
              varying vec3 vNormal;
              varying vec3 vViewPosition;
              void main() {
                vec3 viewDir = normalize(vViewPosition);
                // BackSide normal: dot with viewDir is 0 at grazing limb, 1 at center
                float rim = 1.0 - clamp(abs(dot(vNormal, viewDir)), 0.0, 1.0);
                // AUDIT FIX: the limb glow used to burn at full brightness in
                // the umbra (a cyan halo around an unlit planet). uSunFactor
                // is driven from the live scene-umbra state on the JS side.
                // Tightened (pow 2.9) and dimmed (0.62): a thin real
                // atmosphere line, not a balloon.
                float intensity = pow(rim, 2.9) * 0.62 * uSunFactor;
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