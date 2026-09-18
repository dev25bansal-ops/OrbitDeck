/**
 * PERF-02 (2026-09-13): the message protocol shared between the main-thread
 * MLAnomalyDetectorService and mlInference.worker.ts — the ONLY module in the app
 * allowed to import onnxruntime-web.
 *
 * Extracted as a pure, dependency-free module so:
 *   - the worker can import the protocol types, the label-domain helpers and the
 *     MAX_FEATURES probe constant WITHOUT dragging the service module (and its
 *     ~94 KB metadata JSON import + singleton) into the worker chunk;
 *   - the id/timeout bookkeeping stays unit-testable under jsdom, which has no
 *     Worker and therefore never exercises the live path.
 *
 * Protocol (module worker; `worker: { format: 'es' }` is set in vite.config.ts):
 *   main → worker : { type: 'init',  id, modelUrl }                          — create + probe one session
 *                  | { type: 'run',   id, modelUrl, features }               — one inference
 *                  | { type: 'batch', id, requests: [{modelUrl, features}] } — N inferences, ONE round-trip
 *   worker → main : { type: 'sessionInfo', id, info }     — init result (label domain + score-sample contract)
 *                  | { type: 'result',      id, outputs }  — run result (plain-object tensors, clone-safe)
 *                  | { type: 'batchResult', id, results }  — per-request results (ok | error preserved per item)
 *                  | { type: 'error',       id, message }
 *
 * History: W59 introduced the worker as a jank fix but kept a main-thread ONNX
 * fallback; the main-thread dynamic import of onnxruntime-web forced the bundler to
 * emit a SECOND, duplicate ORT bundle (the two module graphs could not share chunks).
 * PERF-02 removes the main-thread runtime entirely — inference is worker-only, and
 * the fallback is the statistical (z-score) detector.
 */

// Feature vector contract — must mirror models/ml/train_on_real_data.py featurize()
// [value, lags x5 (1,2,3,5,10), diffs x4 (1,2,3,5), roll20 mean/std/min/max/range, roll60 mean/std, roll20 median, zeros pad]
export const MAX_FEATURES = 26;

/** Worker → main response payload for one tensor output (plain object, clone-safe). */
export type WorkerOutputTensor = { data: ArrayLike<number> | BigInt64Array; dims?: number[] };

/** One subsystem inference inside a PERF-02 batch request. */
export type WorkerBatchItem = { modelUrl: string; features: Float32Array };

/** Main → worker request bodies; the bookkeeper attaches the correlating `id`. */
export type WorkerInitRequest = { type: 'init'; modelUrl: string };
export type WorkerRunRequest = { type: 'run'; modelUrl: string; features: Float32Array };
export type WorkerBatchRequest = { type: 'batch'; requests: WorkerBatchItem[] };
export type WorkerRequestBody = WorkerInitRequest | WorkerRunRequest | WorkerBatchRequest;

/** Main → worker requests, correlated by the monotonically increasing `id`. */
export type WorkerProtocolRequest = WorkerRequestBody & { id: number };

/**
 * WEB-B17 (a): init result — the empirically detected label domain of the loaded
 * graph (the probe runs inside the worker immediately after session creation) and
 * whether the graph exposes the 'score_samples' output.
 */
export type WorkerSessionInfo = {
  modelUrl: string;
  labelDomain: LabelDomain;
  hasScoreSamples: boolean;
};

/** PERF-02 batch result entry: per-request success or failure, never sinking the others. */
export type WorkerBatchItemResult =
  | { ok: true; outputs: Record<string, WorkerOutputTensor> }
  | { ok: false; message: string };

/** Worker → main responses, correlated by `id`. */
export type WorkerProtocolResponse =
  | { type: 'sessionInfo'; id: number; info: WorkerSessionInfo }
  | { type: 'result'; id: number; outputs: Record<string, WorkerOutputTensor> }
  | { type: 'batchResult'; id: number; results: WorkerBatchItemResult[] }
  | { type: 'error'; id: number; message: string };

/** Sentinel rejection for a call that outlived its timeout guard. */
export class WorkerCallTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`mlInference worker call timed out after ${timeoutMs}ms`);
    this.name = 'WorkerCallTimeoutError';
  }
}

