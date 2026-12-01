/**
 * The certificate-hash AGREEMENT witness.
 *
 * THE DEFECT THIS PINS (audited, executed probe): one after-action record produced
 * THREE different SHA-256 digests because each surface hashed a different input:
 *
 *   1. the PDF / modal  — buildCertificateHashInput(record, certNumber):
 *                         covers certNumber AND successAssessment.
 *   2. export-signed    — computeCertificateHash(storedRecord, ?certNumber=):
 *                         covers certNumber, but the STORED record had already lost
 *                         successAssessment — `toPersistedAarBody` dropped it.
 *   3. GET …/verify     — computeCertificateHash(storedRecord):
 *                         covered NEITHER.
 *
 * A reviewer holding the PDF could not bind it to the signed bundle or to the
 * stored record: two of the three digests disagreed by construction.
 *
 * WHAT THIS TEST ASSERTS. The path the PRODUCT now takes: a record that carries
 * `certNumber` and `successAssessment` is projected by `toPersistedAarBody`, and the
 * server computes its hash over that stored projection the way `GET …/verify` does
 * (no query override, the function's `certNumber` default reads it off the record).
 * That server-side digest MUST equal H1, the digest the modal prints. Before the
 * fix it did not: the projection dropped both fields, so H2 ≠ H1.
 *
 * RED before the fix (product edits in aarPersist.ts), GREEN after:
 *   - `toPersistedAarBody` now carries certNumber + successAssessment.
 *   - `buildCertificateHashInput` defaults certNumber to record.certNumber, so the
 *     server's no-override call covers the same number the PDF prints.
 *   - the GET …/verify route passes `record.certNumber` when the query is absent,
 *     which is exactly the `buildCertificateHashInput(record)` default this guards.
 *
 * HISTORICAL SAFETY, asserted below and load-bearing: a record WITHOUT certNumber /
 * successAssessment must project to the EXACT bytes it does today — the
 * undefined-omitted rule. That is what keeps every already-issued certificate
 * verifiable; if the new conditional includes leaked an undefined key as null, this
 * file would go red and the mass-invalidation would be caught here, not in the field.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import type { AARRecord } from '../../src/types/satellite';
import { buildCertificateHashInput, computeCertificateHash as computeClientHash } from '../../src/components/aar/certificateHash';
import { toPersistedAarBody } from '../../src/services/aarPersist';
// The SAME canonicalisation the server's persistence.ts and GET /api/aar/:id/verify
// use — computeCertificateHash(record) there is sha256(buildCertificateHashInput(
// record, certNumberArg)) with node:crypto. Importing the shared module here (the
// way the client does) is the shared-implementation path the server uses too.
import { buildCertificateHashInput as buildServerHashInput } from '@shared/aarCanonicalization';

/** The server's computeCertificateHash, replicated with node:crypto exactly. */
function serverComputeCertificateHash(record: Record<string, unknown>, certNumber?: unknown): string {
  return createHash('sha256')
    .update(buildServerHashInput(record as Parameters<typeof buildServerHashInput>[0], certNumber), 'utf8')
    .digest('hex');
}

function fullRecord(over: Partial<AARRecord> = {}): AARRecord {
  return {
    scenarioId: 'ADCS-RW-001',
    scenarioTitle: 'Reaction Wheel Bearing Degradation',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_058_000,
    durationSeconds: 58,
    status: 'Recovered',
    score: 92,
    reactionTimeSeconds: 21,
    stepsCompleted: 4,
    totalSteps: 4,
    hesitationCount: 0,
    mistakes: [],
    seniorBaselineComparison: {
      expertTimeSeconds: 95,
      averageOperatorTimeSeconds: 165,
      userTimeSeconds: 58,
      basis: 'planning_estimate',
    },
    telemetryLogCount: 580,
    subsystemIntegrityPcts: { adcs: 96, eps: 96, thermal: 98, comms: 100 },
    certNumber: 'OD-CERT-123456-TN26',
    successAssessment: JSON.stringify({
      outcome: 'verified',
      verified: true,
      passed: 2,
      failed: 0,
      unevaluable: 0,
      results: ['ADCS maintained', 'EPS stable'],
    }),
    ...over,
  };
}

