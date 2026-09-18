/**
 * Main-thread wrapper around the Kapton brushed-anisotropic texture worker.
 *
 * Owns the worker lifecycle (one worker instance per page), the in-flight
 * request map (id -> { resolve, reject }), and the shared promise cache so
 * every caller of getKaptonBrushedAnisotropicInWorker() awaits the same
 * image bitmap instead of spawning duplicate work.
 *
 * Fallback: if the worker fails to load (Safari < 16.4 has no
 * OffscreenCanvas in workers, and some environments lack Worker entirely),
 * the caller in proceduralTextures.ts will fall back
 * to the synchronous _kaptonBrushedAnisotropicSync path. We intentionally
 * do NOT swallow the rejection here so that fallback is observable.
 */
import * as THREE from 'three';

type PendingRequest = {
  resolve: (bitmap: ImageBitmap) => void;
  reject: (err: Error) => void;
};

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pending: Map<number, PendingRequest> = new Map();
let cachedBitmapPromise: Promise<ImageBitmap> | null = null;

/**
 * Spawn the worker once. Vite resolves
 * `new URL('./proceduralTextures.worker.ts', import.meta.url)` at build time
 * via the standard ES-module worker pattern (vite.config.ts already declares
 * `worker: { format: 'es' }`).
 */
function ensureWorker(): Worker {
  if (workerInstance) return workerInstance;
  const worker = new Worker(
    new URL('./proceduralTextures.worker.ts', import.meta.url),
    { type: 'module' }
  );
  worker.addEventListener('message', (event: MessageEvent<unknown>) => {
    const data = event.data as
      | { id: number; ok: true; bitmap: ImageBitmap }
      | { id: number; ok: false; error: string };
    const req = pending.get(data.id);
    if (!req) return;
    pending.delete(data.id);
    if (data.ok) req.resolve(data.bitmap);
    else req.reject(new Error(data.error));
  });
  worker.addEventListener('error', (event) => {
    // Reject every in-flight request; the caller's .catch() will trigger the
    // synchronous fallback in proceduralTextures.ts.
    const err = new Error(event.message || 'proceduralTextures worker error');
    pending.forEach((req) => req.reject(err));
    pending.clear();
  });
  workerInstance = worker;
  return worker;
}

function requestBitmap(width: number, height: number): Promise<ImageBitmap> {
  const worker = ensureWorker();
  const id = nextRequestId++;
  return new Promise<ImageBitmap>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage(
      { id, type: 'kapton_brushed_anisotropic', width, height },
      // No transferable input — the worker owns its own OffscreenCanvas.
      []
    );
  });
}

/**
 * Resolve the 1024×1024 Kapton brushed-anisotropic albedo off the main
 * thread and wrap the returned ImageBitmap in a THREE.CanvasTexture.
 *
 * Idempotent: subsequent calls share the same in-flight or resolved promise
 * so the worker is hit at most once.
 */
export function getKaptonBrushedAnisotropicInWorker(
  width = 1024,
  height = 1024
): Promise<THREE.CanvasTexture> {
  if (cachedBitmapPromise) {
    return cachedBitmapPromise.then((bitmap) => wrapBitmap(bitmap, width, height));
  }
  cachedBitmapPromise = requestBitmap(width, height).catch((err) => {
    // Reset so a later caller can retry (e.g. after the worker module loads
    // lazily on a slow first navigation).
    cachedBitmapPromise = null;
    throw err;
  });
  return cachedBitmapPromise.then((bitmap) => wrapBitmap(bitmap, width, height));
}

function wrapBitmap(bitmap: ImageBitmap, width: number, height: number): THREE.CanvasTexture {
  // THREE.CanvasTexture wraps a Canvas; ImageBitmap is not a Canvas, but
  // recent three.js (r152+) exposes a `image` field that accepts an
  // ImageBitmap-like object. We construct the texture with the bitmap
  // directly; CanvasTexture in three@0.185 reads bitmap-like objects via
  // their width/height and uploads via gl.texImage2D(image).
  const tex = new THREE.CanvasTexture(bitmap as unknown as HTMLCanvasElement);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  // Stash the bitmap so the consumer can read its dimensions if needed.
  (tex as unknown as { __bitmapWidth: number; __bitmapHeight: number }).__bitmapWidth = bitmap.width;
  (tex as unknown as { __bitmapWidth: number; __bitmapHeight: number }).__bitmapHeight = bitmap.height;
  // Force width/height in case the canvas source reports differently.
  if (tex.image) {
    (tex.image as { width: number; height: number }).width = width;
    (tex.image as { height: number }).height = height;
  }
  return tex;
}