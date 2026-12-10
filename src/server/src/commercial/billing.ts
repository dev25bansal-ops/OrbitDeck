/**
 * BILLING — the provider-neutral event sink.
 *
 * ── Why there is no payment SDK ─────────────────────────────────────────────
 * Wave 1 is MANUAL-INVOICE. There is no card flow, no checkout, no provider
 * client, and — deliberately — no dependency on any payment vendor. What
 * exists here is the SEAM a provider would later plug into:
 *
 *   1. a SIGNATURE VERIFIER over the RAW request body (HMAC-SHA256, constant
 *      time), so a provider can prove it sent the event;
 *   2. an EVENT MAPPING from a provider-neutral event to a plan / status
 *      change on an account;
 *   3. an AUDIT TRAIL, so every event that arrived is on the record together
 *      with what the server did about it.
 *
 * The provider-specific part is exactly one function: `mapBillingEventToChange`
 * knows the event vocabulary. Everything else is provider-agnostic.
 *
 * ── The signature is over the RAW body ──────────────────────────────────────
 * The digest is computed over the bytes as received, not over a re-serialised
 * parse of them. Re-serialising is a trap: JSON key order and number
 * formatting are not preserved by a parse/serialise round trip, so a
 * provider's signature over its own bytes would not match the server's
 * signature over the server's re-encoding of the same document. The route
 * therefore captures the raw bytes and hands them here unchanged.
 *
 * The comparison is `timingSafeEqual` — NEVER `===`, which returns at the
 * first differing byte and leaks the digest prefix through timing.
 *
 * ── Activation is deliberate and auditable ─────────────────────────────────
 * Nothing here activates an account because "a provider said so". An event
 * has to (a) carry a valid signature, (b) name a known account, (c) carry a
 * known event type, and (d) not be a replay. Only then does the account
 * change, and only then does the trail record both the receipt and the
 * outcome. A change without a trail entry is not possible: the receipt is
 * appended BEFORE the account is touched.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { getDataDir } from '../persistence.js';
import { getPlan, type AccountStatus, type PlanId } from '../../../shared/commercial.js';
import { CommercialError, type AccountChange, type CommercialAccountStore } from './accounts.js';
import { log } from '../logger.js';

const ISO_EXPIRY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

export function isValidExpiresAt(value: unknown): value is string {
  return typeof value === 'string' && ISO_EXPIRY_RE.test(value) && !Number.isNaN(Date.parse(value));
}

const SENSITIVE_DETAIL_RE = /card|pan|token|secret|password|signature|credential|api[_-]?key/i;
const SENSITIVE_DETAIL_KEYS = new Set(['signature', 'x-billing-signature']);

function sanitizeDetail(detail: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (SENSITIVE_DETAIL_KEYS.has(key.toLowerCase()) || SENSITIVE_DETAIL_RE.test(key)) {
      log.warn({ detailKey: key }, '[Billing] dropping sensitive detail key from billing event');
      continue;
    }
    cleaned[key] = value;
  }
  return cleaned;
}

// ─── The provider-neutral event ──────────────────────────────────────────────

/**
 * The event vocabulary.
 *
 * These are OURS, not a provider's: the provider's vocabulary is translated
 * into this one at the edge. A provider event that does not map to one of
 * these is refused rather than guessed at — a guessed plan change is a
 * billing incident.
 */
export const BILLING_EVENT_TYPES = [
  /** An invoice was settled: the account's paid period starts. */
  'invoice.paid',
  /** The subscription moved to another plan. */
  'subscription.plan_changed',
  /** Payment failed or the account was paused by the provider. */
  'subscription.suspended',
  /** The subscription ended. */
  'subscription.cancelled',
] as const;

export type BillingEventType = (typeof BILLING_EVENT_TYPES)[number];

/**
 * A provider-neutral billing event.
 *
 * Deliberately small: an id (for replay detection), a type (from the
 * vocabulary above), the account it concerns, and whatever the provider said
 * about the plan and the period. Everything else is in `detail` and is
 * recorded, not interpreted.
 */
