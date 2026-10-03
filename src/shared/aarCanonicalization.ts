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

export function buildCertificateHashInput(
  record: CertificateHashRecord,
  certNumber: unknown = record.certNumber,
): string {
  return JSON.stringify({
    certNumber: normalizeHashField('certNumber', certNumber),
    scenarioId: record.scenarioId,
    scenarioTitle: record.scenarioTitle,
    startTime: record.startTime,
    endTime: record.endTime,
    durationSeconds: normalizeHashField('durationSeconds', record.durationSeconds),
    status: record.status,
    score: normalizeHashField('score', record.score),
    reactionTimeSeconds: normalizeHashField('reactionTimeSeconds', record.reactionTimeSeconds),
    stepsCompleted: normalizeHashField('stepsCompleted', record.stepsCompleted),
    totalSteps: normalizeHashField('totalSteps', record.totalSteps),
    telemetryLogCount: normalizeHashField('telemetryLogCount', record.telemetryLogCount),
  });
}
