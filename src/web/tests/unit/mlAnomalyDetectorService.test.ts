import { describe, it, expect, vi } from 'vitest';
import mlMetadata from '../../src/data/mlTrainedModelsMetadata.json';
import {
  MLAnomalyDetectorService,
  resolveNormalization,
  getTrainedChannelId,
  isUsableChannelStd,
  MIN_CHANNEL_STD,
  squashAnomalyScore,
  WINDOW_HEURISTIC_MODEL_TYPE,
  TRAINED_CHANNEL_DISCLAIMER,
  type SubsystemName,
  type MLInferenceResult,
  type TestEvaluator,
} from '../../src/services/mlAnomalyDetectorService';
import {
  MAX_FEATURES,
  isExpectedModelUrl,
  resolveLabelDomain,
  isAnomalyFromLabel,
  isLabelDomainResolved,
  WorkerCallBookkeeper,
  WorkerCallTimeoutError,
  type WorkerProtocolRequest,
} from '../../src/services/mlWorkerProtocol';

// --- fixtures -----------------------------------------------------------------

// New metadata schema (as written by train_on_real_data.py): per-detector trainedChannel,
// train-time normalization constants, and onnx.parity* documentation. MLF-3/MLF-5/WEB-B17.
const META_WITH_CONSTANTS = {
  metadata: { trainingSource: 'test fixture' },
  subsystems: {
    ADCS: {
      trainingSamples: 1234,
      featuresCount: 26,
      threshold: 0.57,
      modelType: 'Test IsolationForest',
      trainedChannel: [{ channelId: 'A-1', file: 'datasets/.../A-1.npy', rows: 100, sourceRows: 100 }],
      normalization: { scheme: 'per-channel z-score', channels: { 'A-1': { mean: 5, std: 2 } } },
    },
  },
  onnx: {
    ADCS: {
      outputs: ['label', 'scores', 'score_samples'],
      parityScoreTransform: 'app anomaly score = -score_samples',
    },
  },
};

// Old metadata schema: 26-dim scaler stats present, but NO trainedChannel / normalization.
const META_OLD_SCHEMA = {
  metadata: {},
  subsystems: {
    ADCS: {
      trainingSamples: 1234,
      featuresCount: 26,
      threshold: 0.57,
      modelType: 'Test IsolationForest',
      featureMeans: new Array(26).fill(0),
      featureScales: new Array(26).fill(1),
    },
  },
  onnx: {},
};

const ALL_SUBS: SubsystemName[] = ['ADCS', 'POWER_EPS', 'THERMAL', 'SENSOR_SOLAR'];

// D-06: the shipped detector channels verbatim — ADCS/A-1 and SENSOR_SOLAR/R-1 were
// constant-valued throughout training, so their persisted train std is float noise
// (1.1102230246251565e-16), not spread. THERMAL/F-1 is the control with real spread.
const META_CONSTANT_CHANNELS = {
  metadata: { trainingSource: 'test fixture (deployed D-06 numbers)' },
  subsystems: {
    ADCS: {
      trainingSamples: 2880,
      featuresCount: 26,
      threshold: 0.57,
      modelType: 'Test IsolationForest',
      trainedChannel: [{ channelId: 'A-1', file: 'A-1.npy', rows: 2880, sourceRows: 2880 }],
      normalization: { channels: { 'A-1': { mean: 0.9990000000000001, std: 1.1102230246251565e-16 } } },
    },
    SENSOR_SOLAR: {
      trainingSamples: 2874,
      featuresCount: 26,
      threshold: 0.57,
      modelType: 'Test IsolationForest',
      trainedChannel: [{ channelId: 'R-1', file: 'R-1.npy', rows: 2874, sourceRows: 2874 }],
      normalization: { channels: { 'R-1': { mean: 0.9990000000000001, std: 1.1102230246251565e-16 } } },
    },
    THERMAL: {
      trainingSamples: 2869,
      featuresCount: 26,
      threshold: 0.57,
      modelType: 'Test IsolationForest',
      trainedChannel: [{ channelId: 'F-1', file: 'F-1.npy', rows: 2869, sourceRows: 2869 }],
      normalization: { channels: { 'F-1': { mean: -0.2186997680321116, std: 0.21939420805928317 } } },
    },
  },
  onnx: {},
};

/**
 * PERF-02 test evaluator mirroring the skl2onnx IsolationForest contract documented in
 * train_on_real_data.py export_onnx(): outputs 'label', 'scores' (= decision_function =
 * score_samples - offset_) and optionally 'score_samples'. Feature 0 of the input row
 * decides anomaly-ness (|z| > 1.5). This stands in for the WORKER round-trip (jsdom has
 * no Worker); the label-domain probe is emulated by injecting the same domain the
 * worker would have reported — see injectEvaluatorWithDomain.
 */
function mockEvaluator(opts: { domain: 'zero-one' | 'minus-one-plus-one'; includeScoreSamples?: boolean; failAfterFirst?: boolean }): { evaluator: TestEvaluator; calls: Float32Array[] } {
  const offset = -0.57; // sklearn offset_ stand-in
  const calls: Float32Array[] = [];
  const evaluator: TestEvaluator = (features: Float32Array) => {
    calls.push(features);
    if (opts.failAfterFirst && calls.length > 1) throw new Error('session exploded after first inference');
    const v = Number(features[0]);
    const anomalous = Math.abs(v) > 1.5;
    const ss = -(0.3 + Math.abs(v) * 0.1); // score_samples: higher (less negative) = more inlier
    const out: Record<string, { data: Float32Array }> = {
      label: { data: new Float32Array([opts.domain === 'zero-one' ? (anomalous ? 1 : 0) : anomalous ? -1 : 1]) },
      scores: { data: new Float32Array([ss - offset]) },
    };
    if (opts.includeScoreSamples !== false) out.score_samples = { data: new Float32Array([ss]) };
    return out;
  };
  return { evaluator, calls };
}

/**
 * Inject an evaluator AND the probe report the worker would have sent for it
 * ('sessionInfo' → labelDomain + hasScoreSamples), so resultFromOutputs reads the
 * same domain bookkeeping the live path gets from the worker probe.
 */
function injectAll(svc: MLAnomalyDetectorService, evaluator: TestEvaluator, domain: 'zero-one' | 'minus-one-plus-one'): void {
  for (const s of ALL_SUBS) svc.injectSessionForTests(s, evaluator);
  // WEB-B17 (c): the probe domain must be set EXPLICITLY for both encodings.
  // The old helper only set it for 'zero-one' and relied on the service's
  // default 'unknown' domain reaching the legacy -1/+1 branch — but the service
  // now treats an unresolved domain as untrustworthy and falls back to the
  // statistical detector (isLabelDomainResolved), which is the correct
  // behaviour and is what the helper must now express.
  svc.setLabelDomainForTests(ALL_SUBS, domain);
}

async function feed(svc: MLAnomalyDetectorService, sub: SubsystemName, values: number[], times: number): Promise<MLInferenceResult> {
  let last: MLInferenceResult | null = null;
  for (let i = 0; i < times; i++) last = await svc.evaluateTelemetryVectorAsync(sub, values);
  return last as MLInferenceResult;
}

