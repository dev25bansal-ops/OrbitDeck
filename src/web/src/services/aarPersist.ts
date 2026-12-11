/**
 * AAR persistence — writes a completed after-action record to the server's
 * durable store so it survives a reload and can be verified by a reviewer.
 *
 * WHY THIS MODULE EXISTS. The server has shipped `POST /api/aar` (JSONL on the
 * `/data` volume, owner-scoped reads, `GET /api/aar/:id/verify`, signed export)
 * for a long time. The web client never called it. `twinStore.handleScenarioComplete`
 * built an `AARRecord`, handed it to `setAarRecord`, and that was the end of the
 * record's life: it lived in a React store until the tab reloaded, then vanished.
 *
 * The consequence was larger than one missing write. The durable store, the
 * certificate hash the review board verifies, and the signed export are the
 * three artefacts the builder-facing strategy (`docs/startup-strategy.md` §2)
 * sells — and none of them had anything to act on, because the record never
 * reached the server. A team could finish a rehearsal, see a score, and have no
 * record of it five seconds later.
 *
 * HONEST DEGRADE, NOT A HARD DEPENDENCY. This call is fire-and-forget and never
 * blocks or fails the UI: a rehearsal against a deployment with no gateway, or a
 * browser with no token (offline demo, `?view=mcc` static preview), still works
 * exactly as before. The record simply is not durable there, which is the truth
 * — there is no server to persist to. What must NOT happen is the reverse: a
 * record silently believed durable when the POST failed. So a failed persist is
 * logged with its cause and the UI is left to say nothing, because the only
 * surfaces that claim durability are the ones that read back what the server
 * actually stored.
 *
 * WHAT IT COVERS. The same field set the certificate hash covers, plus the
 * non-hashed descriptive fields. That now includes `certNumber` and
 * `successAssessment` when the record carries them: both are inside the canonical
 * hash, and the projection used to drop them, so the PDF printed over a different
 * input than the server recomputed (the three-digest defect the agreement test in
 * tests/unit/certificateHashAgreement.test.ts pins). `certNumber` is still NOT
 * minted here — `twinStore.handleScenarioComplete` mints it into the record at
 * completion, so the stored record and the certificate display the same number.
 * A record stored without either field projects to the exact historical bytes
 * (the key is omitted, not nulled), so every already-issued hash stays verifiable.
 */
import type { AARRecord } from '../types/satellite';
import { getApiToken } from './apiAuth';
import { deadlineSignal, SERVICE_FETCH_TIMEOUT_MS } from './httpDeadline';

