/**
 * Main-thread wrapper around the Kapton brushed-anisotropic texture worker.
 *
 * Owns the worker lifecycle (one worker instance per page), the in-flight
 * request map (id -> { resolve, reject }), and the size-keyed promise cache
 * so every caller of getKaptonBrushedAnisotropicInWorker() asking for the
 * SAME width x height awaits one image bitmap instead of spawning duplicate
 * work. Callers asking for a DIFFERENT size get their own bitmap (K4-07) —
 * the cache is keyed `${width}x${height}`, not a single shared slot.
 *
 * Fallback: if the worker fails to load (Safari < 16.4 has no
 * OffscreenCanvas in workers, and some environments lack Worker entirely),
 * the caller in proceduralTextures.ts will fall back
 * to the synchronous _kaptonBrushedAnisotropicSync path. We intentionally
 * do NOT swallow the rejection here so that fallback is observable.
 */
import * as THREE from 'three';

type PendingRequest = {
  resolve: (value: ImageBitmap | ImageData) => void;
  reject: (err: Error) => void;
};

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pending: Map<number, PendingRequest> = new Map();
/** Per-request reply timers (Wave 52, audit 1.2): a worker that stops
 *  replying must not leave promises pending forever. */
const REQUEST_TIMEOUT_MS = 5000;
const timeouts: Map<number, ReturnType<typeof setTimeout>> = new Map();
const cachedBitmapPromises = new Map<string, Promise<ImageBitmap>>();

/**
 * Reject every in-flight request and drop the dead/failed worker so the next
 * ensureWorker() buildS a fresh one (Wave 52, audit 1.1: the error handler
 * used to leave workerInstance set, poisoning every later off-thread request
 * — postMessage on a dead worker is a silent no-op and the sync fallback
 * could never fire).
 */
function failWorker(err: Error): void {
  pending.forEach((req) => req.reject(err));
  pending.clear();
  timeouts.forEach((t) => clearTimeout(t));
  timeouts.clear();
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      /* already dead */
    }
    workerInstance = null;
  }
}
/** Every resolved ImageBitmap the cache still hands out, keyed `${w}x${h}`.
 *  Tracked so each can be `.close()`d — ImageBitmaps hold GPU-backed memory
 *  that GC does not reclaim promptly (A16-H1). A Set, not a single slot: the
 *  cache is dimension-keyed, so more than one bitmap can be live at once.
 *  Iteration order is insertion order, so the earliest (oldest) bitmap is
 *  released first when the cache has to drop one. */
const resolvedBitmaps = new Set<ImageBitmap>();

/**
 * Track a freshly resolved bitmap so it can be released on reset.
 * `ImageBitmap.close()` is only safe while no live THREE texture still samples
 * the bitmap; we only drop them after `__resetKaptonWorkerCache()` (tests /
 * teardown), by which point the caller has dropped its wrapper texture.
 */
function setResolvedBitmap(next: ImageBitmap): void {
  resolvedBitmaps.add(next);
}

/** Test/dev helper: forget the cached bitmap (closing it), tear down the
 *  worker and forget the shared promise so the next call starts from a clean
 *  slate. Mirrors `__resetGpuCapabilities()`. */
export function __resetKaptonWorkerCache(): void {
  cachedBitmapPromises.clear();
  for (const bitmap of resolvedBitmaps) {
    try {
      bitmap.close();
    } catch {
      /* ignore */
    }
  }
  resolvedBitmaps.clear();
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      /* ignore */
    }
    workerInstance = null;
  }
  pending.clear();
  timeouts.forEach((t) => clearTimeout(t));
  timeouts.clear();
}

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
      | { id: number; ok: true; bitmap?: ImageBitmap; graded?: ImageData; width?: number; height?: number }
      | { id: number; ok: false; error: string };
    const req = pending.get(data.id);
    if (!req) return;
    pending.delete(data.id);
    const timer = timeouts.get(data.id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timeouts.delete(data.id);
    }
    if (!data.ok) {
      req.reject(new Error(data.error));
      return;
    }
    // Kapton resolves with a bitmap; the D-33 Earth grade with ImageData.
    const value: ImageBitmap | ImageData = data.graded ?? (data.bitmap as ImageBitmap);
    req.resolve(value);
  });
  worker.addEventListener('error', (event) => {
    // Reject every in-flight request AND drop the dead worker (Wave 52,
    // audit 1.1): with workerInstance left set, every later postMessage
    // was a silent no-op and the caller's .catch() fallback never fired.
    failWorker(new Error(event.message || 'proceduralTextures worker error'));
  });
  workerInstance = worker;
  return worker;
}