export interface BillingEvent {
  /** The provider's event id. Used to refuse a replay. */
  id: string;
  /** The event type. */
  type: BillingEventType;
  /** The account the event concerns. */
  accountId: string;
  /** The plan the event puts the account on, when it names one. */
  planId?: PlanId;
  /** The end of the paid period, when the event names one. */
  expiresAt?: string | null;
  /** When the provider says it happened. */
  occurredAt?: string;
  /** Anything else the provider sent. Recorded, never interpreted. */
  detail?: Record<string, unknown>;
}

/**
 * The change an event maps to.
 *
 * `null` fields mean "leave as it is" — an event that does not mention a
 * plan does not change the plan.
 */
export interface BillingChange {
  /** The account to change. */
  accountId: string;
  /** The new plan, if the event names one. */
  planId?: PlanId;
  /** The new standing, if the event moves the account. */
  status?: AccountStatus;
  /** The new paid-period end, if the event names one. */
  expiresAt?: string | null;
  /** The ledger entry kind this change is recorded under. */
  kind: string;
  /** The replay key: the provider's event id. */
  dedupeKey: string;
}

// ─── Signature ───────────────────────────────────────────────────────────────

/**
 * Compute the signature of a raw body.
 *
 * Exported so a manual-invoice path (or a test) can produce a body the
 * server will accept, without a second copy of the digest rule.
 */
export function signBillingPayload(rawBody: Buffer | string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Verify a signature over the raw body.
 *
 * The digest is compared in CONSTANT TIME. A wrong-length signature is
 * rejected outright — the length of the EXPECTED digest is not a secret, and
 * a truncated digest can never equal a full one.
 */
export function verifyBillingSignature(
  rawBody: Buffer | string,
  signature: string,
  secret: string,
): boolean {
  if (typeof signature !== 'string' || signature.length === 0) return false;
  if (typeof secret !== 'string' || secret.length === 0) return false;
  // Accept both the bare hex digest and the `sha256=<hex>` form some
  // providers use.
  const provided = signature.trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(provided)) return false;
  const expected = signBillingPayload(rawBody, secret);
  const expectedBytes = Buffer.from(expected, 'hex');
  const providedBytes = Buffer.from(provided.toLowerCase(), 'hex');
  if (expectedBytes.length !== providedBytes.length) return false;
  return timingSafeEqual(expectedBytes, providedBytes);
}

// ─── Parsing ─────────────────────────────────────────────────────────────────

/**
 * Parse a raw body into a provider-neutral event.
 *
 * Throws a `CommercialError` with status 400 for anything malformed: a
 * malformed body is the caller's mistake and must not be able to reach the
 * account store.
 */
export function parseBillingEvent(rawBody: Buffer | string): BillingEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8'));
  } catch {
    throw new CommercialError('Billing event is not valid JSON', 'ENTITLEMENT_DENIED', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CommercialError('Billing event must be a JSON object', 'ENTITLEMENT_DENIED', 400);
  }
  const body = parsed as Record<string, unknown>;

  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) {
    throw new CommercialError('Billing event needs an id', 'ENTITLEMENT_DENIED', 400);
  }
  const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
  if (!accountId) {
    throw new CommercialError('Billing event needs an accountId', 'ENTITLEMENT_DENIED', 400);
  }
  const type = typeof body.type === 'string' ? body.type.trim() : '';
  if (!isBillingEventType(type)) {
    throw new CommercialError(
      `Unknown billing event type "${type}"`,
      'ENTITLEMENT_DENIED',
      400,
    );
  }
  if (body.planId !== undefined && body.planId !== null) {
    if (typeof body.planId !== 'string' || getPlan(body.planId) === undefined) {
      throw new CommercialError(
        `Unknown plan "${String(body.planId)}"`,
        'ENTITLEMENT_DENIED',
        400,
      );
    }
  }
  if (body.expiresAt !== undefined && body.expiresAt !== null) {
    if (typeof body.expiresAt !== 'string' || !isValidExpiresAt(body.expiresAt)) {
      throw new CommercialError('expiresAt must be an ISO-8601 date string', 'ENTITLEMENT_DENIED', 400);
    }
  }

  const rawDetail: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (['id', 'type', 'accountId', 'planId', 'expiresAt', 'occurredAt'].includes(key)) continue;
    rawDetail[key] = value;
  }
  const detail = sanitizeDetail(rawDetail);

  return {
    id,
    type,
    accountId,
    planId: body.planId as PlanId | undefined,
    expiresAt: (body.expiresAt as string | null | undefined) ?? undefined,
    occurredAt: typeof body.occurredAt === 'string' ? body.occurredAt : undefined,
    detail,
  };
}