describe('certificate hash agreement: PDF == signed export == stored record', () => {
  it('H1 (modal/PDF) equals H2 (server over the stored projection) when the record carries certNumber + successAssessment', async () => {
    const record = fullRecord();

    // H1 — what the modal prints: buildCertificateHashInput(record, certNumber).
    const h1 = await computeClientHash(buildCertificateHashInput(record, record.certNumber));
    expect(h1).not.toBeNull();

    // The stored record: the projection POSTed, plus the server's server-side id /
    // owner stamp (looseObject keeps every accepted field — nothing is stripped).
    const body = toPersistedAarBody(record, 'rec-1');
    // The projection MUST carry both fields, or the server can never reconstruct H1.
    expect(body.certNumber).toBe('OD-CERT-123456-TN26');
    expect(body.successAssessment).toBe(record.successAssessment);
    const storedRecord = { ...body, ownerOperatorId: 'FC-AAR-TRAINEE' };

    // H2 — the server's recompute over the stored record, no query override: the
    // `certNumber` argument defaults to `record.certNumber`, which is the behaviour
    // GET …/verify relies on after the fix.
    const h2 = serverComputeCertificateHash(storedRecord);

    // THE ASSERTION THAT WAS RED BEFORE THE FIX. Both fields are now in the stored
    // projection, so the server digest covers exactly what the PDF printed.
    expect(h2).toBe(h1);
  });

  it('H2 changes if successAssessment is dropped from the stored projection (non-vacuity)', async () => {
    // Proves the equality above is not accidental: the assessment is genuinely inside
    // the covered bytes. A stored record missing it hashes differently from H1.
    const record = fullRecord();
    const h1 = await computeClientHash(buildCertificateHashInput(record, record.certNumber));
    const { successAssessment: _drop, ...withoutAssessment } = record;
    const bodyWithout = toPersistedAarBody(withoutAssessment as AARRecord, 'rec-2');
    const storedWithout = { ...bodyWithout, ownerOperatorId: 'FC-AAR-TRAINEE' };
    const h2 = serverComputeCertificateHash(storedWithout);
    expect(h2).not.toBe(h1);
  });

  it('a record WITHOUT certNumber / successAssessment projects byte-identically to the historical form (no mass invalidation)', async () => {
    // Historical-safety contract: the new conditional includes must omit the keys
    // entirely for a record that does not carry them — never emit `null`. The
    // projection for a bare record must equal the pre-change object literal byte for
    // byte, and its server digest must equal the historical canonical byte string's.
    const bare = fullRecord();
    delete (bare as { certNumber?: string }).certNumber;
    delete (bare as { successAssessment?: string }).successAssessment;

    const body = toPersistedAarBody(bare, 'rec-legacy');
    expect('certNumber' in body).toBe(false);
    expect('successAssessment' in body).toBe(false);

    // The pre-change projection, as an independent literal: exactly the fields the
    // function copied before this change, in the same presence rules.
    const historicalBody = {
      id: 'rec-legacy',
      scenarioId: bare.scenarioId,
      stepsCompleted: bare.stepsCompleted,
      totalSteps: bare.totalSteps,
      scenarioTitle: bare.scenarioTitle,
      startTime: bare.startTime,
      endTime: bare.endTime,
      durationSeconds: bare.durationSeconds,
      status: bare.status,
      score: bare.score,
      reactionTimeSeconds: bare.reactionTimeSeconds,
      hesitationCount: bare.hesitationCount,
      mistakes: bare.mistakes,
      seniorBaselineComparison: bare.seniorBaselineComparison,
      telemetryLogCount: bare.telemetryLogCount,
      subsystemIntegrityPcts: bare.subsystemIntegrityPcts,
    };
    // Byte-identical JSON, not merely deep-equal: key order is the wire form.
    expect(JSON.stringify(body)).toBe(JSON.stringify(historicalBody));

    // And the stored digest equals what the server computed over that historical form.
    const storedBare = { ...body, ownerOperatorId: 'FC-AAR-TRAINEE' };
    expect(serverComputeCertificateHash(storedBare)).toBe(
      serverComputeCertificateHash({ ...historicalBody, ownerOperatorId: 'FC-AAR-TRAINEE' }),
    );
  });
});
