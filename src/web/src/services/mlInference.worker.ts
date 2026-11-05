/**
 * PERF-02 (2026-09-13): ONNX inference Web Worker — the ONLY module in the app that
 * imports onnxruntime-web. All IsolationForest inference runs here; the main thread
 * never instantiates the WASM runtime (W59 used the worker for steady-state run()
 * but kept a main-thread ORT fallback, which forced the bundler to emit a duplicate
 * ort.bundle.min-*.js because the two module graphs could not share chunks, and
 * created every session TWICE — main thread AND worker).
 *
 * Protocol (see mlWorkerProtocol.ts):
 *   main → worker : { type: 'init',  id, modelUrl }                          — create + probe one session
 *                  | { type: 'run',   id, modelUrl, features }               — one inference
 *                  | { type: 'batch', id, requests: [{modelUrl, features}] } — N inferences, ONE round-trip (PERF-02)
 *   worker → main : { type: 'sessionInfo', id, info }     — init result: label domain + score-sample contract
 *                  | { type: 'result',      id, outputs }  — run result (plain-object tensors, clone-safe)
 *                  | { type: 'batchResult', id, results }  — per-request results (ok | error preserved per item)
 *                  | { type: 'error',       id, message }
 *
 * Sessions are cached per model URL, so the single worker shared by the service can
 * serve all four subsystem detectors without reloading a model between calls.
 */

import {
  MAX_FEATURES,
  assertInferenceInput,
  buildProbeRows,
  resolveLabelDomain,
  validateWorkerProtocolRequest,
  type WorkerBatchItemResult,
  type WorkerOutputTensor,
  type WorkerProtocolRequest,
  type WorkerProtocolResponse,
  type WorkerSessionInfo,
} from './mlWorkerProtocol';

/** Plain-tensor shape returned to the main thread (ORT Tensors do not survive structured clone). */
type OutputTensor = WorkerOutputTensor;

// Narrow scope typing: the DOM lib types `self` as Window (whose postMessage takes a
// targetOrigin), which does not match a DedicatedWorkerGlobalScope. Cast to the small
// surface this worker actually uses instead of pulling in the WebWorker lib.
interface WorkerScope {
  onmessage: ((ev: MessageEvent<WorkerProtocolRequest>) => void) | null;
  postMessage(msg: WorkerProtocolResponse): void;
}
const ctx = self as unknown as WorkerScope;

// onnxruntime-web is imported lazily on the first message — the worker chunk itself
// stays tiny until inference is actually needed, so merely opening the ML modal does
// not fetch the ~405 KB ORT bundle + 26.5 MB WASM until a detector actually initializes.
let ortPromise: Promise<any> | null = null;
function getOrt(): Promise<any> {
  if (!ortPromise) ortPromise = import('onnxruntime-web');
  return ortPromise;
}

interface LoadedSession {
  ort: any;
  session: any;
  /** WEB-B17 (a): probe results, computed once inside the worker right after creation. */
  info: WorkerSessionInfo;
}

// Session promise cache keyed by model URL. Rejected creations are evicted so a
// transient failure (fetch hiccup) is retryable on the next call.
const sessions = new Map<string, Promise<LoadedSession>>();

/**
 * Create one ORT session and immediately probe it with the WEB-B17 (a) label-domain
 * probe (two synthetic rows in train-normalized units: all-zeros ≈ train mean → inlier,
 * all-10s ≈ 10σ off → anomaly — so the unique label set spans both classes when the
 * graph encodes them distinctly). The probe used to run on the main thread against
 * the main-thread session; with the main-thread runtime removed (PERF-02) it lives
 * here, next to the only session that exists.
 */