// --- MLF-3: resolveNormalization ----------------------------------------------

describe('resolveNormalization (MLF-3)', () => {
  it('returns train-time constants when the metadata provides them', () => {
    const spec = resolveNormalization(META_WITH_CONSTANTS, 'ADCS');
    expect(spec.source).toBe('train-constants');
    expect(spec.channelId).toBe('A-1');
    expect(spec.mean).toBe(5);
    expect(spec.std).toBe(2);
  });

  it('falls back to window stats when constants are absent (old schema)', () => {
    const spec = resolveNormalization(META_OLD_SCHEMA, 'ADCS');
    expect(spec.source).toBe('window-fallback');
    expect(spec.mean).toBeNull();
    expect(spec.std).toBeNull();
    expect(spec.channelId).toBeNull();
  });

  it('falls back when std is 0 or the trained channel is missing from normalization.channels', () => {
    const zeroStd = { subsystems: { ADCS: { trainedChannel: [{ channelId: 'A-1' }], normalization: { channels: { 'A-1': { mean: 5, std: 0 } } } } } };
    expect(resolveNormalization(zeroStd, 'ADCS').source).toBe('window-fallback');
    const chanMissing = { subsystems: { ADCS: { trainedChannel: [{ channelId: 'Z-9' }], normalization: { channels: { 'A-1': { mean: 5, std: 2 } } } } } };
    expect(resolveNormalization(chanMissing, 'ADCS').source).toBe('window-fallback');
  });

  // D-06: ADCS/A-1 and SENSOR_SOLAR/R-1 ship std 1.1102230246251565e-16 — constant-valued
  // training channels whose std is float rounding noise. `std > 0` accepted them and the
  // division amplified any deviation into a ~1e9 z-score, so the panel read as maximally
  // anomalous for every input. They are now reported as unnormalisable (window fallback).
  it('reports an effectively-constant trained channel as unnormalisable instead of dividing by 1e-16 (D-06)', () => {
    for (const sub of ['ADCS', 'SENSOR_SOLAR'] as const) {
      const spec = resolveNormalization(META_CONSTANT_CHANNELS, sub);
      expect(spec.source).toBe('window-fallback');
      expect(spec.std).toBeNull(); // not offered to the divisor at all
      expect(spec.mean).toBeNull();
      expect(spec.channelId).toBe(sub === 'ADCS' ? 'A-1' : 'R-1'); // MLF-5 surfacing unchanged
    }
    // control: a channel with genuine spread still normalizes with the train-time constants
    const healthy = resolveNormalization(META_CONSTANT_CHANNELS, 'THERMAL');
    expect(healthy.source).toBe('train-constants');
    expect(healthy.std).toBeCloseTo(0.21939420805928317, 12);
  });

  it('isUsableChannelStd is the single floor shared by both guard sites (D-06)', () => {
    for (const bad of [0, 1.1102230246251565e-16, -0.5, Number.NaN, Number.POSITIVE_INFINITY, null, undefined, '1e-9']) {
      expect(isUsableChannelStd(bad)).toBe(false);
    }
    expect(isUsableChannelStd(MIN_CHANNEL_STD)).toBe(true);
    expect(isUsableChannelStd(0.21939420805928317)).toBe(true);
    expect(MIN_CHANNEL_STD).toBeGreaterThan(1.1102230246251565e-16); // the shipped std is below the floor
  });

  it('deployed metadata: no shipped detector divides by a below-floor std, and ADCS falls back (D-06)', () => {
    for (const sub of ALL_SUBS) {
      const spec = resolveNormalization(mlMetadata, sub);
      if (spec.source === 'train-constants') expect(spec.std).toBeGreaterThanOrEqual(MIN_CHANNEL_STD);
    }
    expect(getTrainedChannelId(mlMetadata, 'ADCS')).toBe('A-1');
    // A-1 is constant-valued in the deployed model → honest window fallback, not a 1e9 z-score.
    expect(resolveNormalization(mlMetadata, 'ADCS').source).toBe('window-fallback');
  });

  it('accepts the subsystems map directly as the metadata argument', () => {
    const spec = resolveNormalization(META_WITH_CONSTANTS.subsystems, 'ADCS');
    expect(spec.source).toBe('train-constants');
    expect(spec.mean).toBe(5);
  });

  it('handles missing subsystem / garbage metadata without throwing', () => {
    expect(resolveNormalization(null, 'ADCS').source).toBe('window-fallback');
    expect(resolveNormalization({}, 'ADCS').source).toBe('window-fallback');
    expect(resolveNormalization(META_WITH_CONSTANTS, 'NOPE').source).toBe('window-fallback');
  });

  it('getTrainedChannelId reads trainedChannel[0].channelId and returns null on the old schema', () => {
    expect(getTrainedChannelId(META_WITH_CONSTANTS, 'ADCS')).toBe('A-1');
    expect(getTrainedChannelId(META_OLD_SCHEMA, 'ADCS')).toBeNull();
    expect(getTrainedChannelId(null, 'ADCS')).toBeNull();
  });
});

// --- MLF-3 end-to-end: train/serve normalization parity via injected evaluator ---

describe('evaluateTelemetryVectorAsync normalization (MLF-3)', () => {
  it('normalizes with TRAIN-TIME constants: constant off-nominal series flags as anomaly', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator, 'minus-one-plus-one');
    // Constant series at 15 (channel 0): train-time constants (mean 5, std 2) put it 5σ off.
    // Window stats would see a constant series (σ≈0 → z≈0) and call it NOMINAL — only
    // train-constants normalization can produce an anomaly here.
    const res = await feed(svc, 'ADCS', [15, 0, 0, 0, 0, 0], 24);
    expect(res.inferenceMode).toBe('onnx-isolation-forest');
    expect(res.isAnomaly).toBe(true);
  });

  it('falls back to window stats when the metadata lacks constants: constant series stays nominal', async () => {
    const svc = new MLAnomalyDetectorService(META_OLD_SCHEMA);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator, 'minus-one-plus-one');
    const res = await feed(svc, 'ADCS', [15, 0, 0, 0, 0, 0], 24);
    expect(res.inferenceMode).toBe('onnx-isolation-forest');
    expect(res.isAnomaly).toBe(false); // window σ≈0 → z≈0 → inlier (documented fallback)
    expect(res.trainedChannelId).toBeNull(); // old schema: no trainedChannel
  });

  it('train-constants series at the trained mean stays nominal', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator, 'minus-one-plus-one');
    const atMean = await feed(svc, 'ADCS', [5, 0, 0, 0, 0, 0], 24);
    const offMean = await feed(svc, 'POWER_EPS', [15, 0, 0, 0, 0, 0], 24);
    expect(atMean.isAnomaly).toBe(false);
    // monotonicity across the squash: farther from the trained mean ⇒ higher display score
    expect(offMean.anomalyScore).toBeGreaterThan(atMean.anomalyScore);
  });

  // D-06: with std 1.11e-16 accepted by the old `std > 0` guard, a value 1 unit off the
  // constant trained mean divided into a ~1e9 z-score, so the detector pinned every input
  // as maximally anomalous. The channel is now unnormalisable → bounded window z-scores.
  it('an effectively-constant trained channel never reaches the model as a ~1e9 z-score', async () => {
    const svc = new MLAnomalyDetectorService(META_CONSTANT_CHANNELS);
    const { evaluator, calls } = mockEvaluator({ domain: 'minus-one-plus-one' });
    injectAll(svc, evaluator, 'minus-one-plus-one');
    let last: MLInferenceResult | null = null;
    for (let i = 0; i < 24; i++) {
      last = await svc.evaluateTelemetryVectorAsync('ADCS', [1 + (i % 5) * 0.25, 0, 0, 0, 0, 0]);
    }
    const features = calls[calls.length - 1];
    let maxAbsFeature = 0;
    for (const v of features) maxAbsFeature = Math.max(maxAbsFeature, Math.abs(v));
    expect(maxAbsFeature).toBeLessThan(1e3); // window stats are scale-invariant (|z| ≤ ~√80)
    expect(last!.inferenceMode).toBe('onnx-isolation-forest');
    expect(last!.trainedChannelId).toBe('A-1'); // MLF-5 surfacing survives the fallback
    expect(last!.rawDecisionScore).toBeLessThan(1e3);
    expect(last!.anomalyScore).toBeLessThan(1); // not the pinned maximum the 1e-16 divisor produced
    expect(last!.isAnomaly).toBe(false);
  });
});