/** The POST contract the server validates (`AarRecordSchema`, server.ts:2752). */
export interface PersistedAarBody {
  id: string;
  scenarioId: string;
  scenarioTitle?: string;
  startTime?: number;
  endTime?: number;
  durationSeconds?: number;
  stepsCompleted: number;
  totalSteps: number;
  status?: string;
  score?: number;
  reactionTimeSeconds?: number;
  hesitationCount?: number;
  /**
   * Evidence pack step 4 — per-step completion seconds and the real
   * rejected-command count. SIGNED from evidence pack step 7 for
   * `certificateHashV2` records (see PersistedAarBody.certificateHashV2
   * below). Optional and omitted-when-absent, exactly like every field
   * above: a record without them projects to the exact historical bytes, so
   * every already-issued certificate hash stays verifiable.
   */
  stepCompletions?: { id: string; seconds: number }[];
  rejectedCommands?: number;
  mistakes?: string[];
  seniorBaselineComparison?: AARRecord['seniorBaselineComparison'];
  telemetryLogCount?: number;
  subsystemIntegrityPcts?: AARRecord['subsystemIntegrityPcts'];
  /**
   * The certificate number minted at completion (see AARRecord.certNumber) and the
   * machine success assessment. BOTH are inside the canonical certificate hash, so
   * they MUST ride into the stored record: dropping either made the server recompute
   * a different digest than the PDF printed. Optional and omitted-when-absent, so a
   * record that carries neither projects to the exact pre-change bytes.
   */
  certNumber?: string;
  successAssessment?: AARRecord['successAssessment'];
  /**
   * Mission-clock reading at completion (see `AARRecord.endMissionTimeSec`).
   * STORE-ONLY: outside the canonical certificate hash (the `satellite.ts` doc
   * pins the hash invariance), so copying it never moves a digest. Copied on
   * the same present-and-defined rule: absent (campaign/historical records)
   * => key omitted, byte-identical projection. The server schema is a
   * `z.looseObject`, so it persists as a loose extra — which is what the
   * `satellite.ts` doc always claimed; before this field existed the stamp
   * was dropped here and the server never received it.
   */
  endMissionTimeSec?: number;
  /**
   * Evidence pack step 2 — profile / spacecraft / scenario-pack identity.
   * SIGNED from evidence pack step 7 for `certificateHashV2` records (see
   * below): the server schema now validates them strictly, so carrying them
   * never changes a LEGACY digest, and a marker-bearing record signs them.
   * Optional and omitted-when-absent, exactly like `certNumber` above: a
   * record without them projects to the exact pre-change bytes.
   */
  profileId?: string;
  profileSchemaVersion?: number;
  spacecraftModelId?: string;
  scenarioPackId?: string;
  scenarioSourceHash?: string;
  /**
   * Evidence pack step 3 — the run's mission-journal snapshot, carried
   * verbatim when the record has one. SIGNED from evidence pack step 7 for
   * `certificateHashV2` records, over the redacted projection (see
   * `AARRecord.journalSnapshot`). Optional and omitted-when-absent: a record
   * with an empty journal (or built before this step) projects to the exact
   * pre-change bytes. Its serialized size is budget-trimmed at projection
   * (`services/journalSnapshot.ts`, 12,288 bytes max) so the POST body stays
   * under the server's 16 kb limit.
   */
  journalSnapshot?: AARRecord['journalSnapshot'];
  /**
   * Evidence pack step 7 — opt-in marker minted by the AAR producers for NEW
   * records (`true` only). When present, the server's canonicalization signs
   * the step-2/3/4 fields above; historical records never carry it, so their
   * digests are preserved. Optional and omitted-when-absent.
   */
  certificateHashV2?: boolean;
}

/**
 * A stable-enough id for a run that has none.
 *
 * The server keys records by id and dedupes reads on it, so a collision would
 * silently overwrite. `crypto.randomUUID` is available in every browser that can
 * run this console and in jsdom under Node 24; the timestamp fallback keeps a
 * test or an older engine from throwing, and is unique enough in practice
 * (millisecond timestamp + a random suffix).
 */
