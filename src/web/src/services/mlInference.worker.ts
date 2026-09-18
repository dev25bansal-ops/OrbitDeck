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
  resolveLabelDomain,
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
  const session = await ort.InferenceSession.create(modelUrl, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });

  let labelDomain: WorkerSessionInfo['labelDomain'] = 'unknown';
  let hasScoreSamples = false;
  try {
    const rows = [new Array(MAX_FEATURES).fill(0), new Array(MAX_FEATURES).fill(10)];
    const data = new Float32Array(rows.flat());
    const input = new ort.Tensor('float32', data, [rows.length, MAX_FEATURES]);
    const outputs = await session.run({ input });
    const recs = outputs as Record<string, { data: ArrayLike<number> | BigInt64Array }>;
    const labelTensor = recs.label ?? Object.values(recs)[0];
    const labels: number[] = [];
    if (labelTensor) {
      for (let i = 0; i < labelTensor.data.length; i++) labels.push(Number(labelTensor.data[i]));
    }
    labelDomain = resolveLabelDomain(labels);
    hasScoreSamples = Object.prototype.hasOwnProperty.call(outputs, 'score_samples');
  } catch {
    // probe failure → domain stays 'unknown' → legacy -1 semantics at inference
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
async function runOne(ort: any, session: any, features: Float32Array): Promise<Record<string, OutputTensor>> {
  const input = new ort.Tensor('float32', features, [1, features.length]);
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
      return { ok: true, outputs: await runOne(ort, session, item.features) };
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
      const outputs = await runOne(ort, session, req.features);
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
  void handleRequest(ev.data).then((resp) => ctx.postMessage(resp));
};
