/**
 * W59/AAR-HASH regression pin — the AAR certificate hash must be
 * ORDER-INDEPENDENT for the nested `seniorBaselineComparison` object.
 *
 * ── THE DEFECT (deterministically proven) ─────────────────────────────────
 * `buildCertificateHashInput` (aarCanonicalization.ts) hashed
 * `seniorBaselineComparison` AS A WHOLE OBJECT and only normalised TOP-LEVEL
 * scalar fields. The two sides of the socket hand DIFFERENT nested key orders
 * to the SAME function:
 *
 *   • CLIENT (src/web/src/state/twinStore.ts:1080, campaignOrchestrator.ts:1246)
 *     builds it expert-first:  { expertTimeSeconds, averageOperatorTimeSeconds,
 *     userTimeSeconds, basis? }
 *   • SERVER (server.ts:3155 persists `parsed.data`) stores it from zod
 *     `safeParse`, and zod v4 `.parse()` REORDERS the nested object to schema
 *     order: { averageOperatorTimeSeconds, expertTimeSeconds, userTimeSeconds,
 *     basis? }   (empirically confirmed against zod 4.4.3 in this repo)
 *
 * Different insertion order → different JSON bytes → different SHA-256 →
 * `GET /api/aar/:id/verify` returned `matchesClientHash: false` for EVERY
 * baseline-bearing AAR the live console produces. The signature covered a
 * nested object whose key order was load-bearing, so a byte-identical record
 * with a reordered nested field produced a non-matching digest.
 *
 * The fix makes the canonical form content-deterministic: a recursive
 * canonicalisation that sorts keys at every depth, applied to object-valued
 * fields. The TOP-LEVEL key order is unchanged (it is backward-compatibility
 * load-bearing — a baseline-less record must serialise byte-identical to the
 * pre-W59 form, pinned below and by src/web/tests/unit/certificateHash.test.ts).
 *
 * ── Why this file is .tsx ─────────────────────────────────────────────────
 * A colocated `.test.ts` under src/shared is picked up by the SERVER tsconfig
 * (its `include` recursively covers every `.ts` file in `src/shared`), which has
 * no `vitest` module resolvable from that folder → `tsc --noEmit` fails with
 * TS2307 and reds the server CI typecheck gate. A `.tsx` test is outside that
 * glob, so it keeps the gate green while still running under
 * `npx vitest run -r ../shared <file>`.
 */
import { describe, expect, it } from 'vitest';
import { buildCertificateHashInput, type CertificateHashRecord } from '../../shared/aarCanonicalization.js';

/** The real client key order (twinStore.ts:1080 / campaignOrchestrator.ts:1246). */
const clientOrderBaseline = {
  expertTimeSeconds: 780,
  averageOperatorTimeSeconds: 950,
  userTimeSeconds: 1200,
  basis: 'planning_estimate',
};
/** The key order the server stores — zod `.parse()` schema order. */
const zodOrderBaseline = {
  averageOperatorTimeSeconds: 950,
  expertTimeSeconds: 780,
  userTimeSeconds: 1200,
  basis: 'planning_estimate',
};

function baseRecord(baseline: unknown): CertificateHashRecord {
  return {
    scenarioId: 'SCN-EPS-02',
    scenarioTitle: 'Battery Cell Thermal Runaway',
    startTime: 1_000,
    endTime: 91_000,
    durationSeconds: 90,
    status: 'Recovered',
    score: 91,
    reactionTimeSeconds: 8,
    stepsCompleted: 4,
    totalSteps: 4,
    telemetryLogCount: 512,
    seniorBaselineComparison: baseline,
  };
}

