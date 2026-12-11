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
import { useQualityFeature, useQuality } from './viewerContexts';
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
  EARTH_GROUP_POSITION,
  COLOR_SKY_BLUE,
  COLOR_OCEAN_BLUE,
  COLOR_DEEP_BLUE,
  COLOR_DEEP_SPACE_BG,
  COLOR_VEL_VEC_GREEN,
  SUBSATELLITE_DOT_RADIUS,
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

// W59: `sceneSunState` moved verbatim to the sibling `sceneSunState.ts` — it is a
// module-level singleton this component WRITES every frame and other layers READ, with no
// React in it, so it belongs in its own leaf module. It was also re-exported here at
// first, which re-triggers `react(only-export-components)` rather than silencing it.
import { sceneSunState } from './sceneSunState';
// W59: the frame loop's arithmetic — the NaN-safe direction helpers, the
// minimum-twist quaternion build, the umbra test and the anchor key — moved to a
// THREE-FREE sibling. Two reasons: the `useFrame` body was 60+ statements of
// un-testable geometry sitting at 4.68 % coverage, and `Vector3.normalize()` of a
// zero vector returns (0,0,0), which `setFromUnitVectors` reads as "no rotation"
// and answers with the IDENTITY quaternion — a silent globe snap with nothing in
// the console. See the hazard model at the top of earthFrameMath.ts.
import {
  anchorKey,
  earthFacingDir,
  isInEarthUmbra,
  multiplyQuaternions,
  orbitRadiusUnits,
  rotateVectorByQuaternion,
  safeNormalize,
  shortestArcQuaternion,
  sunDirFromSubsolar,
} from './earthFrameMath';

const ATMOSPHERE_UNIFORMS = {
  uHaze: { value: new THREE.Color(COLOR_SKY_BLUE) },
  uMid: { value: new THREE.Color(COLOR_OCEAN_BLUE) },
  uGlow: { value: new THREE.Color(COLOR_DEEP_BLUE) },
  /** Day/night limb attenuation (see uSunFactor in the fragment shader). */
  uSunFactor: { value: 1.0 },
};

/** Key for the five photo-Earth texture layers in the 2.1(b) registry. */
type PhotoLayerKey = 'earth' | 'clouds' | 'roughness' | 'normal' | 'lights';

// A6b 3.4 — instanced debris field (tier 2 only): static shell of tiny
// tetra specks around the Earth group; constants stay out of tuning.ts.
const DEBRIS_COUNT = 3500; // specks per InstancedMesh — 2–5 K envelope, one draw call
const DEBRIS_ALT_MIN_KM = 300; // LEO lower bound; lands above the 1.035 atmo shell
const DEBRIS_ALT_MAX_KM = 2000; // LEO upper bound
const DEBRIS_RING_CLEARANCE_UNITS = 0.6; // radial gap each side of the orbit ring (±0.2 drawn)
const DEBRIS_SIZE_MIN_UNITS = 0.03;
const DEBRIS_SIZE_MAX_UNITS = 0.09;
const DEBRIS_COLOR = 0x9db4c8; // pale grey — reads against space and day-side
const DEBRIS_SEED = 0xdeb015;

// Ground-track trail (successor to the single sub-satellite dot): past
// sub-satellite points sampled every 10 s of MISSION time land within
// ~1.6° of arc on a ~95 min LEO orbit (smooth curve, no visible steps),
// and a 600-point ring buffer covers one full orbit before the oldest
// point wraps out — at most one orbit of track is ever on screen.
const GROUND_TRACK_SAMPLE_INTERVAL_S = 10; // mission seconds between trail samples
const GROUND_TRACK_MAX_POINTS = 600; // one full LEO orbit at the sample interval
// The trail rides the skin frame at the same 1.002R as the dot so the line
// hugs the surface; the 0.2% lift clears z-fighting where it crosses the
// cloud shell (1.008R) without floating visibly off the ground.
const GROUND_TRACK_SKIN_RADIUS_FACTOR = 1.002;

/**
 * Grow-only ring buffer of past sub-satellite unit vectors for the
 * ground-track trail. Points are stored in the mesh's LOCAL (skin) frame —
 * the same frame the dot's position is placed in — so the earth mesh's
 * quaternion carries the line onto live geography exactly like the texture
 * under it. `push` never drops beyond the cap: when full, the oldest point
 * is overwritten and the wrap is reported so the caller can rebuild the
 * geometry in chronological order. `clear` resets count/lastSampleT but
 * keeps the backing array (no per-frame allocation; reset happens at most
 * once per anchor re-arm).
 */
interface GroundTrackRing {
  /** Backing store: GROUND_TRACK_MAX_POINTS × (x, y, z) unit vectors. */
  positions: Float32Array;
  /** Number of live points (0..cap). */
  count: number;
  /** Next write slot, in points. */
  head: number;
  /** missionTimeSeconds of the last accepted sample (NaN = none yet). */
  lastSampleT: number;
}

function createGroundTrackRing(): GroundTrackRing {
  return {
    positions: new Float32Array(GROUND_TRACK_MAX_POINTS * 3),
    count: 0,
    head: 0,
    lastSampleT: Number.NaN,
  };
}

/**
 * Append a unit vector; returns true when the buffer wrapped (was full) so
 * the caller must rewrite the geometry in chronological order rather than
 * sticking the newest point at the array tail.
 */
function pushGroundTrackPoint(ring: GroundTrackRing, x: number, y: number, z: number): boolean {
  const i3 = ring.head * 3;
  ring.positions[i3] = x;
  ring.positions[i3 + 1] = y;
  ring.positions[i3 + 2] = z;
  ring.head = (ring.head + 1) % GROUND_TRACK_MAX_POINTS;
  if (ring.count < GROUND_TRACK_MAX_POINTS) {
    ring.count++;
    return false;
  }
  return true;
}

function clearGroundTrackRing(ring: GroundTrackRing): void {
  ring.count = 0;
  ring.head = 0;
  ring.lastSampleT = Number.NaN;
}

/** Deterministic speck PRNG (mulberry32): static field renders bit-
 *  stable across re-renders/StrictMode remounts (no Math.random). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

/** 1.11 residual: the rIC fallback used to silently switch IBL off —
 *  warn once per session (parity with the software-rasteriser warn). */
let warnedIblIdleFallback = false;

/**
 * Audit Med-3: throttled 404 warning for missing photo-Earth textures.
 * The load error callback used to swallow every failure silently, so a
 * missing 2K asset was invisible until the procedural fallback was noticed
 * by eye. Warn once per URL per session so a mis-deployed texture is
 * diagnosable without console spam on tier switches.
 */
/**
 * BASE_URL-relative photo-Earth textures. Vite resolves `BASE_URL` to '/'
 * in dev/vitest and './' in production builds (`base: './'`), so this join
 * must normalize exactly once — yielding the root-absolute form at '/'
 * and the './'-relative form under a subpath — never a doubled slash or
 * a missing slash. Mirrors the direct `${import.meta.env.BASE_URL}...`
 * consumers (landingMedia.ts, SpacecraftFilm.tsx, profileLoader.ts).
 */