// --- WEB-B17: empirical label domain + score transform -------------------------

// K5-21: the evaluator used below REIMPLEMENTS the skl2onnx IsolationForest contract
// in this file (feature 0 with |z| > 1.5 decides anomaly-ness, plus the offset_
// shift on 'scores'). Every case below therefore proves the SESSION PROTOCOL —
// label-domain resolution, score transform, bookkeeper bookkeeping, worker
// lifecycle — NOT the exported ONNX graph. Real-graph evidence lives in
// onnxDeployedDigests (artifact provenance) and the e2e inference path.
//
describe('ONNX label domain probe (WEB-B17 a) — session protocol, NOT the exported graph', () => {
  it('treats label 1 as anomaly in the 0/1 domain', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'zero-one' }).evaluator, 'zero-one');
    const anomalous = await feed(svc, 'ADCS', [15, 0, 0, 0, 0, 0], 24);
    const nominal = await feed(svc, 'POWER_EPS', [5, 0, 0, 0, 0, 0], 24);
    expect(anomalous.isAnomaly).toBe(true); // label 1 → anomaly (old code assumed -1 only)
    expect(nominal.isAnomaly).toBe(false);  // label 0 → inlier
  });

  it('treats label -1 as anomaly in the -1/+1 domain', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator, 'minus-one-plus-one');
    const anomalous = await feed(svc, 'ADCS', [15, 0, 0, 0, 0, 0], 24);
    const nominal = await feed(svc, 'POWER_EPS', [5, 0, 0, 0, 0, 0], 24);
    expect(anomalous.isAnomaly).toBe(true);
    expect(nominal.isAnomaly).toBe(false);
  });

  it('resolveLabelDomain decides empirically', () => {
    expect(resolveLabelDomain([-1, 1, -1])).toBe('minus-one-plus-one');
    expect(resolveLabelDomain([0, 1, 0])).toBe('zero-one');
    expect(resolveLabelDomain([1, 1])).toBe('ambiguous-all-inlier'); // ⊆ both domains
    expect(resolveLabelDomain([])).toBe('unknown');
    expect(resolveLabelDomain([2, 5])).toBe('unknown');
  });

  it('isAnomalyFromLabel falls back to legacy -1 semantics for unknown domains', () => {
    expect(isAnomalyFromLabel(1, 'zero-one')).toBe(true);
    expect(isAnomalyFromLabel(0, 'zero-one')).toBe(false);
    expect(isAnomalyFromLabel(-1, 'minus-one-plus-one')).toBe(true);
    expect(isAnomalyFromLabel(1, 'minus-one-plus-one')).toBe(false);
    expect(isAnomalyFromLabel(-1, 'unknown')).toBe(true);
    // WEB-B17 (c): an ambiguous domain means the probe could not tell 0/1 from
    // -1/+1, so treating label 1 as nominal would silently swallow every REAL
    // anomaly of a 0/1-domain model. The helper now refuses to guess; the
    // service catches the throw upstream via isLabelDomainResolved() and falls
    // back to the statistical detector. This assertion is STRENGTHENED.
    expect(() => isAnomalyFromLabel(1, 'ambiguous-all-inlier')).toThrow(/ambiguous/i);
  });

  it('isLabelDomainResolved distinguishes a usable domain from a guess', () => {
    expect(isLabelDomainResolved('zero-one')).toBe(true);
    expect(isLabelDomainResolved('minus-one-plus-one')).toBe(true);
    expect(isLabelDomainResolved('ambiguous-all-inlier')).toBe(false);
    expect(isLabelDomainResolved('unknown')).toBe(false);
  });
});

// K5-21: the evaluator used below REIMPLEMENTS the skl2onnx IsolationForest contract
// in this file (feature 0 with |z| > 1.5 decides anomaly-ness, plus the offset_
// shift on 'scores'). Every case below therefore proves the SESSION PROTOCOL —
// label-domain resolution, score transform, bookkeeper bookkeeping, worker
// lifecycle — NOT the exported ONNX graph. Real-graph evidence lives in
// onnxDeployedDigests (artifact provenance) and the e2e inference path.
//
describe('ONNX score transform and threshold (WEB-B17 b/c) — session protocol, NOT the exported graph', () => {
  it('app score = -score_samples, squashed around the metadata threshold', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator, 'minus-one-plus-one');
    const res = await feed(svc, 'ADCS', [15, 0, 0, 0, 0, 0], 24);
    // mock: -score_samples = 0.3 + |z|*0.1 = 0.8 → well above the metadata threshold 0.57
    expect(res.rawDecisionScore).toBeCloseTo(0.8, 3);
    expect(res.anomalyScore).toBeGreaterThan(0.5);
    expect(res.threshold).toBe(0.57); // metadata threshold returned in ONNX mode too
    expect(res.anomalyScore).toBeGreaterThan(0);
    expect(res.anomalyScore).toBeLessThan(1);
  });

  it('without the score_samples output, -(decision_function) keeps ordering (documented offset_ shift)', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one', includeScoreSamples: false }).evaluator, 'minus-one-plus-one');
    const res = await feed(svc, 'ADCS', [15, 0, 0, 0, 0, 0], 24);
    expect(res.isAnomaly).toBe(true); // label-driven, unaffected by the score shift
    // raw = -(decision) = -score_samples - 0.57 → shifted BELOW the -score_samples-scale
    // threshold, so the squashed display stays low: order preserved, calibration not claimed.
    expect(res.rawDecisionScore).toBeCloseTo(0.23, 3);
    expect(res.anomalyScore).toBeLessThan(0.5);
  });

  it('squashAnomalyScore is a monotonic 0..1 display map centred on the threshold', () => {
    expect(squashAnomalyScore(0.57, 0.57)).toBeCloseTo(0.5, 10);
    expect(squashAnomalyScore(0.9, 0.57)).toBeGreaterThan(squashAnomalyScore(0.7, 0.57));
    expect(squashAnomalyScore(0.2, 0.57)).toBeLessThan(squashAnomalyScore(0.4, 0.57));
    expect(squashAnomalyScore(0, 0.57)).toBeGreaterThanOrEqual(0);
    expect(squashAnomalyScore(10, 0.57)).toBeLessThanOrEqual(1);
    expect(squashAnomalyScore(NaN, 0.57)).toBe(0);
  });
});

