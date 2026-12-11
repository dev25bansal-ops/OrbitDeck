/**
 * D29: mlWorkerProtocol test depth.
 * Covers MAX_FEATURES, resolveLabelDomain, isAnomalyFromLabel,
 * and WorkerCallBookkeeper (begin/handleResponse/failAll/timeout/pendingCount).
 */
import { describe, it, expect } from 'vitest';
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

  it('accepts root-absolute and multi-segment deploy prefixes, and refuses everything else', () => {
    // The service resolves `${BASE_URL}models/onnx/<file>` against
    // document.baseURI and hands over the root-absolute pathname, so the
    // worker gate accepts '/models/onnx/...' at the root and ANY mount
    // depth — '/demo/...', '/a/b/...', HF Spaces '/spaces/<user>/<space>/...'.
    // A relative './models/onnx/...' is deliberately refused: resolved
    // inside the worker it would land under the worker chunk's assets/
    // directory (dist/assets/mlInference.worker-*.js), not the models path.
    expect(isExpectedModelUrl('/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('/demo/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('/demo/models/onnx/detector_sensor_solar.onnx')).toBe(true);
    expect(isExpectedModelUrl('/a/b/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('/spaces/alice/orbitdeck/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('./models/onnx/detector_adcs.onnx')).toBe(false);
    // Traversal / nesting / doubling must stay refused under every prefix.
    expect(isExpectedModelUrl('/demo/models/onnx/../../secret.onnx')).toBe(false);
    expect(isExpectedModelUrl('/a/b/models/onnx/../../secret.onnx')).toBe(false);
    expect(isExpectedModelUrl('//models/onnx/detector_adcs.onnx')).toBe(false);
    expect(isExpectedModelUrl('/demo//models/onnx/detector_adcs.onnx')).toBe(false);
    expect(isExpectedModelUrl('/a//b/models/onnx/detector_adcs.onnx')).toBe(false);
    expect(isExpectedModelUrl('/./models/onnx/detector_adcs.onnx')).toBe(false);
    expect(isExpectedModelUrl('/%2e%2e/models/onnx/detector_adcs.onnx')).toBe(false);
    expect(isExpectedModelUrl('/models/onnx/.detector_adcs.onnx')).toBe(false);
    expect(isExpectedModelUrl('../models/onnx/detector_adcs.onnx')).toBe(false);
    expect(isExpectedModelUrl('models/onnx/detector_adcs.onnx')).toBe(false);
    // The second gate half (feature width) is prefix-agnostic.
    expect(() => assertInferenceInput('/demo/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES))).not.toThrow();
    expect(() => assertInferenceInput('/a/b/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES))).not.toThrow();
    expect(() => assertInferenceInput('./models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES))).toThrow(/model URL/i);
  });

  it('refuses backslash, query and fragment smuggling in a mount segment (paths the old class admitted)', () => {
    // Pre-fix the segment class was `[^/%\s]`, which ADMITS `\`, `?` and `#`:
    // `/\evil.com/models/onnx/x.onnx` passed and `new URL(that, workerUrl)`
    // resolved CROSS-ORIGIN (WHATWG URL treats `\` as `/` in special schemes),
    // so the worker would fetch an attacker ONNX. `?`/`#` truncated the tail
    // the same way (`/a?b/models/onnx/…` resolves with `b/models/…` as query).
    const evil = [
      '/\\evil.com/models/onnx/x.onnx',
      '/a?b/models/onnx/x.onnx',
      '/a#b/models/onnx/x.onnx',
      '/a\\b/models/onnx/x.onnx',
      '/\\evil.com/models/onnx/detector_adcs.onnx',
      '/demo\\models/onnx/detector_adcs.onnx',
    ];
    for (const u of evil) {
      expect(MODEL_URL_PATTERN.test(u), u).toBe(false);
      expect(isExpectedModelUrl(u), u).toBe(false);
    }
    // Proof the hazard is real (so the refusal above is not vacuous): the
    // backslash spelling really did resolve off-origin pre-fix.
    expect(new URL('/\\evil.com/models/onnx/x.onnx', 'http://localhost/assets/w.js').origin)
      .toBe('http://evil.com');
    // Legit mounts keep passing — including dotted and scoped segments.
    for (const u of [
      '/demo/models/onnx/detector_adcs.onnx',
      '/a/b/models/onnx/detector_adcs.onnx',
      '/spaces/u/s/models/onnx/detector_adcs.onnx',
      '/my.app/models/onnx/detector_adcs.onnx',
      '/@scope/models/onnx/detector_adcs.onnx',
    ]) {
      expect(isExpectedModelUrl(u), u).toBe(true);
    }
    expect(() => assertInferenceInput('/\\evil.com/models/onnx/x.onnx', new Float32Array(MAX_FEATURES)))
      .toThrow(/model URL/i);
  });

  it('accepts percent-encoded mount segments end-to-end, and refuses encoded separators / malformed escapes', () => {
    // The service hands over `new URL(...).pathname`, which is
    // PERCENT-ENCODED: a mount segment with a non-ASCII or space character
    // arrives as `/caf%C3%A9/…` / `/my%20app/…`. Pre-fix the `%` exclusion
    // refused those wholesale → silent z-score fallback under such a mount.
    for (const u of [
      '/caf%C3%A9/models/onnx/detector_adcs.onnx',
      '/my%20app/models/onnx/detector_adcs.onnx',
      '/caf%C3%A9/demo/models/onnx/detector_adcs.onnx',
    ]) {
      expect(isExpectedModelUrl(u), u).toBe(true);
    }
    // The gate is a VALIDATOR: encoded separators, encoded dot segments,
    // double-encoding and malformed escapes REFUSE, never throw.
    for (const u of [
      '/a%2fb/models/onnx/detector_adcs.onnx',
      '/a%5cb/models/onnx/detector_adcs.onnx',
      '/%2e%2e/models/onnx/detector_adcs.onnx',
      '/a%252fb/models/onnx/detector_adcs.onnx',
      '/caf%zz/models/onnx/detector_adcs.onnx',
      '/caf%/models/onnx/detector_adcs.onnx',
      '/caf%C3/models/onnx/detector_adcs.onnx',
      '/a%3fb/models/onnx/detector_adcs.onnx',
      '/a%23b/models/onnx/detector_adcs.onnx',
    ]) {
      expect(() => isExpectedModelUrl(u), u).not.toThrow();
      expect(isExpectedModelUrl(u), u).toBe(false);
    }
    // The raw exported pattern still refuses every `%` segment (existing
    // test style pins against the constant); acceptance lives in the gate.
    expect(MODEL_URL_PATTERN.test('/caf%C3%A9/models/onnx/detector_adcs.onnx')).toBe(false);
    expect(() => assertInferenceInput('/caf%C3%A9/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES))).not.toThrow();
    expect(() => assertInferenceInput('/my%20app/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES))).not.toThrow();
    expect(() => assertInferenceInput('/a%2fb/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES)))
      .toThrow(/model URL/i);
  });

  it('refuses encoded C0 controls and Unicode whitespace in a mount segment (decoded-space-only contract)', () => {
    // DECODED_SEGMENT_PATTERN admitted everything except \t\n\v\f\r + /%\\?#,
    // so %00 (NUL), %1F, %7F (DEL), %C2%85 (NEL), %C2%A0 (NBSP) and %E2%80%A8
    // (LINE SEPARATOR) decoded-segment-passed while their LITERAL spellings
    // were refused by plain \s — breaking decode equivalence and the stated
    // "whitespace OTHER than the space refused" contract. Same-origin, no
    // smuggle: this is contract honesty + loud refusal, not a breach fix.
    const refused = [
      '/a%00b/models/onnx/detector_adcs.onnx', // NUL
      '/a%1fb/models/onnx/detector_adcs.onnx', // C0 US
      '/a%7fb/models/onnx/detector_adcs.onnx', // DEL
      '/a%C2%85b/models/onnx/detector_adcs.onnx', // NEL U+0085
      '/a%C2%A0b/models/onnx/detector_adcs.onnx', // NBSP U+00A0
      '/a%E2%80%A8b/models/onnx/detector_adcs.onnx', // LINE SEPARATOR U+2028
      '/a%E2%80%A9b/models/onnx/detector_adcs.onnx', // PARAGRAPH SEPARATOR U+2029
      '/a%E1%9A%80b/models/onnx/detector_adcs.onnx', // OGHAM SPACE MARK U+1680
      '/a%E2%80%80b/models/onnx/detector_adcs.onnx', // EN QUAD U+2000
      '/a%E2%80%AFb/models/onnx/detector_adcs.onnx', // NARROW NBSP U+202F
      '/a%E2%81%9Fb/models/onnx/detector_adcs.onnx', // MEDIUM MATH SPACE U+205F
      '/a%E3%80%80b/models/onnx/detector_adcs.onnx', // IDEOGRAPHIC SPACE U+3000
      '/a%EF%BB%BFb/models/onnx/detector_adcs.onnx', // BOM/ZWNBSP U+FEFF
      '/a%09b/models/onnx/detector_adcs.onnx', // TAB (already refused; pin stays)
    ];
    for (const u of refused) {
      expect(() => isExpectedModelUrl(u), u).not.toThrow();
      expect(isExpectedModelUrl(u), u).toBe(false);
    }
    // Decode equivalence: the literal NBSP spelling was ALWAYS refused by
    // plain \s; its %C2%A0 spelling must refuse too (above). Literal
    // C0/DEL/NEL spellings are refused by the plain classes too now (next
    // test) — earlier they passed while their encoded spellings refused.
    expect(isExpectedModelUrl('/a b/models/onnx/detector_adcs.onnx')).toBe(false);
    // The one admitted decoded whitespace stays admitted: %20 -> space.
    expect(isExpectedModelUrl('/my%20app/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(() => assertInferenceInput('/a%C2%A0b/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES)))
      .toThrow(/model URL/i);
  });

  it('refuses literal (non-encoded) C0 controls, DEL and NEL in a mount segment (plain classes)', () => {
    // The plain segment classes excluded `\s` but not the non-whitespace
    // C0/DEL/NEL characters, so literal \x00/\x1F/\x7F/\u0085 passed
    // MODEL_URL_PATTERN and the non-% branch of isExpectedModelUrl while
    // their percent-encoded spellings (%00/%1F/%7F/%C2%85, pinned above)
    // refused — decode equivalence broken exactly as the decoded half was
    // fixed. Production-unreachable (the sole producer hands over
    // URL.pathname, which percent-encodes these), but the validator must
    // not admit what it refuses encoded. Both classes are pinned, and the
    // gate stays never-throw for every literal spelling.
    const refused = [
      '/a\x00b/models/onnx/detector_adcs.onnx', // NUL
      '/a\x1fb/models/onnx/detector_adcs.onnx', // C0 US
      '/a\x7fb/models/onnx/detector_adcs.onnx', // DEL
      '/a\u0085b/models/onnx/detector_adcs.onnx', // NEL U+0085
      '/a b/models/onnx/detector_adcs.onnx', // NBSP U+00A0 (already refused by \s; pin stays)
      '/a\x00b/demo/models/onnx/detector_adcs.onnx', // control in a deeper prefix segment
    ];
    for (const u of refused) {
      expect(() => isExpectedModelUrl(u), u).not.toThrow();
      expect(isExpectedModelUrl(u), u).toBe(false);
      expect(MODEL_URL_PATTERN.test(u), u).toBe(false);
    }
    // Accepted corpus unaffected: café / %C3%A9 / %41 / %20 all still pass —
    // including the literal café spelling via MODEL_URL_PATTERN, which a
    // blanket non-ASCII ban would have broken.
    expect(isExpectedModelUrl('/café/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(MODEL_URL_PATTERN.test('/café/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('/caf%C3%A9/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('/a%41b/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(isExpectedModelUrl('/my%20app/models/onnx/detector_adcs.onnx')).toBe(true);
    expect(() => assertInferenceInput('/a\x00b/models/onnx/detector_adcs.onnx', new Float32Array(MAX_FEATURES)))
      .toThrow(/model URL/i);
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