interface PendingWorkerCall {
  resolve: (resp: WorkerProtocolResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Id/timeout bookkeeping for the inference-worker promise map, extracted as a pure
 * (Worker-free) helper so the message protocol is unit-testable under jsdom, which has
 * no Worker and therefore never exercises the live path.
 */
export class WorkerCallBookkeeper {
  private pending = new Map<number, PendingWorkerCall>();
  private nextId = 1;

  constructor(
    private readonly timeoutMs: number,
    private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = (fn, ms) => setTimeout(fn, ms),
    private readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void = (h) => clearTimeout(h),
  ) {}

  /**
   * Allocate the next protocol id and register the pending call with its timeout guard.
   * `timeoutMs` overrides the constructor default per call — PERF-02 uses a long guard
   * for 'init' (fetching the ~26.5 MB WASM runtime plus a 0.6–0.8 MB model over a slow
   * network legitimately takes tens of seconds and must NOT kill the worker path) and
   * a short guard for steady-state 'run'/'batch' inference.
   */
  begin(req: WorkerRequestBody, timeoutMs: number = this.timeoutMs): {
    request: WorkerProtocolRequest;
    promise: Promise<WorkerProtocolResponse>;
  } {
    const id = this.nextId++;
    const request = { ...req, id } as WorkerProtocolRequest;
    const promise = new Promise<WorkerProtocolResponse>((resolve, reject) => {
      const timer = this.setTimer(() => {
        this.pending.delete(id);
        reject(new WorkerCallTimeoutError(timeoutMs));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
    return { request, promise };
  }

  /** Route a worker response to its pending call. Returns false for unknown/late ids. */
  handleResponse(resp: WorkerProtocolResponse): boolean {
    const call = this.pending.get(resp.id);
    if (!call) return false;
    this.pending.delete(resp.id);
    this.clearTimer(call.timer);
    if (resp.type === 'error') call.reject(new Error(resp.message));
    else call.resolve(resp); // 'result' | 'sessionInfo' | 'batchResult'
    return true;
  }

  /** Reject every pending call (worker crashed or destroyed); ids are never reused. */
  failAll(err: Error): void {
    for (const [id, call] of this.pending) {
      this.pending.delete(id);
      this.clearTimer(call.timer);
      call.reject(err);
    }
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}

// ─── WEB-B17 (a): empirical label domain ──────────────────────────────────────
// (Moved here from the service so the worker can run the load-time probe itself —
// the main thread no longer holds an ORT session to probe.)

/**
 * WEB-B17 (a): empirical label domain detected from ONE probe pass at session load.
 * skl2onnx has emitted both -1/+1 and 0/1 label encodings across versions, so the domain
 * is decided from observed labels instead of assumed.
 */
export type LabelDomain =
  | 'minus-one-plus-one' // sklearn predict() convention: -1 = anomaly, 1 = inlier
  | 'zero-one' // binarized convention: 1 = anomaly, 0 = inlier
  | 'ambiguous-all-inlier' // probe saw only label 1 (⊆ both domains) — falls back to legacy -1 semantics
  | 'unknown'; // probe failed or saw unexpected labels

/**
 * WEB-B17 (a): pure decision over observed probe labels.
 * - contains 0 → 'zero-one' (a -1/+1 encoder never emits 0)
 * - else contains -1 → 'minus-one-plus-one'
 * - else all labels are 1 → ambiguous (⊆ both domains) → caller uses legacy semantics
 */
export function resolveLabelDomain(labels: number[]): LabelDomain {
  const uniq = Array.from(new Set(labels.filter(v => Number.isFinite(v))));
  if (uniq.length === 0) return 'unknown';
  if (uniq.some(v => v === 0)) return 'zero-one';
  if (uniq.some(v => v === -1)) return 'minus-one-plus-one';
  if (uniq.every(v => v === 1)) return 'ambiguous-all-inlier';
  return 'unknown';
}

/** WEB-B17 (a): map a raw ONNX label to isAnomaly given the empirically detected domain. */
export function isAnomalyFromLabel(label: number, domain: LabelDomain): boolean {
  switch (domain) {
    case 'zero-one':
      return label === 1;
    case 'minus-one-plus-one':
      return label === -1;
    default:
      // 'unknown' / 'ambiguous-all-inlier' → legacy assumption (skl2onnx documented -1/+1)
      return label === -1;
  }
}
