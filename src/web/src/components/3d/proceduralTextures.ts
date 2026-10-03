/**
 * OrbitDeck Procedural Aerospace Materials & Texture Engine
 * Generates photorealistic high-resolution PBR textures in pure WebGL/Canvas2D:
 *  1. Gold & Silver Kapton Multi-Layer Insulation (MLI) with thermal creases & tape seams
 *  2. Monocrystalline Solar Cell Array with silicon wafers & silver busbars
 *  3. 2x2 Twill Carbon Fiber Composite & Honeycomb core substrate
 *  4. High-Resolution Earth Globe with Continents, Oceans & Atmospheric Clouds
 *  5. Thermal Infrared False-Color (FLIR) Palette Map
 *
 * Wave-52 split (3D Folder Audit 2026-09-23, item 2.1(h)): this file is now
 * the re-exporting facade. Earth generators (item 4) live in
 * proceduralTextures.earth.ts and the FLIR palette (item 5) in
 * thermalPalette.ts; the shared module-level `textureCache` and the
 * off-thread gate `isOffThreadCanvasAvailable` live in
 * proceduralTextures.earth.ts and are imported here for the
 * satellite-side generators. The public export surface is unchanged, plus
 * the newly exported `applyEarthGradeSync` for the wave-52 parity test.
 */

import * as THREE from 'three';
import {
  getKaptonBrushedAnisotropicInWorker,
} from './proceduralTexturesWorker';
import { textureCache, isOffThreadCanvasAvailable } from './proceduralTextures.earth';

/* ==================================================================== */
/* Wave-52 split (audit item 2.1(h)): re-export facade — the Earth       */
/* generators and the FLIR palette below keep the pre-split import       */
/* surface identical for every other file.                               */
/* ==================================================================== */
export {
  getEarthRoughnessMap,
  getEarthSpecularRoughness,
  applyEarthGradeSync,
  getEarthTexture,
  getEarthNightLights,
  getEarthClouds,
} from './proceduralTextures.earth';
export {
  getThermalColorInto,
  getThermalColor,
  getThermalColorFromString,
} from './thermalPalette';


/* ==================================================================== */
/* Deterministic noise (K4-31, audit 2026-09-30)                        */
/* ==================================================================== */

/**
 * mulberry32 — tiny seeded PRNG: 32-bit state, one uniform [0,1) draw per call.
 *
 * K4-31 replaced the per-pixel `Math.random()` in the gold-MLI noise loop with
 * a stream from this generator so the albedo is byte-stable across loads
 * instead of re-rolling on every cache miss (a cached texture no longer looks
 * different from the one a later session would have produced).
 *
 * Why a LOCAL helper instead of the reuse the audit suggests:
 *  - `RealisticSpaceEnvironment.tsx:99` declares mulberry32 as a module-private
 *    `function` (NOT exported) inside a React/R3F `<Canvas>` child component.
 *    Importing it would need a new export on that component plus a
 *    component→component edge, and it would drag React/three/R3F into a pure
 *    Canvas2D texture module that the procedural-texture worker also loads.
 *  - `src/state/pollSequencer.ts:64` does export an identical generator, but it
 *    belongs to the mission-poll state domain; a 3D texture generator importing
 *    a state store is the wrong dependency direction (and would pull that
 *    module into the worker bundle).
 * A private 10-line pure helper keeps this module dependency-free, which is
 * exactly what the worker / sync-fallback split in this file requires.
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

/**
 * Fixed seed for the gold-MLI micro-crease noise. Changing it is a deliberate
 * art change (it re-rolls the whole crinkle pattern); it is NOT a per-load
 * value — that is the point of K4-31.
 */
const GOLD_MLI_NOISE_SEED = 0x9e3779b9;
/**
 * NEW-PTX-2: the same rationale as GOLD_MLI_NOISE_SEED. The environment starfield
 * used three `Math.random()` draws per star, so every regeneration painted a
 * different sky and a worker path could disagree with the fallback it was meant
 * to mirror. The seed is the FNV-1a 32-bit offset basis purely as a fixed,
 * arbitrary constant — nothing hashes it.
 */
const STARFIELD_SEED = 0x811c9dc5;
const STARFIELD_COUNT = 500;


// Gold MLI diffuse with anisotropic brush gradient. colorSpace=SRGBColorSpace. Cache: gold_mli_diffuse_v4_aniso.
/**
 * Gold Kapton MLI Foil Texture (Crinkled thermal blanket with gold tape seams)
 *
 * v4: pillow puffs now carry a subtle top-left → bottom-right directional
 * gradient (anisotropic brushing). Real MLI foil has tooling/brush marks
 * along its manufacturing direction, which makes the specular highlight
 * stretch along that axis instead of being a radial dot. We bake that cue
 * directly into the albedo so even unlit surfaces read as "machined foil"
 * and lit surfaces catch a soft elongated glint when the sun grazes them.
 *
 * Note: the directional brushing here is a *visual* cue baked into the
 * albedo; the underlying normal map (getMLINormalMap) still supplies the
 * pillow-relief micro-bumps. For real PBR anisotropy you'd also feed a
 * tangent-space anisotropy map — that's a future enhancement.
 */
