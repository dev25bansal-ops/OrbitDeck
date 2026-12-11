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
import type { MissionEventSnapshot } from '../../src/types/satellite';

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

// ─────────────────────────────────────────────────────────────────────────────
// Evidence pack step 7 — MARKER-GATED signing of the step-2/3/4 fields.
//
// The preservation guarantee under test: WITHOUT certificateHashV2:true the
// canonical bytes are identical to the pre-step-7 form for EVERY record
// shape — including records bearing step-2 identity fields, step-4 timings,
// and a journal snapshot — so live re-verification of stored records keeps
// matching their issued digests. WITH the marker, each newly-signed field is
// covered (tamper changes the digest), the journal is covered only as its
// redacted projection, and empty stepCompletions collapse to absent.
// ─────────────────────────────────────────────────────────────────────────────

const STEP2_FIELDS = {
  profileId: 'cubesat-1',
  profileSchemaVersion: 1,
  spacecraftModelId: 'sm-cubesat',
  scenarioPackId: 'pack-42',
  scenarioSourceHash: 'a'.repeat(64),
} as const;

function journalEvent(over: Partial<MissionEventSnapshot> = {}): MissionEventSnapshot {
  return {
    seq: 7,
    kind: 'inject',
    atMissionTimeSeconds: 12.5,
    wallClockMs: 1_700_000_000_000,
    label: 'RW2 bearing fault',
    faultType: 'RW2_BEARING',
    intensity: 0.6,
    injectParams: { severity: 2 },
    parameters: { source: 'panel' },
    ...over,
  };
}

describe('evidence step 7: legacy invariance (no marker, byte-identical)', () => {
  it('no marker: step-2/3/4 fields present hash EXACTLY like the same record without them', () => {
    // THE preservation guarantee, as digest equality (not just absence of the
    // new keys): a stored step-2/3/4 record re-verifies under the new builder.
    const bare = fullRecord();
    const withStep234 = fullRecord({
      ...STEP2_FIELDS,
      stepCompletions: [
        { id: 'detect', seconds: 21 },
        { id: 'isolate', seconds: 40 },
      ],
      rejectedCommands: 2,
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });
    expect(serverComputeCertificateHash(withStep234)).toBe(serverComputeCertificateHash(bare));
  });

  it('marker false (or any non-true value) behaves exactly like absent', () => {
    const bare = fullRecord();
    const falseMarker = fullRecord({
      certificateHashV2: false,
      ...STEP2_FIELDS,
      rejectedCommands: 9,
      stepCompletions: [{ id: 'detect', seconds: 1 }],
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });
    expect(serverComputeCertificateHash(falseMarker)).toBe(serverComputeCertificateHash(bare));
    const truthyString = { ...falseMarker, certificateHashV2: 'yes' } as unknown as AARRecord;
    expect(serverComputeCertificateHash(truthyString)).toBe(serverComputeCertificateHash(bare));
  });

  it('legacy canonical bytes end at the seniorBaselineComparison tail (no new keys leak)', () => {
    const withStep234 = fullRecord({
      ...STEP2_FIELDS,
      rejectedCommands: 3,
      stepCompletions: [{ id: 'detect', seconds: 5 }],
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });
    const input = buildServerHashInput(withStep234);
    expect(input).not.toContain('certificateHashV2');
    expect(input).not.toContain('profileId');
    expect(input).not.toContain('journalSnapshot');
    expect(input).not.toContain('stepCompletions');
    expect(input).not.toContain('rejectedCommands');
    // Ends with the W59 tail — the exact historical ending (the baseline is
    // the last key and its closing brace closes the document).
    expect(input.endsWith('}}')).toBe(true);
  });
});

