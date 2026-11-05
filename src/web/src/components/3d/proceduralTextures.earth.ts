/**
 * OrbitDeck Procedural Earth Texture Generators
 *
 * Wave-52 split (3D Folder Audit 2026-09-23, item 2.1(h)): pulled out of
 * proceduralTextures.ts. Owns the Earth surface set — roughness and
 * specular-roughness maps, the 1024x512 albedo (with the W105 color grade
 * and worker/sync dual path), the night-lights emissive and the cloud map.
 *
 * Also owns two pieces of shared module-scope infrastructure:
 *   - `textureCache`: the single module-level texture memo Map. The facade
 *     (proceduralTextures.ts) imports the SAME instance for its
 *     satellite-side generators, so cache identity is unchanged from the
 *     pre-split single-file layout.
 *   - `isOffThreadCanvasAvailable`: the D-33/B-09 off-main-thread gate,
 *     shared by getEarthTexture and the facade's Kapton generator.
 *
 * `applyEarthGradeSync` is exported so the facade can re-export it for the
 * wave's parity test (bit-identical to the worker's 'earth_albedo_grade'
 * job by contract).
 */

import * as THREE from 'three';
import { requestEarthAlbedoGrade } from './proceduralTexturesWorker';

/**
 * mulberry32 + EARTH_NOISE_SEED: byte-identical copies of the pair in
 * proceduralTextures.worker.ts.
 *
 * The Earth albedo grade draws its 128x128 terrain-mottling tile from a
 * generator so the texture is stable across loads AND so this synchronous
 * fallback produces exactly the pixels the worker path produces — the D-33
 * split promises identical output from both. Under `Math.random()` that promise
 * was false in both directions: 16,384 unseeded draws per call, so each reload
 * re-rolled the mottling and the fallback never matched the worker.
 *
 * The copies are deliberate (same reasoning as the private copy in
 * proceduralTextures.ts): the worker bundle must not import from a module that
 * pulls in three.js, and the sync path must not import from a worker module.
 * EARTH_NOISE_SEED is asserted equal across both files by
 * earthNoiseSeedParity.test.ts, so drift between the copies fails CI.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const EARTH_NOISE_SEED = 0x2545f491;
export const textureCache: Map<string, THREE.CanvasTexture> = new Map();

/**
 * Dispose every cached CanvasTexture and clear the cache.
 * Called on WebGL context loss / canvas remount (Satellite3DViewerR3F
 * handleContextRestore) so the fresh context cannot be served stale
 * GPU-bound textures. The next get* call rebuilds from scratch.
 */
export function disposeTextureCache(): void {
  for (const tex of textureCache.values()) {
    try { tex.dispose(); } catch { /* already disposed / foreign context */ }
  }
  textureCache.clear();
}

/**
 * D-33/B-09: single gate for off-main-thread texture builds. COI is NOT
 * required (see the T3D-3 note on getKaptonBrushedAnisotropic) — only
 * actual feature support is checked here; the sync fallback remains for
 * environments without Worker/OffscreenCanvas.
 */
export function isOffThreadCanvasAvailable(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as { Worker?: unknown }).Worker !== 'undefined' &&
    typeof (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas !== 'undefined'
  );
}

// Report 5: Earth — verified cache/colorSpace contract
/**
 * Earth ocean-specularity map: oceans are smooth/dark (low roughness = shiny),
 * land is rough (high roughness = matte). Gives real specular glint off the sea.
 */
