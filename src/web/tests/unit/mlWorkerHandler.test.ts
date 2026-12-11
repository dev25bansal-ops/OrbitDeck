/**
 * WAVE-3: the ML inference worker's message handler, executed for the first time.
 *
 * Wave 0 added a worker-side trust gate — `assertInferenceInput` rejects a model
 * URL outside `/models/onnx/*.onnx` and any feature vector whose width is not
 * exactly MAX_FEATURES — but no test could reach it, because every suite stubbed
 * the global `Worker` and the module was never imported.
 *
 * `onnxruntime-web` is mocked: the subject is the protocol/trust boundary, not WASM.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadWorker, workerUrl, type LoadedWorker } from '../helpers/workerHarness';
import { MAX_FEATURES } from '../../src/services/mlWorkerProtocol';

// `vi.hoisted` is required: the mock factory is hoisted ABOVE this file's
// top-level `const`, so a plain `const create = vi.fn()` would be in the TDZ
// when the factory runs and the worker module would capture a different
// reference — leaving `create` uncallable and every assertion vacuous.
//
// The worker imports ORT LAZILY (`await import('onnxruntime-web')` inside
// getOrt) so the worker chunk stays tiny. `vi.mock` intercepts that dynamic
// import too, because Vitest rewrites it to its own module runner.
const { create } = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('onnxruntime-web', () => {
  // The worker does `const ort = await import('onnxruntime-web')` and then
  // `ort.InferenceSession.create(...)`. Depending on the interop shape that is
  // either the namespace's own export or its `default`, so provide BOTH.
  const api = {
    InferenceSession: { create: (...a: unknown[]) => create(...a) },
    Tensor: class {
      constructor(public type: string, public data: unknown, public dims: number[]) {}
    },
    env: { wasm: {} },
  };
  return { default: api, ...api };
});

let worker: LoadedWorker;

beforeEach(async () => {
  create.mockReset();
  worker = await loadWorker(workerUrl('services/mlInference.worker'));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubSession(outputs: Record<string, number[]>): void {
  create.mockResolvedValue({
    run: vi.fn(async () => {
      const out: Record<string, unknown> = {};
      for (const [name, data] of Object.entries(outputs)) out[name] = { data, dims: [data.length] };
      return out;
    }),
  });
}

const goodUrl = '/models/onnx/detector_adcs.onnx';
const vec = () => new Float32Array(MAX_FEATURES);

describe('mlInference.worker — the worker-side trust gate', () => {
  it('refuses a model URL outside /models/onnx/ and never creates a session', async () => {
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 1, modelUrl: 'https://evil.example/model.onnx' });
    const err = worker.last<{ type: string; id: number; message: string }>();
    expect(err.type).toBe('error');
    expect(err.id).toBe(1);
    expect(err.message).toMatch(/model URL/i);
    // The critical half: the untrusted URL must never reach ORT.
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a traversal-shaped model URL', async () => {
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 2, modelUrl: '/models/onnx/../../secret.onnx' });
    expect(worker.last<{ type: string }>().type).toBe('error');
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a feature vector whose width is not MAX_FEATURES', async () => {
    stubSession({ label: [0, 1] });
    // Pre-Wave-0 the tensor was built from `features.length`, so a 3-element
    // vector became a [1,3] input against a [None,26] graph.
    await worker.sendAsync({
      type: 'run', id: 3, modelUrl: goodUrl, features: new Float32Array([1, 2, 3]),
    });
    const err = worker.last<{ type: string; message: string }>();
    expect(err.type).toBe('error');
    expect(err.message).toMatch(/MAX_FEATURES|26 dims/i);
  });

  it('accepts a correctly shaped 26-dim vector', async () => {
    stubSession({ label: [1], scores: [-0.4], score_samples: [-0.3] });
    await worker.sendAsync({ type: 'run', id: 4, modelUrl: goodUrl, features: vec() });
    expect(worker.last<{ type: string }>().type).toBe('result');
  });
});

describe('mlInference.worker — session + probe behaviour', () => {
  it('a failing probe surfaces as an error, not a sessionInfo with a guessed domain', async () => {
    // Pre-Wave-0 the probe throw was swallowed, leaving labelDomain 'unknown'
    // while the service still advertised a live engine to the operator.
    create.mockResolvedValue({ run: vi.fn(async () => { throw new Error('probe exploded'); }) });
    await worker.sendAsync({ type: 'init', id: 5, modelUrl: goodUrl });
    const err = worker.last<{ type: string; message: string }>();
    expect(err.type).toBe('error');
    expect(err.message).toMatch(/probe failed/i);
  });

  it('caches a session — a second init does not re-create it', async () => {
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 6, modelUrl: '/models/onnx/detector_thermal.onnx' });
    await worker.sendAsync({ type: 'init', id: 7, modelUrl: '/models/onnx/detector_thermal.onnx' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(worker.ofType('sessionInfo')).toHaveLength(2);
  });

  it('the label-domain probe leaves the 8 zero-pad dims at zero', async () => {
    // The probe used to fill all 26 dims with 10, pushing 10s into the padding
    // region the model never saw in training.
    const seen: Float32Array[] = [];
    create.mockResolvedValue({
      run: vi.fn(async (inputs: Record<string, { data: Float32Array }>) => {
        seen.push(inputs.input!.data);
        return { label: { data: [0, 1], dims: [2] } };
      }),
    });
    await worker.sendAsync({ type: 'init', id: 8, modelUrl: goodUrl });
    const probe = seen[0]!;
    expect(probe).toHaveLength(2 * MAX_FEATURES);
    for (let d = 18; d < MAX_FEATURES; d++) expect(probe[MAX_FEATURES + d]).toBe(0);
  });
});

describe('mlInference.worker — batch isolation', () => {
  it('one bad item does not sink the others', async () => {
    stubSession({ label: [1], scores: [-0.4], score_samples: [-0.3] });
    await worker.sendAsync({
      type: 'batch',
      id: 9,
      requests: [
        { modelUrl: goodUrl, features: vec() },
        { modelUrl: 'https://evil.example/x.onnx', features: vec() },
      ],
    });
    const res = worker.last<{ type: string; results: Array<{ ok: boolean }> }>();
    expect(res.type).toBe('batchResult');
    expect(res.results).toHaveLength(2);
    expect(res.results[0]!.ok).toBe(true);
    expect(res.results[1]!.ok).toBe(false);
  });
});

// Subpath-portable (vite base './'): the service resolves the model URL
// against document.baseURI and hands the worker the root-absolute pathname
// ('/models/onnx/...' in production, '/demo/models/onnx/...' or deeper under
// a subpath mount) — a relative './models/...' would resolve against the
// worker script URL (dist/assets/mlInference.worker-*.js) and 404. The
// worker gate must accept the root-absolute forms end-to-end — session
// created, no 'error' reply — while still refusing traversal under a
// subpath prefix and refusing the relative form outright.
describe('mlInference.worker — subpath BASE_URL forms', () => {
  it('accepts a root-absolute model URL (production mount root)', async () => {
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 10, modelUrl: '/models/onnx/detector_adcs.onnx' });
    expect(worker.last<{ type: string }>().type).toBe('sessionInfo');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('accepts a subpath-prefixed model URL', async () => {
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 11, modelUrl: '/demo/models/onnx/detector_adcs.onnx' });
    expect(worker.last<{ type: string }>().type).toBe('sessionInfo');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('refuses the worker-relative ./ form and never creates a session', async () => {
    // './models/onnx/...' resolved inside the worker lands under
    // dist/assets/ (the worker chunk's directory) and 404s — the service
    // must hand over a document-resolved pathname instead, so the gate
    // refuses the relative spelling rather than admitting a dead URL.
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 13, modelUrl: './models/onnx/detector_adcs.onnx' });
    const err = worker.last<{ type: string; message: string }>();
    expect(err.type).toBe('error');
    expect(err.message).toMatch(/model URL/i);
    expect(create).not.toHaveBeenCalled();
  });

  it('still refuses traversal under a subpath prefix and never creates a session', async () => {
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 12, modelUrl: '/demo/models/onnx/../../secret.onnx' });
    const err = worker.last<{ type: string; message: string }>();
    expect(err.type).toBe('error');
    expect(err.message).toMatch(/model URL/i);
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a backslash mount segment and never creates a session (cross-origin smuggle)', async () => {
    // Pre-fix `/\evil.com/models/onnx/…` PASSED the gate and `new URL(that,
    // workerUrl)` (ORT's fetch resolution) lands on evil.com — an attacker
    // ONNX in the inference worker. The segment class now excludes `\`.
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 14, modelUrl: '/\\evil.com/models/onnx/detector_adcs.onnx' });
    const err = worker.last<{ type: string; message: string }>();
    expect(err.type).toBe('error');
    expect(err.message).toMatch(/model URL/i);
    expect(create).not.toHaveBeenCalled();
  });

  it('accepts a percent-encoded mount segment end-to-end (session created)', async () => {
    // The service hands over `URL.pathname` (percent-encoded), so a mount
    // like /caf%C3%A9/ reaches the worker in this exact spelling; the gate
    // decodes per segment and accepts — pre-fix every `%` segment refused
    // and the detector silently fell back to z-score.
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 15, modelUrl: '/caf%C3%A9/models/onnx/detector_adcs.onnx' });
    expect(worker.last<{ type: string }>().type).toBe('sessionInfo');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('/caf%C3%A9/models/onnx/detector_adcs.onnx', expect.anything());
  });

  it('refuses an encoded-separator mount segment and never creates a session', async () => {
    stubSession({ label: [0, 1] });
    await worker.sendAsync({ type: 'init', id: 16, modelUrl: '/a%2fb/models/onnx/detector_adcs.onnx' });
    const err = worker.last<{ type: string; message: string }>();
    expect(err.type).toBe('error');
    expect(err.message).toMatch(/model URL/i);
    expect(create).not.toHaveBeenCalled();
  });
});