/**
 * Arm the reply watchdog for a just-queued request (Wave 52, audit 1.2).
 * On timeout the request (and its siblings) reject into the caller's
 * synchronous fallback instead of hanging the texture pipeline forever.
 */
function armRequestTimeout(id: number): void {
  const timer = setTimeout(() => {
    if (!pending.has(id)) return; // settled in the meantime
    failWorker(
      new Error(`proceduralTextures worker request #${id} timed out after ${REQUEST_TIMEOUT_MS}ms`)
    );
  }, REQUEST_TIMEOUT_MS);
  timeouts.set(id, timer);
}

function requestBitmap(width: number, height: number): Promise<ImageBitmap> {
  const worker = ensureWorker();
  const id = nextRequestId++;
  return new Promise<ImageBitmap>((resolve, reject) => {
    pending.set(id, {
      resolve: (value) => resolve(value as ImageBitmap),
      reject,
    });
    armRequestTimeout(id);
    worker.postMessage(
      { id, type: 'kapton_brushed_anisotropic', width, height },
      // No transferable input — the worker owns its own OffscreenCanvas.
      []
    );
  });
}

/**
 * D-33: run the Earth albedo color-grade + noise composite off the main
 * thread. The base canvas pixels are sent as a transferable ImageData
 * (zero-copy — the caller's buffer is detached on send, so the caller must
 * not touch `img` afterwards); the worker grades in place and returns the
 * finished ImageData.
 */
export function requestEarthAlbedoGrade(
  img: ImageData,
  width: number,
  height: number
): Promise<ImageData> {
  const worker = ensureWorker();
  const id = nextRequestId++;
  return new Promise<ImageData>((resolve, reject) => {
    pending.set(id, {
      resolve: (value) => resolve(value as ImageData),
      reject,
    });
    armRequestTimeout(id);
    worker.postMessage(
      { id, type: 'earth_albedo_grade', img, width, height },
      [img.data.buffer as ArrayBuffer]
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
  // Cache is keyed by the requested size, mirroring the caller's own
  // dimension-keyed entry in proceduralTextures.ts. The single-slot cache
  // this replaces served the FIRST size ever requested to every later
  // caller: getKaptonBrushedAnisotropic(512, 512) after the default 1024
  // resolved returned a 1024x1024 bitmap wrapped in a fresh texture and
  // the only signal was a console.warn — a silent resolution mismatch, plus
  // a second worker round-trip and a second GPU-backed ImageBitmap for
  // work that was already done.
  const key = `${width}x${height}`;
  const existing = cachedBitmapPromises.get(key);
  if (existing) {
    return existing.then((bitmap) => wrapBitmap(bitmap, width, height));
  }
  const promise = requestBitmap(width, height)
    .then((bitmap) => {
      setResolvedBitmap(bitmap);
      return bitmap;
    })
    .catch((err) => {
      // Reset so a later caller can retry (e.g. after the worker module loads
      // lazily on a slow first navigation).
      cachedBitmapPromises.delete(key);
      throw err;
    });
  cachedBitmapPromises.set(key, promise);
  return promise.then((bitmap) => wrapBitmap(bitmap, width, height));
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
  // A16-H1 fix: DO NOT assign tex.image.width/height. ImageBitmap exposes
  // `width`/`height` as read-only getters, so the assignment threw a
  // strict-mode TypeError here — every worker resolution rejected, the
  // caller fell into the sync fallback, and the ~1M-iteration loop kept
  // running on the main thread (defeating B-09 entirely). The bitmap the
  // worker returns is built from an OffscreenCanvas sized to (width ×
  // height), so it already carries the correct dimensions; we only verify
  // and warn on mismatch.
  if (bitmap.width !== width || bitmap.height !== height) {
    console.warn(
      `[proceduralTexturesWorker] Kapton bitmap is ${bitmap.width}×${bitmap.height}, requested ${width}×${height}`
    );
  }
  return tex;
}