export function getGoldMLITexture(): THREE.CanvasTexture {
  const cacheKey = 'gold_mli_diffuse_v4_aniso';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Base metallic amber/gold gradient
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#d97706');
  grad.addColorStop(0.25, '#f59e0b');
  grad.addColorStop(0.5, '#fbbf24');
  grad.addColorStop(0.75, '#b45309');
  grad.addColorStop(1, '#d97706');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Quilted MLI Pillowing Grid + directional brush gradient per puff.
  // The anisotropic highlight runs from top-left to bottom-right: brighter
  // near (0,0) of each cell, dimmer near (gridSize, gridSize). This gives
  // every pillow a soft elongated glint along the brush axis.
  const gridSize = 64;
  for (let x = 0; x < size; x += gridSize) {
    for (let y = 0; y < size; y += gridSize) {
      const cx = x + gridSize / 2;
      const cy = y + gridSize / 2;

      const radGrad = ctx.createRadialGradient(
        cx, cy, 4,
        cx, cy, gridSize * 0.68
      );
      radGrad.addColorStop(0, 'rgba(254, 243, 199, 0.4)');
      radGrad.addColorStop(0.5, 'rgba(245, 158, 11, 0.1)');
      radGrad.addColorStop(1, 'rgba(120, 53, 15, 0.45)');
      ctx.fillStyle = radGrad;
      ctx.fillRect(x, y, gridSize, gridSize);

      // Anisotropic brush overlay: linear gradient top-left → bottom-right.
      // Multiplies on top of the radial puff to stretch the highlight along
      // the manufacturing/brush direction. Kept subtle (max alpha ~0.18) so
      // it reads as foil brushing, not as a hard streak.
      const brush = ctx.createLinearGradient(x, y, x + gridSize, y + gridSize);
      brush.addColorStop(0,    'rgba(255, 247, 219, 0.18)');
      brush.addColorStop(0.5,  'rgba(245, 158, 11, 0.00)');
      brush.addColorStop(1,    'rgba(120, 53, 15, 0.18)');
      ctx.fillStyle = brush;
      ctx.fillRect(x, y, gridSize, gridSize);

      // Fastener grounding pin at cell centre
      ctx.fillStyle = 'rgba(254, 215, 170, 0.75)';
      ctx.beginPath();
      ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Thermal Kapton Seam Tape Strips
  ctx.strokeStyle = 'rgba(253, 230, 138, 0.65)';
  ctx.lineWidth = 2;
  for (let x = 0; x <= size; x += gridSize) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
  }
  for (let y = 0; y <= size; y += gridSize) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
  }

  // Micro-creases noise — biased slightly along the brush axis (TL→BR) so
  // the crinkles also follow the manufacturing direction rather than looking
  // isotropic. The i*0.07 vs j*0.13 ratio gives the directional bias.
  //
  // K4-31: the random term is a seeded mulberry32 stream advanced exactly once
  // per pixel in this fixed iteration order, so the crinkle pattern is
  // reproducible (identical bytes on every load / every fresh cache) instead of
  // re-rolled by Math.random. Same amplitude and same distribution as before —
  // only the source of the draw changes.
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;
  const creaseNoise = mulberry32(GOLD_MLI_NOISE_SEED);
  for (let i = 0; i < data.length; i += 4) {
    const px = (i / 4) % size;
    const py = Math.floor(i / 4 / size);
    const along = px * 0.07 + py * 0.13; // diagonal-correlated crinkles
    const n = (Math.sin(along) + Math.cos(along * 1.6) + (creaseNoise() - 0.5)) * 12;
    data[i] = Math.min(255, Math.max(0, data[i] + n));
    data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + n * 0.8));
    data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + n * 0.3));
  }
  ctx.putImageData(imgData, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.needsUpdate = true;
  textureCache.set(cacheKey, texture);
  return texture;
}

// Silver aluminized MLI diffuse. colorSpace=SRGBColorSpace. Cache: silver_mli_diffuse_v3.
/**
 * Silver Aluminized MLI Foil Texture
 */
export function getSilverMLITexture(): THREE.CanvasTexture {
  const cacheKey = 'silver_mli_diffuse_v3';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 0, size, size);

  const gridSize = 64;
  for (let x = 0; x < size; x += gridSize) {
    for (let y = 0; y < size; y += gridSize) {
      const radGrad = ctx.createRadialGradient(
        x + gridSize / 2, y + gridSize / 2, 2,
        x + gridSize / 2, y + gridSize / 2, gridSize * 0.7
      );
      radGrad.addColorStop(0, 'rgba(255, 255, 255, 0.5)');
      radGrad.addColorStop(0.6, 'rgba(203, 213, 225, 0.2)');
      radGrad.addColorStop(1, 'rgba(71, 85, 105, 0.35)');
      ctx.fillStyle = radGrad;
      ctx.fillRect(x, y, gridSize, gridSize);
    }
  }

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.lineWidth = 1.5;
  for (let x = 0; x <= size; x += gridSize) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
  }
  for (let y = 0; y <= size; y += gridSize) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.needsUpdate = true;
  textureCache.set(cacheKey, texture);
  return texture;
}

// Monocrystalline solar cell array albedo. colorSpace=SRGBColorSpace. Cache: solar_cell_texture_v3.
/**
 * Photorealistic Monocrystalline Solar Cell Array Texture
 */
export function getSolarCellTexture(): THREE.CanvasTexture {
  const cacheKey = 'solar_cell_texture_v3';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0a1128';
  ctx.fillRect(0, 0, size, size);

  const cellCols = 4;
  const cellRows = 8;
  const cellW = size / cellCols;
  const cellH = size / cellRows;
  const pad = 3;

  for (let r = 0; r < cellRows; r++) {
    for (let c = 0; c < cellCols; c++) {
      const cx = c * cellW + pad;
      const cy = r * cellH + pad;
      const cw = cellW - pad * 2;
      const ch = cellH - pad * 2;

      const waferGrad = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
      waferGrad.addColorStop(0, '#1e3a8a');
      waferGrad.addColorStop(0.4, '#172554');
      waferGrad.addColorStop(0.8, '#1e1b4b');
      waferGrad.addColorStop(1, '#0f172a');
      ctx.fillStyle = waferGrad;
      ctx.fillRect(cx, cy, cw, ch);

      // Fine silver grid contact fingers
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 0.6;
      for (let y = cy + 4; y < cy + ch; y += 4) {
        ctx.beginPath();
        ctx.moveTo(cx + 2, y);
        ctx.lineTo(cx + cw - 2, y);
        ctx.stroke();
      }

      // Silver Busbars
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(cx + cw * 0.28 - 1, cy, 2, ch);
      ctx.fillRect(cx + cw * 0.72 - 1, cy, 2, ch);

      // Monocrystalline corner chamfers
      ctx.fillStyle = '#0a1128';
      const chamfer = 4;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + chamfer, cy); ctx.lineTo(cx, cy + chamfer); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx + cw, cy); ctx.lineTo(cx + cw - chamfer, cy); ctx.lineTo(cx + cw, cy + chamfer); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx, cy + ch); ctx.lineTo(cx + chamfer, cy + ch); ctx.lineTo(cx, cy + ch - chamfer); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx + cw, cy + ch); ctx.lineTo(cx + cw - chamfer, cy + ch); ctx.lineTo(cx + cw, cy + ch - chamfer); ctx.fill();
    }
  }

  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  textureCache.set(cacheKey, texture);
  return texture;
}