const TEXTURES_BASE = `${import.meta.env.BASE_URL}textures/earth/`;
const warnedPhotoTextureUrls = new Set<string>();
function warnPhotoTextureMissing(url: string, kind: PhotoLayerKey): void {
  if (warnedPhotoTextureUrls.has(url)) return;
  warnedPhotoTextureUrls.add(url);
  console.warn(
    `[OrbitDeck] RealisticSpaceEnvironment: photo texture missing (${kind} layer) — ` +
      `falling back to procedural Earth. URL: ${url}`,
  );
}

/**
 * W59 — the globe's per-frame orientation as a plain quaternion 4-TUPLE, or
 * null when this frame cannot describe it.
 *
 * The composition is unchanged from the inline code it replaces (minimum-twist
 * rotation from the true sub-satellite point to the direction the satellite lies
 * in, then the LVLH-only north-up roll correction); what changed is that every
 * step can now FAIL LOUDLY instead of quietly:
 *
 *   - `earthFacingDir` returns null when the satellite sits on the Earth's
 *     centre. The old `.normalize()` returned (0,0,0) there and
 *     `setFromUnitVectors` turned that into the IDENTITY quaternion — the globe
 *     silently snapped to its un-oriented texture pose with nothing logged.
 *   - Non-finite lat/lon propagate through `texUnitVector`, so the subsolar
 *     quaternion is rejected rather than written.
 *   - The roll correction multiplies by the orientation quaternion, so it is
 *     only applied once that quaternion exists.
 *
 * `earthMeshMounted` gates the roll correction exactly as `earthRef.current`
 * used to (the correction exists to make on-screen geography read "north up",
 * which is meaningless with no mesh to look at).
 */
