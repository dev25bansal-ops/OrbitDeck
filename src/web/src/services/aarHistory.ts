/**
 * AAR history — reads back what the durable store actually holds.
 *
 * WHY THIS MODULE EXISTS. `persistAar` (./aarPersist.ts) made every finished
 * rehearsal durable, and `GET /api/aar` has answered with the owner's stored
 * records for longer than that. Nothing in the web client ever read it back,
 * so the pilot report the builder-facing strategy calls for
 * (`docs/startup-strategy.md` §6: a per-run trend and time-to-first-passing-
 * rehearsal) had no data source at all. This is that reader.
 *
 * HONEST DEGRADE, mirroring `persistAar`. A deployment with no gateway session
 * (offline demo, static preview), a store that answers with an error, and a
 * network that never connects are all NORMAL conditions for this call. None of
 * them throws, and none of them is reported as "zero runs" — that would turn
 * "cannot read" into a fabricated empty history. The caller gets a tagged
 * failure it can render for what it is. `fetchAarHistory` only ever returns
 * entries the response actually carried; it never manufactures one.
 *
 * SHAPE. The server envelope is `{ aars: [{ id, storedAt, record }], total,
 * returned, limit, offset }` (`src/server/src/server.ts` GET /api/aar), where
 * `record` is exactly what `POST /api/aar` persisted: the `PersistedAarBody`
 * fields plus the server-stamped `id` and `ownerOperatorId`. The record shape
 * is reused from ./aarPersist so the write and read contracts cannot drift
 * independently.
 *
 * MALFORMED ENTRIES ARE DROPPED, NOT GUESSED AT. The store is append-only
 * JSONL and a hand-edited or older line can be missing the envelope fields a
 * report needs. An entry that cannot be rendered honestly (no id, no parseable
 * `storedAt`, no record object) is skipped and the skip is logged; the rest of
 * the list still renders. Only a response whose `aars` is not an array is
 * treated as a failed read.
 */
import type { PersistedAarBody } from './aarPersist';
import { getApiToken } from './apiAuth';
import { deadlineSignal, SERVICE_FETCH_TIMEOUT_MS } from './httpDeadline';

/** A stored record, exactly as `GET /api/aar` returns it. */
export type StoredAarRecord = PersistedAarBody & { ownerOperatorId?: string };

export interface AarHistoryEntry {
  /** The server-minted record id (printed on the certificate / verify path). */
  id: string;
  /** ISO timestamp of when the server appended the record. */
  storedAt: string;
  record: StoredAarRecord;
}

/**
 * Result shape follows `PersistAarResult` (./aarPersist.ts) so call sites read
 * the same in both directions: a tagged union, never a throw.
 *
 * `total` is the server's count of the caller's OWN stored records (the
 * envelope documents `{ aars, total, returned, limit, offset }`; `total` counts
 * the caller's records, not the store-wide line count). It is threaded through
 * so a caller can tell a FULL history from one page of a longer one — the
 * pilot report's headline tiles are computed over `entries`, and presenting
 * them as the whole trajectory when `total > entries.length` would be a
 * fabricated scope. When the envelope carries no finite `total` (a contract
 * deviation; the shipped server always sends it), it is `null` — "the store
 * did not say how many exist" — never coerced to `entries.length`, which
 * would silently fabricate a complete history. `skipped` counts unreadable
 * entries in the response, so a filtered page is not mistaken for an empty
 * store or an intact newest-first slice.
 */
export type FetchAarHistoryResult =
  | { ok: true; entries: AarHistoryEntry[]; total: number | null; skipped: number }
  | { ok: false; reason: 'no-token' | 'http' | 'network'; status?: number };

/** The server caps `limit` at 100 (`server.ts` GET /api/aar); mirror the clamp. */
function clampLimit(limit: number): number {
  const n = Number.isFinite(limit) ? Math.floor(limit) : 50;
  return Math.min(100, Math.max(1, n));
}

/**
 * GET the caller's stored AARs, newest first (server order).
 *
 * `fetchImpl` is injectable so a unit test can prove the happy path and each
 * failure mode without a socket — same pattern as `persistAar`.
 */
export async function fetchAarHistory(
  limit: number = 50,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<FetchAarHistoryResult> {
  const doFetch = opts.fetchImpl ?? fetch;

  const token = await getApiToken();
  if (!token) {
    // No gateway session: an offline demo or a static preview. There is no
    // store to read, and saying "no runs" would be a fabricated history.
    return { ok: false, reason: 'no-token' };
  }

  let res: Response;
  try {
    res = await doFetch(`/api/aar?limit=${clampLimit(limit)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: deadlineSignal(SERVICE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    console.warn('[aarHistory] AAR history request failed (network) — no stored runs could be read.', err);
    return { ok: false, reason: 'network' };
  }

  if (!res.ok) {
    console.warn(`[aarHistory] AAR history request rejected (HTTP ${res.status}).`);
    return { ok: false, reason: 'http', status: res.status };
  }

  const data = (await res.json().catch(() => null)) as { aars?: unknown; total?: unknown } | null;
  if (!data || !Array.isArray(data.aars)) {
    // A 2xx whose body is not the documented envelope is a contract break —
    // report a failed read rather than an empty history.
    console.warn('[aarHistory] AAR history response was not the documented envelope.');
    return { ok: false, reason: 'http', status: res.status };
  }

  // The caller's own record count, as the server stated it. Absent or
  // non-finite → null ("the store did not say"), never a guess.
  const total =
    typeof data.total === 'number' && Number.isFinite(data.total) && data.total >= 0
      ? data.total
      : null;

  const entries: AarHistoryEntry[] = [];
  let skipped = 0;
  for (const raw of data.aars) {
    if (typeof raw !== 'object' || raw === null) {
      skipped += 1;
      continue;
    }
    const candidate = raw as { id?: unknown; storedAt?: unknown; record?: unknown };
    const id = typeof candidate.id === 'string' && candidate.id.length > 0 ? candidate.id : null;
    const storedAt =
      typeof candidate.storedAt === 'string' && Number.isFinite(Date.parse(candidate.storedAt))
        ? candidate.storedAt
        : null;
    const record =
      typeof candidate.record === 'object' && candidate.record !== null && !Array.isArray(candidate.record)
        ? (candidate.record as StoredAarRecord)
        : null;
    if (id === null || storedAt === null || record === null) {
      skipped += 1;
      continue;
    }
    entries.push({ id, storedAt, record });
  }
  if (skipped > 0) {
    console.warn(`[aarHistory] Skipped ${skipped} stored AAR entr${skipped === 1 ? 'y' : 'ies'} that were not renderable.`);
  }

  return { ok: true, entries, total, skipped };
}