async function createSession(modelUrl: string): Promise<LoadedSession> {
  const ort = await getOrt();
  // Worker-side trust gate: the main thread only builds URLs from a hardcoded
  // map, but this is a separate boundary. Refuse anything else before ORT sees it.
  assertInferenceInput(modelUrl, new Float32Array(MAX_FEATURES));
  const session = await ort.InferenceSession.create(modelUrl, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });

  let labelDomain: WorkerSessionInfo['labelDomain'] = 'unknown';
  let hasScoreSamples = false;
  try {
    // The probe must go through the SAME 18-real + 8-zero-pad contract as
    // production. Filling all 26 dims with 10 pushed 10s into the eight padding
    // dimensions — a distribution shift the model never saw in training.
    const data = buildProbeRows();
    const input = new ort.Tensor('float32', data, [2, MAX_FEATURES]);
    const outputs = await session.run({ input });
    const recs = outputs as Record<string, { data: ArrayLike<number> | BigInt64Array }>;
    const labelTensor = recs.label;
    const labels: number[] = [];
    if (labelTensor) {
      for (let i = 0; i < labelTensor.data.length; i++) labels.push(Number(labelTensor.data[i]));
    }
    labelDomain = resolveLabelDomain(labels);
    hasScoreSamples = Object.prototype.hasOwnProperty.call(outputs, 'score_samples');
  } catch (probeErr) {
    // WEB-B17 (a) honesty fix: the old code swallowed the probe throw, left
    // labelDomain 'unknown', and STILL returned a cached session — the service
    // then reported mode 'onnx-isolation-forest', loaded: true, so the operator
    // badge read "live" while the label domain was a guess. Propagate instead:
    // a failed probe must not produce a session the main thread will advertise.
    throw new Error(
      `label-domain probe failed for ${modelUrl}: ${probeErr instanceof Error ? probeErr.message : String(probeErr)}`,
    );
  }

  return { ort, session, info: { modelUrl, labelDomain, hasScoreSamples } };
}

function getSession(modelUrl: string): Promise<LoadedSession> {
  let entry = sessions.get(modelUrl);
  if (!entry) {
    entry = createSession(modelUrl);
    sessions.set(modelUrl, entry);
    entry.catch(() => sessions.delete(modelUrl));
  }
  return entry;
}

/** Serialize ORT outputs to plain objects: Tensor instances are class objects and would
 *  not survive structured clone with their prototype (and therefore their API) intact. */
function plainOutputs(raw: Record<string, any>): Record<string, OutputTensor> {
  const outputs: Record<string, OutputTensor> = {};
  for (const [name, tensor] of Object.entries(raw)) {
    outputs[name] = { data: tensor.data, dims: tensor.dims };
  }
  return outputs;
}

/** One inference against a cached session. */
async function runOne(ort: any, session: any, modelUrl: string, features: Float32Array): Promise<Record<string, OutputTensor>> {
  // A short/long vector is a shape error against the graph's [None, 26] input.
  // Building the tensor from `features.length` instead of MAX_FEATURES let a
  // 3-element vector through to a model that expects 26.
  assertInferenceInput(modelUrl, features);
  const input = new ort.Tensor('float32', features, [1, MAX_FEATURES]);
  const raw = await session.run({ input });
  return plainOutputs(raw as Record<string, any>);
}

/**
 * PERF-02: batch inference — all subsystem vectors of one detection tick in a single
 * postMessage round-trip (previously N sequential round-trips, one per subsystem).
 * Each item resolves or fails independently so one broken model cannot sink the others.
 */
async function runBatch(batch: Array<{ modelUrl: string; features: Float32Array }>): Promise<WorkerBatchItemResult[]> {
  return Promise.all(batch.map(async (item): Promise<WorkerBatchItemResult> => {
    try {
      const { ort, session } = await getSession(item.modelUrl);
      return { ok: true, outputs: await runOne(ort, session, item.modelUrl, item.features) };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }));
}

async function handleRequest(req: WorkerProtocolRequest): Promise<WorkerProtocolResponse> {
  const { id } = req;
  try {
    if (req.type === 'init') {
      // PERF-02: session creation + the WEB-B17 (a) probe both happen here; the main
      // thread learns the probe outcome from the sessionInfo response and no longer
      // needs (or holds) a session of its own.
      const { info } = await getSession(req.modelUrl);
      return { type: 'sessionInfo', id, info };
    }
    if (req.type === 'run') {
      const { ort, session } = await getSession(req.modelUrl);
      const outputs = await runOne(ort, session, req.modelUrl, req.features);
      return { type: 'result', id, outputs };
    }
    // req.type === 'batch'
    const results = await runBatch(req.requests);
    return { type: 'batchResult', id, results };
  } catch (e) {
    return { type: 'error', id, message: e instanceof Error ? e.message : String(e) };
  }
}

ctx.onmessage = (ev: MessageEvent<WorkerProtocolRequest>) => {
  // AUDIT P2: `ev.data` is untyped at runtime. A malformed payload (null, a
  // primitive, a message with a string id or unknown type) previously flowed
  // into handleRequest, which read `req.type` and either threw a TypeError or
  // replied `{type:'error', id: undefined}` — the latter silently stalling
  // the bookkeeper on an id that was never allocated. Drop malformed messages
  // instead of replying to an id that does not exist.
  const request = validateWorkerProtocolRequest(ev.data);
  if (request === null) return;
  void handleRequest(request).then((resp) => ctx.postMessage(resp));
};