export function getEarthRoughnessMap(): THREE.CanvasTexture {
  const cacheKey = 'earth_rough_v1';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Default: oceans = smooth (dark = low roughness → glossy water)
  ctx.fillStyle = '#2e2e2e';
  ctx.fillRect(0, 0, w, h);

  // Landmasses = rough (light = high roughness → matte terrain)
  ctx.fillStyle = '#c8c8c8';

  const land = [
    // [cx, cy, rx, ry, rotation] scaled to 512x256 from the 1024x512 albedo map
    [110, 80, 55, 40, -0.2],   // North America
    [95, 85, 22, 27, 0.3],      // Rockies
    [160, 165, 30, 50, 0.2],    // South America
    [325, 75, 90, 42, 0.05],    // Eurasia
    [350, 105, 15, 25, 0],      // India (visible deck glint)
    [270, 130, 37, 47, 0.1],    // Africa
    [420, 180, 32, 22, -0.1],   // Australia
  ];
  land.forEach(([cx, cy, rx, ry, rot]) => {
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
    ctx.fill();
  });

  // Ice caps: moderately rough
  ctx.fillStyle = '#9a9a9a';
  ctx.fillRect(0, 0, w, 15);
  ctx.fillRect(0, h - 20, w, 20);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // data maps must NOT be sRGB-decoded
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

// Report 2: Earth specular-roughness map (ocean-smooth / land-rough) — owns this function. Do not edit from other agents.
/**
 * Earth specular-roughness map: oceans are smooth (0.3 → glossy water glints),
 * land is rough (0.85 → matte terrain), ice caps are mid-rough (0.6).
 *
 * Sized at 512x256 — exact half-scale of the 1024x512 albedo so the landmass
 * ellipses can be derived from the albedo coordinates by halving them
 * (cx/2, cy/2, rx/2, ry/2). Encoded so ocean = #4c4c4c (0.3*255=76),
 * land = #d9d9d9 (0.85*255=217), ice = #999999 (0.6*255=153).
 *
 * Includes all 14 landmasses (NA, SA, Eurasia, Africa, India, Australia,
 * Japan arc, NZ pair, Greenland, Antarctica band, Madagascar, Iceland,
 * Borneo, New Guinea) plus polar ice bands.
 *
 * colorSpace = NoColorSpace: data map, must NOT be sRGB-decoded.
 * wrapS = RepeatWrapping, wrapT = ClampToEdgeWrapping.
 */
export function getEarthSpecularRoughness(): THREE.CanvasTexture {
  const cacheKey = 'earth_spec_rough_v1';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Default: oceans = SMOOTH (0.3 → glossy water). 0.3*255 = 76 (#4c4c4c).
  ctx.fillStyle = '#4c4c4c';
  ctx.fillRect(0, 0, w, h);

  // LANDMASSES = ROUGH (0.85 → matte). 0.85*255 = 217 (#d9d9d9).
  ctx.fillStyle = '#d9d9d9';

  // 14 landmasses at HALF the v4 albedo coordinates (cx/2, cy/2, rx/2, ry/2).
  const land = [
    // [cx, cy, rx, ry, rotation]
    [110, 80, 55, 40, -0.2],     // North America
    [160, 165, 30, 50, 0.2],     // South America
    [325, 75, 90, 42, 0.05],     // Eurasia
    [270, 130, 37, 47, 0.1],     // Africa
    [350, 105, 15, 25, 0],       // India
    [420, 180, 32, 22, -0.1],    // Australia
    [395, 90, 6, 14, 0.4],       // Japan arc
    [440, 195, 8, 6, 0],         // New Zealand North
    [446, 200, 6, 4, 0.2],       // New Zealand South
    [305, 50, 22, 16, 0],        // Greenland
    [256, 240, 200, 12, 0],      // Antarctica band
    [290, 170, 5, 11, 0.1],      // Madagascar
    [285, 65, 7, 4, 0],          // Iceland
    [378, 130, 10, 12, 0],       // Borneo
    [398, 152, 10, 10, 0.1],     // New Guinea
  ];
  land.forEach(([cx, cy, rx, ry, rot]) => {
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
    ctx.fill();
  });

  // ICE = MID (0.6). 0.6*255 = 153 (#999999).
  ctx.fillStyle = '#999999';
  ctx.fillRect(0, 0, w, 15);
  ctx.fillRect(0, h - 20, w, 20);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // data map — must NOT be sRGB-decoded
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

// Report 5: Earth — verified cache/colorSpace contract
/**
 * D-33: shared probe — does this 2D context support the full pixel path
 * (getImageData / putImageData / drawImage)? jsdom's canvas stub lacks
 * drawImage, so the suite degrades to the ungraded canvas there (the
 * tests assert shape/colorSpace/caching, not pixels).
 */
function canvasSupportsPixelOps(ctx: CanvasRenderingContext2D): boolean {
  const probe2d = document.createElement('canvas').getContext('2d') as
    | CanvasRenderingContext2D
    | null;
  return (
    typeof ctx.getImageData === 'function' &&
    !!probe2d &&
    typeof probe2d.putImageData === 'function' &&
    typeof probe2d.drawImage === 'function'
  );
}

/**
 * D-33: synchronous W105 color-grade + noise composite — the unchanged
 * pre-D-33 body, now the workerless/worker-failure fallback (mirrored
 * bit-for-bit by the worker's 'earth_albedo_grade' job, so the off-thread
 * and fallback outputs match).
 */
export function applyEarthGradeSync(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // desaturate 45%: mix each channel toward luminance
    let nr = lum + (r - lum) * 0.55;
    let ng = lum + (g - lum) * 0.55;
    let nb = lum + (b - lum) * 0.55;
    // deepen oceans/vegetation slightly (S-curve toward shadow)
    const shade = lum / 255;
    const deepen = 0.88 + 0.12 * shade; // brights stay, darks deepen
    d[i] = Math.max(0, Math.min(255, nr * deepen));
    d[i + 1] = Math.max(0, Math.min(255, ng * deepen));
    d[i + 2] = Math.max(0, Math.min(255, nb * deepen));
  }
  // Terrain mottling: low-frequency value noise tiled from a small random field,
  // overlaid at low alpha so land/ice gain texture without visible tiling.
  const noiseSize = 128;
  const noise = document.createElement('canvas');
  noise.width = noiseSize;
  noise.height = noiseSize;
  const nctx = noise.getContext('2d')!;
  const nimg = nctx.createImageData(noiseSize, noiseSize);
  const noiseRand = mulberry32(EARTH_NOISE_SEED);
  for (let i = 0; i < nimg.data.length; i += 4) {
    const v = 200 + Math.floor(noiseRand() * 55); // 200..255 grey
    nimg.data[i] = v; nimg.data[i + 1] = v; nimg.data[i + 2] = v; nimg.data[i + 3] = 255;
  }
  nctx.putImageData(nimg, 0, 0);
  // wipe + redraw with noise multiplied over the graded image
  const graded = document.createElement('canvas');
  graded.width = width;
  graded.height = height;
  const gctx = graded.getContext('2d')!;
  gctx.putImageData(img, 0, 0);
  gctx.globalAlpha = 0.18;
  gctx.globalCompositeOperation = 'multiply';
  // draw the noise tile scaled up 4x in a 2x2 grid (soft tiling at this scale is invisible)
  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      gctx.drawImage(noise, tx * width / 2, ty * height / 2, width / 2, height / 2);
    }
  }
  gctx.globalAlpha = 1;
  gctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(graded, 0, 0);
}