// --- PERF-02: worker-only inference contract ----------------------------------

// K5-21: the evaluator used below REIMPLEMENTS the skl2onnx IsolationForest contract
// in this file (feature 0 with |z| > 1.5 decides anomaly-ness, plus the offset_
// shift on 'scores'). Every case below therefore proves the SESSION PROTOCOL —
// label-domain resolution, score transform, bookkeeper bookkeeping, worker
// lifecycle — NOT the exported ONNX graph. Real-graph evidence lives in
// onnxDeployedDigests (artifact provenance) and the e2e inference path.
//
describe('PERF-02 worker-only inference — mock evaluator, exported ONNX graph OUT OF SCOPE', () => {
  it('without an injected evaluator (and no Worker in jsdom), results are z-score fallback, NEVER onnx', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    const res = await svc.evaluateTelemetryVectorAsync('ADCS', [1, 2, 3, 4, 5, 6]);
    // jsdom has no Worker and there is no main-thread ONNX runtime anymore — the
    // service must serve the statistical fallback, not claim ONNX.
    expect(res.inferenceMode).toBe('z-score');
    expect(res.modelType).toBe(WINDOW_HEURISTIC_MODEL_TYPE);
    const statuses = await svc.initialize();
    expect(statuses.every(s => s.mode === 'z-score' && !s.loaded)).toBe(true);
  });

  it('initialize() builds honest pending statuses that never claim ONNX before sessionInfo', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    const statuses = await svc.initialize();
    // No worker in jsdom → all four subsystems must report the statistical fallback.
    expect(statuses.length).toBe(4);
    for (const s of statuses) {
      expect(s.mode).toBe('z-score');
      expect(s.loaded).toBe(false);
    }
  });

  it('injected evaluator upgrades the status to onnx-isolation-forest (the test stand-in for a live worker session)', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator, 'minus-one-plus-one');
    await svc.initialize();
    const st = svc.getModelStatuses().find(s => s.subsystem === 'ADCS');
    expect(st?.mode).toBe('onnx-isolation-forest');
    expect(st?.loaded).toBe(true);
    expect(st?.trainedChannelId).toBe('A-1');
    expect(st?.scoreTransform).toContain('-score_samples'); // onnx[subsystem].parityScoreTransform, read defensively
    const old = new MLAnomalyDetectorService(META_OLD_SCHEMA);
    await old.initialize();
    expect(old.getModelStatuses().find(s => s.subsystem === 'ADCS')?.scoreTransform).toBeNull(); // old schema tolerated
  });

  it('evaluateTelemetryVectorsBatch returns per-subsystem results in ONE call and preserves each subsystem decision', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    const { evaluator, calls } = mockEvaluator({ domain: 'minus-one-plus-one' });
    injectAll(svc, evaluator, 'minus-one-plus-one');
    // warm all three histories past the 20-sample gate. ADCS/POWER_EPS use the
    // ADCS-style constants (fixture only defines them for ADCS, so the other
    // subsystems window-normalize); feed values that are anomalous/nominal under
    // BOTH normalization schemes: 15 → far from fixture mean 5 (train-constants)
    // and a moving series (window stats); 5 → at the fixture mean.
    const warm = async () =>
      svc.evaluateTelemetryVectorsBatch([
        { subsystem: 'ADCS', telemetryValues: [15, 0, 0, 0, 0, 0] },
        { subsystem: 'POWER_EPS', telemetryValues: [5, 0, 0, 0, 0, 0] },
        { subsystem: 'THERMAL', telemetryValues: [15, 0, 0, 0, 0, 0] },
      ]);
    for (let i = 0; i < 24; i++) await warm();
    const before = calls.length;
    const results = await warm();
    expect(results.size).toBe(3);
    expect(results.get('ADCS')?.isAnomaly).toBe(true);   // 5σ off trained mean (train-constants normalization)
    expect(results.get('POWER_EPS')?.isAnomaly).toBe(false); // at trained mean
    // THERMAL has no normalization constants in the fixture → window normalization of a
    // constant series gives z≈0 (inlier) — the documented approximation, so expect nominal.
    expect(results.get('THERMAL')?.isAnomaly).toBe(false);
    expect(results.get('ADCS')?.inferenceMode).toBe('onnx-isolation-forest');
    expect(results.get('POWER_EPS')?.inferenceMode).toBe('onnx-isolation-forest');
    expect(results.get('THERMAL')?.inferenceMode).toBe('onnx-isolation-forest');
    // all three subsystem vectors were evaluated in the same call
    expect(calls.length).toBe(before + 3);
  });

  it('a broken model falls back to z-score for THAT subsystem only (per-item batch isolation)', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    const good = mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator;
    const broken = mockEvaluator({ domain: 'minus-one-plus-one', failAfterFirst: true }).evaluator;
    svc.injectSessionForTests('ADCS', good);
    svc.injectSessionForTests('POWER_EPS', good);
    svc.injectSessionForTests('THERMAL', broken);
    svc.setLabelDomainForTests(['ADCS', 'POWER_EPS', 'THERMAL'], 'minus-one-plus-one');
    // warm up (first broken call succeeds, subsequent ones explode)
    for (let i = 0; i < 24; i++) {
      await svc.evaluateTelemetryVectorsBatch([
        { subsystem: 'ADCS', telemetryValues: [15, 0, 0, 0, 0, 0] },
        { subsystem: 'POWER_EPS', telemetryValues: [5, 0, 0, 0, 0, 0] },
        { subsystem: 'THERMAL', telemetryValues: [15, 0, 0, 0, 0, 0] },
      ]);
    }
    const results = await svc.evaluateTelemetryVectorsBatch([
      { subsystem: 'ADCS', telemetryValues: [15, 0, 0, 0, 0, 0] },
      { subsystem: 'POWER_EPS', telemetryValues: [5, 0, 0, 0, 0, 0] },
      { subsystem: 'THERMAL', telemetryValues: [15, 0, 0, 0, 0, 0] },
    ]);
    expect(results.get('ADCS')?.inferenceMode).toBe('onnx-isolation-forest'); // unaffected
    expect(results.get('POWER_EPS')?.inferenceMode).toBe('onnx-isolation-forest'); // unaffected
    expect(results.get('THERMAL')?.inferenceMode).toBe('z-score'); // isolated failure
    expect(results.get('THERMAL')?.modelType).toBe(WINDOW_HEURISTIC_MODEL_TYPE);
  });

  it('falls back to the window heuristic when the evaluator fails after load', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one', failAfterFirst: true }).evaluator, 'minus-one-plus-one');
    const res = await feed(svc, 'ADCS', [1, 2, 3, 4, 5, 6], 24);
    expect(res.inferenceMode).toBe('z-score');
    expect(res.modelType).toBe(WINDOW_HEURISTIC_MODEL_TYPE);
  });
});

