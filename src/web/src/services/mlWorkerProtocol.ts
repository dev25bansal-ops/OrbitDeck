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

/**
 * The 26-dim vector is 18 real features + an 8-dim zero pad.
 * `train_on_real_data.py` emits `np.zeros((n, 26))` and appends `0.0` for the
 * pad; the scaler confirms it — `featureScales[18..25] === 1.0` and
 * `featureMeans[18..25] === 0.0` in mlTrainedModelsMetadata.json.
 */
export const REAL_FEATURE_COUNT = 18;
export const PAD_FEATURE_COUNT = MAX_FEATURES - REAL_FEATURE_COUNT;

/** The probe's "obviously anomalous" level. Kept in one place so the worker's
 *  probe and any test of it cannot drift. */
export const PROBE_ANOMALY_LEVEL = 10;

/**
 * Build the 2-row label-domain probe (all-normal, all-anomalous) through the
 * SAME 18-real + 8-zero-pad contract used in production.
 *
 * The previous probe filled all 26 dims with 10, which pushed 10s into the
 * eight padding dimensions — a distribution shift the model never saw during
 * training, and enough to make an all-inlier response ambiguous.
 */
export function buildProbeRows(): Float32Array {
  const rows = new Float32Array(2 * MAX_FEATURES);
  for (let d = 0; d < REAL_FEATURE_COUNT; d++) rows[MAX_FEATURES + d] = PROBE_ANOMALY_LEVEL;
  return rows;
}

/**
 * Only the four bundled detectors may be loaded by the worker.
 * The filename class is deliberately strict (no whitespace, no traversal, no
 * query/fragment, no leading dot) so a caller cannot smuggle a different
 * resource past the allowlist.
 *
 * Subpath-portable (vite `base: './'`): the accepted prefixes are the
 * root-relative `/models/onnx/` and any root-absolute deploy prefix —
 * `/demo/models/onnx/...`, `/a/b/models/onnx/...`, HF Spaces
 * `/spaces/<user>/<space>/models/onnx/...`. Every prefix segment is
 * `[^/%\s\\?#\x00-\x1F\x7F\u0085]`-shaped and may not start with `.`, so encoded traversal
 * (`%2e%2e`), dot segments and empty segments stay refused, while no
 * depth limit is imposed on the mount. The segment class also excludes
 * `\`, `?` and `#`: the worker resolves the handed pathname with
 * `new URL(url, workerUrl)`, which treats `\` as `/` (`/\evil.com/...`
 * resolves cross-origin), `?` as the query start and `#` as the fragment
 * start — all three would smuggle a different resource (or origin) past
 * the allowlist while still matching the `models/onnx/` tail. The
 * `models/onnx/` filename tail is what confines the load to the bundled
 * detectors. Anything else (absolute URLs, doubled slashes, `../`,
 * scheme-relative `//...`) is still refused. A relative
 * `./models/onnx/...` is refused on purpose: resolved inside the worker
 * it would land under the worker chunk's `assets/` directory, not the
 * document-rooted models path — the service resolves against
 * `document.baseURI` and hands over the pathname instead.
 *
 * Percent-encoded mounts: `URL.pathname` is percent-encoded, so a mount
 * whose segment contains a non-ASCII or space character arrives here as
 * `/caf%C3%A9/models/onnx/...` / `/my%20app/models/onnx/...` — produced by
 * the service, refused by the `%` exclusion above, and the detectors fell
 * back to z-score silently. `isExpectedModelUrl` therefore ALSO accepts a
 * `%`-shaped segment when decoding it (per segment, never the whole path:
 * a decoded `%2F` must not become a separator) yields a segment that
 * passes the plain class on every character that changes URL meaning —
 * no `/`, `\`, `%`, `?`, `#` or dot-segment — and refuses malformed
 * escapes (`%zz`, trailing `%`) instead of throwing. A decoded SPACE
 * (`%20`) is admitted: it cannot change the resource's identity (`new
 * URL` re-encodes it to `%20` on resolution) and `URL.pathname` is
 * exactly how a space-bearing mount segment arrives. Malformed input is
 * refused, never an exception: this gate is a validator.
 */
