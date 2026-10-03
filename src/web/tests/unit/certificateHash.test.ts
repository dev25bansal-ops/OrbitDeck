import { describe, it, expect } from 'vitest';
import {
  buildCertificateHashInput,
  computeCertificateHash,
} from '../../src/components/aar/QualificationCertificateModal';
import { AARRecord } from '../../src/types/satellite';

// FEAT-4: the certificate "Verification Hash" used to be fabricated from a Date.now()
// slice. It must now be a real SHA-256 over a canonical, reproducible JSON of the record.
const record: AARRecord = {
  scenarioId: 'SCN-ADCS-01',
  scenarioTitle: 'Reaction Wheel Bearing Degradation & Stalling',
  startTime: 1000,
  endTime: 91000,
  durationSeconds: 90,
  status: 'Recovered',
  score: 91,
  reactionTimeSeconds: 8,
  stepsCompleted: 4,
  totalSteps: 4,
  hesitationCount: 0,
  mistakes: [],
  seniorBaselineComparison: { averageOperatorTimeSeconds: 150, expertTimeSeconds: 90, userTimeSeconds: 90 },
  telemetryLogCount: 512,
  subsystemIntegrityPcts: { adcs: 100, eps: 96, thermal: 98, comms: 100 },
};

describe('certificate hash input (FEAT-4)', () => {
  it('builds canonical JSON containing only real record fields', () => {
    const input = buildCertificateHashInput(record, 'OD-CERT-123456-TN26');
    const parsed = JSON.parse(input);
    expect(parsed).toEqual({
      certNumber: 'OD-CERT-123456-TN26',
      scenarioId: 'SCN-ADCS-01',
      scenarioTitle: 'Reaction Wheel Bearing Degradation & Stalling',
      startTime: 1000,
      endTime: 91000,
      durationSeconds: 90,
      status: 'Recovered',
      score: 91,
      reactionTimeSeconds: 8,
      stepsCompleted: 4,
      totalSteps: 4,
      telemetryLogCount: 512,
    });
  });

  it('is deterministic for identical inputs', () => {
    expect(buildCertificateHashInput(record, 'OD-CERT-1'))
      .toBe(buildCertificateHashInput({ ...record }, 'OD-CERT-1'));
  });

  it('changes when a record field changes', () => {
    expect(buildCertificateHashInput(record, 'OD-CERT-1'))
      .not.toBe(buildCertificateHashInput({ ...record, score: 55 }, 'OD-CERT-1'));
  });
});

describe('computeCertificateHash (FEAT-4)', () => {
  // K5-17: the old body did `if (!globalThis.crypto?.subtle) return;`, which
  // reported PASS with zero assertions on an environment without WebCrypto.
  // skipIf records the case as SKIPPED, so 'cannot run' is distinguishable
  // from 'passed'.
  it.skipIf(!globalThis.crypto?.subtle)(
    'returns a 64-char lowercase hex digest when crypto.subtle is available',
    async () => {
    const hash = await computeCertificateHash('canonical-input');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it.skipIf(!globalThis.crypto?.subtle)('is stable for the same input', async () => {
    const a = await computeCertificateHash('same-input');
    const b = await computeCertificateHash('same-input');
    expect(a).toBe(b);
  });
});