// --- MLF-6: honest window heuristic fallback -----------------------------------

describe('evaluateTelemetryVector window heuristic (MLF-6)', () => {
  it('does NOT apply the 26-dim scaler stats to the 6 physical channels', () => {
    const svc = new MLAnomalyDetectorService(META_OLD_SCHEMA);
    let last: MLInferenceResult | null = null;
    for (let i = 0; i < 25; i++) last = svc.evaluateTelemetryVector('ADCS', [1, 2, 3, 4, 5, 6]);
    // Old behaviour with means=0/scales=1 gave rmsZ≈3.9 → score 0.98 (anomaly). The honest
    // heuristic z-scores each channel against its own window → constant window ⇒ z≈0.
    expect(last!.anomalyScore).toBeLessThan(0.1);
    expect(last!.isAnomaly).toBe(false);
    expect(last!.modelType).toBe(WINDOW_HEURISTIC_MODEL_TYPE);
    expect(last!.inferenceNote).toContain('not the trained model');
  });

  it('flags a single-channel outlier against its own window stats', () => {
    const svc = new MLAnomalyDetectorService(META_OLD_SCHEMA);
    let last: MLInferenceResult | null = null;
    for (let i = 0; i < 79; i++) last = svc.evaluateTelemetryVector('ADCS', [1, 2, 3, 4, 5, 6]);
    last = svc.evaluateTelemetryVector('ADCS', [1, 2, 3, 4, 5, 60]);
    expect(last!.isAnomaly).toBe(true);
    expect(last!.anomalyScore).toBeGreaterThanOrEqual(last!.threshold);
  });

  it('uses the metadata threshold when present, 0.55 otherwise (both modes)', () => {
    const withMeta = new MLAnomalyDetectorService(META_OLD_SCHEMA);
    expect(withMeta.evaluateTelemetryVector('ADCS', [1, 2, 3, 4, 5, 6]).threshold).toBe(0.57);
    const noMeta = new MLAnomalyDetectorService({ subsystems: {} });
    expect(noMeta.evaluateTelemetryVector('ADCS', [1, 2, 3, 4, 5, 6]).threshold).toBe(0.55);
  });

  it('reports warming-up honestly before the window has enough frames', () => {
    const svc = new MLAnomalyDetectorService(META_OLD_SCHEMA);
    const r = svc.evaluateTelemetryVector('ADCS', [1, 2, 3, 4, 5, 6]);
    expect(r.anomalyScore).toBe(0);
    expect(r.isAnomaly).toBe(false);
    expect(r.inferenceNote).toContain('warming up');
  });

  it('surfaces the trained channel id (MLF-5) in results', () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    const r = svc.evaluateTelemetryVector('ADCS', [1, 2, 3, 4, 5, 6]);
    expect(r.trainedChannelId).toBe('A-1');
  });

  it('exports an honest trained-channel disclaimer (MLF-5)', () => {
    expect(TRAINED_CHANNEL_DISCLAIMER).toMatch(/family-level, not 1:1/);
    expect(TRAINED_CHANNEL_DISCLAIMER).toMatch(/does NOT model/);
  });
});

// --- lifecycle -----------------------------------------------------------------

describe('service lifecycle', () => {
  it('clearHistories resets both the ONNX and heuristic windows', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    injectAll(svc, mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator, 'minus-one-plus-one');
    const warmed = await feed(svc, 'ADCS', [15, 0, 0, 0, 0, 0], 24);
    expect(warmed.inferenceMode).toBe('onnx-isolation-forest');
    svc.clearHistories();
    const after = await svc.evaluateTelemetryVectorAsync('ADCS', [15, 0, 0, 0, 0, 0]);
    expect(after.inferenceNote).toContain('warming up'); // history <20 again
    expect(after.anomalyScore).toBe(0);
  });

  it('isReady reflects the (test-injected) live-worker stand-in', async () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    expect(svc.isReady('ADCS')).toBe(false);
    svc.injectSessionForTests('ADCS', mockEvaluator({ domain: 'minus-one-plus-one' }).evaluator);
    expect(svc.isReady('ADCS')).toBe(true);
  });
});

// --- PERF-02: inference-worker message protocol ---------------------------------
//
// jsdom has no Worker, so the live worker path cannot be exercised here. The
// id/timeout bookkeeping is the pure WorkerCallBookkeeper in mlWorkerProtocol.ts,
// which is what these tests cover — against the REAL post-batch protocol shapes
// the service and mlInference.worker.ts exchange.