export const MODEL_URL_PATTERN = /^(?:\/|\/(?:(?!\.)[^/%\s\\?#\x00-\x1F\x7F\u0085]+\/)+)models\/onnx\/(?!\.)[A-Za-z0-9._-]+\.onnx$/;

/**
 * One decoded mount segment. Every character that changes URL meaning is
 * refused — `/`, `\`, `%`, `?`, `#`, C0 controls and DEL (`\x00-\x1F\x7F`),
 * and every Unicode whitespace OTHER than the space the `%20` produced
 * (the `\s` set minus U+0020: ` \u0085  -
 *    　﻿`, plus `\t\n\v\f\r` already inside the
 * C0 range) — and a leading dot — while the space itself is admitted
 * (see above). Denying only `\t\n\v\f\r` let decoded `%00`/`%1F`/`%7F`/
 * `%C2%A0`/`%C2%85`/`%E2%80%A8` pass while the literal NBSP/`\s` spellings
 * were refused by plain `\s`, breaking decode equivalence. The literal
 * C0/DEL/NEL spellings were NOT refused by plain `\s` (they are not
 * whitespace) and passed the raw segment classes until they were added
 * there too — both plain classes (MODEL_URL_PATTERN and the non-`%`
 * branch of isExpectedModelUrl) now exclude `\x00-\x1F\x7F\u0085`
 * alongside `\s`, matching DECODED_SEGMENT_PATTERN. Literal whitespace
 * in the RAW string stays refused by the pattern's `\s` exclusion; only
 * the percent-encoded spelling decodes to it, once, here.
 */
const DECODED_SEGMENT_PATTERN = /^(?!\.)[^/%\\?#\x00-\x1F\x7F\u00A0\u0085\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/;

/**
 * A segment carrying `%` is accepted only if every escape decodes cleanly
 * and the decoded segment re-passes the plain class — so `%C3%A9` (é) and
 * `%20` (space: the raw class forbids literal whitespace but admits it
 * encoded) pass, while `%2F`/`%5C` (encoded separators), `%25` (encoded
 * `%` — double-encoding), `%2E%2E` (dot segment) and malformed escapes
 * (`%zz`, trailing `%`, lone invalid UTF-8) refuse. A decoded segment
 * that still contains `%` (double-encoded) fails the class, so
 * decode-once is the only decoding this gate ever applies.
 */
function isEncodedSegmentAcceptable(segment: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return false; // malformed percent-escape — refuse, never throw (validator contract)
  }
  return decoded !== segment && DECODED_SEGMENT_PATTERN.test(decoded);
}

export function isExpectedModelUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  if (MODEL_URL_PATTERN.test(url)) return true;
  // Percent-encoded mount segments (see MODEL_URL_PATTERN). The fast path
  // above covers every mount that needs no decoding; this path accepts a
  // `%`-bearing PREFIX segment only when decoding it (per segment, never
  // the whole path — a decoded `%2F` must not become a separator) yields
  // a segment passing the plain class, and the RAW tail is exactly
  // `models/onnx/<file>` with a pattern-clean filename. The rebuilt path
  // is deliberately NOT re-run through MODEL_URL_PATTERN: a decoded `%20`
  // space would fail its `\s` exclusion even though the encoded spelling
  // is unambiguous and `new URL` re-encodes it on resolution.
  const segments = url.split('/');
  if (
    segments.length < 4 ||
    segments[0] !== '' ||
    segments.slice(1).some((s) => s.length === 0)
  ) return false;
  const [modelsSeg, onnxSeg, fileSeg] = segments.slice(-3);
  if (modelsSeg !== 'models' || onnxSeg !== 'onnx') return false;
  if (!/^(?!\.)[A-Za-z0-9._-]+\.onnx$/.test(fileSeg)) return false;
  const prefix = segments.slice(1, -3);
  return prefix.every((seg) =>
    seg.includes('%')
      ? isEncodedSegmentAcceptable(seg)
      : /^(?!\.)[^/%\s\\?#\x00-\x1F\x7F\u0085]+$/.test(seg),
  );
}

/**
 * Worker-side input gate. The main thread only ever builds URLs from a
 * hardcoded map, but the worker is a separate trust boundary: assert both the
 * URL shape and the exact feature dimensionality before touching ORT, so a
 * wrong-shaped vector fails loudly instead of being silently misread.
 *
 * AUDIT P2: the previous check read only `.length` — any length-26 container
 * passed (a `Float64Array`, a typed-array VIEW of 52 bytes, an array of 26
 * leftover object references), and `new Float32Array(features)` in `runOne`
 * would then coerce the OTHERS into 0 silently, producing a validly-shaped,
 * entirely-wrong model input. The wire type is `Float32Array`, so require it,
 * and require every element be a real finite number — an infected element
 * (NaN from a detached buffer, Infinity from a corrupted service) must fail at
 * the boundary, not become the model's answer.
 */
export function assertInferenceInput(modelUrl: unknown, features: unknown): void {
  if (!isExpectedModelUrl(modelUrl)) {
    throw new Error(`worker: refusing unexpected model URL ${JSON.stringify(modelUrl)}`);
  }
  if (!(features instanceof Float32Array)) {
    throw new Error(
      `worker: feature vector must be a Float32Array of length ${MAX_FEATURES}, got ${Array.isArray(features) ? 'Array' : typeof features}`,
    );
  }
  if (features.length !== MAX_FEATURES) {
    throw new Error(`worker: feature vector has ${features.length} dims, expected exactly MAX_FEATURES=${MAX_FEATURES}`);
  }
  for (let i = 0; i < features.length; i += 1) {
    const v = features[i]!;
    if (!Number.isFinite(v)) {
      throw new Error(
        `worker: feature vector element [${i}] is not a finite number (${String(v)}) — refusing to run inference on corrupted input`,
      );
    }
  }
}

/**
 * AUDIT P2: structural validation for a message arriving at the worker's
 * `onmessage`. The type system states every request carries
 * `{type, id: number, ...}`, but postMessage data is untyped at runtime: a
 * message with `id: '7'` (e.g. a JSON round-trip from a dev harness) would
 * correlate against `undefined` and leave the main thread's bookkeeper waiting
 * on a gap in its id sequence. Returns null for a malformed message so the
 * worker can drop it silently instead of replying to an id that was never
 * allocated; otherwise returns the validated request unchanged.
 */
export function validateWorkerProtocolRequest(payload: unknown): WorkerProtocolRequest | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.id !== 'number' || !Number.isFinite(obj.id)) return null;
  if (obj.type !== 'init' && obj.type !== 'run' && obj.type !== 'batch') return null;
  return payload as WorkerProtocolRequest;
}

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

/**
 * True only when the probe actually discriminated the label encoding.
 *
 * `ambiguous-all-inlier` means both probe rows came back inlier, so the graph
 * may be 0/1 OR -1/+1 and the two readings disagree on every real anomaly.
 * Treating it as -1/+1 (the old default) silently classified label 1 — a REAL
 * anomaly under a 0/1 graph — as nominal, with no fallback and no note.
 */
export function isLabelDomainResolved(domain: LabelDomain): boolean {
  return domain === 'zero-one' || domain === 'minus-one-plus-one';
}

/** WEB-B17 (a): map a raw ONNX label to isAnomaly given the empirically detected domain. */
export function isAnomalyFromLabel(label: number, domain: LabelDomain): boolean {
  switch (domain) {
    case 'zero-one':
      return label === 1;
    case 'minus-one-plus-one':
      return label === -1;
    case 'ambiguous-all-inlier':
      // Refuse to guess. The caller must fall back to the statistical detector
      // rather than report a confidently-wrong verdict.
      throw new Error(
        `isAnomalyFromLabel: label domain is ambiguous (both probes inlier); refusing to guess -1/+1`,
      );
    default:
      // 'unknown' — the probe never produced usable labels. Legacy assumption
      // (skl2onnx documents -1/+1); the service still falls back on a note.
      return label === -1;
  }
}
