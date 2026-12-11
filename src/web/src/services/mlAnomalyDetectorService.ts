import mlMetadata from '../data/mlTrainedModelsMetadata.json';
import {
  MAX_FEATURES,
  WorkerCallBookkeeper,
  isAnomalyFromLabel,
  isLabelDomainResolved,
  type LabelDomain,
  type WorkerBatchItem,
  type WorkerOutputTensor,
  type WorkerProtocolResponse,
  type WorkerRequestBody,
  type WorkerSessionInfo,
} from './mlWorkerProtocol';

export {
  MAX_FEATURES,
  resolveLabelDomain,
  isAnomalyFromLabel,
  isLabelDomainResolved,
  WorkerCallBookkeeper,
  WorkerCallTimeoutError,
} from './mlWorkerProtocol';
export type {
  LabelDomain,
  WorkerOutputTensor,
  WorkerProtocolRequest,
  WorkerProtocolResponse,
  WorkerBatchItem,
  WorkerBatchItemResult,
  WorkerSessionInfo,
} from './mlWorkerProtocol';

export type SubsystemName = 'ADCS' | 'POWER_EPS' | 'THERMAL' | 'SENSOR_SOLAR';

export interface MLInferenceResult {
  subsystem: string;
  isAnomaly: boolean;
  anomalyScore: number; // 0.0 to 1.0 (higher = more anomalous)
  rawDecisionScore: number; // WEB-B17: app anomaly score = -IsolationForest.score_samples when the ONNX 'score_samples' output exists, else -(decision_function) (missing the constant offset_); higher = more anomalous
  confidencePct: number;
  threshold: number; // WEB-B17 (c): metadata threshold in BOTH modes so consumers compare consistently
  featuresEvaluated: number;
  trainingSamples: number;
  modelType: string;
  inferenceMode: 'onnx-isolation-forest' | 'z-score' | 'unavailable';
  /** MLF-5: channelId of the Telemanom train channel this detector actually models (e.g. 'A-1'), when the metadata exposes it */
  trainedChannelId?: string | null;
  /** MLF-6/WEB-B17: honest-mode note for downstream surfaces (may be rendered verbatim) */
  inferenceNote?: string;
}

export interface ModelStatus {
  subsystem: string;
  mode: 'onnx-isolation-forest' | 'z-score' | 'unavailable';
  modelType: string;
  trainingSamples: number;
  featuresCount: number;
  loaded: boolean;
  /** MLF-5: trained Telemanom channel surfaced so the UI can label it truthfully */
  trainedChannelId?: string | null;
  /** WEB-B17 (b): documented score transform from metadata onnx[subsystem].parityScoreTransform (old schema → null) */
  scoreTransform?: string | null;
}

// Feature vector contract — must mirror models/ml/train_on_real_data.py featurize()
// [value, lags x5 (1,2,3,5,10), diffs x4 (1,2,3,5), roll20 mean/std/min/max/range, roll60 mean/std, roll20 median, zeros pad]
// (MAX_FEATURES itself now lives in mlWorkerProtocol.ts so the worker chunk does not need this module.)

/**
 * MLF-5: channel identity disclaimer. Training used NASA Telemanom channels selected by
 * subsystem PREFIX (see CHANNEL_MAP in train_on_real_data.py), and this service feeds a
 * DIFFERENT physical signal (RW-2 current, bus voltage, ...). The mapping is family-level,
 * not 1:1 — the detector models a Telemanom train channel of the same subsystem family,
 * not the exact RW-2/bus telemetry signal. Surface trainedChannelId so the UI can label it.
 */
export const TRAINED_CHANNEL_DISCLAIMER =
  'Each detector models the first alphabetically-sorted NASA Telemanom train channel of its subsystem family ' +
  '(e.g. A-1 for ADCS), z-normalized with that channel\'s train-split statistics. It does NOT model the exact ' +
  'RW-2 current / bus voltage / node-temperature signals fed by the UI — the channel mapping is family-level, not 1:1 (MLF-5).';

/** MLF-6: modelType string returned by the fallback heuristic so nothing mistakes it for the trained model. */
export const WINDOW_HEURISTIC_MODEL_TYPE = 'Window z-score heuristic (not the trained model)';

// WEB-B17 (b): steepness of the logistic squash used to map raw anomaly scores to a 0..1 display value.
const SCORE_SQUASH_K = 20;

// ─── PERF-02: worker-only inference ────────────────────────────────────────────
//
// W59 introduced the inference worker for steady-state run() calls but kept a
// main-thread onnxruntime-web runtime as the fallback — which (a) forced the
// bundler to emit a SECOND duplicate ort.bundle.min-*.js chunk (the main-thread
// and worker module graphs could not share it), and (b) loaded every session
// TWICE (main thread + worker). PERF-02 removes the main-thread runtime
// entirely: onnxruntime-web is imported ONLY inside mlInference.worker.ts, the
// worker owns the sessions and the WEB-B17 (a) label-domain probe (its result
// rides the 'sessionInfo' response), and the fallback for worker failure is the
// STATISTICAL z-score detector — never WASM on the main thread.

/** W59-derived: steady-state run/batch guard before the call is abandoned. */
const WORKER_CALL_TIMEOUT_MS = 10_000;
/**
 * M5 (A12): consecutive steady-state worker timeouts tolerated before the worker path
 * is PERMANENTLY disabled (sticky), matching the class docstring's promise. A single
 * answered call resets the counter.
 */
const WORKER_CONSECUTIVE_TIMEOUT_LIMIT = 3;
/**
 * PERF-02: 'init' pre-fetches the ~26.5 MB WASM runtime + one 0.6–0.8 MB model —
 * over a slow network that legitimately takes tens of seconds and must NOT kill
 * the worker path, so init gets its own long guard.
 */
const WORKER_INIT_TIMEOUT_MS = 120_000;

/** MLF-3: how the incoming series should be normalized before featurization. */
export interface NormalizationSpec {
  source: 'train-constants' | 'window-fallback';
  /** MLF-5: trained Telemanom channel id (e.g. 'A-1') the constants belong to, when known */
  channelId: string | null;
  mean: number | null;
  std: number | null;
}

function subsystemConfig(metadata: unknown, subsystem: string): Record<string, unknown> | null {
  const root = metadata as Record<string, unknown> | null | undefined;
  if (!root || typeof root !== 'object') return null;
  // Accept either the full metadata root ({ subsystems: {...}, onnx: {...} }) or the
  // subsystems map itself — callers hold both shapes.
  const map = root.subsystems && typeof root.subsystems === 'object' ? root.subsystems : root;
  const cfg = (map as Record<string, unknown>)[subsystem];
  return cfg && typeof cfg === 'object' ? (cfg as Record<string, unknown>) : null;
}