// Carbon fiber 2x2 twill diffuse. colorSpace=SRGBColorSpace. Cache: carbon_fiber_texture_v3.
/**
 * 2x2 Twill Carbon Fiber Texture
 */
export function getCarbonFiberTexture(): THREE.CanvasTexture {
  const cacheKey = 'carbon_fiber_texture_v3';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, size, size);

  const step = 8;
  for (let x = 0; x < size; x += step) {
    for (let y = 0; y < size; y += step) {
      const isAlt = Math.floor((x + y) / step) % 2 === 0;
      ctx.fillStyle = isAlt ? '#1e293b' : '#020617';
      ctx.fillRect(x, y, step, step);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(6, 6);
  texture.needsUpdate = true;
  textureCache.set(cacheKey, texture);
  return texture;
}

/**
 * High-resolution 2x2 twill weave carbon-fiber PBR map generator.
 *
 * Draws the canonical aerospace 2x2 twill pattern (warp/weft bundles that pass
 * over two, under two, then shift by one) with an anisotropic highlight cue
 * so the fabric catches directional light like real prepreg CFRP. The cache
 * key is parameterised by w/h so different tiling resolutions are memoised
 * independently.
 *
 * colorSpace = NoColorSpace: this is treated as raw PBR data (anisotropic
 * specular mask), NOT as an sRGB albedo.
 */
export function getCarbonFiberTwillTexture(w: number, h: number): THREE.CanvasTexture {
  const cacheKey = `carbon_fiber_twill_${w}x${h}`;
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Base resin: very dark blue-black
  ctx.fillStyle = '#020617';
  ctx.fillRect(0, 0, w, h);

  // Twill cell = 4 strands wide (2 over + 2 under), period of one full weave unit.
  // We use 8px strands on a 16px cell so the weave is readable at typical tiling.
  const strand = 8;
  const cell = strand * 4; // 32

  // Direction-based shading: warp (vertical) strands reflect more strongly
  // along the Y axis; weft (horizontal) along the X axis. The anisotropic cue
  // comes from the gradient direction on each strand.
  const img = ctx.createImageData(w, h);
  const d = img.data;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // Position within the 4-strand cell
      const lx = x % cell;
      const ly = y % cell;
      const cellX = Math.floor(lx / strand); // 0..3
      const cellY = Math.floor(ly / strand); // 0..3
      // 2x2 twill phase: warp passes over when (cellX - cellY + 4) % 4 < 2
      const warpOver = (cellX - cellY + 4) % 4 < 2;
      // Position inside this single strand (0..strand-1) for the anisotropic highlight
      const sx = lx % strand;
      const sy = ly % strand;
      // Anisotropic gradient: warp strands get a vertical gradient, weft a horizontal one
      let highlight: number;
      if (warpOver) {
        // Warp (top) strand — highlight runs horizontally (across the strand)
        const t = Math.abs(sx - strand / 2) / (strand / 2); // 0 centre, 1 edge
        highlight = 1 - t * 0.65;
      } else {
        // Weft (under) strand — highlight runs vertically
        const t = Math.abs(sy - strand / 2) / (strand / 2);
        highlight = 1 - t * 0.75;
      }

      // Base luminance: weft (under) is darker, warp (over) is brighter
      const base = warpOver ? 70 : 28;
      const v = Math.min(255, base + highlight * 130);

      // Subtle blue-cool tint typical of cured CFRP
      d[i] = v;
      d[i + 1] = Math.round(v * 0.96);
      d[i + 2] = Math.round(v * 1.02);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Resin-pool shadow lines along the under-strand edges for micro-surface
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.lineWidth = 1;
  for (let y = 0; y <= h; y += cell) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
  for (let x = 0; x <= w; x += cell) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // data map (anisotropic specular mask)
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

// Solar cell SiNx anti-reflective coating normal. colorSpace=NoColorSpace. Cache: solar_arc_normal_v1.
/**
 * Tangent-space NORMAL map for solar-cell anti-reflective coating (ARC).
 *
 * Solar cells are coated with a thin SiNx anti-reflective layer that creates
 * a real specular sheen when sunlight glances off. A pure flat normal map
 * would just be (0.5, 0.5, 1.0) everywhere and add nothing. We perturb the
 * normal slightly with two scales of variation:
 *   - Cell-grid micro-relief: the silicon wafer texture itself
 *   - High-frequency coating noise: the SiNx thin-film interference
 *
 * colorSpace = NoColorSpace: normal maps are tangent-space vectors and must
 * NOT be sRGB-decoded (decoding would destroy the +X / +Y / +Z encoding).
 *
 * Guarded: when software WebGL is detected we still build it (the consumer
 * can decide whether to apply it), but it is safe to construct because we
 * never touch WebGL here.
 */
export function getAntireflectiveSolarGlassNormalMap(): THREE.CanvasTexture {
  const cacheKey = 'solar_arc_normal_v1';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const img = ctx.createImageData(w, h);
  const d = img.data;

  // Cell layout: must match getSolarCellTexture (4 cols x 8 rows)
  const cellCols = 4;
  const cellRows = 8;
  const cellW = w / cellCols;
  const cellH = h / cellRows;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;

      // Coarse cell-edge relief: the chamfered silicon corners create a tiny
      // bump where the cell meets its neighbour. Use distance to nearest cell
      // border as the gradient source.
      const lx = x % cellW;
      const ly = y % cellH;
      const dx = Math.min(lx, cellW - lx) / cellW; // 0 at edge, 0.5 at centre
      const dy = Math.min(ly, cellH - ly) / cellH;
      // Convex cell: surface slopes toward the centre, edges drop off
      const edgeX = (dx - 0.5) * 2; // [-1..1]
      const edgeY = (dy - 0.5) * 2;
      let nx = -edgeX * 0.18;
      let ny = -edgeY * 0.18;

      // High-frequency ARC thin-film noise (SiNx coating is not perfectly smooth)
      const n1 = Math.sin(x * 0.43 + y * 0.21) * 0.06;
      const n2 = Math.cos(x * 0.97 - y * 0.61) * 0.04;
      const n3 = Math.sin((x + y) * 0.13) * 0.03;
      nx += n1 + n2;
      ny += n3 - n1 * 0.5;

      // Normalise to unit vector with z dominant
      const len = Math.hypot(nx, ny, 1) || 1;
      nx /= len; ny /= len; const nz = 1 / len;

      // Pack to 0..255 with the standard (-1..1 -> 0..1 -> 0..255) encoding
      d[i] = (nx * 0.5 + 0.5) * 255;
      d[i + 1] = (ny * 0.5 + 0.5) * 255;
      d[i + 2] = (nz * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // tangent-space vector data
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

/**
 * Roughness map for the solar-panel honeycomb substrate.
 *
 * Honeycomb panels (aluminium 5056 core + carbon-fibre face sheets) have a
 * fairly uniform matte-to-satin finish. A single dark-grey value (~0.55) is
 * physically correct: it gives the panel a subtle sheen off-specular without
 * looking wet or mirror-like.
 *
 * We add a tiny bit of cell-scale variance (~±0.05) so large flat panels do
 * not look perfectly uniform, which would betray the procedural origin.
 *
 * colorSpace = NoColorSpace: roughness maps must NOT be sRGB-decoded.
 */
export function getRoughnessMapSatellite(): THREE.CanvasTexture {
  const cacheKey = 'satellite_roughness_v1';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Honeycomb cell size: 6.35mm (1/4") typical for aerospace panels.
  // We map that onto ~32px cells in the texture.
  const cell = 32;
  const img = ctx.createImageData(w, h);
  const d = img.data;

  // Base roughness for aluminium-honeycomb with CF face sheets ≈ 0.55
  const base = 0.55;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // Cell-local coordinates (0..1)
      const lx = (x % cell) / cell;
      const ly = (y % cell) / cell;

      // Honeycomb core: each cell has a hexagonal depression.
      // We approximate it with a radial falloff from the cell centre.
      const dx = lx - 0.5;
      const dy = ly - 0.5;
      const r = Math.hypot(dx, dy) * 2; // 0 centre, ~1.41 corner
      // Slightly rougher on the cell walls, smoother near the centre
      const wallBoost = Math.max(0, r - 0.7) * 0.12;

      // Per-cell variance so adjacent cells aren't identical (deterministic)
      const cellX = Math.floor(x / cell);
      const cellY = Math.floor(y / cell);
      const variance = (((cellX * 73856093) ^ (cellY * 19349663)) & 0xffff) / 0xffff;
      const cellJitter = (variance - 0.5) * 0.08;

      const r01 = Math.min(1, Math.max(0, base + wallBoost + cellJitter));
      const v = Math.round(r01 * 255);

      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // data map — no sRGB decode
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}


/* ==================================================================== */
/* Realism upgrades: normal maps, IBL environment, sun glare             */
/* ==================================================================== */

/**
 * PMREM IBL cache — RENDERER-keyed (architecture pass fix).
 *
 * A PMREM render-target texture is bound to the WebGL context that created
 * it (three's WebGLProperties is a per-renderer WeakMap). The old module
 * Map was keyed by a CONSTANT string, so leaving and re-entering the 3D
 * view — which disposes and recreates the <Canvas> renderer — re-served a
 * texture owned by the dead context: black reflections at best,
 * GL_INVALID_OPERATION at worst. Keying by the renderer gives each live
 * context its own map, and a WeakMap entry dies with its renderer.
 */
const envCache = new WeakMap<THREE.WebGLRenderer, { rt: THREE.WebGLRenderTarget; texture: THREE.Texture }>();

// MLI wrinkled-foil tangent-space normal map. colorSpace=NoColorSpace. Cache: mli_normal_v4.
/**
 * Wrinkled-foil NORMAL map (tangent-space) for Kapton MLI.
 * Gives the gold/silver blankets real crinkle relief under the sun.
 */
export function getMLINormalMap(): THREE.CanvasTexture {
  const cacheKey = 'mli_normal_v4';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const img = ctx.createImageData(size, size);
  const d = img.data;
  const cell = 64;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // position within quilted cell, remapped to [-1,1]
      const u = ((x % cell) / cell) * 2 - 1;
      const v = ((y % cell) / cell) * 2 - 1;
      // pillow slope: steep at edges, flat at centre
      const slope = 1.6;
      let nx = -u * slope;
      let ny = -v * slope;
      // add fine crinkle noise so it isn't perfectly smooth
      const n = Math.sin(x * 0.21) * Math.cos(y * 0.19) * 0.12;
      nx += n;
      ny += n;
      // normalise
      const len = Math.hypot(nx, ny, 1) || 1;
      nx /= len; ny /= len;
      const nz = 1 / len;
      d[i] = (nx * 0.5 + 0.5) * 255;
      d[i + 1] = (ny * 0.5 + 0.5) * 255;
      d[i + 2] = (nz * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

/**
 * Procedural equirectangular SPACE environment, converted to a PMREM IBL.
 * Gives physically-based reflections: dark zenith, Earth-blue nadir albedo,
 * a small hot sun for specular glints on MLI foil and solar glass.
 */
export function getSpaceEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const cached = envCache.get(renderer);
  if (cached) return cached.texture;

  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Vertical gradient: deep space zenith -> Earth albedo nadir
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0.0, '#000206');
  g.addColorStop(0.42, '#040d1f');
  g.addColorStop(0.56, '#0a2743');
  g.addColorStop(1.0, '#16456e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Starfield in the upper hemisphere. NEW-PTX-2: one seeded stream advanced in
  // a fixed order, so the sky is byte-identical across regenerations and a
  // worker path cannot disagree with the fallback it is meant to mirror.
  const starfield = mulberry32(STARFIELD_SEED);
  for (let i = 0; i < STARFIELD_COUNT; i++) {
    const x = starfield() * w;
    const y = starfield() * h * 0.52;
    const a = starfield() * 0.85;
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fillRect(x, y, 1.1, 1.1);
  }

  // Earth limb glow along the lower band
  const limb = ctx.createLinearGradient(0, h * 0.5, 0, h);
  limb.addColorStop(0, 'rgba(56,189,248,0)');
  limb.addColorStop(0.35, 'rgba(56,189,248,0.30)');
  limb.addColorStop(1, 'rgba(120,200,255,0.12)');
  ctx.fillStyle = limb;
  ctx.fillRect(0, h * 0.5, w, h * 0.5);

  // Hot sun disc for specular glints
  const sx = w * 0.7;
  const sy = h * 0.26;
  const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, 46);
  sg.addColorStop(0.0, 'rgba(255,252,240,1)');
  sg.addColorStop(0.12, 'rgba(255,238,196,0.9)');
  sg.addColorStop(0.45, 'rgba(255,214,140,0.25)');
  sg.addColorStop(1.0, 'rgba(255,200,120,0)');
  ctx.fillStyle = sg;
  ctx.beginPath();
  ctx.arc(sx, sy, 46, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromEquirectangular(tex);
  // Hold the render target itself, not just its texture view: the entry is
  // what keeps the RT reachable for the explicit dispose pass below, and the
  // WeakMap guarantees it can never outlive the renderer that owns it.
  envCache.set(renderer, { rt, texture: rt.texture });

  tex.dispose();
  pmrem.dispose();
  return rt.texture;
}

/**
 * D-33: release the PMREM render target (and its cubemap texture) for a
 * renderer through the existing lifecycle hooks — the render target used to
 * be stored forever, pinning its GPU framebuffers and mip chain for the
 * tab's life. Ownership-guarded on the texture instance, mirroring the
 * scene.environment ownership check in RealisticSpaceEnvironment: if the
 * entry no longer holds `envMap` (another viewer already disposed it, or
 * the environment map was replaced), this is a no-op. Deleting the entry
 * means a later getSpaceEnvironmentMap call on the same (still-live)
 * renderer rebuilds the map fresh.
 */
export function disposeSpaceEnvironmentMap(
  renderer: THREE.WebGLRenderer,
  envMap: THREE.Texture | null
): void {
  if (!envMap) return;
  const entry = envCache.get(renderer);
  if (!entry || entry.texture !== envMap) return; // not ours anymore
  envCache.delete(renderer);
  try {
    entry.rt.dispose();
  } catch {
    /* context already torn down */
  }
  try {
    envMap.dispose();
  } catch {
    /* already disposed */
  }
}

// Report 4: Sun Glare Lens — owns this function. Do not edit from other agents.
/**
 * Additive sun-glare LENS-SPRITE texture (1024x1024).
 *
 * Real camera lens artefacts when pointed at the sun:
 *   - a hot, near-white core (airy disc)
 *   - 4 concentric lens rings (anamorphic streak + halos from the iris),
 *     decreasing in opacity outward
 *   - a faint outer glow that fades to fully transparent (for additive blending)
 *
 * Designed for AdditiveBlending on a Sprite so the sun never blocks the
 * spacecraft behind it. RGBA with transparent background and additive-ready
 * warm/cool alpha stops. Cached by key, SRGBColorSpace, needsUpdate = true.
 */
export function getSunGlareTexture(): THREE.CanvasTexture {
  const cacheKey = 'sun_glare_lens_v2';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  // Transparent background — additive blending requires the empty space to
  // contribute nothing. Do NOT fillRect a black background here.

  // Outer glow: broad, low-alpha halo so the sprite has no hard edge.
  const outer = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.5);
  outer.addColorStop(0.00, 'rgba(255, 246, 214, 0.55)');
  outer.addColorStop(0.15, 'rgba(255, 226, 168, 0.20)');
  outer.addColorStop(0.40, 'rgba(255, 200, 130, 0.07)');
  outer.addColorStop(0.75, 'rgba(255, 190, 110, 0.02)');
  outer.addColorStop(1.00, 'rgba(255, 180, 100, 0)');
  ctx.fillStyle = outer;
  ctx.fillRect(0, 0, size, size);

  // 4 concentric lens rings with decreasing opacity outward.
  // Each ring is a thin radial band; alternating warm/cool tints mimic the
  // chromatic dispersion of coated optics.
  const rings: Array<{ r0: number; r1: number; alpha: number; color: string }> = [
    // Ring 1 — primary inner halo (warm), strongest
    { r0: 0.08, r1: 0.092, alpha: 0.55, color: '255, 232, 178' },
    // Ring 2 — secondary (cool)
    { r0: 0.16, r1: 0.170, alpha: 0.35, color: '190, 220, 255' },
    // Ring 3 — tertiary (warm)
    { r0: 0.26, r1: 0.268, alpha: 0.20, color: '255, 210, 150' },
    // Ring 4 — outer ghost (cool), faintest
    { r0: 0.38, r1: 0.386, alpha: 0.10, color: '170, 210, 255' },
  ];
  rings.forEach(({ r0, r1, alpha, color }) => {
    const band = ctx.createRadialGradient(cx, cy, r0 * size, cx, cy, r1 * size);
    band.addColorStop(0, `rgba(${color}, ${alpha})`);
    band.addColorStop(0.5, `rgba(${color}, ${alpha})`);
    band.addColorStop(1, `rgba(${color}, 0)`);
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, size, size);
  });

  // Hot white core — the airy disc. Near-white at the centre, fading to
  // warm-amber then fully transparent. Sits on top of the rings/glow.
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.06);
  core.addColorStop(0.00, 'rgba(255, 255, 252, 1.0)');
  core.addColorStop(0.40, 'rgba(255, 250, 232, 0.95)');
  core.addColorStop(0.75, 'rgba(255, 240, 210, 0.55)');
  core.addColorStop(1.00, 'rgba(255, 220, 170, 0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

// Additive sun lens-flare sprite. colorSpace=SRGBColorSpace. Cache: sun_lens_flare_v1.
/**
 * Additive sun-glare LENS-FLARE texture (1024x1024).
 *
 * Wider and richer than getSunGlareTexture(): real camera lens artefacts are
 *   - a hot, near-white core (chromatic-aberration ring + airy disc)
 *   - several concentric thin rings (anamorphic streak + halos from the iris)
 *   - a faint outer glow that fades to fully transparent (for additive blending)
 *
 * Designed for AdditiveBlending on a Sprite so the sun never blocks the
 * spacecraft behind it. The core is biased warm-white, the rings cycle
 * warm-amber -> cool-blue to mimic optical coatings.
 *
 * colorSpace = SRGBColorSpace: it is a colour map, not PBR data.
 *
 * Guarded by the project-wide rule: software-rasterizer paths must NOT
 * consume IBL/normal maps, but lens flares are pure sprites and safe.
 */
// Consumed by the cinematic rig (audit §3 orbital cinematography mode) —
// exported by design even though no importer existed at audit time.
export function getSunLensFlare(): THREE.CanvasTexture {
  const cacheKey = 'sun_lens_flare_v1';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  // 1. Outer glow: broad, low-alpha halo so the sprite never has a hard edge.
  //    Built first so subsequent layers paint over it.
  const outer = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.5);
  outer.addColorStop(0.00, 'rgba(255, 246, 214, 0.55)');
  outer.addColorStop(0.12, 'rgba(255, 226, 168, 0.22)');
  outer.addColorStop(0.32, 'rgba(255, 200, 130, 0.08)');
  outer.addColorStop(0.65, 'rgba(255, 190, 110, 0.02)');
  outer.addColorStop(1.00, 'rgba(255, 180, 100, 0)');
  ctx.fillStyle = outer;
  ctx.fillRect(0, 0, size, size);

  // 2. Concentric thin rings — the lens iris artefacts. We alternate warm
  //    amber and cool blue to mimic the chromatic dispersion of coated optics.
  //    Each ring is a thin radial band of low alpha.
  type RingSpec = { r0: number; r1: number; alpha: number; color: string };
  const rings: RingSpec[] = [
    // Primary inner halo (warm)
    { r0: 0.06, r1: 0.075, alpha: 0.55, color: '255, 232, 178' },
    // Secondary halo (cool)
    { r0: 0.10, r1: 0.115, alpha: 0.32, color: '190, 220, 255' },
    // Tertiary (warm)
    { r0: 0.16, r1: 0.172, alpha: 0.22, color: '255, 210, 150' },
    // Quaternary (cool)
    { r0: 0.24, r1: 0.250, alpha: 0.14, color: '170, 210, 255' },
    // Outer ghost ring (warm, broad)
    { r0: 0.34, r1: 0.355, alpha: 0.10, color: '255, 200, 140' },
    // Anamorphic streak ring (very faint cool)
    { r0: 0.46, r1: 0.468, alpha: 0.06, color: '150, 200, 255' },
  ];
  rings.forEach(({ r0, r1, alpha, color }) => {
    // Inner and outer gradient stops reversed create a thin band with
    // soft edges that blends smoothly on either side.
    const band = ctx.createRadialGradient(cx, cy, r0 * size, cx, cy, r1 * size);
    band.addColorStop(0, `rgba(${color}, ${alpha})`);
    band.addColorStop(0.5, `rgba(${color}, ${alpha})`);
    band.addColorStop(1, `rgba(${color}, 0)`);
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, size, size);
  });

  // 3. Hot core: pure white airy disc + a faint chromatic-aberration ring
  //    that sits just outside the disc (the classic "cyan rim" on lens flares).
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.07);
  core.addColorStop(0.00, 'rgba(255, 255, 252, 1.0)');
  core.addColorStop(0.45, 'rgba(255, 250, 230, 0.9)');
  core.addColorStop(0.85, 'rgba(255, 234, 196, 0.5)');
  core.addColorStop(1.00, 'rgba(255, 220, 170, 0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  // Chromatic-aberration rim: a thin saturated cyan/amber band just outside
  // the core — fakes the way real lenses split colours at high aperture.
  const rim = ctx.createRadialGradient(cx, cy, size * 0.072, cx, cy, size * 0.085);
  rim.addColorStop(0.00, 'rgba(120, 200, 255, 0)');
  rim.addColorStop(0.55, 'rgba(120, 200, 255, 0.45)');
  rim.addColorStop(0.80, 'rgba(255, 170, 120, 0.30)');
  rim.addColorStop(1.00, 'rgba(255, 170, 120, 0)');
  ctx.fillStyle = rim;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

// Anisotropic tangent-space normal map for machined/brushed aluminium. colorSpace=NoColorSpace. Cache: anisotropic_normal_v1.
/**
 * Anisotropic tangent-space NORMAL map for machined / brushed metal.
 *
 * Real machined surfaces (anodised aluminium satellite chassis, milled
 * brackets, brushed-steel RF waveguides) do NOT scatter light uniformly:
 * their tooling marks form micro-grooves that catch grazing-angle light
 * along one axis only, producing the long horizontal highlight you see
 * on a turned barrel or a milled extrusion.
 *
 * Encoding:
 *   nx, ny  = the cross-section slope of each micro-groove
 *             (we use a horizontal groove, so ny is the dominant term)
 *   nz      = nearly 1 (the surface mostly faces the camera)
 *   packed  = (n * 0.5 + 0.5) * 255  per channel
 *
 * colorSpace = NoColorSpace: tangent-space vector data must NOT be sRGB-decoded.
 *
 * Guarded by the project rule: do not feed this to a software-rasterizer
 * path; consumers should check getGpuCapabilities() first. Construction
 * itself is pure Canvas2D so it is always safe.
 */
export function getAnisotropicNormalMap(): THREE.CanvasTexture {
  const cacheKey = 'anisotropic_normal_v1';
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const img = ctx.createImageData(w, h);
  const d = img.data;

  // Groove period in pixels — controls how tight the brush marks look.
  // Real machined aluminium has ~10-50um marks; at our scale ~8px reads
  // as a fine satin finish without aliasing.
  const period = 8;

  // Per-pixel build:
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;

      // Horizontal grooves: the surface normal tilts along Y, not X.
      // sin() of the position along the groove period gives a smooth
      // wavy cross-section. Multiplying by a tight amplitude (0.45)
      // keeps nz dominant so the surface still reads as "mostly flat".
      const phase = (x / period) * Math.PI * 2;
      const slopeY = Math.sin(phase) * 0.45;

      // Add a tiny X component so consecutive grooves are not perfectly
      // parallel — real brushed metal wobbles by a few degrees.
      const slopeX = Math.cos(phase * 0.5 + y * 0.013) * 0.04;

      // High-frequency chatter from the cutting tool tip.
      const chatter = (Math.sin(x * 1.7 + y * 0.31) * 0.5 +
                       Math.cos(x * 0.83 - y * 1.21) * 0.5) * 0.03;
      const nx = slopeX + chatter;
      const ny = slopeY;

      // Normalise so nz can carry the rest. We need a unit vector.
      const len = Math.hypot(nx, ny, 1) || 1;
      const ux = nx / len;
      const uy = ny / len;
      const uz = 1 / len;

      d[i] = (ux * 0.5 + 0.5) * 255;
      d[i + 1] = (uy * 0.5 + 0.5) * 255;
      d[i + 2] = (uz * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // tangent-space vector data
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

// Report 1: PBR Anisotropy & Anisotropic Maps — owns this function. Do not edit from other agents.
/**
 * Gold-tinted Kapton MLI with a strong horizontal brushed anisotropy cue.
 *
 * Unlike getGoldMLITexture() (which paints a faint per-pillow TL→BR gradient),
 * this map bakes the full manufacturing/brush direction into the albedo so the
 * bus MLI catches an unmistakable elongated glint along the top-left →
 * bottom-right axis when the sun grazes it. Use as the albedo on the main
 * satellite bus in tandem with meshPhysicalMaterial.anisotropy for real PBR
 * anisotropy.
 *
 * - cacheKey: 'kapton-brushed-anisotropic-{w}x{h}' (dimension-parameterised,
 *   audit 1.3 — see getKaptonBrushedAnisotropic)
 * - colorSpace: SRGBColorSpace (it is a colour/albedo map)
 * - needsUpdate: true
 *
 * Async: the 1024×1024 per-pixel Math.sin/cos loop (~1M iterations) is
 * offloaded to a Web Worker (proceduralTextures.worker.ts) on first call.
 * The synchronous body is preserved as _kaptonBrushedAnisotropicSync and
 * used only when the worker path is unavailable (no Worker/OffscreenCanvas,
 * e.g. Safari < 16.4 or JSDOM) or fails to load.
 */
export async function getKaptonBrushedAnisotropic(width = 1024, height = 1024): Promise<THREE.CanvasTexture> {
  // Audit 1.3: key by dimensions so a (2048, 2048) caller can never receive
  // a previously cached 1024² texture — mirrors getCarbonFiberTwillTexture's
  // `carbon_fiber_twill_${w}x${h}` contract.
  const cacheKey = `kapton-brushed-anisotropic-${width}x${height}`;
  // Return the cached texture (already resolved) immediately.
  if (textureCache.has(cacheKey)) {
    return Promise.resolve(textureCache.get(cacheKey)!);
  }
  // Track an in-flight promise so concurrent callers all get the same
  // resolution (no duplicate worker runs).
  const inflight = kaptonInflight.get(cacheKey);
  if (inflight) return inflight;

  // T3D-3 fix: the old gate also required `crossOriginIsolated === true`, which
  // is never true here (the app is not served with COOP/COEP headers), so the
  // worker never ran and this ~1M-iteration 1024² loop blocked the main thread
  // on every cold load. COI is NOT needed for this worker: cross-origin
  // isolation is only mandatory for SharedArrayBuffer (and high-res timers) —
  // OffscreenCanvas-2D inside a plain module worker and postMessage transfer of
  // the resulting ImageBitmap both work fine without COOP/COEP. (Transferring
  // ImageBitmaps is exactly what proceduralTextures.worker.ts does on reply,
  // and it is a universally supported Transferable.) Only actual feature
  // support is checked now; the sync fallback remains for the no-Worker case.
  const workerCapable = isOffThreadCanvasAvailable();

  const promise = (async () => {
    if (workerCapable) {
      try {
        const tex = await getKaptonBrushedAnisotropicInWorker(width, height);
        textureCache.set(cacheKey, tex);
        return tex;
      } catch (err) {
        // Worker failed (module load error, OffscreenCanvas missing inside
        // worker, etc.). Fall through to the synchronous path. We swallow the
        // error to keep the surface identical to the old synchronous API; the
        // first frame's fallback cost is the only visible consequence.
        if (typeof console !== 'undefined') {
          console.warn('[proceduralTextures] Kapton worker unavailable, falling back to sync:', err);
        }
      }
    }
    const tex = _kaptonBrushedAnisotropicSync(width, height);
    textureCache.set(cacheKey, tex);
    return tex;
  })();

  kaptonInflight.set(cacheKey, promise);
  try {
    const tex = await promise;
    return tex;
  } finally {
    kaptonInflight.delete(cacheKey);
  }
}

// In-flight tracker so two synchronous callers share the same worker run.
const kaptonInflight: Map<string, Promise<THREE.CanvasTexture>> = new Map();

// Synchronous body, used as a fallback when the worker is unavailable. Kept
// export-private (leading underscore) so only this module touches it.
function _kaptonBrushedAnisotropicSync(width: number, height: number): THREE.CanvasTexture {
  // Same dimension-parameterised key as the async wrapper (audit 1.3), so
  // the sync fallback memoises per size instead of serving the first size.
  const cacheKey = `kapton-brushed-anisotropic-sync-fallback-${width}x${height}`;
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Base gold/amber MLI gradient (diagonal to align with the brush axis)
  const base = ctx.createLinearGradient(0, 0, width, height);
  base.addColorStop(0,    '#b45309');
  base.addColorStop(0.25, '#d97706');
  base.addColorStop(0.5,  '#fbbf24');
  base.addColorStop(0.75, '#d97706');
  base.addColorStop(1,    '#92400e');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);

  // Quilted MLI pillow grid with very subtle puff shading
  const grid = 128;
  for (let x = 0; x < width; x += grid) {
    for (let y = 0; y < height; y += grid) {
      const cx = x + grid / 2;
      const cy = y + grid / 2;
      const puff = ctx.createRadialGradient(cx, cy, 6, cx, cy, grid * 0.7);
      puff.addColorStop(0,   'rgba(254, 243, 199, 0.32)');
      puff.addColorStop(0.5, 'rgba(245, 158, 11, 0.08)');
      puff.addColorStop(1,   'rgba(120, 53, 15, 0.45)');
      ctx.fillStyle = puff;
      ctx.fillRect(x, y, grid, grid);

      // Grounding pin
      ctx.fillStyle = 'rgba(254, 215, 170, 0.7)';
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Seam tape strips (gold-on-gold, low contrast so they don't fight the brush)
  ctx.strokeStyle = 'rgba(253, 230, 138, 0.55)';
  ctx.lineWidth = 3;
  for (let x = 0; x <= width; x += grid) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
  }
  for (let y = 0; y <= height; y += grid) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
  }

  // STRONG horizontal brushed anisotropy cue: many fine, slightly noisy
  // parallel streaks running top-left → bottom-right. Each streak is a thin
  // bright/dark pair so the highlight stretches along the brush axis when
  // viewed at a grazing angle. Streak spacing ≈ 4px gives a dense satin finish.
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  const streakPeriod = 4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // Project pixel onto the brush axis (perpendicular to the streak normal).
      // The brush runs TL→BR, so the "along-brush" coordinate is (x + y)/sqrt(2)
      // and the "across-brush" coordinate (used for stripe pattern) is (x - y).
      const across = (x - y);
      const streakPhase = (across / streakPeriod) * Math.PI * 2;
      // Sinusoidal bright/dark bands modulated by a low-freq noise envelope so
      // the streaks look organic rather than mechanical.
      const envelope = 0.55 + 0.45 * Math.sin((x + y) * 0.013);
      const streak = Math.sin(streakPhase) * 22 * envelope;
      // Diagonal-correlated micro-crinkles aligned with the brush direction.
      const along = (x + y) * 0.07;
      const crinkle = (Math.sin(along) + Math.cos(along * 1.7)) * 6;
      const n = streak + crinkle;
      d[i]     = Math.min(255, Math.max(0, d[i]     + n));
      d[i + 1] = Math.min(255, Math.max(0, d[i + 1] + n * 0.82));
      d[i + 2] = Math.min(255, Math.max(0, d[i + 2] + n * 0.30));
    }
  }
  ctx.putImageData(img, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  textureCache.set(cacheKey, texture);
  return texture;
}

// Report 2: Solar Cell AR Coating — owns this function. Do not edit from other agents.
/**
 * Tangent-space NORMAL map encoding the anti-reflective (AR) coating topography
 * of a GaAs solar cell. GaAs space-grade cells use a SiNx / Ta2O5 AR coating
 * whose micro-pyramid texture (formed by alkaline texturing) scatters oblique
 * sunlight into the active junction and gives the panel its signature dark-blue
 * sheen when the sun grazes it.
 *
 * Encoding: RGB = XYZ normal vectors in tangent space.
 *   - Flat surface  -> (0.5, 0.5, 1.0) = (128, 128, 255)
 *   - +X tilt       -> R increases
 *   - +Y tilt       -> G increases
 *   - +Z (up)       -> B stays dominant (always ~1.0 in the packed value)
 *
 * We bake two scales of variation onto this base:
 *   1. Cell-grid micro-relief: subtle pyramidal bumps aligned with the
 *      silicon cell edges (matches getSolarCellTexture's 4x8 cell layout).
 *   2. High-frequency coating chatter: the SiNx thin film is not perfectly
 *      smooth, so we add a low-amplitude noise term for specular richness.
 *
 * colorSpace = NoColorSpace: this is tangent-space vector data; sRGB-decoding
 * would destroy the normal encoding.
 *
 * Returns THREE.CanvasTexture (per project convention) — the wider
 * THREE.DataTexture | THREE.CanvasTexture signature in callers is satisfied
 * because CanvasTexture is a concrete subtype.
 */
export function getSolarCellAntiReflective(width = 512, height = 512): THREE.CanvasTexture {
  // Dimension-parameterised, matching getCarbonFiberTwill (333) and
  // getKaptonBrushedAnisotropic (1039): a single fixed key served a
  // 512x512 call to every later caller, so getSolarCellAntiReflective(1024)
  // silently returned the 512x512 canvas wrapped in a fresh texture.
  const cacheKey = `solar-cell-anti-reflective-${width}x${height}`;
  if (textureCache.has(cacheKey)) return textureCache.get(cacheKey)!;

  const w = width;
  const h = height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const img = ctx.createImageData(w, h);
  const d = img.data;

  // Cell layout: must match getSolarCellTexture (4 cols x 8 rows)
  const cellCols = 4;
  const cellRows = 8;
  const cellW = w / cellCols;
  const cellH = h / cellRows;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;

      // (1) Micro-pyramid relief: each GaAs cell is textured with a regular
      // pyramid pattern. Approximate with a periodic signed-distance field
      // aligned to the cell grid — the slope of each pyramid facet tilts the
      // normal slightly along X and Y.
      const lx = x % cellW;
      const ly = y % cellH;
      // Period = half the cell so we get two pyramid facets per cell width.
      const period = Math.max(8, Math.min(cellW, cellH) * 0.5);
      const px = (lx / period) * Math.PI * 2;
      const py = (ly / period) * Math.PI * 2;
      // Signed slope of the sawtooth/pyramid surface, normalised to ~[-1,1]
      let nx = Math.sin(px) * 0.18;
      let ny = Math.sin(py) * 0.18;

      // (2) High-frequency SiNx coating chatter — low-amplitude so the base
      // normal stays near (128, 128, 255).
      const n1 = Math.sin(x * 0.51 + y * 0.27) * 0.05;
      const n2 = Math.cos(x * 1.13 - y * 0.71) * 0.04;
      const n3 = Math.sin((x + y) * 0.19) * 0.03;
      nx += n1 + n2 * 0.5;
      ny += n3 - n1 * 0.5;

      // Normalise to a unit vector with z dominant — keeps the packed B
      // channel near 255 so the surface reads as "mostly flat" with subtle
      // AR-coating micro-bumps rather than a deeply faceted surface.
      const len = Math.hypot(nx, ny, 1) || 1;
      nx /= len;
      ny /= len;
      const nz = 1 / len;

      // Pack to 0..255 with the standard (-1..1 -> 0..1 -> 0..255) encoding.
      d[i] = (nx * 0.5 + 0.5) * 255;
      d[i + 1] = (ny * 0.5 + 0.5) * 255;
      d[i + 2] = (nz * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // tangent-space vector data — never sRGB
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}