function computeGlobeQuaternion(
  frameMode: FrameMode,
  latDeg: number,
  lonDeg: number,
  satelliteWorldPosRef: React.MutableRefObject<THREE.Vector3 | null> | undefined,
  earthCenter: readonly [number, number, number],
  earthMeshMounted: boolean,
): [number, number, number, number] | null {
  const [px, py, pz] = texUnitVector(latDeg, lonDeg);
  const from = safeNormalize(px, py, pz);
  if (from === null) return null;

  let to: [number, number, number] | null = null;
  if (frameMode === 'eci') {
    const sat = satelliteWorldPosRef?.current;
    // W59: the `.current !== null` guard alone let a NON-FINITE vector through.
    // `earthFacingDir` rejects it, and we keep the previous orientation.
    if (sat !== null && sat !== undefined) {
      to = earthFacingDir(sat.x, sat.y, sat.z, earthCenter);
    }
    // No usable satellite position in ECI: fall through to the LVLH +Y stand-in
    // below rather than freezing — the rig publishes on its very first frame, so
    // this is the one-frame startup case, not a steady state.
  }
  if (to === null) {
    to = [0, 1, 0];
  }

  const q = shortestArcQuaternion(from[0], from[1], from[2], to[0], to[1], to[2]);
  if (q === null) return null;

  if (frameMode === 'eci' || !earthMeshMounted) return q;

  // Roll correction (LVLH): minimum twist can leave the north pole sideways;
  // rotate about the view axis so the pole projects toward the camera hemisphere
  // — geography reads "north up" on screen.
  // W59: only x and z are read -- the roll is atan2 of the projected pole in
  // the screen plane. `ny` is destructured away rather than left unused so the
  // tuple shape stays obvious.
  const [nx, , nz] = rotateVectorByQuaternion(0, 1, 0, q[0], q[1], q[2], q[3]);
  const roll = Math.atan2(-nx, nz);
  const half = roll / 2;
  const sinHalf = Math.sin(half);
  // Axis is world +Y, so the quaternion's vector part is [0, sinHalf, 0] (the
  // rotation spins points in the x/z plane about the vertical axis). A +Y-axis
  // rotation has +Y as its FIXED POINT, which is what keeps the sub-satellite
  // point on the spacecraft axis: the minimum-twist quaternion already sends it
  // to +Y, and the roll correction must not move it off it. Building qRoll as
  // [sinHalf, 0, 0, …] instead would rotate about +X and swing that point up to
  // ~90° off +Y — the continents would no longer sit under the twin.
  const qRoll: [number, number, number, number] = [0, sinHalf, 0, Math.cos(half)];
  // W59: `premultiply`, matching the `q.premultiply(qRoll)` it replaces.
  return multiplyQuaternions(
    qRoll[0], qRoll[1], qRoll[2], qRoll[3],
    q[0], q[1], q[2], q[3],
  );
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
      if (!warnedIblIdleFallback) {
        warnedIblIdleFallback = true;
        console.warn(
          '[OrbitDeck] requestIdleCallback threw while scheduling the space environment map. ' +
            'Image-based lighting is disabled for this session (standard PBR lighting only).'
        );
      }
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
  // Sub-satellite marker (W101 ground-track dot): a small skin-hugging disc
  // mounted INSIDE the Earth group (below) and driven by the earth mesh's own
  // quaternion through the parent chain — the earth group carries no
  // rotation, the earth MESH does, so the dot lives in the mesh's LOCAL
  // (skin) frame: its position is static in that frame and the globe's
  // quaternion carries it onto the live sub-satellite point, exactly like
  // the texture under it. (It deliberately does NOT reuse the caller's
  // earthSpinSyncRef group — that ref belongs to the GroundStationCones
  // wrapper in the viewer; two groups sharing one ref would make the
  // globe-sync write land on whichever group attached last.) Uses the
  // long-dormant tuning.ts SUBSATELLITE_DOT_RADIUS.
  const subSatDotRef = useRef<THREE.Mesh>(null);
  const cloudDriftRef = useRef(0);
  // Ground-track anchor: live SGP4 longitude is real-time; the scene runs at
  // preview speed, so geography is extrapolated from this anchor. Re-armed
  // whenever the spacecraft model or the compression factor changes.
  const lonAnchorRef = useRef(0);
  // Anchor latitude, captured with the longitude at re-arm time: the
  // sub-satellite dot's skin-frame texel is this (lat, lon) pair.
  const latAnchorRef = useRef(0);
  // Whether latAnchorRef currently holds THIS anchor's captured latitude.
  // A re-arm frame with finite lon but NaN lat arms the longitude and
  // consumes the key, but must NOT leave the dot placable from the stale
  // init/previous-anchor latitude (the equator/mixed-texel park — see the
  // first-finite-latitude capture in the frame loop). Reset on every
  // re-arm; set when a finite latitude is captured for the live anchor.
  const latAnchorCapturedRef = useRef(false);
  const anchorKeyRef = useRef('');
  // Sub-solar anchor: mission start is local noon at the anchor longitude
  // (the engine's phase-0 convention); the sun then walks west at 15°/hour
  // of SCENE time. Re-armed with the CURRENT sun longitude on anchor change
  // so the terminator never jumps when the user switches preview speed.
  const sunAnchorRef = useRef({ lonDeg: 0, tSceneS: 0 });
  // W59: solar declination is memoised for the tab's lifetime instead of being
  // recomputed from `Date.now()` inside the per-frame (~60 Hz display-refresh)
  // frame loop. The old call
  // allocated two `Date` objects every frame (against this file's own
  // "zero per-frame allocation" contract) AND read the wall clock, so the
  // rendered terminator drifted at 1x against a scene running at 60-900x.
  // Declination moves <0.4 deg/day, so a per-mount read is not a simplification.
  const solarDeclDegRef = useRef<number | null>(null);
  // Scratch objects (P-01 discipline: zero per-frame allocation).
  // W59: `qGlobe` was added for the earthFrameMath interop — that module is
  // three-free (so it stays out of the preload closure and needs no WebGL in
  // tests), which means it hands quaternions back as plain 4-tuples. This ref is
  // the single bridge; it is written and read within one frame body and never
  // escapes, so there is no aliasing across consumers.
  const scratch = useMemo(() => ({
    vSub: new THREE.Vector3(),
    vDir: new THREE.Vector3(),
    vPole: new THREE.Vector3(),
    q: new THREE.Quaternion(),
    qRoll: new THREE.Quaternion(),
    qGlobe: new THREE.Quaternion(),
    up: new THREE.Vector3(0, 1, 0),
    dotNormal: new THREE.Vector3(),
    earthCenter: new THREE.Vector3(...EARTH_GROUP_POSITION),
  }), []);
  // W59: latch for "the globe orientation computed this frame is usable". The
  // frame body only writes `earthRef` / `cloudSphereRef` / `earthSpinSyncRef`
  // when this is true, so a single non-finite telemetry frame can no longer leave
  // an all-NaN quaternion on those three objects — three.js never recovers from a
  // NaN matrixWorld, so one poisoned frame used to blank the Earth, the cloud
  // shell and every ground-station cone and uplink beam for the rest of the
  // session. On a bad frame we keep the LAST GOOD orientation instead.
  const globeQuatValidRef = useRef(false);
  // The diorama places the Earth group at EARTH_GROUP_POSITION; the umbra
  // test is "is the sun behind the globe's angular disk as seen from the
  // satellite" — pure geometry of that arrangement.
  // W59: `Math.min(1, ...)` alone does not cover a degenerate distance — a
  // zero-length EARTH_GROUP_POSITION would make `SCENE_EARTH_RADIUS / dist` an
  // Infinity (fine) but `rho` an acos-domain NaN via `cos` of nothing. The
  // explicit floor keeps `umbraCos` finite for ANY input, so the per-frame umbra
  // comparison below can never produce a NaN comparison (which is always false
  // and would silently pin the scene to full daylight).
  const { earthCenterTuple, umbraCos } = useMemo(() => {
    const d = new THREE.Vector3(...EARTH_GROUP_POSITION);
    const dist = d.length();
    // W59: the direction is published as a plain 3-TUPLE, not the Vector3. The
    // per-frame umbra call needs three numbers; handing it `[x, y, z]` built
    // inline would allocate an array literal every render frame (~60 Hz display
    // refresh), against this
    // file's own "zero per-frame allocation" contract. The Vector3 is
    // unnormalised-in-place no longer either (`d.clone()`), so reading `dist`
    // above and normalising here cannot silently swap order.
    const dir = d.clone().normalize();
    const rho = Math.asin(
      Math.max(0, Math.min(1, SCENE_EARTH_RADIUS / Math.max(dist, 1e-6)))
    );
    const earthCenterTuple: [number, number, number] = [dir.x, dir.y, dir.z];
    return { earthCenterTuple, umbraCos: Math.cos(rho) };
  }, []);
  const earthTexture = useMemo(() => getEarthTexture(), []);
  const earthRough = useMemo(() => getEarthRoughnessMap(), []);
  // ENH-02 tier 0 skips heavy procedural texture generation entirely.
  const earthNight = useMemo(() => (nightLights ? getEarthNightLights() : null), [nightLights]);
  const earthClouds = useMemo(() => (cloudLayer ? getEarthClouds() : null), [cloudLayer]);
  // 1.9: getSunGlareTexture() cache-mutates — no render-scope calls; hoist
  // into a memo like the other procedural textures above.
  const sunGlare = useMemo(() => getSunGlareTexture(), []);

  // Photorealistic NASA Blue Marble 2K Earth textures pipeline
  const [photoEarthMap, setPhotoEarthMap] = useState<THREE.Texture | null>(null);
  const [photoCloudsMap, setPhotoCloudsMap] = useState<THREE.Texture | null>(null);
  const [photoRoughMap, setPhotoRoughMap] = useState<THREE.Texture | null>(null);
  const [photoNormalMap, setPhotoNormalMap] = useState<THREE.Texture | null>(null);
  const [photoLightsMap, setPhotoLightsMap] = useState<THREE.Texture | null>(null);

  // A16-H4 (leak fix) + D-33 (cache reclaim) + 2.1(b) (no tier-switch flash).
  // Every loaded photo texture is registered as {kind, tex, url} in
  // `livePhotosRef`, which outlives individual effect runs, and is disposed
  // exactly once through one of three paths — each also evicting its URL
  // from THREE.Cache (D-33: a cache entry never outlives its texture):
  //   1. prune (effect body, on tier change) — layers the NEW tier drops
  //      are disposed + evicted + unbound; layers it still renders are KEPT
  //      alive, so a tier-2→1 switch no longer nulls the globe maps and
  //      flashes the procedural Earth while the 2K photos re-fetch;
  //   2. final teardown (unmount-only effect below) — disposes everything
  //      the registry holds and evicts every URL;
  //   3. late arrival — post-cancellation loads self-dispose/self-evict
  //      (never registered, so never double-disposed).
  const livePhotosRef = useRef<Array<{ kind: PhotoLayerKey; tex: THREE.Texture; url: string }>>([]);

  useEffect(() => {
    const keepKinds = new Set<PhotoLayerKey>(['earth', 'roughness']);
    if (cloudLayer) keepKinds.add('clouds');
    if (normalMapsEnabled) keepKinds.add('normal');
    if (nightLights) keepKinds.add('lights');

    const clearPhoto: Record<PhotoLayerKey, () => void> = {
      earth: () => setPhotoEarthMap(null),
      clouds: () => setPhotoCloudsMap(null),
      roughness: () => setPhotoRoughMap(null),
      normal: () => setPhotoNormalMap(null),
      lights: () => setPhotoLightsMap(null),
    };

    // 2.1(b): prune ONLY the layers this tier drops — survivors stay bound
    // (no flash) and registered for the final-unmount teardown. Dropped
    // textures are disposed here, once, with their cache entries (D-33).
    livePhotosRef.current = livePhotosRef.current.filter((entry) => {
      if (keepKinds.has(entry.kind)) return true;
      try { entry.tex.dispose(); } catch { /* already disposed */ }
      try { THREE.Cache.remove(entry.url); } catch { /* already removed */ }
      clearPhoto[entry.kind]();
      return false;
    });

    let cancelled = false;
    // K4-05: THREE.Cache.enabled is a PROCESS-WIDE flag — every
    // TextureLoader/FileLoader in the app reads it, and `get`/`add` are
    // the only methods it gates (`remove` is unconditional). Setting it to
    // true here used to widen the loader cache for the whole session and
    // was never put back, so nothing else could turn it off again.
    // Snapshot the prior value and restore it on cleanup instead.
    const prevCacheEnabled = THREE.Cache.enabled;
    THREE.Cache.enabled = true;
    const loader = new THREE.TextureLoader();

    const load = (
      url: string,
      kind: PhotoLayerKey,
      configure: (tex: THREE.Texture) => void,
      setter: (tex: THREE.Texture) => void
    ) => {
      // Already alive from a previous run (kept across the switch) — skip re-fetch.
      if (livePhotosRef.current.some((e) => e.kind === kind)) return;
      loader.load(
        url,
        (tex) => {
          if (cancelled) {
            // Late arrival after cleanup — free it with its cache entry (D-33).
            try { tex.dispose(); } catch { /* ignore */ }
            try { THREE.Cache.remove(url); } catch { /* ignore */ }
            return;
          }
          configure(tex);
          livePhotosRef.current.push({ kind, tex, url });
          setter(tex);
        },
        undefined,
        () => warnPhotoTextureMissing(url, kind)
      );
    };

    load(
      `${TEXTURES_BASE}earth_atmos_2048.jpg`, 'earth',
      (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; },
      setPhotoEarthMap
    );

    // ENH-02: skip fetching textures for layers the tier does not render.
    // The clouds JPG stores the PNG's alpha channel as luminance (the RGB of
    // the PNG was constant white wherever alpha > 0), so it binds as
    // `alphaMap` below — JPEG has no alpha channel. Linear colour space:
    // an alpha value must not go through sRGB decode.
    if (cloudLayer) load(
      `${TEXTURES_BASE}earth_clouds_2048.jpg`, 'clouds',
      (t) => { t.anisotropy = 8; },
      setPhotoCloudsMap
    );

    load(
      `${TEXTURES_BASE}earth_roughness_2048.jpg`, 'roughness',
      (t) => { t.anisotropy = 8; },
      setPhotoRoughMap
    );

    // AUDIT FIX: the 329 KB normal map was fetched at EVERY tier — provably
    // never bound when normalMapsEnabled is false (the material nulls the
    // slot below). Gate it and add the flag to the effect deps.
    if (normalMapsEnabled) load(
      `${TEXTURES_BASE}earth_normal_2048.jpg`, 'normal',
      (t) => { t.anisotropy = 8; },
      setPhotoNormalMap
    );

    if (nightLights) load(
      `${TEXTURES_BASE}earth_lights_2048.jpg`, 'lights',
      (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; },
      setPhotoLightsMap
    );

    return () => {
      cancelled = true;
      // K4-05: hand the global back exactly as we found it.
      THREE.Cache.enabled = prevCacheEnabled;
    };
  }, [cloudLayer, nightLights, normalMapsEnabled]);

  // Final ownership teardown — unmount only; declared after the tier effect
  // so its cleanup runs after `cancelled` is set for in-flight loads. It
  // disposes every live photo texture, evicts every URL from THREE.Cache
  // (D-33), and unbinds state (setters stable → never re-runs mounted).
  useEffect(
    () => () => {
      for (const entry of livePhotosRef.current) {
        try { entry.tex.dispose(); } catch { /* already disposed */ }
        try { THREE.Cache.remove(entry.url); } catch { /* already removed */ }
      }
      livePhotosRef.current = [];
      setPhotoEarthMap(null);
      setPhotoCloudsMap(null);
      setPhotoRoughMap(null);
      setPhotoNormalMap(null);
      setPhotoLightsMap(null);
    },
    [setPhotoEarthMap, setPhotoCloudsMap, setPhotoRoughMap, setPhotoNormalMap, setPhotoLightsMap]
  );

  // ARCHITECTURE PASS ("make it real"): the old open-loop earthSpinRate
  // accumulator is gone — the globe is now ORIENTED every frame from the
  // live sub-satellite point (see useFrame below), which subsumes spin
  // rate, phase and geography alignment in one transform.

  // ECI orbital ring geometry — derived once per (altitude, inclination) change.
  // Real orbit radius computed from altitude in scene units (KM_PER_UNIT = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS).
  // W59: routed through `orbitRadiusUnits` so a non-finite altitude falls back to
  // the same documented default the rig uses, instead of handing `ringGeometry` a
  // NaN inner/outer radius (which makes the whole ring silently vanish and the
  // satellite's path look un-drawn).
  const orbitRingRadius = useMemo(
    () =>
      altitudeKm === undefined
        ? SCENE_EARTH_RADIUS + 7.8 // legacy default
        : orbitRadiusUnits(
            altitudeKm,
            EARTH_RADIUS_KM / SCENE_EARTH_RADIUS,
            SCENE_EARTH_RADIUS,
          ),
    [altitudeKm],
  );

  // T3D-2 fix: tilt the ring about the X axis to match the inclined orbital
  // path that OrbitalMotionRig now traces (x = r·cosθ, y = r·sinθ·sin(inc),
  // z = r·sinθ·cos(inc)). A ringGeometry lies in the XY plane, so the base
  // planar ring needs rotation.x = π/2 to land in XZ; subtracting inc tilts it
  // exactly onto the inclined path. (The prop was documented to do this but
  // was previously never applied.)
  // W59 follow-up: `inclinationDeg ?? 0` does NOT catch NaN — `??` only folds
  // null/undefined. A NaN inclination made `degToRad(NaN)` leak NaN straight
  // into the ring mesh's rotation.x, an all-NaN local rotation three never
  // recovers from (the drawn ring vanishes and nothing logs). The sibling
  // OrbitalMotionRig.tsx already finite-gates this exact field
  // (`Number.isFinite(inclinationDeg) ? degToRad(...) : 0`); match that
  // convention so a non-finite inclination degrades to 0 — an equatorial ring
  // — instead of an un-drawn one. (`typeof` guards the `undefined` prop; this
  // project's `Number.isFinite` is not a TS type predicate, so it alone does
  // not narrow `number | undefined` — the `?? 0` it replaces did, via `??`.)
  const orbitRingTiltX = useMemo(
    () =>
      Math.PI / 2 -
      (typeof inclinationDeg === 'number' && Number.isFinite(inclinationDeg)
        ? THREE.MathUtils.degToRad(inclinationDeg)
        : 0),
    [inclinationDeg]
  );

  // A6b 3.4: instanced LEO debris shell, tier 2 only (tier read from the
  // same QualityContext the component already uses, not re-derived).
  const isTier2 = useQuality()?.tier === 2;

  // Quantised shell key: the drifting orbit altitude nudges orbitRingRadius;
  // 0.25-unit (~44 km) steps keep rebuilds one-time, not per-tick.
  const debrisShellR = useMemo(
    () => Math.round(orbitRingRadius * 4) / 4,
    [orbitRingRadius]
  );

  const debrisMesh = useMemo(() => {
    if (!isTier2) return null;
    const kmPerUnit = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS;
    const rMin = SCENE_EARTH_RADIUS + DEBRIS_ALT_MIN_KM / kmPerUnit;
    const rMax = SCENE_EARTH_RADIUS + DEBRIS_ALT_MAX_KM / kmPerUnit;
    // Radial band cleared around the orbit ring so no speck ever intersects
    // the drawn annulus (ringRadius ± 0.2), whatever the inclination tilt.
    const bandLo = debrisShellR - DEBRIS_RING_CLEARANCE_UNITS;
    const bandHi = debrisShellR + DEBRIS_RING_CLEARANCE_UNITS;
    const spans: Array<[number, number]> = [];
    if (rMin < bandLo) spans.push([rMin, Math.min(bandLo, rMax)]);
    if (rMax > bandHi) spans.push([Math.max(bandHi, rMin), rMax]);
    if (spans.length === 0) return null; // degenerate: whole shell cleared

    const geometry = new THREE.TetrahedronGeometry(1, 0);
    // Lit PBR, not MeshBasicMaterial: debris must share the scene lights
    // (sun directional + IBL env) with the satellite, whose bus/panel mats
    // are MeshStandardMaterial (metalness ~0.9, roughness 0.1–0.4,
    // envMapIntensity 1.3–1.7). The old basic mat emitted the same flat
    // 0x9db4c8 at full brightness on every face — glowing specks on the
    // night side, invisible against the day-side Earth. Debris is dull
    // broken hardware, so a mid-metal / mid-roughness take on the satellite
    // family (cf. LOD1_MAT 0.7/0.3, proxy wing 0.45/0.5): specks catch the
    // sun and env glints like the bus, faces away from the light go dark.
    const material = new THREE.MeshStandardMaterial({
      color: DEBRIS_COLOR,
      metalness: 0.5,
      roughness: 0.45,
      envMapIntensity: 1.3,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, DEBRIS_COUNT);
    const rand = mulberry32(DEBRIS_SEED);
    const dummy = new THREE.Object3D();
    const dir = new THREE.Vector3();
    const weights = spans.map(([a, b]) => b - a);
    const total = weights.reduce((sum, w) => sum + w, 0);
    for (let i = 0; i < DEBRIS_COUNT; i++) {
      // Weighted span pick, uniform radius inside it, uniform direction
      // on the sphere (Marsaglia pair).
      let pick = rand() * total;
      let span = spans[0];
      for (let sIdx = 0; sIdx < spans.length; sIdx++) {
        if (pick < weights[sIdx]) { span = spans[sIdx]; break; }
        pick -= weights[sIdx];
      }
      const r = span[0] + rand() * (span[1] - span[0]);
      const z = 1 - 2 * rand();
      const phi = 2 * Math.PI * rand();
      const radial = Math.sqrt(Math.max(0, 1 - z * z));
      dir.set(radial * Math.cos(phi), radial * Math.sin(phi), z);
      dummy.position.copy(dir).multiplyScalar(r);
      dummy.rotation.set(rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2);
      dummy.scale.setScalar(
        DEBRIS_SIZE_MIN_UNITS + rand() * (DEBRIS_SIZE_MAX_UNITS - DEBRIS_SIZE_MIN_UNITS)
      );
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    // The source geometry bounds are the unit tetra only; bounding-sphere
    // culling over the tens-of-units shell would pop the field in/out.
    mesh.frustumCulled = false;
    return mesh;
  }, [isTier2, debrisShellR]);

  // Dispose on unmount/rebuild (mirrors GroundStationCones' audited pattern).
  useEffect(() => () => {
    if (!debrisMesh) return;
    try { debrisMesh.geometry.dispose(); } catch { /* already freed */ }
    try { (debrisMesh.material as THREE.Material).dispose(); } catch { /* already freed */ }
  }, [debrisMesh]);

  // Ground-track trail: a THREE.Line in the earth mesh's skin frame.
  // Built imperatively (like the debris mesh above) because its geometry is
  // rewritten every sample — a JSX <line> with a bufferGeometry child would
  // re-create the BufferAttribute on every render, and this component must
  // not re-render on the frame loop. The buffer is pre-sized to the ring
  // cap so sampling never allocates; `drawRange` gates how much of it the
  // GPU reads. Disposal follows the debris pattern: the unmount effect
  // frees geometry + material exactly once (StrictMode double-invoke is
  // safe — dispose() on an already-freed buffer is a no-op in three).
  const groundTrackRef = useRef<GroundTrackRing | null>(null);
  if (groundTrackRef.current === null) {
    groundTrackRef.current = createGroundTrackRing();
  }
  const groundTrackLine = useMemo(() => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(GROUND_TRACK_MAX_POINTS * 3), 3),
    );
    geometry.setDrawRange(0, 0);
    const material = new THREE.LineBasicMaterial({
      color: COLOR_VEL_VEC_GREEN,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const line = new THREE.Line(geometry, material);
    line.renderOrder = 2;
    // Points move every sample; three's bounding-sphere culling over the
    // globe would pop the trail in/out as the camera orbits.
    line.frustumCulled = false;
    return line;
  }, []);

  // Dispose on unmount (same audited pattern as the debris mesh above).
  useEffect(() => () => {
    try { groundTrackLine.geometry.dispose(); } catch { /* already freed */ }
    try { (groundTrackLine.material as THREE.Material).dispose(); } catch { /* already freed */ }
  }, [groundTrackLine]);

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

  // W59: `sceneSunState.live` is set `true` on this component's first frame
  // write (D-32), but the singleton OUTLIVES the component — it is a module
  // object. Without a reset here, unmounting the viewer (or an environment
  // remount) leaves `live` stuck `true`, so a remounted environment — and every
  // reader of the singleton — trusts a STALE `dir` (the last written sun,
  // possibly a different scene's) until the new environment's first frame
  // write overwrites it. GuidanceVectors keys its own mission-time fallback off
  // `live`, so it would use the stale direction for one or more frames. Reset
  // it on unmount so consumers fall back to their own derivation (the shared
  // sunGeometry source) until a LIVE environment writes a fresh direction.
  // The module's SEED (`live: false` in sceneSunState.ts) only covers first
  // load; this covers every subsequent unmount.
  useEffect(() => () => {
    sceneSunState.live = false;
  }, []);

  // Sub-satellite dot: sits INSIDE the earth mesh (see the JSX), so no
  // per-frame placement is needed — the earth mesh's quaternion carries it.
  // It is placed once per anchor re-arm in the frame loop below (see the
  // anchor re-arm block), NOT by a React effect: the anchor key lives only
  // in that loop, and an effect keyed on [stateRef, timeCompression] never
  // re-ran on a spacecraft swap, stranding the dot on the old model's texel
  // (reviewer finding #6, polish wave). A missing placement leaves the dot
  // at the mesh origin (invisible inside the globe), which is fail-safe.

  /**
   * LIVE SUN & GEOGRAPHY (the "make it real" pass).
   *
   * Before: a fixed directional light at [15,12,18] + a strong sky-blue
   * ambient + an Earth mesh spinning from an arbitrary phase. The night
   * side glowed flat cyan, the terminator never matched the eclipse
   * physics, and the continents under the spacecraft had nothing to do
   * with the ground track the 2D map was drawing.
   *
   * Now (all imperative — no React re-render on the 10 Hz telemetry updates):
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
    // W59: `anchorKey` is the extracted, tested form of the template literal
    // below. It exists mostly for its guards — a telemetry `spacecraftModel.id`
    // that arrives as undefined/null used to stringify into a "undefined|60"
    // key that never matched again, permanently freezing the anchor. It now
    // falls back to a fixed sentinel, which re-arms cleanly instead of wedging.
    const newAnchorKey =
      anchorKey(s.spacecraftModel.id, timeCompression) ?? 'invalid-anchor';
    let anchorChangedThisFrame = false;
    if (anchorKeyRef.current !== newAnchorKey) {
      anchorChangedThisFrame = true;
      // This anchor has no captured latitude yet: a finite-latitude frame
      // under the consumed key (below) captures it and places the dot, so a
      // finite-lon/NaN-lat re-arm frame can never park the dot on the stale
      // init/previous-anchor latitude — see the dot placement block.
      latAnchorCapturedRef.current = false;
      const prev = anchorKeyRef.current !== '';
      // W59: only re-anchor from FINITE telemetry. Seeking into an empty history
      // slot leaves latitude/longitude NaN for a frame or two; writing that into
      // lonAnchorRef permanently poisoned the globe's orientation for the rest of
      // the session (the anchor is only ever overwritten on a key change). The
      // anchor key is therefore consumed ONLY once a finite longitude actually
      // arms the anchor (below, inside the finite guard): consuming it on a NaN
      // frame wedged lonAnchorRef at its init 0 and every later finite frame
      // skipped the re-arm, extrapolating globe/trail/marker/sun from the prime
      // meridian for the session. A NaN frame now leaves the key unconsumed so
      // the first FINITE frame re-arms.
      const lonFinite = Number.isFinite(s.longitudeDeg);
      if (lonFinite) {
        anchorKeyRef.current = newAnchorKey;
        lonAnchorRef.current = s.longitudeDeg;
        // Anchor texel for the sub-satellite dot (skin frame). Captured only
        // with a finite longitude so a NaN seek frame cannot poison it —
        // same guard discipline as the longitude anchor itself.
        if (Number.isFinite(s.latitudeDeg)) latAnchorRef.current = s.latitudeDeg;
        latAnchorCapturedRef.current = Number.isFinite(s.latitudeDeg);
      }
      if (prev) {
        // keep continuity: current sun lon = old anchor drifted to now
        sunAnchorRef.current = {
          lonDeg: subsolarLongitudeDeg(sunAnchorRef.current.lonDeg, tScene - sunAnchorRef.current.tSceneS),
          tSceneS: tScene,
        };
      } else if (lonFinite) {
        // first frame: mission start is local noon at the satellite
        sunAnchorRef.current = { lonDeg: s.longitudeDeg, tSceneS: tScene };
      }
      // Ground-track trail reset: a re-arm means a new spacecraft model or
      // a new preview speed — the extrapolated skin-frame track from the old
      // anchor is meaningless under the new one, exactly like the dot's
      // texel. Clear the ring here (in the re-arm block, beside the anchor
      // refs) so the first sample after the re-arm starts a fresh line;
      // the geometry rewrite below is guarded on the line existing and
      // runs before the first draw of the new anchor.
      if (groundTrackRef.current !== null) {
        clearGroundTrackRing(groundTrackRef.current);
      }
      groundTrackLine.geometry.setDrawRange(0, 0);
    }
    const lon = sceneLongitude(lonAnchorRef.current, s.missionTimeSeconds, periodMin, timeCompression);
    const lat = s.latitudeDeg;

    // ── Earth ORIENTATION (not "spin"): point the true sub-satellite
    //    texture position at the spacecraft. LVLH diorama: satellite sits
    //    above the globe at scene +Y. ECI: face the rig's live world
    //    position. setFromUnitVectors is the minimum-twist rotation —
    //    geography lands exactly under the twin, north roughly up. ──
    //
    // W59: every direction below now goes through earthFrameMath's
    // null-returning guards instead of THREE's `Vector3.normalize()`, and the
    // whole orientation block is skipped unless it produced a usable quaternion.
    const globeQuat = computeGlobeQuaternion(
      frameMode,
      lat,
      lon,
      satelliteWorldPosRef,
      EARTH_GROUP_POSITION,
      earthRef.current !== null,
    );
    // W59: `false` means this frame's telemetry could not describe the globe
    // (NaN lat/lon, a satellite position sitting on the Earth's centre, …). We
    // keep the LAST GOOD orientation instead of writing three's silent identity —
    // see globeQuatValidRef at the scratch block.
    if (globeQuat !== null) {
      scratch.qGlobe.set(globeQuat[0], globeQuat[1], globeQuat[2], globeQuat[3]);
      globeQuatValidRef.current = true;
    }
    // The LAST GOOD globe orientation, latched for the sun rig below. On a
    // frame whose telemetry cannot describe the globe (globeQuat === null)
    // the earth/cloud/cone writes above keep the last good orientation via
    // the latch — but the sun rig sits OUTSIDE that guarded block and used
    // to read scratch.qGlobe raw: on a first mount that scratch is still
    // the identity (never written), so the sun published texUnitVector
    // (decl, init-0°) as "live" during NaN startup; mid-session it snapped
    // to the raw texture-frame subsolar point for every NaN frame, putting
    // the terminator in a different frame from the globe it lights. The
    // sun now reads the latched orientation (identity only until the first
    // valid frame sets the latch — and the rig is skipped until then).
    const qGlobeX = globeQuatValidRef.current ? scratch.qGlobe.x : 0;
    const qGlobeY = globeQuatValidRef.current ? scratch.qGlobe.y : 0;
    const qGlobeZ = globeQuatValidRef.current ? scratch.qGlobe.z : 0;
    const qGlobeW = globeQuatValidRef.current ? scratch.qGlobe.w : 1;
    if (globeQuatValidRef.current) {
      earthRef.current?.quaternion.copy(scratch.qGlobe);
      cloudDriftRef.current += delta * 0.01; // weather creeps east of the surface
      if (cloudSphereRef.current) {
        cloudSphereRef.current.quaternion.copy(scratch.qGlobe);
        cloudSphereRef.current.rotateOnAxis(scratch.up, cloudDriftRef.current);
      }
      // Ground-station footprint discs ride the same orientation.
      earthSpinSyncRef?.current?.quaternion.copy(scratch.qGlobe);
      // Sub-satellite dot placement on anchor re-arm (see the re-arm block
      // above for why this lives in the frame loop, not a React effect): put
      // the dot on the anchor texel in its skin frame, +Y normal radial like
      // the footprint discs. Inert test hosts (plain DOM tags without the
      // Object3D transform API) are guarded on the API surface, as every
      // other imperative write in this file guards its ref target.
      // Dot placement gate: the re-arm frame itself (when its latitude was
      // captured in the re-arm block), OR the first frame whose finite
      // latitude completes this anchor's texel. Both clauses require a
      // captured latitude, so a finite-lon/NaN-lat re-arm frame can never
      // place the dot from the stale init/previous-anchor latitude — it
      // stays where it was (fail-safe: unplaced at the mesh origin on a
      // fresh mount, on the old texel across a swap) until a finite
      // latitude exists to place it from.
      let placeDotThisFrame = anchorChangedThisFrame && latAnchorCapturedRef.current;
      // First finite latitude under a consumed key whose re-arm frame had
      // NaN latitude: capture it now (deferred re-arm of the dot texel) so
      // the dot can be placed from THIS anchor's latitude. Without this,
      // the `anchorChangedThisFrame` gate is already consumed and the dot
      // stays parked at the init (0°) or the previous model's latitude for
      // the whole session — while the trail, which samples the live
      // latitude every point, recovers immediately. Only the FIRST finite
      // latitude is captured (the flag latches), so the dot remains static
      // in the skin frame between re-arms afterwards.
      if (!latAnchorCapturedRef.current && Number.isFinite(lat)) {
        latAnchorRef.current = lat;
        latAnchorCapturedRef.current = true;
        placeDotThisFrame = true;
      }
      if (placeDotThisFrame) {
        const dot = subSatDotRef.current;
        if (dot && typeof dot.position?.set === 'function' && typeof dot.quaternion?.setFromUnitVectors === 'function') {
          const [ux, uy, uz] = texUnitVector(latAnchorRef.current, lonAnchorRef.current);
          if (Number.isFinite(ux + uy + uz)) {
            const skinR = SCENE_EARTH_RADIUS * 1.002;
            dot.position.set(ux * skinR, uy * skinR, uz * skinR);
            scratch.dotNormal.set(ux, uy, uz);
            dot.quaternion.setFromUnitVectors(scratch.up, scratch.dotNormal);
          }
        }
      }
      // Ground-track trail sampling: append the LIVE sub-satellite point
      // (lat, extrapolated lon) converted into the skin frame, at most
      // once per GROUND_TRACK_SAMPLE_INTERVAL_S of MISSION time. Gated on
      // the same finite-telemetry latch as the globe orientation — a NaN
      // frame can never write a NaN vertex into the line (three would
      // poison the whole buffer's bounding computation and the trail
      // would vanish with nothing logged). The skin-frame point is spent
      // twice: the dot's anchor texel is NOT this frame's point — the dot
      // is static between re-arms while the trail follows the live point.
      // After the anchor re-arm above the ring was cleared, so this first
      // sample seeds the new line at the new anchor's sub-point.
      {
        const ring = groundTrackRef.current;
        if (ring !== null && Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(s.missionTimeSeconds)) {
          // Backwards mission time (seek/restore to an earlier MET under the
          // SAME model+compression, so no anchor re-arm fired): the pre-seek
          // future-branch vertices must not survive. Clearing here — beside
          // the sampling gate — resets lastSampleT to NaN, so the restored
          // point seeds a fresh line below and forward sampling resumes
          // byte-identically (the `due` check reads the cleared NaN exactly
          // like a first sample after a re-arm).
          if (Number.isFinite(ring.lastSampleT) && s.missionTimeSeconds < ring.lastSampleT) {
            clearGroundTrackRing(ring);
            groundTrackLine.geometry.setDrawRange(0, 0);
          }
          const due =
            !Number.isFinite(ring.lastSampleT) ||
            s.missionTimeSeconds - ring.lastSampleT >= GROUND_TRACK_SAMPLE_INTERVAL_S;
          if (due) {
            const [tx, ty, tz] = texUnitVector(lat, lon);
            if (Number.isFinite(tx + ty + tz)) {
              const wrapped = pushGroundTrackPoint(ring, tx, ty, tz);
              ring.lastSampleT = s.missionTimeSeconds;
              const posAttr = groundTrackLine.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
              if (posAttr) {
                const skinR = SCENE_EARTH_RADIUS * GROUND_TRACK_SKIN_RADIUS_FACTOR;
                if (!wrapped) {
                  // Not yet wrapped: ring slots ARE chronological order, so
                  // append at the tail and extend the draw range by one.
                  const tail = (ring.count - 1) * 3;
                  posAttr.array[tail] = tx * skinR;
                  posAttr.array[tail + 1] = ty * skinR;
                  posAttr.array[tail + 2] = tz * skinR;
                  groundTrackLine.geometry.setDrawRange(0, ring.count);
                } else {
                  // Wrapped: rewrite the whole buffer oldest→newest so the
                  // polyline never draws a chord back across the globe.
                  const arr = posAttr.array as Float32Array;
                  for (let k = 0; k < ring.count; k++) {
                    const srcIdx = ((ring.head + k) % GROUND_TRACK_MAX_POINTS) * 3;
                    arr[k * 3] = ring.positions[srcIdx] * skinR;
                    arr[k * 3 + 1] = ring.positions[srcIdx + 1] * skinR;
                    arr[k * 3 + 2] = ring.positions[srcIdx + 2] * skinR;
                  }
                  groundTrackLine.geometry.setDrawRange(0, ring.count);
                }
                posAttr.needsUpdate = true;
              }
            }
          }
        }
      }
      // Sub-satellite dot: mounted INSIDE the earth mesh (see the JSX), so
      // the quaternion copy above already carries it onto the live
      // sub-satellite point — in the mesh's local skin frame it is STATIC
      // between anchor re-arms. Placement happens only on an anchor change
      // (the re-arm block above), from the anchor texel itself, so a
      // spacecraft swap can never strand it on the old model's geography
      // (reviewer finding #6). Zero per-frame allocation in steady state:
      // scratch vectors only, and the guard runs before any write.
    }

    // ── Sun: the sub-solar point (δ today, λ☉ drifting west at 15°/hour
    //    of scene time) transformed through the SAME quaternion — the
    //    terminator is geographically exact and the satellite is lit by
    //    the same sun that lights the globe. ──
    //
    // W59: `solarDeclDegRef` replaces the per-frame `solarDeclinationDeg(
    // Date.now())`. Two defects in one line — it allocated TWO `Date` objects
    // inside the ~60 Hz display-refresh frame loop (breaking the file's own "zero per-frame
    // allocation" contract), and it read the WALL CLOCK rather than mission
    // time, so the rendered sun drifted at 1× against a scene running at 60–900×
    // and could not be unit-tested deterministically at all. Declination is
    // fixed for the tab's lifetime in any case (it moves <0.4°/day).
    if (solarDeclDegRef.current === null) {
      solarDeclDegRef.current = solarDeclinationDeg(Date.now());
    }
    const decl = solarDeclDegRef.current;
    const sunLon = subsolarLongitudeDeg(sunAnchorRef.current.lonDeg, tScene - sunAnchorRef.current.tSceneS);
    const subsolar = texUnitVector(decl, sunLon);
    // Rotated through the LATCHED last-good orientation (qGlobeX/Y/Z/W
    // above), never the raw scratch: on a globeQuat-null frame the raw
    // scratch still holds THIS frame's unwritten identity on a first
    // mount, or the previous good quaternion mid-session — the latch
    // (globeQuatValidRef) is what distinguishes "no orientation yet" from
    // "last good orientation", and the rig below is skipped until the
    // first valid frame, so consumers keep their own fallback instead of
    // trusting a direction built from the identity or the {0°, 0} init.
    const sunDir = sunDirFromSubsolar(
      subsolar,
      qGlobeX, qGlobeY, qGlobeZ, qGlobeW,
    );
    // W59: skip the sun rig entirely when the direction is unusable — the old
    // code multiplied a (possibly NaN) vector by 220 and wrote it straight onto
    // THREE.DirectionalLight.position, which three renders as an invisible light.
    if (sunDir !== null) {
      // …and until the globe has produced one valid orientation (the latch):
      // before that there is no rotation to carry the sub-solar point into
      // world space, so any published direction would be in the wrong frame —
      // readers fall back to their own derivation while !live. (The latch
      // reads qGlobeX/Y/Z/W above, whose identity fallback is therefore
      // never actually consumed by a write.)
      if (globeQuatValidRef.current) {
      scratch.vSub.set(sunDir[0], sunDir[1], sunDir[2]);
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
      const umbra = isInEarthUmbra(sunDir, earthCenterTuple, umbraCos);

      if (sunRef.current) sunRef.current.intensity = umbra ? 0.05 : 3.4;
      // Near-vacuum day levels (audit): these per-frame writes used to drive
      // fill 0.42 / ambient 0.26 — flat grey-blue night sides piled on top of
      // ACES 1.45 exposure + IBL up to 1.5. The day values now match the
      // JSX seeds below (fill 0.12 / ambient 0.14-class near-vacuum); the
      // IBL (scene.environment) plus earthshine fill carry the shadow side.
      // Umbra values unchanged.
      if (fillRef.current) fillRef.current.intensity = umbra ? 0.16 : 0.12;
      if (ambientRef.current) ambientRef.current.intensity = umbra ? 0.09 : 0.08;
      if (glareRef.current) glareRef.current.visible = !umbra;
      // City lights: always on — the day side simply overwhelms them with
      // sunlight; the night side shows them (that is how the real Earth
      // looks from orbit). Boosted in the umbra, where the whole visible
      // face is night.
      if (earthMatRef.current) earthMatRef.current.emissiveIntensity = umbra ? 1.5 : 0.7;
      // Rayleigh limb dims in the umbra (module uniform — see shader).
      ATMOSPHERE_UNIFORMS.uSunFactor.value = umbra ? 0.18 : 1.0;
      }
    }
  });

  return (
    <group>
      <Stars radius={160} depth={80} count={starCount} factor={6} saturation={0.5} fade speed={0.3} />

      {/* KEY SUN — position/intensity are driven every frame by the live
          sun model (useFrame above). The literals here are only the
          pre-first-frame seed. */}
      <directionalLight ref={sunRef} position={[15, 12, 18]} intensity={3.4} color={0xfff8e7} />
      {/* Weak anti-sun fill (starlight/earthshine stand-in) — was a 0.45
          cyan light that washed the night side; the frame loop drives the
          day value at the same 0.12 (see the umbra/day write above). */}
      <directionalLight ref={fillRef} position={[-12, -8, -12]} intensity={0.12} color={0x93b4d6} />
      {/* Near-vacuum ambient: space is DARK — the old 0.65 sky-blue ambient
          is what made the unlit hemisphere read as a flat cyan balloon.
          The frame loop drives the day value at 0.08; this 0.14-class seed
          only covers the pre-first-frame paint. */}
      <ambientLight ref={ambientRef} intensity={0.14} color={0x8fa8c4} />

      {/* Sun glare sprite — rides the live sun direction; visibility is
          toggled imperatively in the umbra branch. */}
      <sprite ref={glareRef} position={[15, 12, 18]} scale={[7, 7, 1]}>
        <spriteMaterial
          map={sunGlare}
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
          {/* W101 sub-satellite ground-track dot (audit item 10, minimal
              honest version): mounted as a CHILD of the earth mesh so it
              inherits the globe quaternion every frame — in this local
              skin frame its placement is static (the mount effect below
              puts it at the first-frame sub-satellite point and orients
              its +Y normal radially, like the footprint discs), and the
              globe rotation carries it onto the live sub-point, exactly
              like the texture under it. Rides at 1.002R with renderOrder 2
              (above the cones' 1) and depthWrite off. */}
          <mesh ref={subSatDotRef} renderOrder={2}>
            <circleGeometry args={[SUBSATELLITE_DOT_RADIUS, 24]} />
            <meshBasicMaterial
              color={COLOR_VEL_VEC_GREEN}
              transparent
              opacity={0.85}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          {/* Ground-track TRAIL: the same skin-frame inheritance as the dot,
              but placed imperatively every sample (see the groundTrackLine
              memo + frame-loop sampling block). The polyline lags the dot —
              the dot sits on the anchor texel between re-arms while the
              trail follows the live extrapolated point, so together they
              read as "where the track has been / where the satellite is
              over the globe now". Same green + renderOrder 2 + depthWrite
              off as the dot, riding at 1.002R. */}
          <primitive object={groundTrackLine} />
        </mesh>
        {/* Photorealistic drifting cloud layer: semi-transparent true satellite cloud cover.
            ENH-02 tier 0/1: the whole 64×64 transparent overdraw sphere is skipped. */}
        {cloudLayer && (
        <mesh ref={cloudSphereRef} scale={1.008}>
          <sphereGeometry args={[SCENE_EARTH_RADIUS, 64, 64]} />
          <meshStandardMaterial
            map={photoCloudsMap ? undefined : (earthClouds || undefined)}
            alphaMap={photoCloudsMap || undefined}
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

      {/* A6b 3.4: instanced LEO debris shell around the Earth group — tier 2
          only, static, one draw call; the clearance band computed in the
          debrisMesh memo keeps specks off the orbit ring above. */}
      {debrisMesh && <primitive object={debrisMesh} position={EARTH_GROUP_POSITION} />}
    </group>
  );
}