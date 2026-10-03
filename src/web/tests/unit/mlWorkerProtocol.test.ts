/**
 * D29: mlWorkerProtocol test depth.
 * Covers MAX_FEATURES, resolveLabelDomain, isAnomalyFromLabel,
 * and WorkerCallBookkeeper (begin/handleResponse/failAll/timeout/pendingCount).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MAX_FEATURES,
  REAL_FEATURE_COUNT,
  PAD_FEATURE_COUNT,
  PROBE_ANOMALY_LEVEL,
  MODEL_URL_PATTERN,
  buildProbeRows,
  isExpectedModelUrl,
  isLabelDomainResolved,
  assertInferenceInput,
  WorkerCallBookkeeper,
  WorkerCallTimeoutError,
  resolveLabelDomain,
  isAnomalyFromLabel,
} from '../../src/services/mlWorkerProtocol';

describe('D29: MAX_FEATURES', () => {
  it('is 26 (mirrors train_on_real_data.py featurize)', () => {
    expect(MAX_FEATURES).toBe(26);
  });
});

describe('D29: resolveLabelDomain', () => {
  it('returns "zero-one" when labels contain 0', () => {
    expect(resolveLabelDomain([0, 1])).toBe('zero-one');
    expect(resolveLabelDomain([0, 1, 0])).toBe('zero-one');
  });

  it('returns "minus-one-plus-one" when labels contain -1 (no 0)', () => {
    expect(resolveLabelDomain([-1, 1])).toBe('minus-one-plus-one');
  });

  it('returns "ambiguous-all-inlier" when all labels are 1', () => {
    expect(resolveLabelDomain([1, 1, 1])).toBe('ambiguous-all-inlier');
  });

  it('returns "unknown" for empty or unexpected labels', () => {
    expect(resolveLabelDomain([])).toBe('unknown');
    expect(resolveLabelDomain([5, 10])).toBe('unknown');
  });
});

describe('D29: isAnomalyFromLabel', () => {
  it('zero-one domain: label 1 is anomaly', () => {
    expect(isAnomalyFromLabel(1, 'zero-one')).toBe(true);
    expect(isAnomalyFromLabel(0, 'zero-one')).toBe(false);
  });

  it('minus-one-plus-one domain: label -1 is anomaly', () => {
    expect(isAnomalyFromLabel(-1, 'minus-one-plus-one')).toBe(true);
    expect(isAnomalyFromLabel(1, 'minus-one-plus-one')).toBe(false);
  });

  it('ambiguous-all-inlier: REFUSES to guess the encoding', () => {
    // WEB-B17 (c): both probe rows came back inlier, so the graph may be 0/1
    // OR -1/+1 and the two readings disagree on every real anomaly. The old
    // `return label === -1` silently classified label 1 (a REAL anomaly under a
    // 0/1 graph) as nominal with no fallback. It must now refuse.
    expect(() => isAnomalyFromLabel(1, 'ambiguous-all-inlier')).toThrow(/ambiguous/i);
    expect(() => isAnomalyFromLabel(-1, 'ambiguous-all-inlier')).toThrow(/ambiguous/i);
  });

  it('unknown domain: keeps the documented legacy -1 semantics', () => {
    // 'unknown' means the probe never produced usable labels. Legacy behaviour
    // is retained, but the service separately treats 'unknown' as unresolved
    // and falls back — this helper stays total.
    expect(isAnomalyFromLabel(-1, 'unknown')).toBe(true);
    expect(isAnomalyFromLabel(1, 'unknown')).toBe(false);
  });

  it('isLabelDomainResolved gates the two trustworthy encodings only', () => {
    expect(isLabelDomainResolved('zero-one')).toBe(true);
    expect(isLabelDomainResolved('minus-one-plus-one')).toBe(true);
    expect(isLabelDomainResolved('ambiguous-all-inlier')).toBe(false);
    expect(isLabelDomainResolved('unknown')).toBe(false);
  });
});

describe('WEB-B17 (c): probe contract + worker input gate', () => {
  it('the probe pads with ZEROS, matching the training-time feature contract', () => {
    const rows = buildProbeRows();
    expect(rows.length).toBe(2 * MAX_FEATURES);
    // Row 0 (all-normal) is entirely zero.
    for (let d = 0; d < MAX_FEATURES; d++) expect(rows[d]).toBe(0);
    // Row 1 (all-anomalous) fills only the 18 REAL dimensions. The old probe
    // filled all 26, pushing 10s into the 8 zero-pad dims — a distribution shift
    // the model never saw in training.
    for (let d = 0; d < REAL_FEATURE_COUNT; d++) {
      expect(rows[MAX_FEATURES + d]).toBe(PROBE_ANOMALY_LEVEL);
    }
    for (let d = REAL_FEATURE_COUNT; d < MAX_FEATURES; d++) {
      expect(rows[MAX_FEATURES + d]).toBe(0);
    }
    expect(REAL_FEATURE_COUNT + PAD_FEATURE_COUNT).toBe(MAX_FEATURES);
  });

  it('only the four bundled detector paths are accepted', () => {
    expect(isExpectedModelUrl('/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('/models/onnx/detector_thermal.onnx')).toBe(true);
    expect(isExpectedModelUrl('https://evil.example/model.onnx')).toBe(false);
    expect(isExpectedModelUrl('/api/telemetry/../../secret')).toBe(false);
    expect(isExpectedModelUrl('/models/onnx/')).toBe(false);
    expect(isExpectedModelUrl(42)).toBe(false);
    expect(MODEL_URL_PATTERN.test('/models/onnx/a b.onnx')).toBe(false);
  });

  it('a wrong-width feature vector is refused before it reaches ORT', () => {
    expect(() => assertInferenceInput('/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES))).not.toThrow();
    // The old worker built the tensor from `features.length`, so a 3-element
    // vector became a [1,3] input against a [None,26] graph.
    expect(() => assertInferenceInput('/models/onnx/detector_adcs.onnx', new Float32Array([1, 2, 3])))
      .toThrow(/26 dims|MAX_FEATURES/i);
    expect(() => assertInferenceInput('/models/onnx/detector_adcs.onnx', new Float32Array(25)))
      .toThrow(/MAX_FEATURES/i);
    expect(() => assertInferenceInput('http://elsewhere/x.onnx', new Float32Array(MAX_FEATURES)))
      .toThrow(/model URL/i);
  });
});

describe('D29: WorkerCallBookkeeper', () => {
  it('begin allocates incrementing ids', async () => {
    const bk = new WorkerCallBookkeeper(5000);
    const r1 = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) });
    const r2 = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) });
    expect(r2.request.id).toBeGreaterThan(r1.request.id);
    bk.failAll(new Error('cleanup'));
    await Promise.all([r1.promise.catch(() => {}), r2.promise.catch(() => {})]);
  });

  it('handleResponse resolves the matching promise', async () => {
    const bk = new WorkerCallBookkeeper(5000);
    const { request, promise } = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) });
    const ok = bk.handleResponse({ type: 'result', id: request.id, outputs: { s: { data: [1] } } });
    expect(ok).toBe(true);
    const resp = await promise;
    expect(resp.type).toBe('result');
  });

  it('handleResponse returns false for unknown id', () => {
    const bk = new WorkerCallBookkeeper(5000);
    expect(bk.handleResponse({ type: 'result', id: 9999, outputs: {} })).toBe(false);
  });

  it('error response rejects the promise', async () => {
    const bk = new WorkerCallBookkeeper(5000);
    const { request, promise } = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) });
    bk.handleResponse({ type: 'error', id: request.id, message: 'boom' });
    await expect(promise).rejects.toThrow('boom');
  });

  it('failAll rejects every pending call', async () => {
    const bk = new WorkerCallBookkeeper(5000);
    const p1 = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) }).promise;
    const p2 = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) }).promise;
    bk.failAll(new Error('worker died'));
    await expect(p1).rejects.toThrow('worker died');
    await expect(p2).rejects.toThrow('worker died');
    expect(bk.pendingCount).toBe(0);
  });

  it('pendingCount tracks open calls', async () => {
    const bk = new WorkerCallBookkeeper(5000);
    expect(bk.pendingCount).toBe(0);
    const a = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) });
    const b = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) });
    expect(bk.pendingCount).toBe(2);
    bk.failAll(new Error('x'));
    await Promise.all([a.promise.catch(() => {}), b.promise.catch(() => {})]);
    expect(bk.pendingCount).toBe(0);
  });

  it('timeout fires WorkerCallTimeoutError', async () => {
    // Inject a fake timer that fires immediately
    let fire: (() => void) | null = null;
    const bk = new WorkerCallBookkeeper(
      10,
      (fn) => { fire = fn; return 1 as never; },
      () => {},
    );
    const { promise } = bk.begin({ type: 'run', modelUrl: 'm', features: new Float32Array(26) });
    fire!();
    await expect(promise).rejects.toThrow(WorkerCallTimeoutError);
  });
});