describe('evidence step 7: marker opts in (fields covered, tamper-sensitive)', () => {
  it('marker on + step-2/3/4 fields absent: only the marker key is added', () => {
    const bare = fullRecord();
    const marked = fullRecord({ certificateHashV2: true });
    const input = buildServerHashInput(marked);
    expect(input).toContain('"certificateHashV2":true');
    expect(input).not.toContain('"profileId"');
    expect(input).not.toContain('"stepCompletions"');
    expect(input).not.toContain('"journalSnapshot"');
    // ... and the digest moved (the marker itself is signed bytes).
    expect(serverComputeCertificateHash(marked)).not.toBe(serverComputeCertificateHash(bare));
  });

  it('TAMPER: removing the marker after signing changes the digest', () => {
    const marked = fullRecord({ certificateHashV2: true, ...STEP2_FIELDS });
    const stripped = { ...marked } as Record<string, unknown>;
    delete stripped.certificateHashV2;
    expect(serverComputeCertificateHash(stripped as AARRecord)).not.toBe(serverComputeCertificateHash(marked));
  });

  it('TAMPER per field: each newly-signed field changes the digest when altered', () => {
    const marked = fullRecord({
      certificateHashV2: true,
      ...STEP2_FIELDS,
      stepCompletions: [
        { id: 'detect', seconds: 21 },
        { id: 'isolate', seconds: 40 },
      ],
      rejectedCommands: 2,
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });
    const base = serverComputeCertificateHash(marked);

    const tampers: Array<[string, AARRecord]> = [
      ['profileId', fullRecord({ ...STEP2_FIELDS, profileId: 'other-profile', certificateHashV2: true, rejectedCommands: 2, stepCompletions: marked.stepCompletions, journalSnapshot: marked.journalSnapshot })],
      ['spacecraftModelId', { ...marked, spacecraftModelId: 'sm-other' }],
      ['scenarioPackId', { ...marked, scenarioPackId: 'pack-99' }],
      ['scenarioSourceHash', { ...marked, scenarioSourceHash: 'b'.repeat(64) }],
      ['profileSchemaVersion', { ...marked, profileSchemaVersion: 2 }],
      ['rejectedCommands', { ...marked, rejectedCommands: 3 }],
      ['stepCompletions.seconds', { ...marked, stepCompletions: [{ id: 'detect', seconds: 22 }, { id: 'isolate', seconds: 40 }] }],
      ['journalSnapshot wrapper', { ...marked, journalSnapshot: { version: 1 as const, truncated: true, omittedCount: 1, events: marked.journalSnapshot!.events } }],
      ['journalSnapshot event seq', { ...marked, journalSnapshot: { version: 1 as const, truncated: false, omittedCount: 0, events: [journalEvent({ seq: 8 })] } }],
      ['journalSnapshot event kind', { ...marked, journalSnapshot: { version: 1 as const, truncated: false, omittedCount: 0, events: [journalEvent({ kind: 'command', faultType: undefined, commandName: 'SWITCH_MODE' })] } }],
    ];

    for (const [name, record] of tampers) {
      expect(serverComputeCertificateHash(record), `tamper: ${name}`).not.toBe(base);
    }
  });

  it('[] stepCompletions under the marker == absent stepCompletions', () => {
    const withEmpty = fullRecord({ certificateHashV2: true, ...STEP2_FIELDS, stepCompletions: [] });
    const absent = fullRecord({ certificateHashV2: true, ...STEP2_FIELDS });
    expect(serverComputeCertificateHash(withEmpty)).toBe(serverComputeCertificateHash(absent));
    expect(buildServerHashInput(withEmpty)).not.toContain('stepCompletions');
  });

  it('nested key-shuffle is invariant; array reorder is sensitive', () => {
    const a = fullRecord({
      certificateHashV2: true,
      stepCompletions: [
        { id: 'detect', seconds: 21 },
        { id: 'isolate', seconds: 40 },
      ],
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent(), journalEvent({ seq: 9, kind: 'command', faultType: undefined, commandName: 'SAFE_MODE' })] },
    });
    // Same content, keys shuffled at every depth (objects would embed
    // undefined for absent optionals — JSON.stringify drops them both ways).
    const shuffled = {
      ...a,
      stepCompletions: a.stepCompletions!.map((s) => ({ seconds: s.seconds, id: s.id })),
      journalSnapshot: {
        events: a.journalSnapshot!.events.map((e) => ({
          commandName: e.commandName,
          faultType: e.faultType,
          intensity: e.intensity,
          injectParams: e.injectParams ? { severity: e.injectParams.severity } : undefined,
          atMissionTimeSeconds: e.atMissionTimeSeconds,
          kind: e.kind,
          seq: e.seq,
        })),
        omittedCount: 0,
        truncated: false,
        version: 1 as const,
      },
    } as AARRecord;
    expect(serverComputeCertificateHash(shuffled)).toBe(serverComputeCertificateHash(a));

    // Reordering the EVENTS array is a content change (arrays are ordered).
    const reorderedEvents = {
      ...a,
      journalSnapshot: { version: 1 as const, truncated: false, omittedCount: 0, events: [...a.journalSnapshot!.events].reverse() },
    };
    expect(serverComputeCertificateHash(reorderedEvents)).not.toBe(serverComputeCertificateHash(a));

    // Reordering stepCompletions is likewise content.
    const reorderedSteps = { ...a, stepCompletions: [...a.stepCompletions!].reverse() };
    expect(serverComputeCertificateHash(reorderedSteps)).not.toBe(serverComputeCertificateHash(a));
  });

  it('NaN/Infinity in a signed numeric field THROWS (normalize/canonicalDeep guard)', () => {
    // profileSchemaVersion / rejectedCommands go through normalizeHashField;
    // step seconds / journal mission times go through canonicalDeep. All
    // throw rather than colliding with null under JSON.stringify.
    expect(() =>
      buildServerHashInput(fullRecord({ certificateHashV2: true, rejectedCommands: Number.NaN })),
    ).toThrow(/non-finite/);
    expect(() =>
      buildServerHashInput(fullRecord({ certificateHashV2: true, profileSchemaVersion: Number.POSITIVE_INFINITY })),
    ).toThrow(/non-finite/);
    expect(() =>
      buildServerHashInput(fullRecord({ certificateHashV2: true, stepCompletions: [{ id: 'detect', seconds: Number.NaN }] })),
    ).toThrow(/non-finite/);
    expect(() =>
      buildServerHashInput(fullRecord({
        certificateHashV2: true,
        journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent({ atMissionTimeSeconds: Number.NaN })] },
      })),
    ).toThrow(/non-finite/);
  });
});