/**
 * MLF-5: the Telemanom channel this detector was actually trained on. The training script
 * records `trainedChannel: [{ channelId, file, rows, sourceRows }, ...]`; the first entry
 * is the first alphabetically-sorted channel of the subsystem family (e.g. 'A-1').
 * Defensive: returns null on the old schema (field absent) or malformed entries.
 */
export function getTrainedChannelId(metadata: unknown, subsystem: string): string | null {
  const cfg = subsystemConfig(metadata, subsystem);
  const tc = cfg?.trainedChannel;
  const first = Array.isArray(tc) ? tc[0] : null;
  const id = first && typeof first === 'object' ? (first as Record<string, unknown>).channelId : null;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * D-06: minimum usable train-time channel std. Normalization divides by `std + 1e-9`
 * (train_on_real_data.py), so a std at or below that epsilon is float noise on a
 * constant-valued training channel — not spread — and dividing by it turns an ordinary
 * engineering-unit deviation into a ~1e9 z-score.
 */
export const MIN_CHANNEL_STD = 1e-9;

/**
 * D-06: the ONE std-usability check, shared by resolveNormalization and buildFeatures so
 * the two sites cannot drift apart again (both previously accepted 1.1102230246251565e-16).
 */
export function isUsableChannelStd(std: unknown): std is number {
  return typeof std === 'number' && Number.isFinite(std) && std >= MIN_CHANNEL_STD;
}

/**
 * MLF-3: resolve train/serve normalization for a detector.
 *
 * Training z-normalized each Telemanom channel with FULL-SERIES constants
 * (train_on_real_data.py: `(series - mean) / (std + 1e-9)`, persisted to
 * `subsystems[name].normalization.channels[channelId] = { mean, std }`). Inference must
 * use those same train-time constants — normalizing over the browser's own 80-sample
 * sliding window put the features in a different space than the IsolationForest was fit on.
 *
 * Defensive: when the metadata does not (yet) carry usable constants (old schema, the
 * trained channel missing from `normalization.channels`, or — D-06 — a channel that was
 * constant throughout training), fall back to window stats — an imperfect approximation is
 * better than NaNs or a 1e9 z-score.
 */
export function resolveNormalization(metadata: unknown, subsystem: string): NormalizationSpec {
  const cfg = subsystemConfig(metadata, subsystem);
  const channelId = getTrainedChannelId(metadata, subsystem);
  const channels = cfg?.normalization as { channels?: Record<string, { mean?: unknown; std?: unknown }> } | undefined;
  const c = channelId && channels && typeof channels.channels === 'object' ? channels.channels[channelId] : null;
  const mean = typeof c?.mean === 'number' && Number.isFinite(c.mean) ? c.mean : null;
  const std = isUsableChannelStd(c?.std) ? c.std : null;
  if (mean !== null && std !== null) {
    return { source: 'train-constants', channelId, mean, std };
  }
  // MLF-3 defensive fallback: usable constants absent → caller z-normalizes over its own window.
  return { source: 'window-fallback', channelId, mean: null, std: null };
}

/**
 * WEB-B17 (b): monotonic logistic squash for DISPLAY only —
 * `1 / (1 + exp(-(score - threshold) * k))` maps score == threshold to 0.5, scores above
 * the threshold toward 1 and below to 0, preserving order. The raw score scale is
 * -score_samples (~[0, 1.1]), not a probability; this squash is a readability transform,
 * NOT a calibration.
 */
export function squashAnomalyScore(rawScore: number, threshold: number, k: number = SCORE_SQUASH_K): number {
  if (!Number.isFinite(rawScore)) return 0;
  const s = 1 / (1 + Math.exp(-(rawScore - threshold) * k));
  return Math.min(1, Math.max(0, s));
}

/**
 * The shape injected via `injectSessionForTests`: a synchronous-style evaluator that
 * maps a feature vector straight to label + score tensors, standing in for the
 * worker round-trip in jsdom (which has no Worker). The old contract (a main-thread
 * ONNX-like session with run()) is gone — the main thread no longer holds any ORT
 * session, so tests inject the decision function itself.
 */
export interface TestEvaluator {
  (features: Float32Array): Record<string, WorkerOutputTensor>;
}

export class MLAnomalyDetectorService {
  private metadataRoot: unknown;
  private metadata: Record<string, any>;
  private modelStatuses: Map<string, ModelStatus> = new Map();
  // WEB-B17 (c): why a subsystem is currently running the heuristic (recorded by
  // noteDegraded). Accessible via getDegradedReason() for UI and diagnostic inspection.
  private degradedReasons: Map<string, string> = new Map();
  // PERF-02: the main thread holds NO ORT sessions anymore — sessions live in the
  // worker. What the main thread keeps per subsystem is the worker's probe report
  // (label domain + score_samples contract) and whether the worker path is live.
  // Note: resultFromOutputs inspects output tensors directly; this tracks probe metadata.
  private labelDomains: Map<string, LabelDomain> = new Map();
  private hasScoreSamples: Map<string, boolean> = new Map();
  /** Subsystems whose worker session was reported live via 'sessionInfo'. */
  private workerLiveModels: Map<string, boolean> = new Map();
  /**
   * PERF-02: in-flight 'init' pre-warms. The UI needs to distinguish "worker still
   * fetching the ~26.5 MB runtime" from "worker failed" while zero sessions are live.
   */
  private pendingInits = 0;
  // MLF-3: normalization spec cache (metadata is static for the page lifetime)
  private normalizationCache: Map<string, NormalizationSpec> = new Map();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  // PERF-02: single lazily-spawned inference worker + its promise bookkeeping. Null
  // when Worker is unavailable (jsdom tests / legacy browsers) → statistical z-score
  // fallback, NEVER main-thread WASM. workerDisabled is sticky: once the worker
  // crashes or times out WORKER_CONSECUTIVE_TIMEOUT_LIMIT times in a row (M5/A12 —
  // any answered call resets the count) it is destroyed and the z-score fallback
  // serves the rest of the session.
  private worker: Worker | null = null;
  private bookkeeper: WorkerCallBookkeeper | null = null;
  private workerDisabled = false;
  private fallbackLogged = false;
  /**
   * M5 (A12): consecutive worker-call timeouts. A successful worker response resets it;
   * hitting WORKER_CONSECUTIVE_TIMEOUT_LIMIT disables the path (sticky) — until now a
   * timing-out worker was only ever abandoned per-tick, contradicting the stickiness
   * promised in the field comment above.
   */
  private consecutiveWorkerTimeouts = 0;
  /** PERF-02: model URL per subsystem the worker (or a test evaluator) serves. */
  private modelUrls: Map<SubsystemName, string> = new Map();
  /** Test-only per-subsystem evaluators standing in for the worker round-trip. */
  private testEvaluators: Map<SubsystemName, TestEvaluator> = new Map();

  // History needed to build lagged feature vectors per subsystem (ONNX path, channel 0)
  private histories: Map<string, number[]> = new Map();
  // MLF-6: window of raw telemetry vectors for the sync fallback heuristic (per subsystem)
  private vectorHistories: Map<string, number[][]> = new Map();
  private static HISTORY_LEN = 80;
  // MLF-6: heuristic needs a minimum window before its stats mean anything
  private static HEURISTIC_WARMUP = 20;

  constructor(metadataRoot: unknown = mlMetadata) {
    this.metadataRoot = metadataRoot;
    this.metadata = ((metadataRoot as any)?.subsystems as Record<string, any>) || {};
  }

  // Initialize: send 'init' pre-warms to the worker for all four subsystem models.
  // The worker fetches the model + WASM runtime and runs the WEB-B17 (a) probe itself;
  // each response ('sessionInfo') reports whether the session is live and the probe
  // outcome. Main thread never instantiates ORT here — there is no main-thread runtime.
  public async initialize(): Promise<ModelStatus[]> {
    if (this.initialized) return Array.from(this.modelStatuses.values());
    if (this.initPromise) { await this.initPromise; return Array.from(this.modelStatuses.values()); }
    this.initPromise = this.doInitialize();
    await this.initPromise;
    return Array.from(this.modelStatuses.values());
  }

  private async doInitialize(): Promise<void> {
    this.initialized = true;
    const subsystems: SubsystemName[] = ['ADCS', 'POWER_EPS', 'THERMAL', 'SENSOR_SOLAR'];
    const fileFor: Record<string, string> = {
      ADCS: 'detector_adcs.onnx',
      POWER_EPS: 'detector_power_eps.onnx',
      THERMAL: 'detector_thermal.onnx',
      SENSOR_SOLAR: 'detector_sensor_solar.onnx',
    };
    // PERF-02: statuses are built from METADATA immediately (so the UI shows an honest
    // 'loading/pending' state), then upgraded per 'sessionInfo' response. Injected test
    // evaluators are treated as live models so tests exercise the ONNX decision path.
    for (const sub of subsystems) {
      const cfg = this.metadata[sub] || {};
      // Subpath-portable (vite `base: './'`): build the URL against the
      // DOCUMENT base and hand the worker the root-absolute pathname.
      // `${BASE_URL}models/onnx/...` ('./models/onnx/...' in production)
      // would resolve against the WORKER SCRIPT's URL
      // (dist/assets/mlInference.worker-*.js — Vite emits worker chunks
      // under assets/), fetching /assets/models/onnx/... → 404 → silent
      // z-score fallback in every production deployment. Resolving here,
      // against document.baseURI, yields '/models/onnx/...' at the root
      // and '/demo/models/onnx/...' (or deeper) under a subpath mount —
      // all accepted by the worker trust gate
      // (mlWorkerProtocol.MODEL_URL_PATTERN).
      const modelUrl = new URL(
        `${import.meta.env.BASE_URL}models/onnx/${fileFor[sub]}`,
        document.baseURI,
      ).pathname;
      this.modelUrls.set(sub, modelUrl);
      const hasTestEvaluator = this.testEvaluators.has(sub);
      const loaded = hasTestEvaluator;
      if (hasTestEvaluator) this.workerLiveModels.set(sub, true);
      this.modelStatuses.set(sub, {
        subsystem: sub,
        mode: loaded ? 'onnx-isolation-forest' : 'z-score',
        modelType: loaded
          ? (cfg.modelType || 'IsolationForest(100 Trees) + StandardScaler (ONNX/WASM)')
          : WINDOW_HEURISTIC_MODEL_TYPE,
        trainingSamples: cfg.trainingSamples || 0,
        featuresCount: cfg.featuresCount || MAX_FEATURES,
        loaded,
        trainedChannelId: getTrainedChannelId(this.metadataRoot, sub), // MLF-5
        scoreTransform: loaded ? this.getOnnxDoc(sub, 'parityScoreTransform') : null,
      });
    }
    // PERF-02: pre-warm the worker's sessions (fire-and-forget). Each 'init' makes the
    // worker fetch the model and compile WASM off the main thread; its 'sessionInfo'
    // response flips that subsystem's status to the honest live/fallback mode. A failed
    // pre-warm leaves the z-score fallback serving that subsystem (logged once).
    for (const sub of subsystems) {
      if (this.testEvaluators.has(sub)) continue; // injected evaluator — no worker round-trip
      const modelUrl = this.modelUrls.get(sub);
      if (!modelUrl) continue;
      this.pendingInits++;
      void this.callWorker({ type: 'init', modelUrl }, WORKER_INIT_TIMEOUT_MS)
        .then((resp) => {
          if (resp.type === 'sessionInfo') this.noteSessionInfo(sub, resp.info);
          else this.noteInitFailure(sub, 'unexpected worker response');
        })
        .catch((err) => this.noteInitFailure(sub, err))
        .finally(() => { this.pendingInits--; });
    }
  }

  /** PERF-02: true while worker 'init' pre-warms are still in flight (UI loading state). */
  public get initInFlight(): boolean {
    return this.pendingInits > 0;
  }

  private noteSessionInfo(sub: SubsystemName, info: WorkerSessionInfo): void {
    this.labelDomains.set(sub, info.labelDomain);
    this.hasScoreSamples.set(sub, info.hasScoreSamples);
    this.degradedReasons.delete(sub);
    this.workerLiveModels.set(sub, true);
    const cfg = this.metadata[sub] || {};
    this.modelStatuses.set(sub, {
      subsystem: sub,
      mode: 'onnx-isolation-forest',
      modelType: cfg.modelType || 'IsolationForest(100 Trees) + StandardScaler (ONNX/WASM)',
      trainingSamples: cfg.trainingSamples || 0,
      featuresCount: cfg.featuresCount || MAX_FEATURES,
      loaded: true,
      trainedChannelId: getTrainedChannelId(this.metadataRoot, sub),
      scoreTransform: this.getOnnxDoc(sub, 'parityScoreTransform'),
    });
  }

  private noteInitFailure(sub: SubsystemName, err: unknown): void {
    if (this.workerLiveModels.get(sub)) return; // already live — a late failure of another kind
    this.workerLiveModels.set(sub, false);
    const cfg = this.metadata[sub] || {};
    this.modelStatuses.set(sub, {
      subsystem: sub,
      mode: 'z-score',
      modelType: WINDOW_HEURISTIC_MODEL_TYPE,
      trainingSamples: cfg.trainingSamples || 0,
      featuresCount: cfg.featuresCount || MAX_FEATURES,
      loaded: false,
      trainedChannelId: getTrainedChannelId(this.metadataRoot, sub),
      scoreTransform: null,
    });
    if (!this.fallbackLogged) {
      this.fallbackLogged = true;
      console.warn(`[MLAnomalyDetector] PERF-02: worker session unavailable for ${sub} (${err instanceof Error ? err.message : String(err)}) — statistical z-score fallback serves this subsystem`);
    }
  }

  // --- PERF-02: inference-worker plumbing ----------------------------------------------

  /**
   * PERF-02: lazily spawn THE single inference worker (module worker, bundled by vite via
   * the `new Worker(new URL(...), { type: 'module' })` pattern). Returns null when workers
   * are unavailable (jsdom tests, legacy browsers) or the path was permanently disabled —
   * the caller then uses the statistical z-score fallback. There is no main-thread WASM
   * fallback anymore (that path was the root cause of the duplicate ORT bundle).
   */
  private ensureWorker(): WorkerCallBookkeeper | null {
    if (this.workerDisabled) return null;
    if (typeof Worker === 'undefined') return null; // jsdom/legacy → z-score fallback
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL('./mlInference.worker.ts', import.meta.url), { type: 'module' });
      } catch (e) {
        this.disableWorker(`failed to spawn inference worker: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
      this.bookkeeper = new WorkerCallBookkeeper(WORKER_CALL_TIMEOUT_MS);
      this.worker.onmessage = (ev: MessageEvent<WorkerProtocolResponse>) => {
        this.bookkeeper?.handleResponse(ev.data); // unknown/late ids are ignored
      };
      // A worker-level error (uncaught exception, uncloneable message) means the worker is
      // dead — fail everything pending now instead of waiting out each timeout, and never
      // respawn for the rest of the session.
      const crash = (what: string) => {
        this.disableWorker(`inference worker ${what}`);
      };
      this.worker.onerror = () => crash('crashed (onerror)');
      this.worker.onmessageerror = () => crash('postMessage serialization failed (onmessageerror)');
    }
    return this.bookkeeper;
  }

  /** PERF-02: destroy the worker and make the z-score fallback permanent (log once). */
  private disableWorker(reason: string): void {
    this.workerDisabled = true;
    if (!this.fallbackLogged) {
      this.fallbackLogged = true;
      console.warn(`[MLAnomalyDetector] PERF-02: inference worker disabled (${reason}) — statistical z-score fallback for the rest of this session`);
    }
    this.bookkeeper?.failAll(new Error(`inference worker disabled: ${reason}`));
    this.worker?.terminate();
    this.worker = null;
    this.bookkeeper = null;
    // WEB-B17 (c): the heuristic's warm-up gate is 20 frames of `vectorHistories`,
    // a SEPARATE buffer that ONNX mode never wrote to. So a worker disable left
    // the fallback cold: it returned `anomalyScore: 0, isAnomaly: false` for ~8 s
    // of 400 ms ticks — which the modal renders as a confident green "nominal",
    // immediately after the subsystem had reported an anomaly. Now that ONNX
    // mode records the same per-tick vector window, the fallback inherits it.
    // In-flight sessions are gone with the worker; subsystems that never reported
    // 'sessionInfo' fall (back) to the honest z-score status.
    for (const sub of this.modelUrls.keys()) {
      if (!this.workerLiveModels.get(sub)) this.noteInitFailure(sub, 'inference worker disabled');
    }
  }

  /**
   * PERF-02: send one protocol message and await the correlated response. On any worker
   * failure (timeout, error response, crash) the caller falls back to the STATISTICAL
   * z-score detector — the main-thread ORT runtime no longer exists.
   */
  private async callWorker(req: WorkerRequestBody, timeoutMs: number = WORKER_CALL_TIMEOUT_MS): Promise<WorkerProtocolResponse> {
    const bookkeeper = this.ensureWorker();
    if (!bookkeeper || !this.worker) throw new Error('inference worker unavailable');
    const { request, promise } = bookkeeper.begin(req, timeoutMs);
    this.worker.postMessage(request);
    // M5 (A12): timeout stickiness. The class comment promises the worker is destroyed
    // after timeouts — previously a timeout only fell back for THAT tick and the same
    // (possibly wedged) worker was re-posted forever. Now WORKER_CONSECUTIVE_TIMEOUT_LIMIT
    // consecutive worker-side failures permanently disable the path and the z-score
    // fallback serves the rest of the session.
    //
    // WEB-B17 (c): three accounting holes are closed here.
    //  1. A `{ type: 'error' }` response is a worker-side failure too, but it
    //     arrived as a resolved promise, so the old `instanceof WorkerCallTimeoutError`
    //     check never counted it — a worker answering 'error' forever retried
    //     indefinitely while the heuristic served silently and permanently.
    //  2. The counter is now reset only by a genuine INFERENCE reply
    //     ('result' / 'batchResult'). A late 'sessionInfo' (the 120 s init window)
    //     used to reset it, so 2 timeouts at t=10/20 s plus a sessionInfo at t=45 s
    //     meant the wedge was never detected.
    //  3. Session-creation retries inherit the caller's guard, which for a normal
    //     batch is the 10 s steady-state budget — three failed re-fetches
    //     permanently disabled all four detectors. Init uses the 120 s budget.
    let resp: WorkerProtocolResponse;
    try {
      resp = await promise;
    } catch (e) {
      // A timeout rejects; a `{ type: 'error' }` reply resolves. Count both —
      // the old `instanceof WorkerCallTimeoutError` guard only ever saw the
      // former, so a worker answering 'error' forever was retried indefinitely.
      this.consecutiveWorkerTimeouts++;
      if (this.consecutiveWorkerTimeouts >= WORKER_CONSECUTIVE_TIMEOUT_LIMIT) {
        this.disableWorker(`${this.consecutiveWorkerTimeouts} consecutive worker call failures (${e instanceof Error ? e.message : String(e)})`);
      }
      throw e;
    }
    if (resp.type === 'error') {
      this.consecutiveWorkerTimeouts++;
      if (this.consecutiveWorkerTimeouts >= WORKER_CONSECUTIVE_TIMEOUT_LIMIT) {
        this.disableWorker(`${this.consecutiveWorkerTimeouts} consecutive worker errors: ${resp.message}`);
      }
    } else if (resp.type === 'result' || resp.type === 'batchResult') {
      // Only a genuine inference reply clears the count — a late 'sessionInfo'
      // must not mask an accumulating wedge.
      this.consecutiveWorkerTimeouts = 0;
    }
    return resp;
  }

  // --- test injection ----------------------------------------------------------------------

  /**
   * Test-only injection point: stand in for the worker round-trip with a synchronous
   * evaluator (label + scores). Call before the first initialize(). jsdom has no Worker,
   * so this is how unit tests exercise the ONNX decision path end-to-end.
   */
  public injectSessionForTests(subsystem: SubsystemName, evaluator: TestEvaluator): void {
    this.testEvaluators.set(subsystem, evaluator);
    this.workerLiveModels.set(subsystem, true);
  }

  /**
   * Test-only: emulate the worker's 'sessionInfo' probe report (labelDomain +
   * hasScoreSamples) for injected evaluators, recording domain and probe metadata.
   */
  public setLabelDomainForTests(subsystems: SubsystemName[], domain: LabelDomain, hasScoreSamples = true): void {
    for (const sub of subsystems) {
      this.labelDomains.set(sub, domain);
      this.hasScoreSamples.set(sub, hasScoreSamples);
    }
  }

  private getNormalizationSpec(subsystem: SubsystemName): NormalizationSpec {
    let spec = this.normalizationCache.get(subsystem);
    if (!spec) {
      spec = resolveNormalization(this.metadataRoot, subsystem); // MLF-3
      this.normalizationCache.set(subsystem, spec);
    }
    return spec;
  }

  /** WEB-B17: defensively read onnx[subsystem].[key] documentation from the metadata root. */
  private getOnnxDoc(sub: SubsystemName, key: string): string | null {
    const onnx = (this.metadataRoot as { onnx?: Record<string, Record<string, unknown>> } | null)?.onnx;
    const v = onnx?.[sub]?.[key];
    return typeof v === 'string' && v.length > 0 ? v : null;
  }

  public getModelStatuses(): ModelStatus[] {
    return Array.from(this.modelStatuses.values());
  }

  public isReady(subsystem: SubsystemName): boolean {
    return this.workerLiveModels.get(subsystem) === true;
  }

  /** Read the degradation reason for a subsystem that fell back to the heuristic, or null if nominal. */
  public getDegradedReason(subsystem: SubsystemName | string): string | null {
    return this.degradedReasons.get(subsystem) ?? null;
  }

  /** Read whether a subsystem's model was probed to support score_samples. */
  public getHasScoreSamples(subsystem: SubsystemName | string): boolean | undefined {
    return this.hasScoreSamples.get(subsystem);
  }

  // Build the 26-dim feature vector from the running value history (mirrors train featurize()).
  // MLF-3: training z-normalized each Telemanom channel with FULL-SERIES train-split constants
  // BEFORE featurizing — when the metadata carries them, the browser must normalize with the
  // same constants, otherwise raw engineering units (A, °C, °/s) land in a completely different
  // feature space than the IsolationForest was fit on. Fallback (constants absent / unusable):
  // window stats, whose z-scores are scale-invariant and therefore bounded (D-06).
  private buildFeatures(history: number[], norm: NormalizationSpec): Float32Array {
    const t = history.length - 1;
    let series: number[];
    if (norm.source === 'train-constants' && norm.mean !== null && isUsableChannelStd(norm.std)) {
      // MLF-3: train-time normalization — identical formula to train_on_real_data.py (epsilon included)
      const mu = norm.mean;
      const sigma = norm.std;
      series = history.map(v => (v - mu) / (sigma + 1e-9));
    } else {
      // MLF-3 defensive fallback: usable constants missing (old schema / D-06 constant
      // channel) → normalize over the browser's own history window (previous behaviour).
      // Window z-scores are scale-invariant, so the features stay bounded either way.
      const mu = history.reduce((a, b) => a + b, 0) / history.length;
      const varr = history.reduce((a, b) => a + (b - mu) ** 2, 0) / history.length;
      const sigma = Math.sqrt(varr) || 1e-9;
      series = history.map(v => (v - mu) / sigma);
    }
    const at = (lag: number) => (t >= lag ? series[t - lag] : series[t]);
    const f: number[] = [];
    f.push(series[t]);
    for (const lag of [1, 2, 3, 5, 10]) f.push(at(lag));
    for (const lag of [1, 2, 3, 5]) f.push(series[t] - at(lag));
    const win = series.slice(Math.max(0, t - 19), t + 1);
    const mean = win.reduce((a, b) => a + b, 0) / win.length;
    const variance = win.reduce((a, b) => a + (b - mean) ** 2, 0) / win.length;
    const std = win.length > 1 ? Math.sqrt(variance) : 0;
    f.push(mean, std, Math.min(...win), Math.max(...win), Math.max(...win) - Math.min(...win));
    const win2 = series.slice(Math.max(0, t - 59), t + 1);
    const mean2 = win2.reduce((a, b) => a + b, 0) / win2.length;
    const variance2 = win2.reduce((a, b) => a + (b - mean2) ** 2, 0) / win2.length;
    f.push(mean2, win2.length > 1 ? Math.sqrt(variance2) : 0);
    const sorted = [...win].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    f.push(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
    while (f.length < MAX_FEATURES) f.push(0.0);
    return new Float32Array(f.slice(0, MAX_FEATURES));
  }

  // ─── PERF-02: batched detection tick ─────────────────────────────────────────
  //
  // The old API ran one await-ed round-trip per subsystem (3 sequential postMessages
  // per 400 ms tick). evaluateTelemetryVectorsBatch runs ALL subsystem vectors of one
  // tick in a single 'batch' postMessage; the worker answers with per-item ok/error
  // results, and each subsystem keeps its own MLInferenceResult. The single-vector
  // evaluateTelemetryVectorAsync remains for API compatibility (it delegates to the
  // batch path with one entry).

  /** Public batch entry: one detection tick for several subsystems, ONE worker round-trip. */
  public async evaluateTelemetryVectorsBatch(
    requests: Array<{ subsystem: SubsystemName; telemetryValues: number[] }>,
  ): Promise<Map<SubsystemName, MLInferenceResult>> {
    await this.initialize();
    const out = new Map<SubsystemName, MLInferenceResult>();
    // Phase 1 (sync): histories + warm-up checks + feature vectors — no awaits.
    const pending: Array<{ subsystem: SubsystemName; telemetryValues: number[] }> = [];
    for (const req of requests) {
      const { subsystem, telemetryValues } = req;
      const cfg = this.metadata[subsystem] || {};
      // WEB-B17 (c): metadata threshold in BOTH modes so consumers compare consistently.
      const threshold = typeof cfg.threshold === 'number' && Number.isFinite(cfg.threshold) ? cfg.threshold : 0.55;
      const norm = this.getNormalizationSpec(subsystem); // MLF-3 (+ MLF-5 channelId)
      const trainedChannelId = norm.channelId;

      const live = this.isReady(subsystem);
      if (!live) {
        // MLF-6 fallback: window-heuristic (not the trained model)
        out.set(subsystem, this.evaluateTelemetryVector(subsystem, telemetryValues));
        continue;
      }
      // K1-04: record the heuristic's own window HERE, once, before any branch that
      // can fall back to the z-score path. Previously this push lived here AND
      // inside evaluateTelemetryVector, so every failure path (per-item throw 679,
      // per-item !r.ok 710, whole-batch catch 721, no-result guard 733, the two
      // resultFromOutputs early returns 777/789) pushed the SAME vector a second
      // time. A worker failure therefore burned 2 slots of the window per tick and
      // reached HEURISTIC_WARMUP = 20 in 10 real ticks, while this.histories (the
      // ONNX feature window) still advanced by 1 — the two detectors disagreed
      // about sample count for the same subsystem. Recording first and passing
      // `alreadyRecorded` to the fallback keeps the two windows in lockstep.
      this.recordVector(subsystem, telemetryValues);

      // Maintain history and append the current value (use first telemetry channel as the predicted series)
      const hist = this.histories.get(subsystem) || [];
      // WEB-B17 (c): `?? 0` catches nullish but NOT NaN. A single non-finite
      // channel-0 reading therefore produced an all-NaN 26-dim vector (Math.min
      // over a window containing NaN is NaN), the model returned a garbage
      // label, and it was reported as `onnx-isolation-forest` with NO note. The
      // z-score path already guards this; the asymmetry was the bug.
      const seriesValue = telemetryValues[0];
      if (seriesValue === undefined || !Number.isFinite(seriesValue)) {
        out.set(subsystem, {
          ...this.evaluateTelemetryVector(subsystem, telemetryValues, true),
          inferenceNote:
            seriesValue === undefined
              ? 'no telemetry channel supplied for the trained series — window-heuristic (not the trained model)'
              : 'non-finite reading on the trained channel — window-heuristic (not the trained model)',
        });
        continue;
      }
      hist.push(seriesValue);
      if (hist.length > MLAnomalyDetectorService.HISTORY_LEN) hist.shift();
      this.histories.set(subsystem, hist);
      // WEB-B17 (c): the heuristic's own window was already fed by recordVector()
      // above (K1-04) so a mid-session fallback (worker disabled, model degraded)
      // is not blind for 20 frames — and so a fallback does NOT double-count it.

      // Need at least ~20 samples for rolling stats to be meaningful
      if (hist.length < 20) {
        out.set(subsystem, {
          subsystem,
          isAnomaly: false,
          anomalyScore: 0,
          rawDecisionScore: 0,
          confidencePct: 0,
          threshold,
          featuresEvaluated: telemetryValues.length,
          trainingSamples: cfg.trainingSamples || 0,
          modelType: cfg.modelType || 'IsolationForest (ONNX)',
          inferenceMode: 'onnx-isolation-forest',
          trainedChannelId,
          inferenceNote: 'history warming up (<20 samples)',
        });
        continue;
      }
      pending.push({ subsystem, telemetryValues });
    }

    // Phase 2: build feature vectors, then run them — test evaluators (jsdom) resolve
    // synchronously; the live path sends ONE 'batch' message for all warmed-up subsystems.
    const workerItems: Array<{ subsystem: SubsystemName; features: Float32Array; telemetryValues: number[] }> = [];
    for (const p of pending) {
      const norm = this.getNormalizationSpec(p.subsystem);
      const features = this.buildFeatures(this.histories.get(p.subsystem) || [], norm);
      const evaluator = this.testEvaluators.get(p.subsystem);
      if (evaluator) {
        try {
          out.set(p.subsystem, this.resultFromOutputs(p.subsystem, p.telemetryValues, evaluator(features)));
        } catch {
          // evaluator exploded like a worker session would → z-score fallback for this item
          out.set(p.subsystem, this.evaluateTelemetryVector(p.subsystem, p.telemetryValues, true));
        }
      } else {
        workerItems.push({ subsystem: p.subsystem, features, telemetryValues: p.telemetryValues });
      }
    }

    if (workerItems.length > 0) {
      const modelUrlFor = (sub: SubsystemName): string => this.modelUrls.get(sub) ?? '';
      const batch: WorkerBatchItem[] = workerItems.map(p => ({ modelUrl: modelUrlFor(p.subsystem), features: p.features }));
      try {
        const resp = await this.callWorker({ type: 'batch', requests: batch });
        if (resp.type !== 'batchResult') throw new Error(`unexpected worker response: ${resp.type}`);
        // WEB-B17 (c): a short results array means the worker dropped an item.
        // Indexing blindly made an `undefined` entry indistinguishable from a
        // model error, so a silent partial response degraded to the heuristic
        // with no indication anything was wrong.
        if (resp.results.length !== workerItems.length) {
          throw new Error(
            `worker returned ${resp.results.length} results for ${workerItems.length} requests`,
          );
        }
        // PERF-02: per-item ok/error — one broken model never sinks the others.
        workerItems.forEach((item, i) => {
          const r = resp.results[i];
          if (r && r.ok) {
            out.set(item.subsystem, this.resultFromOutputs(item.subsystem, item.telemetryValues, r.outputs));
          } else {
            const why = r && !r.ok ? r.message : 'worker returned no result for this item';
            this.noteDegraded(item.subsystem, why);
            out.set(item.subsystem, {
              ...this.evaluateTelemetryVector(item.subsystem, item.telemetryValues, true),
              inferenceNote: `${why} — window-heuristic (not the trained model)`,
            });
          }
        });
      } catch (e) {
        // Worker failed mid-batch → statistical z-score fallback for every item
        // in the batch, each carrying WHY.
        const why = e instanceof Error ? e.message : String(e);
        for (const item of workerItems) {
          this.noteDegraded(item.subsystem, why);
          out.set(item.subsystem, {
            ...this.evaluateTelemetryVector(item.subsystem, item.telemetryValues, true),
            inferenceNote: `${why} — window-heuristic (not the trained model)`,
          });
        }
      }
    }
    // GUARD: every request must have a result (a subsystem dropped by a bug would
    // otherwise render as null in the UI forever).
    for (const req of requests) {
      if (!out.has(req.subsystem)) {
        out.set(req.subsystem, {
          ...this.evaluateTelemetryVector(req.subsystem, req.telemetryValues, true),
          inferenceNote: 'no inference result produced for this subsystem — window-heuristic (not the trained model)',
        });
      }
    }
    return out;
  }

  /**
   * WEB-B17 (c): a per-item failure never touched `modelStatuses`, so the
   * operator badge could read "4/4 engines live" while every score came from
   * the heuristic. Mark the model degraded with the reason.
   */
  private noteDegraded(subsystem: SubsystemName, reason: string): void {
    const status = this.modelStatuses.get(subsystem);
    if (status) {
      this.modelStatuses.set(subsystem, { ...status, mode: 'z-score' });
      this.degradedReasons.set(subsystem, reason);
      // W59 — A CHANGE CONSIDERED AND REVERTED, recorded so it is not retried.
      //
      // An earlier draft of this pass also did `this.workerLiveModels.set(
      // subsystem, false)` here, on the theory that `isReady()` answering TRUE
      // while the badge read 'z-score' was self-contradictory and caused an
      // unbounded retry against a failing worker. That is WRONG, and an existing
      // suite (tests/unit/mlAnomalyDetectorService.test.ts, "M5 consecutive-timeout
      // sticky worker disable") proved it: it pins that a subsystem recovers and
      // returns to `onnx-isolation-forest` once the worker answers again
      // (2+reset+2 must not disable), and clearing the flag broke that, plus the
      // K1-04 lockstep count.
      //
      // Both call sites are RECOVERABLE, which is the point: :714 is a per-item
      // `!r.ok` inside a batch whose OTHER items succeeded (PERF-02 — one broken
      // model must not sink the others), and :726 is a mid-batch failure that the
      // retry path re-posts. The M5 limit already handles a genuinely dead worker,
      // by terminating it and disabling it for the session. `mode: 'z-score'` here
      // is a per-tick badge for a subsystem that just fell back — not a verdict on
      // the model.
    }
  }

  /** Turn one tensor-output record into an honest MLInferenceResult (WEB-B17 (a)/(b)/(c)). */
  private resultFromOutputs(
    subsystem: SubsystemName,
    telemetryValues: number[],
    outputs: Record<string, WorkerOutputTensor>,
  ): MLInferenceResult {
    const cfg = this.metadata[subsystem] || {};
    const threshold = typeof cfg.threshold === 'number' && Number.isFinite(cfg.threshold) ? cfg.threshold : 0.55;
    const trainedChannelId = this.getNormalizationSpec(subsystem).channelId;
    const recs = outputs as Record<string, { data: ArrayLike<number> | BigInt64Array }>;
    // WEB-B17 (c): require the NAMED outputs. The old code fell back to
    // `Object.values(recs)[0]`/`[1]`, so a skl2onnx upgrade that reordered
    // `sess.get_outputs()` would read the label out of `scores`,
    // `Number(-0.4)` would be treated as a label, and every reading would be
    // permanently nominal — authoritatively, with no note. Fail closed instead.
    const labelTensor = recs.label;
    const scoreTensor = recs.scores;
    // WEB-B17 (b): 'score_samples' output exists when training enabled it (train_on_real_data.py
    // export_onnx() documents: onnx 'score_samples' == sklearn score_samples; onnx 'scores' ==
    // decision_function == score_samples - offset_; app anomaly score = -score_samples).
    const scoreSamplesTensor = recs.score_samples;
    if (!labelTensor || (!scoreTensor && !scoreSamplesTensor)) {
      return {
        ...this.evaluateTelemetryVector(subsystem, telemetryValues, true),
        inferenceNote: 'ONNX response had no label/score output — window-heuristic (not the trained model)',
      };
    }
    const label = Number(labelTensor.data[0]);
    const domain = this.labelDomains.get(subsystem) ?? 'unknown';
    // WEB-B17 (a): an `ambiguous-all-inlier` domain means the probe could not
    // discriminate 0/1 from -1/+1, so `isAnomalyFromLabel` deliberately throws.
    // Falling back to the heuristic is the honest answer; guessing -1/+1 would
    // silently read every REAL anomaly (label 1) as nominal.
    if (!isLabelDomainResolved(domain)) {
      return {
        ...this.evaluateTelemetryVector(subsystem, telemetryValues, true),
        inferenceNote:
          `label domain ${domain} — the probe could not discriminate the encoding, so the trained verdict is not trustworthy; window-heuristic (not the trained model)`,
      };
    }
    const isAnomaly = isAnomalyFromLabel(label, domain); // WEB-B17 (a): empirical domain, not assumed

    const decision = scoreTensor ? Number(scoreTensor.data[0]) : 0;
    // WEB-B17 (b): app anomaly score. Prefer the exact -score_samples contract; without that
    // output, -(decision_function) is the same score shifted by the (unavailable) constant
    // offset_ — order-preserving, so the squash below stays monotone in true anomalousness.
    const rawAnomalyScore = scoreSamplesTensor ? -Number(scoreSamplesTensor.data[0]) : -decision;

    // WEB-B17 (b): IsolationForest scores don't live in [0,1] (score_samples spans ~[-1,0] and
    // the old decision→[0,1] linear map got stuck in ~[0.25,0.75]) — squash monotonically
    // around the metadata threshold for display; 0.5 ⇔ score == threshold.
    const normalized = squashAnomalyScore(rawAnomalyScore, threshold);

    return {
      subsystem,
      isAnomaly,
      anomalyScore: parseFloat(normalized.toFixed(3)),
      rawDecisionScore: parseFloat(rawAnomalyScore.toFixed(4)),
      confidencePct: Math.round(Math.min(99.4, 85.0 + normalized * 14.4)),
      threshold,
      featuresEvaluated: MAX_FEATURES,
      trainingSamples: cfg.trainingSamples || 0,
      modelType: cfg.modelType || 'IsolationForest(100 Trees) + StandardScaler (ONNX/WASM)',
      inferenceMode: 'onnx-isolation-forest',
      trainedChannelId,
    };
  }

  /**
   * Single-subsystem inference (API compatibility shim). PERF-02: delegates to the batch
   * path — a lone call still costs exactly ONE worker round-trip (batch of one), the same
   * protocol the detection tick uses.
   */
  public async evaluateTelemetryVectorAsync(
    subsystem: SubsystemName,
    telemetryValues: number[],
  ): Promise<MLInferenceResult> {
    const map = await this.evaluateTelemetryVectorsBatch([{ subsystem, telemetryValues }]);
    const r = map.get(subsystem);
    if (r) return r;
    // Unreachable (the batch guard fills every request) — kept defensive.
    return this.evaluateTelemetryVector(subsystem, telemetryValues);
  }

  /**
   * K1-04: the single place that appends one telemetry vector to the heuristic's
   * window. Extracted so Phase 1 can record a tick exactly once and then hand the
   * fallback paths an `alreadyRecorded` flag, instead of Phase 1 and
   * evaluateTelemetryVector each pushing the same vector.
   */
  private recordVector(subsystem: SubsystemName, telemetryValues: number[]): void {
    const vecHist = this.vectorHistories.get(subsystem) || [];
    vecHist.push(telemetryValues.slice());
    if (vecHist.length > MLAnomalyDetectorService.HISTORY_LEN) vecHist.shift();
    this.vectorHistories.set(subsystem, vecHist);
  }

  // MLF-6: sync fallback — an HONEST, documented window heuristic.
  // Previous behaviour applied the 26-dim feature scaler stats (featureMeans/featureScales) to
  // the 6 physical channels the UI feeds — semantically meaningless (scaler dim i is a lag/diff/
  // rolling-stat of the normalized train series, not physical channel i) and used a hardcoded
  // 0.55 threshold. Now: each of the provided channels is z-scored against ITS OWN recent
  // window statistics (not the 26-dim scaler), the metadata `threshold` is used when present
  // (fall back 0.55), and the result explicitly says it is NOT the trained model.
  public evaluateTelemetryVector(
    subsystem: SubsystemName,
    telemetryValues: number[],
    // K1-04: true when the caller already pushed this tick's vector via
    // recordVector() (the Phase-1 batch path). Public callers that use this
    // method standalone must NOT set it — it owns its own window push.
    alreadyRecorded = false,
  ): MLInferenceResult {
    const cfg = this.metadata[subsystem] || {};
    // ENH-08: the operator's threshold override is applied HERE (the only
    // decision line a runtime threshold can affect); ONNX mode keeps its
    // train-time model threshold.
    const threshold = this.getEffectiveFallbackThreshold(subsystem);
    const trainedChannelId = this.getNormalizationSpec(subsystem).channelId; // MLF-5 surfacing
    const trainingSamples = cfg.trainingSamples || 0;

    // Maintain a per-subsystem window of raw vectors for the heuristic's own stats.
    // K1-04: skipped when the batch caller already recorded this exact vector,
    // so one real tick always costs exactly one window slot.
    if (!alreadyRecorded) this.recordVector(subsystem, telemetryValues);
    const vecHist = this.vectorHistories.get(subsystem) || [];

    if (vecHist.length < MLAnomalyDetectorService.HEURISTIC_WARMUP) {
      return {
        subsystem,
        isAnomaly: false,
        anomalyScore: 0,
        rawDecisionScore: 0,
        confidencePct: 0,
        threshold,
        featuresEvaluated: telemetryValues.length,
        trainingSamples,
        modelType: WINDOW_HEURISTIC_MODEL_TYPE,
        inferenceMode: 'z-score',
        trainedChannelId,
        inferenceNote: `window-heuristic (not the trained model) — warming up (${vecHist.length}/${MLAnomalyDetectorService.HEURISTIC_WARMUP} frames)`,
      };
    }

    let sumSquaredZ = 0;
    let evaluatedCount = 0;
    for (let c = 0; c < telemetryValues.length; c++) {
      const x = telemetryValues[c];
      if (typeof x !== 'number' || !Number.isFinite(x)) continue;
      // Own-window stats for THIS channel only (MLF-6) — non-finite history entries excluded.
      const col = vecHist.map(v => v[c]).filter(v => typeof v === 'number' && Number.isFinite(v));
      if (col.length < 2) continue;
      const mu = col.reduce((a, b) => a + b, 0) / col.length;
      const varr = col.reduce((a, b) => a + (b - mu) ** 2, 0) / col.length;
      const sigma = Math.sqrt(varr);
      const z = (x - mu) / (sigma > 1e-12 ? sigma : 1);
      sumSquaredZ += z * z;
      evaluatedCount++;
    }
    const rmsZScore = Math.sqrt(sumSquaredZ / Math.max(1, evaluatedCount));
    const normalizedScore = Math.min(1.0, rmsZScore / 4.0);
    return {
      subsystem,
      isAnomaly: normalizedScore >= threshold,
      anomalyScore: parseFloat(normalizedScore.toFixed(3)),
      rawDecisionScore: 0,
      confidencePct: Math.round(Math.min(99.4, 85.0 + normalizedScore * 14.4)),
      threshold,
      featuresEvaluated: evaluatedCount,
      trainingSamples,
      modelType: WINDOW_HEURISTIC_MODEL_TYPE,
      inferenceMode: 'z-score',
      trainedChannelId,
      inferenceNote: 'window-heuristic (not the trained model): per-channel window z-scores — the 26-dim scaler stats are NOT applied to physical channels (MLF-6)',
    };
  }

  /**
   * K1-04 diagnostic: the sample depth of each per-subsystem window, read through
   * one call so a caller (or a test) can assert the two windows stay in lockstep.
   *
   * This exists because the double-push the finding describes is statistically
   * INVISIBLE in the z-score result — appending an identical copy of the current
   * vector does not change any per-channel mean or sigma, only the frame count
   * and therefore only how fast HEURISTIC_WARMUP is reached. Reading the counts
   * is the only honest way to assert the invariant, so it is exposed rather than
   * reimplemented. Read-only; it mutates nothing.
   */
  public getWindowDepths(subsystem: SubsystemName): { trainedSeries: number; heuristic: number } {
    return {
      trainedSeries: (this.histories.get(subsystem) || []).length,
      heuristic: (this.vectorHistories.get(subsystem) || []).length,
    };
  }
  public getModelCatalog() {
    return this.metadata;
  }

  // ─── ENH-08: operator threshold control (real, not UI-only) ───────────────
  // The slider in MLAnomalyMonitorModal previously compared scores for DISPLAY
  // only while isAnomaly came from the model regardless. Now the operator's
  // threshold is applied where a threshold is actually applied at all: the
  // z-score fallback's decision line. The ONNX engine's internal threshold is
  // train-time property of the IsolationForest (percentile of train scores) —
  // overriding it would desync the model from its evaluated operating point,
  // so ONNX mode ignores the override and the UI says so.
  private fallbackThresholdOverride: number | null = null;

  /** ENH-08: set the z-score fallback decision threshold (0.30–0.80). Null = metadata default. */
  public setFallbackThreshold(value: number | null): void {
    if (value === null) {
      this.fallbackThresholdOverride = null;
      return;
    }
    if (!Number.isFinite(value)) return;
    this.fallbackThresholdOverride = Math.min(0.8, Math.max(0.3, value));
  }

  /** ENH-08: read the effective fallback threshold (override or metadata default). */
  public getEffectiveFallbackThreshold(subsystem: SubsystemName): number {
    if (this.fallbackThresholdOverride !== null) return this.fallbackThresholdOverride;
    const cfg = this.metadata[subsystem] || {};
    return typeof cfg.threshold === 'number' && Number.isFinite(cfg.threshold) ? cfg.threshold : 0.55;
  }

  public clearHistories(): void {
    this.histories.clear();
    this.vectorHistories.clear(); // MLF-6: the heuristic window is stateful too
  }
}

export const mlAnomalyDetectorService = new MLAnomalyDetectorService();