function isBillingEventType(value: string): value is BillingEventType {
  return (BILLING_EVENT_TYPES as readonly string[]).includes(value);
}

// ─── The mapping ─────────────────────────────────────────────────────────────

/**
 * Map an event to an account change.
 *
 * PURE — no I/O, no clock, no store. This is the function a provider's
 * vocabulary is translated through, and it is deliberately the ONLY place
 * that knows what a given event MEANS.
 *
 * The mapping is conservative on purpose:
 *   • `invoice.paid` activates the account and sets the plan the invoice was
 *     for. It does NOT invent a paid period — an invoice without an end date
 *     activates the plan but leaves the period open, and the operator sets
 *     the period explicitly.
 *   • `subscription.plan_changed` moves the plan and leaves the standing
 *     alone. A plan change is not a cancellation.
 *   • `subscription.suspended` withholds the paid capabilities; the records
 *     stay readable.
 *   • `subscription.cancelled` closes the account.
 */
export function mapBillingEventToChange(event: BillingEvent): BillingChange {
  // `kind` is the ledger entry kind the change is recorded under. Every
  // branch below supplies the kind that matches its event type; the base
  // carries only the fields every branch shares, so a branch that forgets
  // its kind is a TYPE ERROR here rather than a ledger entry with no kind.
  const base = { accountId: event.accountId, dedupeKey: event.id };
  switch (event.type) {
    case 'invoice.paid':
      return {
        ...base,
        kind: 'billing.invoice.paid',
        status: 'active',
        ...(event.planId ? { planId: event.planId } : {}),
        ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
      };
    case 'subscription.plan_changed':
      if (!event.planId) {
        throw new CommercialError(
          'A plan change must name a plan',
          'ENTITLEMENT_DENIED',
          400,
        );
      }
      return {
        ...base,
        kind: 'billing.subscription.plan_changed',
        planId: event.planId,
        ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
      };
    case 'subscription.suspended':
      return { ...base, kind: 'billing.subscription.suspended', status: 'suspended' };
    case 'subscription.cancelled':
      return { ...base, kind: 'billing.subscription.cancelled', status: 'cancelled' };
  }
}

// ─── The audit trail ─────────────────────────────────────────────────────────

/**
 * One line of the billing trail.
 *
 * `outcome` distinguishes "we received it" from "we acted on it", so the
 * trail shows the gap between the two — which is exactly what an operator
 * needs when a customer says "you activated my plan last Tuesday".
 */
export interface BillingTrailEntry {
  /** ISO timestamp the entry was appended. */
  storedAt: string;
  /** The provider's event id. */
  providerEventId: string;
  /** The event type. */
  type: string;
  /** The account the event concerned. */
  accountId: string;
  /** `received` | `applied` | `refused` | `duplicate`. */
  outcome: 'received' | 'applied' | 'refused' | 'duplicate';
  /** Why a refusal happened. Never contains a secret. */
  reason?: string;
  /** The rest of the event, recorded but not interpreted. */
  detail?: Record<string, unknown>;
}

/**
 * The trail sink.
 *
 * An interface, so the route can be handed one in a test without touching
 * the disk, and so the file-backed implementation stays an implementation
 * detail of this module.
 */