describe('W59/AAR-HASH: certificate hash is order-independent for the nested baseline', () => {
  it('client-order and zod-order baselines (identical content) hash identically', () => {
    // RED-ON-REVERT: before the recursive canonicalisation this assertion is
    // false — the nested object serialised in whatever insertion order it
    // arrived in, so the two sides produced different digests. It is the exact
    // production mismatch (client expert-first vs server zod-average-first).
    const a = buildCertificateHashInput(baseRecord(clientOrderBaseline), 'OD-CERT-1');
    const b = buildCertificateHashInput(baseRecord(zodOrderBaseline), 'OD-CERT-1');
    expect(a).toBe(b);
  });

  it('sorting a deeper nested level is also order-independent', () => {
    // The real field is one level deep, but the canonicalisation is required to
    // sort at EVERY depth. A nested object that arrives in two orders must
    // serialise to the same bytes.
    const deepA = { expertTimeSeconds: 780, detail: { b: 1, a: 2 } };
    const deepB = { detail: { a: 2, b: 1 }, expertTimeSeconds: 780 };
    expect(buildCertificateHashInput(baseRecord(deepA), 'OD-CERT-1'))
      .toBe(buildCertificateHashInput(baseRecord(deepB), 'OD-CERT-1'));
  });

  it('arrays of objects are order-independent for INNER key order but not for element order', () => {
    // REVIEW (NEW-SCENCRIT-2 wave): canonicalDeep's array branch maps each item
    // through the object branch (which sorts keys), so an array field whose
    // ELEMENTS carry differing inner key order must hash identically — but the
    // ELEMENTS themselves must stay in order (reordering an array is a content
    // change, unlike reordering an object's keys). No prior case pinned the
    // array-of-objects path, so both halves of that contract were unasserted.
    const arrA = {
      expertTimeSeconds: 780,
      readings: [ { channel: 'rw2', value: 0.4 }, { channel: 'bus', value: 28 } ],
    };
    // Same content; each element's keys arrive in the reverse insertion order.
    const arrB = {
      readings: [ { value: 0.4, channel: 'rw2' }, { value: 28, channel: 'bus' } ],
      expertTimeSeconds: 780,
    };
    // Inner key order differs per element -> still identical hash.
    expect(buildCertificateHashInput(baseRecord(arrA), 'OD-CERT-1'))
      .toBe(buildCertificateHashInput(baseRecord(arrB), 'OD-CERT-1'));
    // Element ORDER differs -> a different hash (array order is content).
    const arrShuffled = {
      expertTimeSeconds: 780,
      readings: [ { value: 28, channel: 'bus' }, { value: 0.4, channel: 'rw2' } ],
    };
    expect(buildCertificateHashInput(baseRecord(arrA), 'OD-CERT-1'))
      .not.toBe(buildCertificateHashInput(baseRecord(arrShuffled), 'OD-CERT-1'));
  });

  it('a changed nested VALUE still changes the hash (content is not ignored)', () => {
    // Guard against over-canonicalising into "drop the content": reordering must
    // be the ONLY thing that is neutralised, not the values themselves.
    const reord = buildCertificateHashInput(baseRecord(zodOrderBaseline), 'OD-CERT-1');
    const changed = buildCertificateHashInput(
      baseRecord({ ...clientOrderBaseline, expertTimeSeconds: 95 }),
      'OD-CERT-1',
    );
    expect(changed).not.toBe(reord);
  });
});

describe('W59/AAR-HASH: backward compatibility is preserved by the fix', () => {
  it('a baseline-less record omits the key and keeps the historical tail bytes', () => {
    // The pre-W59 byte string is load-bearing: every already-issued certificate
    // must still verify. The nested-object canonicalisation must not touch the
    // top-level order, so a record WITHOUT the field ends exactly where the
    // historical form ended.
    const input = buildCertificateHashInput(
      { scenarioId: 'X', telemetryLogCount: 512 },
      'OD-CERT-123456-TN26',
    );
    expect(input.endsWith('"telemetryLogCount":512}')).toBe(true);
    expect(input).not.toContain('seniorBaselineComparison');
  });

  it('a baseline already in canonical (alphabetical) order is byte-stable', () => {
    // The web test fixture (certificateHash.test.ts:23) builds the baseline in
    // alphabetical order. Sorting an already-sorted object must not move a byte,
    // so that existing web pin stays green after the fix.
    const alpha = { averageOperatorTimeSeconds: 150, expertTimeSeconds: 90, userTimeSeconds: 90 };
    const input = buildCertificateHashInput(baseRecord(alpha), 'OD-CERT-1');
    const nested = input.match(/"seniorBaselineComparison":\{[^}]*\}/)![0];
    expect(nested).toBe(
      '"seniorBaselineComparison":{"averageOperatorTimeSeconds":150,"expertTimeSeconds":90,"userTimeSeconds":90}',
    );
  });
});
