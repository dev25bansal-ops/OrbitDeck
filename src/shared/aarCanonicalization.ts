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
export function buildCertificateHashInput(
  record: CertificateHashRecord,
  certNumber: unknown = record.certNumber,
): string {
  return JSON.stringify({
    certNumber,
    scenarioId: record.scenarioId,
    scenarioTitle: record.scenarioTitle,
    startTime: record.startTime,
    endTime: record.endTime,
    durationSeconds: record.durationSeconds,
    status: record.status,
    score: record.score,
    reactionTimeSeconds: record.reactionTimeSeconds,
    stepsCompleted: record.stepsCompleted,
    totalSteps: record.totalSteps,
    telemetryLogCount: record.telemetryLogCount,
  });
}
