/**
 * Off-main-thread generator for the 1024×1024 Kapton brushed-anisotropic
 * albedo (B-09). The per-pixel loop runs ~1M iterations of Math.sin/cos,
 * which previously blocked the main thread for ~80–150ms.
 *
 * Protocol: parent sends { id, type: 'kapton_brushed_anisotropic' }; worker
 * fills the ImageData via OffscreenCanvas and posts back an ImageBitmap
 * (transferable, zero-copy).
 */
/// <reference lib="webworker" />

type RequestMessage = {
  id: number;
  type: 'kapton_brushed_anisotropic';
  width: number;
  height: number;
};

type ResponseMessage =
  | { id: number; ok: true; bitmap: ImageBitmap; width: number; height: number }
  | { id: number; ok: false; error: string };

declare const self: DedicatedWorkerGlobalScope;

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
  // Transfer the bitmap (zero-copy); list the bitmap itself as transferable.
  const transfer: Transferable[] = response.ok ? [response.bitmap] : [];
  (self as unknown as { postMessage: (m: ResponseMessage, t: Transferable[]) => void })
    .postMessage(response, transfer);
});