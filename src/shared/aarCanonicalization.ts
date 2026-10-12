/**
 * ENH-10: single implementation of the AAR certificate-hash canonicalization.
 *
 * Previously mirrored BY HAND between:
 *   - server: src/server/src/persistence.ts (buildCertificateHashInput — comment said
 *     "mirrored field-for-field (and key-for-key, in order) from the client")
 *   - client: src/web/src/components/aar/QualificationCertificateModal.tsx
 *     (buildCertificateHashInput)
 *
 * JSON key order is load-bearing in JSON.stringify, so ANY field reorder on one
 * side silently invalidated every previously-issued certificate hash. Both sides
 * now import this single implementation.
 */

/**
 * Minimal structural type for the AAR fields the hash covers — deliberately
 * field-for-field (and key-for-key, in order) identical to the historical
 * canonicalization. Missing fields stay `undefined` so JSON.stringify omits the
 * key — the exact output the client's object literal produces for a missing field.
 */
export interface CertificateHashRecord {
  scenarioId?: unknown;
  scenarioTitle?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  durationSeconds?: unknown;
  status?: unknown;
  score?: unknown;
  reactionTimeSeconds?: unknown;
  stepsCompleted?: unknown;
  totalSteps?: unknown;
  telemetryLogCount?: unknown;
  certNumber?: unknown;
  /**
   * S1 (W56): the canonical mission-success assessment, produced by
   * `canonicalAssessment()` in `successCriteriaWiring.ts`.
   *
   * OPTIONAL AND ABSENT-BY-DEFAULT, and that is load-bearing in two directions:
   *
   *  1. BACKWARD COMPATIBILITY. A record with no assessment key serialises to
   *     byte-identical output to the pre-W56 canonicalization, so every
   *     certificate hash already issued stays verifiable. This is why the field is
   *     added LAST in the object literal below and why `undefined` is simply
   *     omitted by JSON.stringify rather than being normalised to `null` — a
   *     `null` would have changed the byte string and silently invalidated the
   *     historical record set.
   *
   *  2. NO FABRICATED VERIFICATION. An AAR whose mission success could not be
   *     machine-assessed simply carries no field, and therefore no claim. The
   *     hash does not imply "criteria verified" — it implies exactly "these are
   *     the fields that existed". A client that WANTS the criteria covered by the
   *     signature must compute the assessment and pass it here; the server
   *     recomputes from the same shared function, so a mismatch is a hash
   *     mismatch, which is the correct fail-closed outcome.
   */
  successAssessment?: unknown;
  /**
   * W59 (ISS-18): the senior-baseline comparison the score was computed AGAINST.
   *
   * ADDED LAST, after `successAssessment`, and — like that field — it serialises to
   * byte-identical output when absent, so a record that carries no baseline keeps the
   * exact canonical form every pre-W59 certificate hash was issued over. The
   * `undefined`-is-omitted rule (documented on `successAssessment`) is what makes
   * this backward compatible rather than a silent mass-invalidation.
   *
   * WHY IT IS IN THE HASH AT ALL. Before this field the hash covered
   * `durationSeconds` and `score` but NOT the baseline, and those two are not
   * independent: `computeFdirScore` and the twinStore scoring model both subtract
   * a multiple of `(elapsed − expertTimeSeconds)`. Changing the baseline therefore
   * changed every score derived from it while leaving the certificate digest —
   * the thing that is supposed to pin the record — completely unchanged. A
   * signature is only worth the bytes it covers, so the benchmark a record is
   * judged against now sits inside the covered bytes.
   *
   * The whole `seniorBaselineComparison` OBJECT is hashed rather than one numeric
   * field on purpose: `basis` is part of what the record claims. An estimate
   * labelled as an estimate must not be swappable with the same numbers labelled
   * as a measurement without changing the digest.
   */
  seniorBaselineComparison?: unknown;
}

/**
 * Canonical, deterministic JSON input for the certificate SHA-256. The client
 * signature is (record, certNumber) — the cert number is generated in the modal
 * and passed as a positional argument; the server mirrors that exactly via
 * `certNumber` defaulting to record.certNumber.
 */
/**
 * Canonicalise one hash field.
 *
 * `JSON.stringify` maps `NaN` and `±Infinity` to `null`, and `-0` to `0`. Two
 * after-action records whose `score` is `NaN` and `null` respectively therefore
 * produced a BYTE-IDENTICAL certificate hash — and a signed qualification
 * certificate is re-issuable over that hash, so the collision defeats the point
 * of signing it. Normalising per field (rather than stringifying the whole
 * object) is what makes the encoding injective.
 *
 * A non-finite number THROWS rather than being coerced to a sentinel: a
 * sentinel could itself collide with a legitimate value, whereas a throw is
 * fail-closed and cannot be signed over.
 */
