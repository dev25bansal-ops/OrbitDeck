/**
 * A12/H1 — deployed-ONNX ↔ parity-ONNX evidence chain.
 *
 * The browser loads its ONNX copies from src/web/public/models/onnx/; the training
 * pipeline exports parity-verified graphs to src/models/ml/onnx/. tools/sync_onnx_to_public.py
 * keeps them byte-identical and records {file, bytes, sha256} per detector under
 * onnx.deployedDigests in mlTrainedModelsMetadata.json. This suite pins that contract:
 *
 *   1. digests are recorded for every detector (plus the computedAtSync parity note),
 *   2. the deployed public file byte-matches its recorded digest (full sha256 — the
 *      four graphs total ~2.6 MB, cheap to hash here),
 *   3. the deployed public file byte-matches the parity source in src/models/ml/onnx,
 *   4. the deployed size agrees with the metadata onnx.sizeKb within ±5%.
 *
 * CI drift gate (wired in ci.yml, owned by d02):
 *   python tools/sync_onnx_to_public.py --check
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import mlMetadata from '../../src/data/mlTrainedModelsMetadata.json';

const WEB_ROOT = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(WEB_ROOT, 'public', 'models', 'onnx');
const PARITY_DIR = path.resolve(WEB_ROOT, '..', 'models', 'ml', 'onnx');

const meta = mlMetadata as any;
const DETECTORS = ['ADCS', 'POWER_EPS', 'THERMAL', 'SENSOR_SOLAR'] as const;

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

describe('A12/H1 deployed ONNX digests (onnx.deployedDigests)', () => {
  const digests = meta.onnx?.deployedDigests;

  it('records a digest entry for every detector, with a computedAtSync parity note', () => {
    expect(digests, 'onnx.deployedDigests missing — run python tools/sync_onnx_to_public.py').toBeTruthy();
    expect(String(digests.computedAtSync)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(String(digests.note)).toMatch(/byte-identical/i);
    for (const sub of DETECTORS) {
      const rec = digests.files?.[sub];
      expect(rec, `deployedDigests.files.${sub} missing`).toBeTruthy();
      expect(typeof rec.file).toBe('string');
      expect(rec.file).toBe(`detector_${sub.toLowerCase()}.onnx`);
      expect(Number.isInteger(rec.bytes)).toBe(true);
      expect(rec.bytes).toBeGreaterThan(0);
      expect(String(rec.sha256)).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('deployed public files byte-match their recorded digests (size + full sha256)', () => {
    for (const sub of DETECTORS) {
      const rec = digests.files[sub];
      const pub = path.join(PUBLIC_DIR, rec.file);
      expect(fs.existsSync(pub), `${rec.file} missing from public/models/onnx`).toBe(true);
      const st = fs.statSync(pub);
      expect(st.size, `${sub}: public size != recorded digest bytes`).toBe(rec.bytes);
      expect(sha256(pub), `${sub}: public sha256 != recorded digest`).toBe(rec.sha256);
    }
  });

  it('deployed public files byte-match the parity ONNX sources in src/models/ml/onnx', () => {
    for (const sub of DETECTORS) {
      const rec = digests.files[sub];
      const pub = path.join(PUBLIC_DIR, rec.file);
      const parity = path.join(PARITY_DIR, rec.file);
      expect(fs.existsSync(parity), `${rec.file} missing from src/models/ml/onnx`).toBe(true);
      expect(fs.statSync(pub).size, `${sub}: deployed size != parity source size`).toBe(fs.statSync(parity).size);
      expect(sha256(pub), `${sub}: deployed bytes != parity bytes (A12/H1 drift)`).toBe(sha256(parity));
    }
  });

  it('deployed file size agrees with the training-time metadata onnx.sizeKb within ±5%', () => {
    for (const sub of DETECTORS) {
      const doc = meta.onnx?.[sub];
      expect(doc, `onnx.${sub} documentation missing`).toBeTruthy();
      expect(doc.sizeKb, `onnx.${sub}.sizeKb missing`).toBeGreaterThan(0);
      const rec = digests.files[sub];
      const expected = doc.sizeKb * 1024;
      const relDiff = Math.abs(rec.bytes - expected) / expected;
      expect(relDiff, `${sub}: deployed bytes ${rec.bytes} vs sizeKb*1024 ${expected} (diff ${(relDiff * 100).toFixed(2)}%)`).toBeLessThanOrEqual(0.05);
    }
  });
});