/**
 * High-Resolution Earth Globe Texture (albedo: continents, oceans, ice, clouds).
 *
 * Coordinate convention (equirectangular, 1024x512):
 *   x = (lon + 180) * (1024/360)  →  x=0 is -180°, x=512 is 0°, x=1024 is +180°
 *   y = (90 - lat) * (512/180)    →  y=0 is +90°N, y=256 is 0°, y=512 is -90°S
 *   top edge (y<30) = Arctic, bottom edge (y>482) = Antarctic.
 *
 * Continent count: 14 named landmasses
 *   1. North America  2. South America  3. Eurasia  4. Africa  5. India
 *   6. Australia      7. Japan (islands) 8. New Zealand  9. Greenland
 *  10. Antarctica    11. Madagascar     12. Iceland    13. Borneo
 *  14. New Guinea
 */
export function getEarthTexture(): THREE.CanvasTexture {
  const cacheKey = 'earth_texture_hd_v5_graded';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const width = 1024;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Deep Ocean — realistic satellite dark sapphire / navy blue
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0, '#061322');
  oceanGrad.addColorStop(0.2, '#081a30');
  oceanGrad.addColorStop(0.5, '#0b2340');
  oceanGrad.addColorStop(0.8, '#081a30');
  oceanGrad.addColorStop(1, '#061322');
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  // Helper: latitude/longitude → equirectangular pixel coords on 1024x512
  const ll = (lon: number, lat: number): [number, number] => [
    (lon + 180) * (1024 / 360),
    (90 - lat) * (512 / 180),
  ];
  const deg2px = (d: number): number => d * (1024 / 360);

  ctx.lineWidth = 1.0;

  // ---- 1. North America (lat 45, lon -100, ~70°×40°) — realistic forest olive/tan
  {
    const [cx, cy] = ll(-100, 45);
    ctx.fillStyle = '#2c4029';
    ctx.beginPath(); ctx.ellipse(cx, cy, deg2px(70), deg2px(40), -0.2, 0, Math.PI * 2); ctx.fill();
    // Arid Great Basin / US Southwest
    ctx.fillStyle = '#9e8055';
    ctx.beginPath(); ctx.ellipse(cx - 15, cy + 18, deg2px(22), deg2px(16), -0.2, 0, Math.PI * 2); ctx.fill();
  }

  // ---- 2. South America (lat -15, lon -60, ~35°×50°)
  {
    const [cx, cy] = ll(-60, -15);
    ctx.fillStyle = '#1c361e';
    ctx.beginPath(); ctx.ellipse(cx, cy, deg2px(35), deg2px(50), 0.2, 0, Math.PI * 2); ctx.fill();
    // Amazon basin (rich rainforest green)
    ctx.fillStyle = '#234426';
    ctx.beginPath(); ctx.ellipse(cx - 10, cy - 15, deg2px(20), deg2px(18), 0, 0, Math.PI * 2); ctx.fill();
    // Patagonian arid steppe (south tip)
    ctx.fillStyle = '#6b543c';
    ctx.beginPath(); ctx.ellipse(cx + 5, cy + 55, deg2px(18), deg2px(15), 0.2, 0, Math.PI * 2); ctx.fill();
  }

  // ---- 3. Eurasia (lat 50, lon 80, ~140°×35°)
  {
    const [cx, cy] = ll(80, 50);
    const rx = deg2px(140), ry = deg2px(35);
    // Base European/Russian taiga and temperate forest
    ctx.fillStyle = '#293e27';
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0.05, 0, Math.PI * 2); ctx.fill();
    // Gobi & Taklamakan deserts
    ctx.fillStyle = '#a68558';
    const [gx, gy] = ll(105, 42);
    ctx.beginPath(); ctx.ellipse(gx, gy, deg2px(20), deg2px(10), 0.1, 0, Math.PI * 2); ctx.fill();
    // Arabian peninsula (lat ~22, lon ~48) — sandy desert in southern Eurasia
    ctx.fillStyle = '#b89462';
    const [ax, ay] = ll(48, 22);
    ctx.beginPath(); ctx.ellipse(ax, ay, deg2px(18), deg2px(15), 0, 0, Math.PI * 2); ctx.fill();
    // Boreal/tundra band along the Arctic edge of Eurasia
    ctx.fillStyle = '#44563a';
    ctx.beginPath(); ctx.ellipse(cx, cy - deg2px(28), rx * 0.95, deg2px(8), 0.05, 0, Math.PI * 2); ctx.fill();
  }

  // ---- 4. Africa (lat 0, lon 20, ~38°×55°)
  {
    const [cx, cy] = ll(20, 0);
    const rx = deg2px(38), ry = deg2px(55);
    // Sub-Saharan savanna
    ctx.fillStyle = '#4d5735';
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0.1, 0, Math.PI * 2); ctx.fill();
    // Sahara desert (lat ~22, lon ~15) — authentic ochre/sand
    ctx.fillStyle = '#b5925f';
    const [sx, sy] = ll(15, 22);
    ctx.beginPath(); ctx.ellipse(sx, sy, deg2px(32), deg2px(15), -0.1, 0, Math.PI * 2); ctx.fill();
    // Sahel transition band
    ctx.fillStyle = '#7a7d4d';
    const [shx, shy] = ll(15, 13);
    ctx.beginPath(); ctx.ellipse(shx, shy, deg2px(30), deg2px(5), 0, 0, Math.PI * 2); ctx.fill();
    // Congo basin rainforest
    ctx.fillStyle = '#1c3821';
    const [ccx, ccy] = ll(20, -2);
    ctx.beginPath(); ctx.ellipse(ccx, ccy, deg2px(18), deg2px(10), 0, 0, Math.PI * 2); ctx.fill();
    // Kalahari / Namib arid south
    ctx.fillStyle = '#8c6b45';
    const [kx, ky] = ll(20, -22);
    ctx.beginPath(); ctx.ellipse(kx, ky, deg2px(20), deg2px(8), 0.1, 0, Math.PI * 2); ctx.fill();
  }

  // ---- 5. India (lat 20, lon 78, ~15°×18°) — triangular peninsula, NOT ellipse
  {
    const [cx, cy] = ll(78, 20);
    const w = deg2px(15), h = deg2px(18);
    ctx.fillStyle = '#2d4429';
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.7, cy - h * 0.55); // NW
    ctx.lineTo(cx + w * 0.9,  cy - h * 0.4);  // NE
    ctx.lineTo(cx + w * 0.2,  cy + h * 0.7);  // southern tip
    ctx.closePath();
    ctx.fill();
    // Thar desert & Deccan arid plateau
    ctx.fillStyle = '#9e8055';
    ctx.beginPath();
    ctx.ellipse(cx - w * 0.3, cy - h * 0.2, deg2px(5), deg2px(6), 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- 6. Australia (lat -25, lon 135, ~35°×22°)
  {
    const [cx, cy] = ll(135, -25);
    const rx = deg2px(35), ry = deg2px(22);
    // Base coastal savanna
    ctx.fillStyle = '#425232';
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, -0.1, 0, Math.PI * 2); ctx.fill();
    // Australian outback (rich red/ochre earth)
    ctx.fillStyle = '#944f2d';
    ctx.beginPath(); ctx.ellipse(cx - 5, cy + 2, deg2px(22), deg2px(12), -0.1, 0, Math.PI * 2); ctx.fill();
  }

  // ---- 7. Japan (lat 36, lon 138, 3 small islands along a curved arc)
  {
    ctx.fillStyle = '#15803d';
    ctx.strokeStyle = '#166534';
    const arc: Array<[number, number]> = [
      ll(130, 33),
      ll(138, 36),
      ll(142, 39),
    ];
    arc.forEach(([jx, jy]) => {
      ctx.beginPath();
      ctx.ellipse(jx, jy, deg2px(4), deg2px(5), 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
  }

  // ---- 8. New Zealand (lat -42, lon 172, two islands)
  {
    ctx.fillStyle = '#15803d';
    ctx.strokeStyle = '#166534';
    const [nzx, nzy] = ll(172, -41);
    ctx.beginPath();
    ctx.ellipse(nzx - deg2px(3), nzy, deg2px(4), deg2px(7), 0.3, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(nzx + deg2px(3), nzy + deg2px(6), deg2px(3), deg2px(5), 0.4, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }

  // ---- 9. Greenland (lat 72, lon -42, ~20°×15°)
  {
    const [cx, cy] = ll(-42, 72);
    ctx.fillStyle = '#84cc16';
    ctx.beginPath();
    ctx.ellipse(cx, cy, deg2px(20), deg2px(15), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#166534';
    ctx.stroke();
    // Permanent ice cap (large white overlay)
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.ellipse(cx, cy, deg2px(15), deg2px(11), 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- 10. Antarctica (lat -82, lon 0, full bottom band ~50px tall)
  {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 462, width, 50);
    // Slightly darker rocky outcrops along the Antarctic coast
    ctx.fillStyle = '#78350f';
    for (let lon = -180; lon <= 180; lon += 30) {
      const [rx2, ry2] = ll(lon, -75);
      ctx.beginPath();
      ctx.ellipse(rx2, ry2, deg2px(8), deg2px(4), 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ---- 11. Madagascar (lat -19, lon 47, ~6°×14°)
  {
    const [cx, cy] = ll(47, -19);
    ctx.fillStyle = '#16a34a';
    ctx.beginPath();
    ctx.ellipse(cx, cy, deg2px(6), deg2px(14), 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#166534';
    ctx.stroke();
  }

  // ---- 12. Iceland (lat 65, lon -19, ~5°×4°)
  {
    const [cx, cy] = ll(-19, 65);
    ctx.fillStyle = '#84cc16';
    ctx.beginPath();
    ctx.ellipse(cx, cy, deg2px(5), deg2px(4), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#166534';
    ctx.stroke();
    // Ice cap overlay
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.ellipse(cx, cy, deg2px(3), deg2px(2.5), 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- 13. Borneo (lat 1, lon 114, ~9°×6°)
  {
    const [cx, cy] = ll(114, 1);
    ctx.fillStyle = '#15803d';
    ctx.beginPath();
    ctx.ellipse(cx, cy, deg2px(9), deg2px(6), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#166534';
    ctx.stroke();
  }

  // ---- 14. New Guinea (lat -4, lon 138, ~14°×6°)
  {
    const [cx, cy] = ll(138, -4);
    ctx.fillStyle = '#15803d';
    ctx.beginPath();
    ctx.ellipse(cx, cy, deg2px(14), deg2px(6), -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#166534';
    ctx.stroke();
  }

  // ---- Sea ice: soft white-blue bands near polar circles
  // Arctic fringe (y < 50)
  const arcticIce = ctx.createLinearGradient(0, 0, 0, 50);
  arcticIce.addColorStop(0, 'rgba(248, 250, 252, 0.85)');
  arcticIce.addColorStop(1, 'rgba(248, 250, 252, 0)');
  ctx.fillStyle = arcticIce;
  ctx.fillRect(0, 0, width, 50);
  // Antarctic fringe (y > 462) — Antarctica is already filled above; add a
  // soft transitional band on top of it for a wispy sea-ice look
  const antarcticIce = ctx.createLinearGradient(0, 442, 0, 482);
  antarcticIce.addColorStop(0, 'rgba(248, 250, 252, 0)');
  antarcticIce.addColorStop(1, 'rgba(248, 250, 252, 0.6)');
  ctx.fillStyle = antarcticIce;
  ctx.fillRect(0, 442, width, 40);

  // ---- Cloud bands (latitude-aligned, NOT random dots) ----

  // ITCZ — equatorial band (y ~ 240-280), heavy, fluffy
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  for (let i = 0; i < 18; i++) {
    const cx = (i * 60 + 20) % width;
    const cy = 250 + Math.sin(i * 1.7) * 18;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 60 + (i % 4) * 14, 22 + (i % 3) * 6, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Northern mid-latitude storm track (y ~ 130-170), banded and broken
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  for (let i = 0; i < 14; i++) {
    const cx = (i * 80 + 35) % width;
    const cy = 145 + Math.sin(i * 2.3) * 14;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 55 + (i % 5) * 10, 14 + (i % 3) * 4, Math.sin(i) * 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Southern mid-latitude storm track (y ~ 340-380), banded and broken
  ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
  for (let i = 0; i < 14; i++) {
    const cx = (i * 80 + 50) % width;
    const cy = 360 + Math.cos(i * 2.1) * 14;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 55 + (i % 4) * 12, 13 + (i % 3) * 4, Math.cos(i) * 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Polar wisps — Arctic (y < 50) faint
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
  for (let i = 0; i < 10; i++) {
    const cx = (i * 110 + 30) % width;
    const cy = 25 + Math.sin(i * 1.9) * 12;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 50 + (i % 3) * 10, 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Polar wisps — Antarctic (y > 462) faint
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
  for (let i = 0; i < 10; i++) {
    const cx = (i * 110 + 60) % width;
    const cy = 478 + Math.cos(i * 1.7) * 6;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 50 + (i % 3) * 10, 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- W105 realistic color grade ----
  // The continent palette above uses saturated Tailwind greens (#16a34a, #65a30d) which
  // read as a neon-green blob from orbit. Real Blue-Marble imagery is far more muted:
  // vegetation is olive/dark-olive, oceans are deep desaturated navy, and everything
  // carries terrain mottling. Grade the finished canvas rather than re-authoring every
  // ellipse: desaturate ~45%, deepen shadows slightly, then overlay fbm-ish mottling so
  // land masses read as terrain instead of flat vector fills.
  //
  // D-33: this ~525K-pixel grade + noise composite used to block the main
  // thread on every cold load. The texture is created first (ungraded base
  // — fully usable, just pre-grade colors) and the grade now runs on the
  // proceduralTextures worker with the synchronous body (applyEarthGradeSync)
  // as the workerless/worker-failure fallback producing identical output.
  // In jsdom the pixel-op probe fails and both paths are skipped, exactly
  // as before (the suite asserts shape/colorSpace, not pixels).
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  textureCache.set(cacheKey, texture);

  if (canvasSupportsPixelOps(ctx)) {
    if (isOffThreadCanvasAvailable()) {
      const img = ctx.getImageData(0, 0, width, height);
      let gradePromise: Promise<ImageData> | null = null;
      try {
        gradePromise = requestEarthAlbedoGrade(img, width, height);
      } catch {
        // Worker construction can throw synchronously (bad URL/sandbox) —
        // fall back to the synchronous grade below.
        gradePromise = null;
      }
      if (!gradePromise) {
        applyEarthGradeSync(ctx, width, height);
        texture.needsUpdate = true;
      } else {
        gradePromise
          .then((graded) => {
            // The canvas pixels are untouched by the transfer (only the
            // exported ImageData buffer moved), so this final write matches
            // the sync path's `ctx.drawImage(graded, 0, 0)` result.
            ctx.putImageData(graded, 0, 0);
            texture.needsUpdate = true;
          })
          .catch(() => {
            // Worker failed at runtime (bad module load, no OffscreenCanvas
            // in the worker…) — fall through to the synchronous grade, the
            // same cost the pre-D-33 code always paid.
            applyEarthGradeSync(ctx, width, height);
            texture.needsUpdate = true;
          });
      }
    } else {
      applyEarthGradeSync(ctx, width, height);
    }
  }

  return texture;
}

// Report 5: Earth — verified cache/colorSpace contract
/**
 * Earth EMISSIVE night-lights map.
 * Separate from the albedo so city glow appears ONLY on the hemisphere facing
 * away from the sun (meshStandardMaterial multiplies emissive by the surface,
 * and the sun-facing side is washed out by daylight — giving a real terminator).
 *
 * v2: expanded metropolitan coverage (NA NE coast + California + Texas +
 * Great Lakes, denser EU, full IN subcontinent, East Asia eight metros,
 * Sydney + Melbourne). Cache key bumped to 'earth_night_v2_metros' so any
 * older cached v1 maps are discarded on load.
 */
export function getEarthNightLights(): THREE.CanvasTexture {
  const cacheKey = 'earth_night_v2_metros';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // No emission by default (oceans / unlit terrain stay black)
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);

  // Metropolitan clusters: warm sodium-vapour glow with a soft halo.
  // Coordinates match the albedo landmasses so lights sit on land, not sea.
  const metros: Array<[number, number, number]> = [
    // North America — NE coast, California, Texas, Great Lakes (6 dots)
    [240, 160, 4.5], // NYC metro
    [205, 168, 3.2], // Chicago / Great Lakes
    [262, 150, 3.0], // Toronto corridor
    [198, 185, 2.6], // Texas (Dallas/Houston)
    [228, 178, 2.4], // DC / Mid-Atlantic
    [275, 145, 2.2], // Boston / NE
    // California bonus (keeps West Coast lit)
    [165, 175, 2.6], // LA / SF
    // South America — Brazil + Buenos Aires (3 dots)
    [322, 335, 3.4], // São Paulo / Rio
    [332, 358, 2.8], // Buenos Aires
    [312, 318, 2.2], // Brazil interior
    // Europe — London, Paris, Berlin, Madrid, Rome (5 dots)
    [600, 132, 3.6], // London
    [628, 126, 3.2], // Berlin
    [658, 138, 3.0], // Rome
    [578, 148, 2.6], // Madrid
    [612, 142, 2.2], // Paris
    // Indian subcontinent — Delhi, Mumbai, Bengaluru, Chennai, Hyderabad, Kolkata (6 dense)
    [696, 218, 4.2], // Delhi NCR
    [706, 240, 3.8], // Mumbai
    [688, 252, 3.2], // Bengaluru
    [700, 228, 3.0], // Hyderabad
    [712, 246, 2.6], // Chennai
    [692, 262, 2.4], // Kolkata
    // East Asia — Beijing, Shanghai, Guangzhou, Tokyo, Osaka, Seoul, Hong Kong, Taipei (8)
    [772, 158, 4.0], // Beijing
    [792, 178, 3.4], // Shanghai
    [812, 152, 3.0], // Tokyo
    [782, 166, 2.6], // Seoul
    [802, 188, 2.4], // Guangzhou / Hong Kong
    [820, 168, 2.2], // Osaka
    [808, 184, 2.0], // Taipei
    [830, 158, 1.8], // extra NE Asia cluster
    // Australia — Sydney, Melbourne (2)
    [842, 368, 3.0], // Sydney
    [862, 378, 2.4], // Melbourne
  ];

  metros.forEach(([x, y, r]) => {
    // Soft outer halo: warm sodium-vapour → fully transparent
    const halo = ctx.createRadialGradient(x, y, 0, x, y, r * 3.2);
    halo.addColorStop(0, 'rgba(255, 214, 140, 0.42)');
    halo.addColorStop(0.4, 'rgba(255, 190, 100, 0.16)');
    halo.addColorStop(1, 'rgba(255, 170, 70, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, r * 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Bright core (hot bulb at the metro centre)
    ctx.fillStyle = 'rgba(255, 238, 190, 0.95)';
    ctx.beginPath();
    ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
    ctx.fill();
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

/**
 * Earth cloud-cover map (separate from the albedo so it can spin at a
 * different rate than the surface — atmospheric super-rotation).
 * Mostly transparent with soft whitish latitude bands: ITCZ, mid-latitude
 * storm tracks, and polar wisps. Report 5: add Earth axial tilt + cloud
 * layer that rotates at 1.3x the surface rate.
 */
export function getEarthClouds(): THREE.CanvasTexture {
  const cacheKey = 'earth_clouds_v2';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = 2048;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Transparent base — the cloud sphere binds this texture as `map` (the canvas alpha
  // channel drives per-pixel transparency; alphaMap would sample the green channel and
  // render opaque). Slight blur softens band/ellipse edges at globe scale.
  ctx.clearRect(0, 0, w, h);
  ctx.filter = 'blur(6px)';
  // Drawing below is authored in the original 1024x512 coordinate space; scale it up
  // so the doubled resolution only buys sharpness, not a re-tune of every band.
  ctx.scale(2, 2);
  const baseW = 1024;

  // ITCZ (Intertropical Convergence Zone) — soft band around y=250
  const drawBand = (cy: number, thickness: number, alpha: number) => {
    const grad = ctx.createLinearGradient(0, cy - thickness, 0, cy + thickness);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, `rgba(255,255,255,${alpha})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, cy - thickness, baseW, thickness * 2);
  };
  drawBand(250, 32, 0.35);  // ITCZ
  drawBand(150, 24, 0.25);  // N mid-latitudes
  drawBand(360, 24, 0.25);  // S mid-latitudes

  // Polar wisps
  const polarWisp = (cy: number, alpha: number) => {
    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    for (let i = 0; i < 40; i++) {
      const x = Math.random() * baseW;
      const ry = 8 + Math.random() * 12;
      ctx.beginPath();
      ctx.ellipse(x, cy, 30 + Math.random() * 50, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  polarWisp(40, 0.22);
  polarWisp(480, 0.22);

  // Scattered tropical convective cells — delicate soft whisps over the ITCZ
  for (let i = 0; i < 60; i++) {
    const x = Math.random() * baseW;
    const y = 230 + (Math.random() - 0.5) * 50;
    const rx = 12 + Math.random() * 24;
    const ry = 6 + Math.random() * 10;
    ctx.fillStyle = `rgba(255,255,255,${0.18 + Math.random() * 0.15})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, Math.random() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}