function normalizeHashField(name: string, value: unknown): unknown {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        `certificate hash: non-finite value in field '${name}' (NaN/Infinity cannot be canonically serialised)`,
      );
    }
    // `-0 === 0` is true, so this collapses the two zero representations that
    // JSON.stringify already conflates, but states the intent explicitly.
    return value === 0 ? 0 : value;
  }
  return value;
}

/**
 * Canonicalise an object-valued field to a deep-copy whose keys are SORTED at
 * every depth, with the same non-finite-number guard as the top-level scalars.
 *
 * W59/AAR-HASH: `seniorBaselineComparison` is hashed as a whole object, and the
 * two sides of the socket hand DIFFERENT nested key orders to this function —
 * the client (twinStore.ts) builds it expert-first, while the server persists
 * the zod `.parse()` output, which reorders the nested object to schema order
 * (average-first). `JSON.stringify` emits an object in INSERTION order, so
 * byte-identical content in two key orders produced two different digests and
 * `GET /api/aar/:id/verify` reported `matchesClientHash: false` for every
 * baseline-bearing AAR the live console produced. The canonical form promised
 * "stable key ordering" (file header) but only honoured it at the TOP level.
 *
 * Sorting at every depth makes the encoding content-deterministic: reordering a
 * nested field (at any level) can no longer change the digest, while any change
 * to a nested VALUE still does. The top-level key order of
 * `buildCertificateHashInput` is deliberately untouched — it is the backward-
 * compatibility contract that keeps every already-issued certificate
 * verifiable — so this is applied to the nested field, not the outer object.
 */
function canonicalDeep(name: string, value: unknown): unknown {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        `certificate hash: non-finite value in field '${name}' (NaN/Infinity cannot be canonically serialised)`,
      );
    }
    return value === 0 ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item, i) => canonicalDeep(`${name}[${i}]`, item));
  }
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      out[key] = canonicalDeep(`${name}.${key}`, src[key]);
    }
    return out;
  }
  return value;
}

export function buildCertificateHashInput(
  record: CertificateHashRecord,
  certNumber: unknown = record.certNumber,
): string {
  return JSON.stringify({
    certNumber: normalizeHashField('certNumber', certNumber),
    scenarioId: record.scenarioId,
    scenarioTitle: record.scenarioTitle,
    // K7-30: startTime/endTime are `number` in AARRecord, so they go through the
    // same non-finite guard as the other numeric fields. Without it, JSON.stringify
    // maps NaN -> null, so a record with startTime: NaN and one with startTime: null
    // serialised byte-identically — the exact NaN/null collision the note above is
    // written to prevent, left live on the two fields the normalization skipped.
    startTime: normalizeHashField('startTime', record.startTime),
    endTime: normalizeHashField('endTime', record.endTime),
    durationSeconds: normalizeHashField('durationSeconds', record.durationSeconds),
    status: record.status,
    score: normalizeHashField('score', record.score),
    reactionTimeSeconds: normalizeHashField('reactionTimeSeconds', record.reactionTimeSeconds),
    stepsCompleted: normalizeHashField('stepsCompleted', record.stepsCompleted),
    totalSteps: normalizeHashField('totalSteps', record.totalSteps),
    telemetryLogCount: normalizeHashField('telemetryLogCount', record.telemetryLogCount),
    // S1 (W56): the mission-success assessment, LAST so that a record without one
    // serialises exactly as it did before this field existed. `undefined` is
    // omitted by JSON.stringify, so the historical byte string is preserved; a
    // present value changes the hash, which is the point — the criteria verdict is
    // then covered by the signature instead of sitting outside it.
    successAssessment: record.successAssessment,
    // W59 (ISS-18): the baseline the score was computed against — LAST for the same
    // reason `successAssessment` is last (see CertificateHashRecord above). A record
    // WITHOUT the field serialises to exactly the pre-W59 byte string, so every hash
    // already issued over a baseline-less record stays verifiable; a record that HAS
    // one changes the digest, which is the point — see the note on why this field
    // was outside the hash in the first place.
    //
    // W59/AAR-HASH: deep-canonicalised (sorted keys at every depth) because the client
    // and server hand DIFFERENT nested key orders to this function — see canonicalDeep.
    // `undefined` still collapses away (JSON.stringify omits it), preserving the
    // baseline-less byte string the backward-compat contract depends on.
    seniorBaselineComparison: record.seniorBaselineComparison === undefined
      ? undefined
      : canonicalDeep('seniorBaselineComparison', record.seniorBaselineComparison),
  });
}
