/**
 * D29: mlWorkerProtocol test depth.
 * Covers MAX_FEATURES, resolveLabelDomain, isAnomalyFromLabel,
 * and WorkerCallBookkeeper (begin/handleResponse/failAll/timeout/pendingCount).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MAX_FEATURES,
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

  it('ambiguous-all-inlier: falls back to legacy -1 semantics', () => {
    expect(isAnomalyFromLabel(1, 'ambiguous-all-inlier')).toBe(false);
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