export interface BillingEventSink {
  /** Append one entry. */
  record(entry: Omit<BillingTrailEntry, 'storedAt'>): Promise<void>;
  /** Read the trail, newest first. */
  list(limit?: number): Promise<BillingTrailEntry[]>;
  /** Has this provider event already been acted on? */
  hasApplied(providerEventId: string): Promise<boolean>;
}

/** The path of the trail file. */
export function getBillingTrailPath(): string {
  return path.join(getDataDir(), 'commercial', 'billing-events.jsonl');
}

/**
 * The serialized write queue for the trail.
 *
 * Same shape as the accounts store's queue and as `persistence.ts`: one
 * chain, the tail read at CALL time, failures swallowed into the tail.
 */
let trailWriteQueue: Promise<void> = Promise.resolve();

function enqueueTrailTask<T>(task: () => Promise<T>): Promise<T> {
  const run = trailWriteQueue.then(task);
  trailWriteQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * The file-backed trail.
 *
 * One JSON object per line (the same shape `persistence.ts` uses for the
 * after-action log), so a partially written line can be skipped by a reader
 * rather than corrupting the whole trail.
 */
export function createBillingEventSink(): BillingEventSink {
  // Per-instance index of APPLIED provider event ids, so hasApplied is a Set
  // lookup after one warm-up read instead of a full-trail scan per webhook.
  // The index is only sound under the single-writer assumption the trail
  // already relies on: writes serialize through the module-level
  // trailWriteQueue, and production wires exactly one sink (server.ts).
  let appliedIds = new Set<string>();
  let indexWarm = false;
  let indexLoad: Promise<void> | null = null;
  // Applied ids recorded while the index is not warm yet. They are merged in
  // when the lazy load lands, so a record racing the load is never lost; if
  // the load has not even started, its file read sees the appended line too.
  const pendingApplied = new Set<string>();

  async function loadAppliedIdsFromTrail(): Promise<Set<string>> {
    let raw: string;
    try {
      raw = await fs.promises.readFile(getBillingTrailPath(), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Set<string>();
      throw err;
    }
    const ids = new Set<string>();
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let entry: BillingTrailEntry;
      try {
        entry = JSON.parse(line) as BillingTrailEntry;
      } catch {
        // A truncated last line (a crash mid-append) is skipped, not fatal.
        continue;
      }
      if (entry && entry.outcome === 'applied' && typeof entry.providerEventId === 'string') {
        ids.add(entry.providerEventId);
      }
    }
    return ids;
  }

  async function ensureAppliedIndexWarm(): Promise<void> {
    if (indexWarm) return;
    if (!indexLoad) {
      const load = (async () => {
        const loaded = await loadAppliedIdsFromTrail();
        // Synchronous drain-and-swap: no record callback can interleave, so
        // an applied id lands either in `loaded` (via the file read or this
        // merge) or, if its record completes afterwards, direct in the set.
        for (const id of pendingApplied) loaded.add(id);
        pendingApplied.clear();
        appliedIds = loaded;
        indexWarm = true;
      })();
      indexLoad = load;
    }
    const currentLoad = indexLoad;
    try {
      await currentLoad;
    } catch (err) {
      // Do not cache the failure: a later call retries the load. Clear only
      // if this load is still the current one — a stale unwind must not wipe
      // a newer load started by an immediate retry.
      if (indexLoad === currentLoad) indexLoad = null;
      throw err;
    }
  }

  return {
    async record(entry): Promise<void> {
      await enqueueTrailTask(async () => {
        const line: BillingTrailEntry = { storedAt: new Date().toISOString(), ...entry };
        const target = getBillingTrailPath();
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.appendFile(target, `${JSON.stringify(line)}\n`, 'utf8');
        // Index only after the append succeeded, inside the serialized task.
        // Before the index is warm the id waits in pendingApplied for the
        // lazy load's merge; the file line is there for it either way.
        if (entry.outcome === 'applied') {
          if (indexWarm) appliedIds.add(entry.providerEventId);
          else pendingApplied.add(entry.providerEventId);
        }
      });
    },

    async list(limit = 50): Promise<BillingTrailEntry[]> {
      let raw: string;
      try {
        raw = await fs.promises.readFile(getBillingTrailPath(), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
      const entries: BillingTrailEntry[] = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          entries.push(JSON.parse(line) as BillingTrailEntry);
        } catch {
          // A truncated last line (a crash mid-append) is skipped, not fatal.
        }
      }
      entries.reverse();
      return entries.slice(0, Math.max(0, limit));
    },

    async hasApplied(providerEventId: string): Promise<boolean> {
      await ensureAppliedIndexWarm();
      return appliedIds.has(providerEventId);
    },
  };
}

// ─── Applying an event ───────────────────────────────────────────────────────

/**
 * The result of handling one event.
 */
export interface BillingApplyResult {
  /** True when the account was changed. */
  applied: boolean;
  /** True when the event had already been acted on. */
  duplicate: boolean;
  /** The account after the change, when the change happened. */
  accountId: string;
  /** The plan in force after the change. */
  planId?: PlanId;
  /** The standing after the change. */
  status?: AccountStatus;
}

/**
 * Handle one provider event, end to end.
 *
 * The order is the audit order:
 *   1. the receipt is appended to the trail (`received`);
 *   2. a replay is detected and refused (`duplicate`);
 *   3. the account is changed, and the account's OWN ledger records the
 *      change with the provider's event id as its replay key;
 *   4. the outcome is appended to the trail (`applied` or `refused`).
 *
 * A change to the account can therefore never happen without a trail entry
 * existing, and the two trails (the account ledger and the billing trail)
 * carry the same provider event id, so either can be used to find the other.
 */
export async function applyBillingEvent(
  deps: { store: CommercialAccountStore; sink: BillingEventSink },
  event: BillingEvent,
): Promise<BillingApplyResult> {
  const { store, sink } = deps;
  const change = mapBillingEventToChange(event);

  await sink.record({
    providerEventId: event.id,
    type: event.type,
    accountId: event.accountId,
    outcome: 'received',
    detail: { ...event.detail, planId: event.planId, expiresAt: event.expiresAt },
  });

  if (await sink.hasApplied(event.id)) {
    await sink.record({
      providerEventId: event.id,
      type: event.type,
      accountId: event.accountId,
      outcome: 'duplicate',
      reason: 'This event was already applied',
    });
    return { applied: false, duplicate: true, accountId: event.accountId };
  }

  const account = await store.getAccount(event.accountId);
  if (!account) {
    await sink.record({
      providerEventId: event.id,
      type: event.type,
      accountId: event.accountId,
      outcome: 'refused',
      reason: 'Unknown account',
    });
    throw new CommercialError(`Unknown account ${event.accountId}`, 'ENTITLEMENT_DENIED', 404);
  }

  const accountChange: AccountChange = { accountId: change.accountId };
  if (change.planId) accountChange.planId = change.planId;
  if (change.status) accountChange.status = change.status;
  if (change.expiresAt !== undefined) accountChange.expiresAt = change.expiresAt;

  const result = await store.applyAccountChange(accountChange, {
    id: randomUUID(),
    at: new Date().toISOString(),
    kind: change.kind,
    accountId: change.accountId,
    dedupeKey: change.dedupeKey,
    detail: {
      providerEventId: event.id,
      type: event.type,
      planId: change.planId,
      status: change.status,
      expiresAt: change.expiresAt,
    },
  });

  if (!result.applied) {
    await sink.record({
      providerEventId: event.id,
      type: event.type,
      accountId: event.accountId,
      outcome: 'refused',
      reason: result.reason ?? 'The change was refused',
    });
    throw new CommercialError(
      result.reason ?? 'The billing change was refused',
      'ENTITLEMENT_DENIED',
      409,
    );
  }

  await sink.record({
    providerEventId: event.id,
    type: event.type,
    accountId: event.accountId,
    outcome: 'applied',
  });

  return {
    applied: true,
    duplicate: false,
    accountId: change.accountId,
    planId: result.account?.planId,
    status: result.account?.status,
  };
}