export function newAarId(): string {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {
    // fall through to the timestamp path
  }
  return `aar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Project a client `AARRecord` onto the server's accepted body.
 *
 * Kept separate from the network call so it is pure and testable: the shape
 * contract between the two `AARRecord` definitions is the thing most likely to
 * drift, and a unit test over this function catches it without a live server.
 * Fields the schema does not know are dropped rather than sent — `looseObject`
 * would keep them, but the certificate hash is computed over a fixed field set
 * and an unexpected key is a silent mismatch waiting to happen.
 */
export function toPersistedAarBody(record: AARRecord, id: string): PersistedAarBody {
  const body: PersistedAarBody = {
    id,
    scenarioId: record.scenarioId,
    stepsCompleted: record.stepsCompleted,
    totalSteps: record.totalSteps,
  };
  // Copy only fields that are present and the schema accepts. A `undefined`
  // value is left off the object entirely (not sent as `null`), matching the
  // canonicalization rule that an absent key is not a null key.
  if (record.scenarioTitle !== undefined) body.scenarioTitle = record.scenarioTitle;
  if (record.startTime !== undefined) body.startTime = record.startTime;
  if (record.endTime !== undefined) body.endTime = record.endTime;
  if (record.durationSeconds !== undefined) body.durationSeconds = record.durationSeconds;
  if (record.status !== undefined) body.status = record.status;
  if (record.score !== undefined) body.score = record.score;
  if (record.reactionTimeSeconds !== undefined) body.reactionTimeSeconds = record.reactionTimeSeconds;
  if (record.hesitationCount !== undefined) body.hesitationCount = record.hesitationCount;
  // Evidence pack step 4 timing/rejection fields, on the same
  // present-and-defined rule: absent from the record => absent from the body,
  // so a historical record projects to byte-identical output. Store-only —
  // neither is hashed (see PersistedAarBody).
  if (record.stepCompletions !== undefined) body.stepCompletions = record.stepCompletions;
  if (record.rejectedCommands !== undefined) body.rejectedCommands = record.rejectedCommands;
  if (record.mistakes !== undefined) body.mistakes = record.mistakes;
  if (record.seniorBaselineComparison !== undefined) {
    body.seniorBaselineComparison = record.seniorBaselineComparison;
  }
  if (record.telemetryLogCount !== undefined) body.telemetryLogCount = record.telemetryLogCount;
  if (record.subsystemIntegrityPcts !== undefined) body.subsystemIntegrityPcts = record.subsystemIntegrityPcts;
  // The two hash-covered fields that used to be dropped. Both are copied on the same
  // present-and-defined rule as every field above: a record produced before they
  // existed carries neither, so neither key appears and the stored bytes are
  // unchanged — every historical certificate hash stays verifiable.
  if (record.certNumber !== undefined) body.certNumber = record.certNumber;
  if (record.successAssessment !== undefined) body.successAssessment = record.successAssessment;
  // Mission-clock completion stamp, on the same present-and-defined rule.
  // Store-only and hash-neutral (see PersistedAarBody.endMissionTimeSec):
  // absent from the record => absent from the body, so campaign and
  // historical records project byte-identically.
  if (record.endMissionTimeSec !== undefined) body.endMissionTimeSec = record.endMissionTimeSec;
  // Evidence pack step 2 identity fields, on the same present-and-defined rule:
  // absent from the record => absent from the body, so a historical record
  // projects to byte-identical output and its certificate hash still verifies.
  // Store-only — none of these is hashed (see PersistedAarBody).
  if (record.profileId !== undefined) body.profileId = record.profileId;
  if (record.profileSchemaVersion !== undefined) body.profileSchemaVersion = record.profileSchemaVersion;
  if (record.spacecraftModelId !== undefined) body.spacecraftModelId = record.spacecraftModelId;
  if (record.scenarioPackId !== undefined) body.scenarioPackId = record.scenarioPackId;
  if (record.scenarioSourceHash !== undefined) body.scenarioSourceHash = record.scenarioSourceHash;
  // Evidence pack step 3 journal snapshot, on the same present-and-defined
  // rule: absent from the record => absent from the body, so a record with an
  // empty journal (or from before this step) projects to byte-identical
  // output. Carried verbatim — the byte-budget trim already happened at
  // projection time (services/journalSnapshot.ts). Store-only.
  if (record.journalSnapshot !== undefined) body.journalSnapshot = record.journalSnapshot;
  // Evidence pack step 7 marker, on the same present-and-defined rule:
  // absent from the record => absent from the body, so a historical record
  // projects to byte-identical output. Road-to-signed: only `true` is ever
  // minted by the producers; a stored record never gains it retroactively.
  if (record.certificateHashV2 !== undefined) body.certificateHashV2 = record.certificateHashV2;
  return body;
}

export type PersistAarResult =
  | { ok: true; id: string; storedAt: string }
  | { ok: false; reason: 'no-token' | 'http' | 'network'; status?: number };

/**
 * POST one record. Never throws — the caller is a UI completion path and a
 * persistence failure must not turn a finished rehearsal into an error screen.
 *
 * `fetchImpl` is injectable so the unit test can prove both the happy path and
 * the three failure modes without a socket.
 */
export async function persistAar(
  record: AARRecord,
  opts: { id?: string; fetchImpl?: typeof fetch } = {},
): Promise<PersistAarResult> {
  const id = opts.id ?? newAarId();
  const body = toPersistedAarBody(record, id);
  const doFetch = opts.fetchImpl ?? fetch;

  const token = await getApiToken();
  if (!token) {
    // No gateway session: an offline demo or a static preview. The record is
    // real, it just has nowhere durable to go — say so, do not pretend.
    return { ok: false, reason: 'no-token' };
  }

  let res: Response;
  try {
    res = await doFetch('/api/aar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: deadlineSignal(SERVICE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    console.warn('[aarPersist] AAR POST failed (network): the record is not durable on this run.', err);
    return { ok: false, reason: 'network' };
  }

  if (!res.ok) {
    // A 400 here is a contract break worth seeing (the schema rejected a body
    // the client believes is valid), so it is logged at warn like a network
    // failure rather than swallowed.
    console.warn(`[aarPersist] AAR POST rejected (HTTP ${res.status}): the record is not durable on this run.`);
    return { ok: false, reason: 'http', status: res.status };
  }

  const data = (await res.json().catch(() => null)) as { id?: string; storedAt?: string } | null;
  return { ok: true, id: data?.id ?? id, storedAt: data?.storedAt ?? '' };
}

/**
 * The signed export — the artefact a review board actually verifies.
 *
 * WHY THIS EXISTS. The server has `POST /api/aar/:id/export-signed` (returns the
 * record, its canonical hash, and an RS256 signature over that hash with the
 * deployment's private key) and `GET /api/aar/verify-signed` (public, no token —
 * a third party checks the signature with only the public key). Before this
 * function, the web client never called either. The certificate modal's "Export
 * PDF" built a LOCAL PDF carrying a client-computed hash printed on a page: a
 * reviewer holding it could not check it against the deployment, because no
 * signature was ever requested and there was no url to check it at. The
 * certificate was SOLD as a review-board artefact
 * (`docs/startup-strategy.md` §2) and was not one.
 *
 * The returned bundle is exactly what the server sent: the record, its hash, the
 * signature, and the algorithm. Writing it to a file gives a reviewer everything
 * needed to call `verify-signed` themselves; the bundle also names the verify
 * url so they know where to take it.
 */
export interface SignedAarBundle {
  id: string;
  storedAt: string;
  record: Record<string, unknown>;
  recordHash: string;
  signature: string;
  algorithm: string;
  signedOver: string;
  /** The public endpoint a reviewer calls with `recordHash` + `signature`. */
  verifyPath: string;
}

export type ExportSignedAarResult =
  | { ok: true; bundle: SignedAarBundle }
  | { ok: false; reason: 'no-token' | 'no-keys' | 'not-found' | 'http' | 'network'; status?: number };

/**
 * Request the signed bundle for a stored record. Never throws — the caller is a
 * button handler, and a failure must surface as a message, not an unhandled
 * error. `501 NO_RS256_KEYS` is reported distinctly because it means the
 * DEPLOYMENT cannot issue a verifiable signature at all (no RSA key pair), which
 * is a different operator action ("this server is not configured for external
 * verification") than a transient failure.
 */
export async function exportSignedAar(
  id: string,
  opts: { fetchImpl?: typeof fetch; certNumber?: string } = {},
): Promise<ExportSignedAarResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const token = await getApiToken();
  if (!token) return { ok: false, reason: 'no-token' };

  const qs = opts.certNumber ? `?certNumber=${encodeURIComponent(opts.certNumber)}` : '';
  let res: Response;
  try {
    res = await doFetch(`/api/aar/${encodeURIComponent(id)}/export-signed${qs}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: deadlineSignal(SERVICE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    console.warn('[aarPersist] Signed export failed (network).', err);
    return { ok: false, reason: 'network' };
  }

  if (res.status === 501) return { ok: false, reason: 'no-keys', status: 501 };
  if (res.status === 404) return { ok: false, reason: 'not-found', status: 404 };
  if (!res.ok) return { ok: false, reason: 'http', status: res.status };

  const data = (await res.json().catch(() => null)) as Partial<SignedAarBundle> | null;
  // A bundle missing any of these is not verifiable; refuse rather than hand the
  // reviewer a file that looks like proof and is not.
  if (
    !data ||
    typeof data.recordHash !== 'string' ||
    typeof data.signature !== 'string' ||
    typeof data.algorithm !== 'string'
  ) {
    console.warn('[aarPersist] Signed export response was not a usable bundle.');
    return { ok: false, reason: 'http', status: res.status };
  }
  return {
    ok: true,
    bundle: {
      id: data.id ?? id,
      storedAt: data.storedAt ?? '',
      record: (data.record ?? {}) as Record<string, unknown>,
      recordHash: data.recordHash,
      signature: data.signature,
      algorithm: data.algorithm,
      signedOver: data.signedOver ?? 'recordHash',
      verifyPath: `/api/aar/verify-signed?recordHash=${encodeURIComponent(data.recordHash)}&signature=${encodeURIComponent(data.signature)}`,
    },
  };
}