describe('evidence step 7: redacted journal projection', () => {
  it('wallClockMs / parameters / label changes do NOT move the digest', () => {
    const marked = fullRecord({
      certificateHashV2: true,
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });
    const base = serverComputeCertificateHash(marked);

    const redactedTwiddles: Array<[string, MissionEventSnapshot]> = [
      ['wallClockMs', journalEvent({ wallClockMs: 123 })],
      ['parameters value', journalEvent({ parameters: { source: 'someone-else', extra: [1, 2, 3] } })],
      ['parameters absent', journalEvent({ parameters: undefined })],
      ['label changed', journalEvent({ label: 'Operator FC-7 note' })],
      ['label absent', journalEvent({ label: undefined })],
    ];
    for (const [name, event] of redactedTwiddles) {
      const twiddled = { ...marked, journalSnapshot: { version: 1 as const, truncated: false, omittedCount: 0, events: [event] } };
      expect(serverComputeCertificateHash(twiddled), `redacted: ${name}`).toBe(base);
    }
  });

  it('seq / kind / faultType / intensity DO move the digest', () => {
    const marked = fullRecord({
      certificateHashV2: true,
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });
    const base = serverComputeCertificateHash(marked);
    const coveredTwiddles: Array<[string, MissionEventSnapshot]> = [
      ['seq', journalEvent({ seq: 99 })],
      ['kind', journalEvent({ kind: 'clear' })],
      ['faultType', journalEvent({ faultType: 'RW1_BEARING' })],
      ['faultType absent', journalEvent({ faultType: undefined })],
      ['intensity', journalEvent({ intensity: 0.9 })],
      ['injectParams', journalEvent({ injectParams: { severity: 3 } })],
      ['atMissionTimeSeconds', journalEvent({ atMissionTimeSeconds: 13 })],
    ];
    for (const [name, event] of coveredTwiddles) {
      const twiddled = { ...marked, journalSnapshot: { version: 1 as const, truncated: false, omittedCount: 0, events: [event] } };
      expect(serverComputeCertificateHash(twiddled), `covered: ${name}`).not.toBe(base);
    }
  });

  it('the canonical bytes visibly carry the redaction (no wallClockMs/parameters/label keys)', () => {
    const marked = fullRecord({
      certificateHashV2: true,
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });
    const input = buildServerHashInput(marked);
    expect(input).toContain('"journalSnapshot"');
    expect(input).not.toContain('wallClockMs');
    expect(input).not.toContain('"parameters"');
    expect(input).not.toContain('"label"');
    // The covered skeleton is there.
    expect(input).toContain('"faultType":"RW2_BEARING"');
    expect(input).toContain('"seq":7');
  });
});

describe('evidence step 7: end-to-end (projection POSTed == modal digest)', () => {
  it('a marker-bearing record survives toPersistedAarBody and H1 == H2', async () => {
    const record = fullRecord({
      certificateHashV2: true,
      ...STEP2_FIELDS,
      stepCompletions: [{ id: 'detect', seconds: 21 }],
      rejectedCommands: 2,
      journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [journalEvent()] },
    });

    const h1 = await computeClientHash(buildCertificateHashInput(record, record.certNumber));
    expect(h1).not.toBeNull();

    const body = toPersistedAarBody(record, 'rec-v2');
    expect(body.certificateHashV2).toBe(true);
    const storedRecord = { ...body, ownerOperatorId: 'FC-AAR-TRAINEE' };
    const h2 = serverComputeCertificateHash(storedRecord);
    expect(h2).toBe(h1);
  });

  it('a legacy record (no marker) still projects byte-identically — no certificateHashV2 key', () => {
    const bare = fullRecord();
    delete (bare as { certificateHashV2?: boolean }).certificateHashV2;
    const body = toPersistedAarBody(bare, 'rec-legacy-v2');
    expect('certificateHashV2' in body).toBe(false);
  });
});
