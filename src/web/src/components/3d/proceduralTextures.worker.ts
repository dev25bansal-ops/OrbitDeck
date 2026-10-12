/**
 * Off-main-thread generator for the 1024×1024 Kapton brushed-anisotropic
 * albedo (B-09) and for the 1024×512 Earth albedo color-grade + noise
 * composite (D-33). The per-pixel loops (~1M iterations of Math.sin/cos
 * for Kapton; ~525K-pixel desaturate grade plus the 128×128 noise tile
 * and 2×2 tiled multiply pass for Earth) previously blocked the main
 * thread for ~80–150ms each.
 *
 * Protocol: parent sends
 *   { id, type: 'kapton_brushed_anisotropic', width, height }
 *   { id, type: 'earth_albedo_grade', img: ImageData, width, height }
 * the worker builds on OffscreenCanvas and posts back an ImageBitmap or
 * the graded ImageData (both transferable, zero-copy).
 */
/// <reference lib="webworker" />

type RequestMessage =
  | { id: number; type: 'kapton_brushed_anisotropic'; width: number; height: number }
  | { id: number; type: 'earth_albedo_grade'; img: ImageData; width: number; height: number };

type ResponseMessage =
  | { id: number; ok: true; bitmap: ImageBitmap; width: number; height: number }
  | { id: number; ok: true; graded: ImageData; width: number; height: number }
  | { id: number; ok: false; error: string };

declare const self: DedicatedWorkerGlobalScope;

/**
 * mulberry32 — tiny seeded PRNG: 32-bit state, one uniform [0,1) draw per call.
 *
 * K4-31 replaced a per-pixel `Math.random()` in the gold-MLI noise loop with a
 * stream from this generator so the albedo is byte-stable across loads instead
 * of re-rolling on every cache miss. The same defect survived in the Earth
 * albedo grade: its 128x128 noise tile drew 16,384 `Math.random()` values per
 * call, so the worker path and the synchronous fallback produced visibly
 * different terrain mottling for the same input image, and the texture changed
 * on every reload. This is a copy of the module-private generator in
 * proceduralTextures.ts for the same reason that one is private there: the
 * worker bundle must stay dependency-free.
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
 * Fixed seed for the Earth albedo terrain mottling. It MUST match
 * EARTH_NOISE_SEED in proceduralTextures.earth.ts byte for byte, or the worker
 * path and the fallback it exists to mirror will disagree — which is the whole
 * point of the D-33 split. Changing it is a deliberate art change, not a
 * per-load value.
 */
const EARTH_NOISE_SEED = 0x2545f491;

/**
 * Synchronous paint of the diagonal brushed streaks + crinkles onto an
 * existing ImageData buffer. Mirrors the body of
 * _kaptonBrushedAnisotropicSync's per-pixel section exactly so the worker
 * and fallback paths produce bit-identical output.
 */
function paintBrushedStreaks(img: ImageData, width: number, height: number): void {
  const d = img.data;
  const streakPeriod = 4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const across = x - y;
      const streakPhase = (across / streakPeriod) * Math.PI * 2;
      const envelope = 0.55 + 0.45 * Math.sin((x + y) * 0.013);
      const streak = Math.sin(streakPhase) * 22 * envelope;
      const along = (x + y) * 0.07;
      const crinkle = (Math.sin(along) + Math.cos(along * 1.7)) * 6;
      const n = streak + crinkle;
      d[i] = Math.min(255, Math.max(0, d[i] + n));
      d[i + 1] = Math.min(255, Math.max(0, d[i + 1] + n * 0.82));
      d[i + 2] = Math.min(255, Math.max(0, d[i + 2] + n * 0.30));
    }
  }
}

async function handleKaptonBrushedAnisotropic(
  msg: RequestMessage
): Promise<ImageBitmap> {
  const { width, height } = msg;
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('OffscreenCanvas unavailable');
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');

  // Base diagonal gradient — same stops as the sync path so the worker output
  // matches byte-for-byte (modulo any per-pixel randomness, which there is
  // none of in the brush section).
  const base = ctx.createLinearGradient(0, 0, width, height);
  base.addColorStop(0, '#b45309');
  base.addColorStop(0.25, '#d97706');
  base.addColorStop(0.5, '#fbbf24');
  base.addColorStop(0.75, '#d97706');
  base.addColorStop(1, '#92400e');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);

  // Quilted pillow grid + grounding pin
  const grid = 128;
  for (let x = 0; x < width; x += grid) {
    for (let y = 0; y < height; y += grid) {
      const cx = x + grid / 2;
      const cy = y + grid / 2;
      const puff = ctx.createRadialGradient(cx, cy, 6, cx, cy, grid * 0.7);
      puff.addColorStop(0, 'rgba(254, 243, 199, 0.32)');
      puff.addColorStop(0.5, 'rgba(245, 158, 11, 0.08)');
      puff.addColorStop(1, 'rgba(120, 53, 15, 0.45)');
      ctx.fillStyle = puff;
      ctx.fillRect(x, y, grid, grid);
      ctx.fillStyle = 'rgba(254, 215, 170, 0.7)';
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Seam tape strips
  ctx.strokeStyle = 'rgba(253, 230, 138, 0.55)';
  ctx.lineWidth = 3;
  for (let x = 0; x <= width; x += grid) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
  }
  for (let y = 0; y <= height; y += grid) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
  }

  // Hot path: the per-pixel streak + crinkle loop. Read-modify-write the
  // existing canvas pixels; ~1M iterations of Math.sin/cos on 1024².
  const img = ctx.getImageData(0, 0, width, height);
  paintBrushedStreaks(img, width, height);
  ctx.putImageData(img, 0, 0);

  // Transfer the bitmap back to the main thread for THREE.CanvasTexture
  // wrapping. createImageBitmap on an OffscreenCanvas is the standard
  // postMessage-transfer pattern; ownership moves to the receiver.
  return createImageBitmap(canvas);
}