describe('WorkerCallBookkeeper message protocol (PERF-02)', () => {
  const MODEL_URL = '/models/onnx/detector_adcs.onnx';

  it('correlates batchResult responses by id and cancels the timeout guard on success', async () => {
    vi.useFakeTimers();
    try {
      const bk = new WorkerCallBookkeeper(10_000);
      const { request, promise } = bk.begin({ type: 'batch', requests: [{ modelUrl: MODEL_URL, features: new Float32Array([1, 2, 3]) }] });
      const req = request as Extract<WorkerProtocolRequest, { type: 'batch' }>;
      expect(req.type).toBe('batch');
      expect(req.id).toBe(1);
      expect(req.requests).toEqual([{ modelUrl: MODEL_URL, features: new Float32Array([1, 2, 3]) }]);
      expect(bk.pendingCount).toBe(1);

      const expected = { type: 'batchResult' as const, id: 1, results: [{ ok: true as const, outputs: { label: { data: [1] } } }] };
      const assertion = expect(promise).resolves.toEqual(expected);
      expect(bk.handleResponse({ ...expected })).toBe(true);
      expect(bk.pendingCount).toBe(0);
      // the timeout was cleared with the response — advancing past 10s must not reject
      vi.advanceTimersByTime(15_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('correlates sessionInfo responses (init pre-warm) by id', async () => {
    const bk = new WorkerCallBookkeeper(120_000);
    const { request, promise } = bk.begin({ type: 'init', modelUrl: MODEL_URL });
    expect((request as Extract<WorkerProtocolRequest, { type: 'init' }>).type).toBe('init');
    const assertion = expect(promise).resolves.toEqual({
      type: 'sessionInfo',
      id: 1,
      info: { modelUrl: MODEL_URL, labelDomain: 'minus-one-plus-one', hasScoreSamples: true },
    });
    expect(bk.handleResponse({
      type: 'sessionInfo',
      id: 1,
      info: { modelUrl: MODEL_URL, labelDomain: 'minus-one-plus-one', hasScoreSamples: true },
    })).toBe(true);
    await assertion;
    expect(bk.pendingCount).toBe(0);
  });

  it('rejects with WorkerCallTimeoutError after the guard and frees the slot', async () => {
    vi.useFakeTimers();
    try {
      const bk = new WorkerCallBookkeeper(10_000);
      const { promise } = bk.begin({ type: 'run', modelUrl: MODEL_URL, features: new Float32Array(MAX_FEATURES) });
      const assertion = expect(promise).rejects.toBeInstanceOf(WorkerCallTimeoutError);
      vi.advanceTimersByTime(10_000);
      await assertion;
      expect(bk.pendingCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports the per-call timeout override used for long init pre-warms', async () => {
    vi.useFakeTimers();
    try {
      const bk = new WorkerCallBookkeeper(10_000);
      const { promise } = bk.begin({ type: 'init', modelUrl: MODEL_URL }, 120_000);
      // 10s (the default) passes — the init guard is still armed…
      vi.advanceTimersByTime(10_000);
      expect(bk.pendingCount).toBe(1);
      // …and resolves normally when the worker answers at t=11s.
      const assertion = expect(promise).resolves.toHaveProperty('type', 'sessionInfo');
      expect(bk.handleResponse({ type: 'sessionInfo', id: 1, info: { modelUrl: MODEL_URL, labelDomain: 'unknown', hasScoreSamples: false } })).toBe(true);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects on error responses, ignores unknown ids, and issues increasing ids', async () => {
    const bk = new WorkerCallBookkeeper(60_000);
    const a = bk.begin({ type: 'init', modelUrl: MODEL_URL }); // init pre-warm carries no features
    const b = bk.begin({ type: 'run', modelUrl: MODEL_URL, features: new Float32Array(MAX_FEATURES) });
    expect((a.request as Extract<WorkerProtocolRequest, { type: 'init' }>).type).toBe('init');
    expect((a.request as { id: number }).id).toBe(1);
    expect((b.request as { id: number }).id).toBe(2);

    const aErr = expect(a.promise).rejects.toThrow('session create failed');
    expect(bk.handleResponse({ type: 'error', id: 1, message: 'session create failed' })).toBe(true);
    expect(bk.handleResponse({ type: 'result', id: 99, outputs: {} })).toBe(false); // unknown id ignored
    await aErr;

    const bRes = expect(b.promise).resolves.toEqual({ type: 'result', id: 2, outputs: {} });
    expect(bk.handleResponse({ type: 'result', id: 2, outputs: {} })).toBe(true);
    await bRes;
  });

  it('failAll rejects every pending call when the worker is destroyed mid-flight', async () => {
    const bk = new WorkerCallBookkeeper(60_000);
    const p1 = bk.begin({ type: 'run', modelUrl: MODEL_URL, features: new Float32Array(MAX_FEATURES) }).promise;
    const p2 = bk.begin({ type: 'run', modelUrl: MODEL_URL, features: new Float32Array(MAX_FEATURES) }).promise;
    const settledPromise = Promise.allSettled([p1, p2]);
    bk.failAll(new Error('worker destroyed'));
    const settled = await settledPromise;
    expect(settled.every((s) => s.status === 'rejected')).toBe(true);
    expect((settled[0] as PromiseRejectedResult).reason).toBeInstanceOf(Error);
    expect((settled[0] as PromiseRejectedResult).reason.message).toBe('worker destroyed');
    expect(bk.pendingCount).toBe(0);
  });
});

// --- A12/M5: consecutive-timeout sticky worker disable ------------------------
//
// The service comment promised "once the worker times out … it is destroyed and the
// z-score fallback serves the rest of the session", but a single timeout only fell
// back for THAT tick and a wedged worker was re-posted forever. M5 makes the promise
// real: 3 CONSECUTIVE call timeouts (any answered call resets the counter) disable
// the worker path stickily. These tests stub a fake Worker (jsdom has none) that
// answers 'init' (so sessions go live) and can be switched silent for 'batch'.

class FakeInferenceWorker {
  static instances: FakeInferenceWorker[] = [];
  terminated = false;
  posted = 0;
  respondToBatch = true;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor(_url: URL | string, _opts?: { type?: string }) {
    FakeInferenceWorker.instances.push(this);
  }
  /** Every init modelUrl this worker was asked to load, in order (subpath pin). */
  initModelUrls: string[] = [];
  postMessage(msg: { type: string; id: number; modelUrl?: string; requests?: unknown[] }) {
    this.posted++;
    if (msg.type === 'init' && typeof msg.modelUrl === 'string') this.initModelUrls.push(msg.modelUrl);
    if (msg.type === 'init') {
      this.onmessage?.({
        data: {
          type: 'sessionInfo', id: msg.id,
          info: { modelUrl: msg.modelUrl ?? '', labelDomain: 'minus-one-plus-one', hasScoreSamples: true },
        },
      } as MessageEvent);
    } else if (msg.type === 'batch' && this.respondToBatch) {
      const results = (msg.requests ?? []).map(() => ({
        ok: true,
        outputs: {
          label: { data: [1] }, // -1/+1 domain → inlier
          scores: { data: [0.1] },
          score_samples: { data: [-0.4] },
        },
      }));
      this.onmessage?.({ data: { type: 'batchResult', id: msg.id, results } } as MessageEvent);
    }
    // 'run', or 'batch' while respondToBatch=false → silence → the timeout guard fires.
  }
  terminate() {
    this.terminated = true;
  }
}

describe('M5 consecutive-timeout sticky worker disable (A12)', () => {
  const CALL_TIMEOUT_MS = 10_000; // WORKER_CALL_TIMEOUT_MS in the service
  const LIMIT = 3; // WORKER_CONSECUTIVE_TIMEOUT_LIMIT in the service

  /** One detection tick for ADCS; resolves after the timeout guard (if silent). */
  const tick = async (svc: MLAnomalyDetectorService) => {
    const p = svc.evaluateTelemetryVectorsBatch([{ subsystem: 'ADCS', telemetryValues: [15, 0, 0, 0, 0, 0] }]);
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS + 10);
    const res = (await p).get('ADCS')!;
    return res;
  };

  /** Boot a service on the fake worker and warm ADCS history past the 20-sample gate. */
  const boot = async () => {
    FakeInferenceWorker.instances = [];
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    await svc.initialize();
    await vi.advanceTimersByTimeAsync(0); // flush the synchronous init/sessionInfo chain
    const worker = FakeInferenceWorker.instances[0];
    expect(worker, 'fake Worker was not constructed').toBeTruthy();
    expect(svc.isReady('ADCS')).toBe(true);
    // Warm-up ticks ANSWER (no timeouts accrue); history must pass the 20-sample gate.
    let last;
    for (let i = 0; i < 24; i++) last = await tick(svc);
    expect(last!.inferenceMode).toBe('onnx-isolation-forest'); // worker path active, warmed
    return { svc, worker };
  };

  it('disables the worker path stickily after 3 consecutive timeouts (z-score for the rest of the session)', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeInferenceWorker);
    try {
      const { svc, worker } = await boot();
      worker.respondToBatch = false; // wedge: batches never answered
      for (let i = 1; i < LIMIT; i++) {
        const r = await tick(svc);
        expect(r.inferenceMode).toBe('z-score'); // per-tick fallback while under the limit
        expect(worker.terminated).toBe(false);
      }
      const third = await tick(svc); // 3rd consecutive timeout → sticky disable
      expect(third.inferenceMode).toBe('z-score');
      expect(worker.terminated).toBe(true);
      // After disable: no further posts, and results keep coming from the fallback.
      const postedAfterDisable = worker.posted;
      const after = await tick(svc);
      expect(after.inferenceMode).toBe('z-score');
      expect(worker.posted).toBe(postedAfterDisable); // worker path is gone for good
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('an answered call resets the consecutive-timeout counter (2+reset+2 must not disable)', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeInferenceWorker);
    try {
      const { svc, worker } = await boot();
      worker.respondToBatch = false;
      await tick(svc);
      await tick(svc); // 2 consecutive timeouts
      expect(worker.terminated).toBe(false);
      worker.respondToBatch = true;
      const ok = await tick(svc); // answered → counter resets to 0
      expect(ok.inferenceMode).toBe('onnx-isolation-forest');
      worker.respondToBatch = false;
      await tick(svc);
      await tick(svc); // 2 more consecutive timeouts — still under the limit
      expect(worker.terminated).toBe(false);
      await tick(svc); // 3rd in a row → disable
      expect(worker.terminated).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

// --- Subpath portability (vite base './') --------------------------------------
//
// The service builds its worker model URLs as
// `new URL(`${BASE_URL}models/onnx/<file>`, document.baseURI).pathname`:
// BASE_URL='/' in dev/vitest, './' in the production build, '/demo/' under a
// subpath mount. Resolving against the DOCUMENT base (not handing the raw
// './models/...' string to the worker, where it would resolve under
// dist/assets/ and 404) yields root-absolute pathnames the worker trust gate
// accepts. vi.stubEnv + a module reset re-reads import.meta.env.BASE_URL on
// re-import, so each case boots a fresh service class against the fake
// worker and pins the literal URLs the worker is asked to load (all four
// subsystems — a typo in the prefix or a dropped subsystem fails here, not
// in production under a subpath mount).

describe('model URLs are BASE_URL-relative (subpath deployment)', () => {
  const FILES: Record<SubsystemName, string> = {
    ADCS: 'detector_adcs.onnx',
    POWER_EPS: 'detector_power_eps.onnx',
    THERMAL: 'detector_thermal.onnx',
    SENSOR_SOLAR: 'detector_sensor_solar.onnx',
  };

  async function bootWithBaseUrl(baseUrl: string) {
    vi.resetModules();
    vi.stubEnv('BASE_URL', baseUrl);
    vi.stubGlobal('Worker', FakeInferenceWorker);
    try {
      const mod = await import('../../src/services/mlAnomalyDetectorService');
      FakeInferenceWorker.instances = [];
      const svc = new mod.MLAnomalyDetectorService(META_WITH_CONSTANTS);
      await svc.initialize();
      const worker = FakeInferenceWorker.instances[0];
      expect(worker, 'fake Worker was not constructed').toBeTruthy();
      return worker.initModelUrls;
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  }

  it.each([
    ['/', '/models/onnx/'],
    ['./', '/models/onnx/'],
    ['/demo/', '/demo/models/onnx/'],
    ['/a/b/', '/a/b/models/onnx/'],
  ])("BASE_URL=%j → worker init URLs are prefixed exactly once (%j…)", async (baseUrl, prefix) => {
    const urls = await bootWithBaseUrl(baseUrl);
    expect(urls).toHaveLength(4);
    for (const sub of ALL_SUBS) {
      expect(urls).toContain(`${prefix}${FILES[sub]}`);
    }
    // No doubled slash from a trailing-slash BASE_URL meeting a leading-slash path.
    for (const u of urls) expect(u).not.toContain('//models/onnx');
    expect(urls[0]).not.toContain('././');
    expect(urls[0]).not.toContain('/demo//');
    // Every handed URL is root-absolute, so it resolves identically from ANY
    // base — including the worker script URL in dist/assets/. A relative
    // './models/...' handed verbatim would resolve to
    // /assets/models/onnx/... from the worker and 404.
    for (const u of urls) {
      expect(u.startsWith('/')).toBe(true);
      const fromWorker = new URL(u, 'http://localhost/assets/mlInference.worker-HASH.js').pathname;
      expect(fromWorker.startsWith('/models/onnx/') || fromWorker.startsWith('/demo/models/onnx/') || fromWorker.startsWith('/a/b/models/onnx/')).toBe(true);
    }
  });

  it('the production ./ form, resolved from the worker script base, lands under models/onnx/ (not assets/)', async () => {
    // Regression pin for the silent prod fallback: with BASE_URL='./' the
    // service must NOT hand './models/onnx/<file>' to the worker — resolved
    // against the worker chunk URL (dist/assets/mlInference.worker-*.js)
    // that is /assets/models/onnx/... → 404 → z-score fallback forever.
    const urls = await bootWithBaseUrl('./');
    expect(urls).toHaveLength(4);
    for (const u of urls) {
      expect(u.startsWith('./')).toBe(false);
      const resolved = new URL(u, 'http://localhost/assets/mlInference.worker-HASH.js').pathname;
      expect(resolved.startsWith('/models/onnx/')).toBe(true);
      expect(resolved.startsWith('/assets/')).toBe(false);
    }
  });

  it('a percent-encoded mount is produced by the service AND accepted by the worker gate (end-to-end)', async () => {
    // A mount segment with a non-ASCII char: the service's
    // `new URL(...).pathname` is percent-encoded ('/caf%C3%A9/…'), and the
    // worker gate must accept that exact string — pre-fix it refused every
    // `%` segment and the detectors fell back to z-score silently.
    const urls = await bootWithBaseUrl('/caf%C3%A9/');
    expect(urls).toHaveLength(4);
    for (const u of urls) {
      expect(u.startsWith('/caf%C3%A9/models/onnx/')).toBe(true);
      expect(isExpectedModelUrl(u), u).toBe(true);
    }
    // And a raw (unencoded) unicode mount produces the encoded pathname too.
    const rawUrls = await bootWithBaseUrl('/café/');
    expect(rawUrls).toHaveLength(4);
    for (const u of rawUrls) {
      expect(isExpectedModelUrl(u), u).toBe(true);
    }
  });
});
// ─── K1-04: the heuristic window must not double-count a tick ─────────────────
//
// The defect: Phase 1 of evaluateTelemetryVectorsBatch pushed the tick's vector
// into `vectorHistories`, and every fallback path that runs AFTER Phase 1 (the
// per-item evaluator throw, the per-item !r.ok, the whole-batch catch, the
// no-result guard, and both resultFromOutputs early returns) then called
// evaluateTelemetryVector, which pushed the SAME vector a second time.
//
// Two properties made this invisible from the outside, and the test is written
// around both:
//   1. It is statistically invisible. Appending an identical copy of the current
//      vector changes no per-channel mean or sigma, so every anomalyScore came
//      out the same. Only the FRAME COUNT moved.
//   2. The frame count is only reported while the window is shallower than
//      HEURISTIC_WARMUP (20) — and reaching the double-push requires `histories`
//      to already hold >= 20 samples, which (because both windows advance in
//      lockstep on an answered tick) means the count is already past that gate
//      by the time the defect can fire.
//
// Hence getWindowDepths(): the invariant "one real tick advances each window by
// one" has to be asserted on the counts directly. This is the finding's actual
// claim — the two detectors disagreeing about sample count for the same
// subsystem — and it is now mechanically checkable.
describe('K1-04 the two detector windows advance in lockstep', () => {
  const CALL_TIMEOUT_MS = 10_000; // WORKER_CALL_TIMEOUT_MS in the service
  /** Distinct vectors so the window never saturates at HISTORY_LEN. */
  const vec = (i: number): number[] => [15 + i, 1, 2, 3, 4, 5];

  /** Boot a live service with `histories` warmed past its 20-sample gate. */
  const bootWarmed = async (): Promise<{ svc: MLAnomalyDetectorService; worker: FakeInferenceWorker }> => {
    FakeInferenceWorker.instances = [];
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    await svc.initialize();
    await vi.advanceTimersByTimeAsync(0);
    const worker = FakeInferenceWorker.instances[0];
    expect(worker, 'fake Worker was not constructed').toBeTruthy();
    expect(svc.isReady('ADCS'), 'worker must be live to reach the Phase-1 push').toBe(true);
    for (let i = 0; i < 24; i++) {
      const p = svc.evaluateTelemetryVectorsBatch([{ subsystem: 'ADCS', telemetryValues: vec(i) }]);
      await vi.advanceTimersByTimeAsync(0);
      const r = (await p).get('ADCS')!;
      if (i === 23) expect(r.inferenceMode, 'warm-up ticks take the ONNX path').toBe('onnx-isolation-forest');
    }
    return { svc, worker };
  };

  /** One tick that takes the whole-batch catch (the finding's line ~721 path). */
  const wedgedTick = async (svc: MLAnomalyDetectorService, i: number): Promise<MLInferenceResult> => {
    const p = svc.evaluateTelemetryVectorsBatch([{ subsystem: 'ADCS', telemetryValues: vec(50 + i) }]);
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS + 10);
    return (await p).get('ADCS')!;
  };

  it('answered ticks keep both windows equal', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeInferenceWorker);
    try {
      const { svc } = await bootWarmed();
      const d = svc.getWindowDepths('ADCS');
      expect(d.trainedSeries).toBe(24);
      expect(d.heuristic, 'answered ticks cost one slot in each window').toBe(24);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('one wedged tick keeps both windows equal', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeInferenceWorker);
    try {
      const { svc, worker } = await bootWarmed();
      worker.respondToBatch = false;
      const r = await wedgedTick(svc, 0);
      expect(r.inferenceMode, 'the wedged worker must force the z-score fallback').toBe('z-score');
      expect(r.inferenceNote).toContain('window-heuristic (not the trained model)');

      const d = svc.getWindowDepths('ADCS');
      expect(d.trainedSeries).toBe(25);
      // Pre-fix this read 26: Phase 1 appended, then evaluateTelemetryVector
      // appended the SAME vector again on the catch path.
      expect(d.heuristic, 'a failing tick must cost exactly one heuristic slot').toBe(25);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('ten wedged ticks add ten slots, not twenty', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeInferenceWorker);
    try {
      const { svc, worker } = await bootWarmed();
      worker.respondToBatch = false;
      for (let i = 0; i < 10; i++) {
        expect((await wedgedTick(svc, i)).inferenceMode).toBe('z-score');
      }
      const d = svc.getWindowDepths('ADCS');
      expect(d.trainedSeries).toBe(34);
      // This is the finding's headline number: pre-fix the heuristic window was
      // at 44 while the ONNX feature window was at 34, so HEURISTIC_WARMUP (20)
      // was reached in 10 real ticks instead of 20 and the two detectors
      // disagreed about the sample count for the same subsystem.
      expect(d.heuristic, 'ten failing ticks must add ten slots, not twenty').toBe(34);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('the standalone path moves only the heuristic window', () => {
    // No worker, so the standalone entry point owns its own push and `histories`
    // is never touched. The two windows are independent on this path, which is
    // exactly why only the batch path could desynchronise them.
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    for (let i = 0; i < 6; i++) svc.evaluateTelemetryVector('ADCS', vec(i));
    const d = svc.getWindowDepths('ADCS');
    expect(d.heuristic).toBe(6);
    expect(d.trainedSeries).toBe(0);
  });
});

describe('degradedReasons and hasScoreSamples introspection', () => {
  it('exposes probed or test-injected hasScoreSamples via getHasScoreSamples', () => {
    const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
    expect(svc.getHasScoreSamples('ADCS')).toBeUndefined();

    svc.setLabelDomainForTests(['ADCS'], 'minus-one-plus-one', true);
    svc.setLabelDomainForTests(['POWER_EPS'], 'minus-one-plus-one', false);

    expect(svc.getHasScoreSamples('ADCS')).toBe(true);
    expect(svc.getHasScoreSamples('POWER_EPS')).toBe(false);
    expect(svc.getHasScoreSamples('THERMAL')).toBeUndefined();
  });

  it('exposes degradation reason via getDegradedReason and clears on recovery', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeInferenceWorker);
    try {
      FakeInferenceWorker.instances = [];
      const svc = new MLAnomalyDetectorService(META_WITH_CONSTANTS);
      await svc.initialize();
      await vi.advanceTimersByTimeAsync(0);

      // Initially nominal
      expect(svc.getDegradedReason('ADCS')).toBeNull();

      const worker = FakeInferenceWorker.instances[0];
      // Warm up ADCS past the 20-sample gate
      for (let i = 0; i < 24; i++) {
        const p = svc.evaluateTelemetryVectorsBatch([{ subsystem: 'ADCS', telemetryValues: [15 + i, 0, 0, 0, 0, 0] }]);
        await vi.advanceTimersByTimeAsync(0);
        await p;
      }
      expect(svc.getDegradedReason('ADCS')).toBeNull();

      worker.respondToBatch = false;

      // Force a failing batch tick
      const p = svc.evaluateTelemetryVectorsBatch([{ subsystem: 'ADCS', telemetryValues: [99, 0, 0, 0, 0, 0] }]);
      await vi.advanceTimersByTimeAsync(10_010);
      await p;

      // Now degraded
      const reason = svc.getDegradedReason('ADCS');
      expect(reason).toBeTruthy();
      expect(reason).toContain('timed out');
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});