/**
 * D-33: off-main-thread Earth albedo color grade + noise composite.
 * Mirrors the synchronous main-thread block (proceduralTextures.ts
 * getEarthTexture) exactly so the two paths produce the same output:
 *  1. desaturate 45% toward luminance + shade S-curve, in place;
 *  2. 128×128 random grey noise tile;
 *  3. 2×2 tiled 'multiply' pass at 0.18 alpha over the graded pixels.
 * The incoming `img.data.buffer` was transferred here; the graded result
 * is transferred back as a fresh ImageData buffer.
 */
export function handleEarthAlbedoGrade(
  img: ImageData,
  width: number,
  height: number
): ImageData {
  // W59: this path had NO capability guard, while the Kapton handler above
  // starts with `typeof OffscreenCanvas === 'undefined'`. On a host without it
  // (older Safari / Firefox) the bare `new OffscreenCanvas(...)` threw a
  // ReferenceError whose MESSAGE ("OffscreenCanvas is not defined") leaked an
  // implementation detail into the worker's error response, instead of the
  // actionable "OffscreenCanvas unavailable" the sibling path reports. Both
  // still reject and both still trigger the main-thread fallback, so this was
  // a diagnostics-consistency defect rather than a crash — but the worker's
  // error string is what the client's reject() carries, so it must mean the
  // same thing on both paths.
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('OffscreenCanvas unavailable');
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');

  // 1. Grade pixels in place — same math as the sync path.
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // desaturate 45%: mix each channel toward luminance
    const nr = lum + (r - lum) * 0.55;
    const ng = lum + (g - lum) * 0.55;
    const nb = lum + (b - lum) * 0.55;
    // deepen oceans/vegetation slightly (S-curve toward shadow)
    const shade = lum / 255;
    const deepen = 0.88 + 0.12 * shade; // brights stay, darks deepen
    d[i] = Math.max(0, Math.min(255, nr * deepen));
    d[i + 1] = Math.max(0, Math.min(255, ng * deepen));
    d[i + 2] = Math.max(0, Math.min(255, nb * deepen));
  }
  ctx.putImageData(img, 0, 0);

  // 2. Noise tile — same construction as the sync path (the "four noise
  //    tiles" the defect register cites are this tile drawn 4× in step 3).
  const noiseSize = 128;
  const noise = new OffscreenCanvas(noiseSize, noiseSize);
  const nctx = noise.getContext('2d');
  if (!nctx) throw new Error('OffscreenCanvas 2d context unavailable');
  const nimg = nctx.createImageData(noiseSize, noiseSize);
  const noiseRand = mulberry32(EARTH_NOISE_SEED);
  for (let i = 0; i < nimg.data.length; i += 4) {
    const v = 200 + Math.floor(noiseRand() * 55); // 200..255 grey
    nimg.data[i] = v; nimg.data[i + 1] = v; nimg.data[i + 2] = v; nimg.data[i + 3] = 255;
  }
  nctx.putImageData(nimg, 0, 0);

  // 3. Multiply pass — draw the noise tile scaled up in a 2x2 grid.
  ctx.globalAlpha = 0.18;
  ctx.globalCompositeOperation = 'multiply';
  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      ctx.drawImage(noise, tx * width / 2, ty * height / 2, width / 2, height / 2);
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  return ctx.getImageData(0, 0, width, height);
}

self.addEventListener('message', async (event: MessageEvent<RequestMessage>) => {
  const msg = event.data;
  let response: ResponseMessage;
  try {
    if (msg.type === 'kapton_brushed_anisotropic') {
      const bitmap = await handleKaptonBrushedAnisotropic(msg);
      response = {
        id: msg.id,
        ok: true,
        bitmap,
        width: msg.width,
        height: msg.height,
      };
    } else if (msg.type === 'earth_albedo_grade') {
      const graded = handleEarthAlbedoGrade(msg.img, msg.width, msg.height);
      response = {
        id: msg.id,
        ok: true,
        graded,
        width: msg.width,
        height: msg.height,
      };
    } else {
      response = { id: (msg as { id: number }).id, ok: false, error: `unknown type ${(msg as { type: string }).type}` };
    }
  } catch (err) {
    response = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  // Transfer the payload back (zero-copy): the Kapton bitmap itself, or the
  // graded ImageData's buffer. Ownership moves to the receiver.
  let transfer: Transferable[] = [];
  if (response.ok && 'bitmap' in response) {
    transfer = [response.bitmap];
  } else if (response.ok && 'graded' in response) {
    transfer = [response.graded.data.buffer as ArrayBuffer];
  }
  (self as unknown as { postMessage: (m: ResponseMessage, t: Transferable[]) => void })
    .postMessage(response, transfer);
});