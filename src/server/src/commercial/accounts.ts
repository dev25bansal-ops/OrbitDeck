/**
 * COMMERCIAL ACCOUNTS — the file-backed account + named-seat store.
 *
 * ── What this file is ───────────────────────────────────────────────────────
 * The LEDGER half of the commercial layer. `src/shared/commercial.ts` is the
 * CATALOGUE (what each tier unlocks, and it is public by construction); this
 * file is the private state: which organisations exist, who their named seats
 * are, and what plan each of them is on. The catalogue is shared with the
 * client; the ledger is server-only and never leaves the server.
 *
 * ── The two identity dimensions, again ──────────────────────────────────────
 * `operatorId` is a SEAT and is unchanged by all of this. The ACCOUNT is a
 * second, parallel dimension. A named seat has BOTH: a stable `operatorId`
 * (so its after-action records are durable and attributable) and an
 * `accountId` (so its organisation's plan, roster and pooled history exist).
 *
 * `operatorId` is never repurposed as a customer key. The account is reached
 * through the account store, never through a query on a seat id.
 *
 * ── THE PLAN IS NEVER IN THE TOKEN ─────────────────────────────────────────
 * A token carries an `accountId` POINTER and nothing else about the
 * subscription. The plan, the status and the expiry are resolved from THIS
 * STORE on every request (see `resolveEntitlementsForSeat`), so a suspension
 * or a downgrade takes effect immediately instead of lingering for the
 * token's remaining 90 minutes. That is the whole reason the resolution is
 * here and not in the token.
 *
 * ── Storage ─────────────────────────────────────────────────────────────────
 * One JSON document at `<ORBITDECK_DATA_DIR>/commercial/accounts.json`, written
 * through a SINGLE serialized write queue, atomically (tmp file + rename), and
 * with mode 0600 because the document holds password HASHES. This mirrors
 * `persistence.ts` exactly: same queue shape (a failure is swallowed into the
 * queue tail so one bad write cannot poison the queue), same tmp+rename
 * discipline, same explicit `chmod` after the rename for filesystems that do
 * not carry the mode across it.
 *
 * There is NO in-memory cache of the document. That is deliberate: the whole
 * point of the design is that a plan change takes effect on the NEXT resolve.
 * A cache would need invalidation to be correct, and a stale cache here means
 * a customer keeps a plan they no longer pay for — the exact failure the
 * "plan is never in the token" rule exists to prevent. The document is small
 * (one entry per organisation) and the read is a single file read.
 *
 * ── Passwords ───────────────────────────────────────────────────────────────
 * `scrypt` with a per-password random salt (node:crypto, no dependency).
 * Verification is a CONSTANT-TIME comparison (`timingSafeEqual`) of the
 * derived key against the stored hash — never `===`, which leaks the prefix
 * length through timing. A password, a hash, a token and an HMAC secret are
 * never logged.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';

import { getDataDir } from '../persistence.js';
import {
  DEFAULT_PLAN_ID,
  getPlan,
  type AccountStatus,
  type EntitlementCode,
  type EntitlementSet,
  type PlanId,
} from '../../../shared/commercial.js';
import type { MissionRole } from '../../../shared/roomEvents.js';
import { log } from '../logger.js';
import {
  checkSeatLimit,
  clampPlanLimits,
  resolveEntitlements,
  trialEntitlements,
  type EntitlementAccountView,
} from './entitlements.js';

// ─── Types ───────────────────────────────────────────────────────────────────

/**
 * One NAMED seat: a durable, authenticated identity.
 *
 * A named seat is the commercial unit. Unlike the anonymous `op-<uuid>` seat
 * that `POST /api/auth/token` mints for anyone, this identity is stable: it
 * owns after-action records across sessions and browsers.
 */
export interface CommercialSeat {
  /** The SEAT identity — same axis as the anonymous `op-<uuid>` ids. */
  operatorId: string;
  /** Login identity. Normalised to lower case; unique across the ledger. */
  email: string;
  /** Human name, shown in the roster. */
  displayName: string;
  /** The callsign used in the mission token. */
  callsign: string;
  /** The seat's mission role (instructor / trainee / observer). */
  role: MissionRole;
  /** scrypt-derived key, hex. NEVER logged, never returned over HTTP. */
  passwordHash: string;
  /** Per-password random salt, hex. */
  passwordSalt: string;
  /** ISO timestamp of provisioning. */
  createdAt: string;
}

/**
 * One ACCOUNT: the paying organisation.
 *
 * The account is a second, parallel identity dimension. It is NOT keyed by
 * `operatorId` — a seat belongs to an account, not the other way round.
 */
export interface CommercialAccount {
  /** The ACCOUNT identity — the pointer a token carries. */
  accountId: string;
  /** The organisation's name. */
  name: string;
  /** The plan in force. */
  planId: PlanId;
  /** The account's standing. */
  status: AccountStatus;
  /** ISO timestamp of creation. */
  createdAt: string;
  /** ISO timestamp of the last change. */
  updatedAt: string;
  /** ISO date the current paid period ends; null = no paid period. */
  expiresAt: string | null;
  /** The roster. */
  seats: CommercialSeat[];
}

/**
 * One entry in the account's AUDIT trail.
 *
 * Every state change — a plan change, a status transition, a billing event —
 * leaves an entry here. "Activation is a deliberate, auditable action" means
 * there is a record of WHO/WHAT changed the account and WHEN, not just a
 * current-state snapshot.
 */
export interface AccountLedgerEvent {
  /** Unique id of the entry. */
  id: string;
  /** ISO timestamp of the change. */
  at: string;
  /** What happened, e.g. `billing.subscription.activated`. */
  kind: string;
  /** The account the entry belongs to; null for store-level events. */
  accountId: string | null;
  /**
   * An idempotency key. A second event carrying the same key is a replay and
   * is NOT applied twice — the ledger is the replay ledger.
   */
  dedupeKey?: string;
  /** Free-form, non-secret detail. */
  detail: Record<string, unknown>;
}

/** The on-disk document. */
interface CommercialStoreFile {
  version: 1;
  accounts: CommercialAccount[];
  events: AccountLedgerEvent[];
}

/** A seat together with the account that owns it. */
export interface CommercialSeatLookup {
  account: CommercialAccount;
  seat: CommercialSeat;
}

/** Input for `createAccount`. */
export interface CreateAccountInput {
  /** The organisation's name. */
  name: string;
  /** The plan the account starts on. Defaults to the free plan. */
  planId?: PlanId;
  /** The account's opening standing. Defaults to `active`. */
  status?: AccountStatus;
  /** ISO date the current paid period ends; null = no paid period. */
  expiresAt?: string | null;
}

/** Input for `provisionSeat`. */
export interface ProvisionSeatInput {
  /** Login identity. Normalised to lower case. */
  email: string;
  /** The seat's password. Hashed with scrypt; never stored in clear. */
  password: string;
  /** Human name for the roster. Defaults to the email local part. */
  displayName?: string;
  /** Callsign for the mission token. Defaults to the display name. */
  callsign?: string;
  /** The seat's mission role. Defaults to `trainee`. */
  role?: MissionRole;
}

/** A change to apply to one account, atomically with a ledger entry. */
export interface AccountChange {
  /** The account to change. */
  accountId: string;
  /** New plan, if the change moves the account to another tier. */
  planId?: PlanId;
  /** New standing, if the change moves the account in standing. */
  status?: AccountStatus;
  /** New paid-period end, if the change sets one. */
  expiresAt?: string | null;
}

/** The outcome of `applyAccountChange`. */
export interface ApplyAccountChangeResult {
  /** The account AFTER the change, or null when the account is unknown. */
  account: CommercialAccount | null;
  /** False when the change was refused (invalid transition, unknown account). */
  applied: boolean;
  /** True when the ledger already held this `dedupeKey` (a replay). */
  duplicate: boolean;
  /** Why the change was refused, when it was. */
  reason?: string;
}

/**
 * The account-store surface the HTTP layer depends on.
 *
 * Declared as an interface so the route module never imports the concrete
 * implementation: the registrar takes the store as a DEPENDENCY, which is
 * what lets the route be exercised against a temporary data directory (or a
 * fake) without booting the whole server.
 */
export interface CommercialAccountStore {
  /** Create an organisation (no seats yet). */
  createAccount(input: CreateAccountInput): Promise<CommercialAccount>;
  /** Add a named seat, respecting the plan's seat limit. */
  provisionSeat(accountId: string, input: ProvisionSeatInput): Promise<CommercialSeat>;
  /** Read one account, or null. */
  getAccount(accountId: string): Promise<CommercialAccount | null>;
  /** Every account in the ledger. */
  listAccounts(): Promise<CommercialAccount[]>;
  /** Find the account holding a seat with this email. */
  findAccountByEmail(email: string): Promise<CommercialAccount | null>;
  /** Find the seat with this operator id, with its account. */
  findAccountByOperatorId(operatorId: string): Promise<CommercialSeatLookup | null>;
  /** Verify a login. Returns the seat + account, or null on any failure. */
  verifySeatPassword(email: string, password: string): Promise<CommercialSeatLookup | null>;
  /** Change the account's standing. */
  setAccountStatus(
    accountId: string,
    status: AccountStatus,
    opts?: { expiresAt?: string | null },
  ): Promise<ApplyAccountChangeResult>;
  /** Move the account to another plan. */
  setAccountPlan(
    accountId: string,
    planId: PlanId,
    opts?: { expiresAt?: string | null },
  ): Promise<ApplyAccountChangeResult>;
  /** Set (or clear) the end of the current paid period. */
  setAccountExpiry(accountId: string, expiresAt: string | null): Promise<ApplyAccountChangeResult>;
  /** Apply a change and append its ledger entry in ONE atomic write. */
  applyAccountChange(change: AccountChange, event: AccountLedgerEvent): Promise<ApplyAccountChangeResult>;
  /** Read the audit trail, optionally for one account. */
  listLedgerEvents(accountId?: string): Promise<AccountLedgerEvent[]>;
  /**
   * Resolve the entitlements of a seat RIGHT NOW.
   *
   * The plan, the status and the expiry come from the ledger on every call —
   * never from the token. `accountId` is the pointer the token carried; when
   * it is absent, or names an account the seat is not on, the seat is a TRIAL
   * seat and keeps the platform defaults it has always had.
   */
  resolveEntitlementsForSeat(operatorId: string, accountId?: string | null): Promise<EntitlementSet>;
  /** How many named seats the account holds. */
  countSeats(accountId: string): Promise<number>;
}

// ─── Errors ──────────────────────────────────────────────────────────────────

/**
 * A refusal the HTTP layer can turn into a status code.
 *
 * Every refusal carries a code from the shared contract's `ENTITLEMENT_CODES`
 * so the client can classify it; the status is attached here because the
 * mapping (limit → 403, credentials → 401, malformed → 400) is a property of
 * the refusal, not of the route.
 */
export class CommercialError extends Error {
  constructor(
    message: string,
    readonly code: EntitlementCode,
    readonly status: number,
  ) {
    super(message);
    this.name = 'CommercialError';
  }
}

// ─── Password hashing ────────────────────────────────────────────────────────

/** Derived key length in bytes. */
const PASSWORD_KEY_BYTES = 64;
/** Salt length in bytes. */
const PASSWORD_SALT_BYTES = 16;

/**
 * scrypt, promisified.
 *
 * The default parameters (N=16384, r=8, p=1) are the ones node ships and are
 * the standard cost for a login path. They are stated here rather than left
 * implicit because the cost is a security parameter, not an implementation
 * detail: a future change to it must be a deliberate, visible edit.
 */
function deriveKey(password: string, salt: string): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, PASSWORD_KEY_BYTES, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/**
 * Hash a password.
 *
 * The salt is per-password and random, so two identical passwords produce
 * different hashes — the ledger cannot be attacked with a precomputed table
 * across accounts.
 */
export async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = randomBytes(PASSWORD_SALT_BYTES).toString('hex');
  const derived = await deriveKey(password, salt);
  return { hash: derived.toString('hex'), salt };
}

/**
 * Verify a password against a stored hash.
 *
 * CONSTANT TIME. The comparison is `timingSafeEqual` over the two digests —
 * never `===`, which returns as soon as two bytes differ and therefore leaks
 * the hash prefix through response timing.
 *
 * A length mismatch (a corrupt or foreign hash) still performs a comparison
 * against a same-length buffer, so the failure path costs the same as the
 * success path and does not become an oracle.
 */
export async function verifyPassword(
  password: string,
  salt: string,
  expectedHash: string,
): Promise<boolean> {
  const derived = await deriveKey(password, salt);
  const actual = derived.toString('hex');
  const expected = typeof expectedHash === 'string' ? expectedHash : '';
  const actualBytes = Buffer.from(actual, 'hex');
  const expectedBytes = Buffer.from(expected, 'hex');
  if (expectedBytes.length !== actualBytes.length || expectedBytes.length === 0) {
    // Same cost as the real comparison; no information leaked by the shape.
    timingSafeEqual(actualBytes, actualBytes);
    return false;
  }
  return timingSafeEqual(actualBytes, expectedBytes);
}

// ─── The store ───────────────────────────────────────────────────────────────

/**
 * The mode the account document is written with.
 *
 * 0600 because the document holds password hashes. `mode` on `writeFile` only
 * applies on CREATION, so the post-rename `chmod` is not optional — an
 * existing file keeps its old mode otherwise.
 */
export const COMMERCIAL_STORE_FILE_MODE = 0o600;

/** The path of the account document. */
export function getCommercialStorePath(): string {
  return path.join(getDataDir(), 'commercial', 'accounts.json');
}

/**
 * The serialized write queue.
 *
 * Mirrors `persistence.ts`: one promise chain, the tail is read at CALL time
 * (a captured snapshot would freeze the queue and give zero mutual
 * exclusion), and a failed task is swallowed into the tail so one bad write
 * cannot poison every later one.
 */
let writeQueue: Promise<void> = Promise.resolve();

function enqueueStoreTask<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function emptyStore(): CommercialStoreFile {
  return { version: 1, accounts: [], events: [] };
}

function isAccountStatus(value: unknown): value is AccountStatus {
  return value === 'active' || value === 'suspended' || value === 'cancelled';
}

function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && getPlan(value) !== undefined;
}

function isMissionRole(value: unknown): value is MissionRole {
  return value === 'instructor' || value === 'trainee' || value === 'observer';
}

const ISO_EXPIRY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
function isValidExpiresAt(value: unknown): value is string {
  return typeof value === 'string' && ISO_EXPIRY_RE.test(value) && !Number.isNaN(Date.parse(value));
}
function assertValidExpiresAt(value: string | null | undefined): void {
  if (value !== undefined && value !== null && !isValidExpiresAt(value)) {
    throw new CommercialError('expiresAt must be an ISO-8601 date string', 'ENTITLEMENT_DENIED', 400);
  }
}

/**
 * Normalise a parsed document.
 *
 * Strict on the fields the server relies on: a document that has lost its
 * shape is a CORRUPT ledger, and silently repairing it would let a later
 * write destroy real customer state. The store fails closed instead.
 */
function normalizeStore(parsed: unknown): CommercialStoreFile {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CommercialError('Account store is unreadable', 'ENTITLEMENT_DENIED', 500);
  }
  const raw = parsed as { accounts?: unknown; events?: unknown };
  const accounts: CommercialAccount[] = [];
  for (const entry of Array.isArray(raw.accounts) ? raw.accounts : []) {
    if (!entry || typeof entry !== 'object') {
      throw new CommercialError('Account store is unreadable', 'ENTITLEMENT_DENIED', 500);
    }
    const account = entry as Record<string, unknown>;
    if (
      typeof account.accountId !== 'string' ||
      typeof account.name !== 'string' ||
      !isPlanId(account.planId) ||
      !isAccountStatus(account.status) ||
      !Array.isArray(account.seats)
    ) {
      throw new CommercialError('Account store is unreadable', 'ENTITLEMENT_DENIED', 500);
    }
    const seats: CommercialSeat[] = [];
    for (const seatEntry of account.seats) {
      if (!seatEntry || typeof seatEntry !== 'object') {
        throw new CommercialError('Account store is unreadable', 'ENTITLEMENT_DENIED', 500);
      }
      const seat = seatEntry as Record<string, unknown>;
      if (
        typeof seat.operatorId !== 'string' ||
        typeof seat.email !== 'string' ||
        typeof seat.passwordHash !== 'string' ||
        typeof seat.passwordSalt !== 'string'
      ) {
        throw new CommercialError('Account store is unreadable', 'ENTITLEMENT_DENIED', 500);
      }
      seats.push({
        operatorId: seat.operatorId,
        email: seat.email,
        displayName: typeof seat.displayName === 'string' ? seat.displayName : seat.email,
        callsign: typeof seat.callsign === 'string' ? seat.callsign : seat.email,
        role: isMissionRole(seat.role) ? seat.role : 'trainee',
        passwordHash: seat.passwordHash,
        passwordSalt: seat.passwordSalt,
        createdAt: typeof seat.createdAt === 'string' ? seat.createdAt : new Date(0).toISOString(),
      });
    }
    accounts.push({
      accountId: account.accountId,
      name: account.name,
      planId: account.planId,
      status: account.status,
      createdAt: typeof account.createdAt === 'string' ? account.createdAt : new Date(0).toISOString(),
      updatedAt: typeof account.updatedAt === 'string' ? account.updatedAt : new Date(0).toISOString(),
      expiresAt: typeof account.expiresAt === 'string' ? account.expiresAt : null,
      seats,
    });
  }
  const events: AccountLedgerEvent[] = [];
  let malformedEvents = 0;
  const rawEvents = Array.isArray(raw.events) ? raw.events : [];
  for (let index = 0; index < rawEvents.length; index++) {
    const entry = rawEvents[index];
    if (!entry || typeof entry !== 'object' || typeof (entry as Record<string, unknown>).id !== 'string' || typeof (entry as Record<string, unknown>).kind !== 'string') {
      malformedEvents++;
      const accountId = entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).accountId === 'string'
        ? ((entry as Record<string, unknown>).accountId as string)
        : 'unknown';
      log.warn({ accountId, index }, '[Commercial] skipping malformed ledger event');
      continue;
    }
    const event = entry as Record<string, unknown>;
    events.push({
      id: event.id as string,
      at: typeof event.at === 'string' ? event.at : new Date(0).toISOString(),
      kind: event.kind as string,
      accountId: typeof event.accountId === 'string' ? event.accountId : null,
      dedupeKey: typeof event.dedupeKey === 'string' ? event.dedupeKey : undefined,
      detail:
        event.detail && typeof event.detail === 'object' && !Array.isArray(event.detail)
          ? (event.detail as Record<string, unknown>)
          : {},
    });
  }
  if (malformedEvents > 0) {
    log.warn({ malformedEvents, skipped: malformedEvents }, '[Commercial] ledger contains malformed events');
  }
  return { version: 1, accounts, events };
}

/**
 * Read the document.
 *
 * A missing file is an empty ledger (first boot). A file that exists but does
 * not parse is a CORRUPT ledger and throws — a silent reset here would let
 * the next write destroy real customer state, which is precisely the defect
 * the credentials store was hardened against.
 */
async function readStore(): Promise<CommercialStoreFile> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(getCommercialStorePath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptyStore();
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CommercialError('Account store is unreadable', 'ENTITLEMENT_DENIED', 500);
  }
  return normalizeStore(parsed);
}

/**
 * Write the document atomically.
 *
 * tmp file + `rename` (atomic on POSIX and on Windows' MoveFileEx
 * REPLACE_EXISTING), so a reader sees either the old COMPLETE document or the
 * new COMPLETE one — never a prefix of one. The `mode` is 0600 because the
 * document holds password hashes; the post-rename `chmod` covers the case
 * where the mode does not survive the rename.
 */
async function writeStore(store: CommercialStoreFile): Promise<void> {
  const target = getCommercialStorePath();
  const tmp = `${target}.tmp`;
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: 'utf8',
    mode: COMMERCIAL_STORE_FILE_MODE,
  });
  await fs.promises.rename(tmp, target);
  await fs.promises.chmod(target, COMMERCIAL_STORE_FILE_MODE).catch((err: unknown) => {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, '[Commercial] chmod failed after rename');
  });
}

/**
 * Read-modify-write, serialized.
 *
 * The whole mutation happens inside ONE queued task, so two concurrent
 * requests cannot lose each other's write and the audit entry is written with
 * the state change it describes — in a single atomic document write.
 */
async function mutateStore<T>(
  mutator: (store: CommercialStoreFile) => { result: T; changed: boolean },
): Promise<T> {
  return enqueueStoreTask(async () => {
    const store = await readStore();
    const { result, changed } = mutator(store);
    if (changed) await writeStore(store);
    return result;
  });
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Normalise an email for storage and lookup. */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The effective limits of the plan an account is on. */
export function effectiveAccountLimits(planId: PlanId): ReturnType<typeof clampPlanLimits> {
  const plan = getPlan(planId) ?? getPlan(DEFAULT_PLAN_ID)!;
  return clampPlanLimits(plan.limits);
}

/**
 * The status transitions the ledger allows.
 *
 * A closed account does not drift back into suspension — it must be
 * REACTIVATED, and reactivation requires a paid period (see
 * `assertStatusTransition`). That keeps "cancelled" a genuinely closed state
 * rather than a state a stray provider event can undo.
 */
const ALLOWED_TRANSITIONS: Record<AccountStatus, readonly AccountStatus[]> = {
  active: ['active', 'suspended', 'cancelled'],
  suspended: ['suspended', 'active', 'cancelled'],
  cancelled: ['cancelled', 'active'],
};

/**
 * Is a standing change legal, and does it carry a paid period when it needs
 * one?
 *
 * Reactivating a CANCELLED account is the one transition that requires an
 * `expiresAt`: an account cannot return to "active" with no paid period
 * behind it, because "active" is the state in which the paid capabilities are
 * in force.
 */
export function assertStatusTransition(
  from: AccountStatus,
  to: AccountStatus,
  expiresAt?: string | null,
): { allowed: boolean; reason?: string } {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    return { allowed: false, reason: `A ${from} account cannot become ${to}` };
  }
  if (from === 'cancelled' && to === 'active' && !expiresAt) {
    return {
      allowed: false,
      reason: 'Reactivating a cancelled account requires a paid period (expiresAt)',
    };
  }
  return { allowed: true };
}

// ─── The store implementation ───────────────────────────────────────────────

/**
 * Create an organisation.
 *
 * The account starts with NO seats: the first named seat is provisioned
 * separately, so the seat limit is enforced in one place (`provisionSeat`)
 * rather than twice.
 */
export async function createAccount(input: CreateAccountInput): Promise<CommercialAccount> {
  const name = input.name.trim();
  if (!name) {
    throw new CommercialError('An account needs a name', 'ENTITLEMENT_DENIED', 400);
  }
  assertValidExpiresAt(input.expiresAt);
  const planId = input.planId ?? DEFAULT_PLAN_ID;
  if (!isPlanId(planId)) {
    throw new CommercialError(`Unknown plan ${String(planId)}`, 'ENTITLEMENT_DENIED', 400);
  }
  const status = input.status ?? 'active';
  if (!isAccountStatus(status)) {
    throw new CommercialError(`Unknown account status ${String(status)}`, 'ENTITLEMENT_DENIED', 400);
  }
  const now = new Date().toISOString();
  const account: CommercialAccount = {
    accountId: `acc-${randomUUID()}`,
    name,
    planId,
    status,
    createdAt: now,
    updatedAt: now,
    expiresAt: input.expiresAt ?? null,
    seats: [],
  };
  await mutateStore((store) => {
    store.accounts.push(account);
    store.events.push({
      id: randomUUID(),
      at: now,
      kind: 'account.created',
      accountId: account.accountId,
      detail: { name: account.name, planId: account.planId, status: account.status },
    });
    return { result: account, changed: true };
  });
  return account;
}

/**
 * Add a named seat to an account.
 *
 * The plan's seat limit is checked HERE, at provisioning time, using the
 * account's CURRENT plan. A plan DOWNGRADE does not evict seats that are
 * already provisioned — it stops new ones. Removing a seat is an explicit
 * action, not a side effect of a price change.
 */
export async function provisionSeat(
  accountId: string,
  input: ProvisionSeatInput,
): Promise<CommercialSeat> {
  const email = normalizeEmail(input.email);
  if (!email) {
    throw new CommercialError('A named seat needs an email', 'ENTITLEMENT_DENIED', 400);
  }
  if (typeof input.password !== 'string' || input.password.length < 12) {
    throw new CommercialError('A password must be at least 12 characters', 'ENTITLEMENT_DENIED', 400);
  }
  const { hash, salt } = await hashPassword(input.password);
  const now = new Date().toISOString();
  const displayName = (input.displayName ?? email.split('@')[0] ?? email).trim();
  const callsign = (input.callsign ?? displayName).trim();

  return mutateStore((store) => {
    const account = store.accounts.find((candidate) => candidate.accountId === accountId);
    if (!account) {
      throw new CommercialError(`Unknown account ${accountId}`, 'ENTITLEMENT_DENIED', 404);
    }
    const clash = store.accounts.some((candidate) =>
      candidate.seats.some((seat) => seat.email === email),
    );
    if (clash) {
      throw new CommercialError('That email is already a named seat', 'ENTITLEMENT_DENIED', 409);
    }
    const limits = effectiveAccountLimits(account.planId);
    const decision = checkSeatLimit(limits, account.seats.length, 1);
    if (!decision.allowed) {
      throw new CommercialError(
        decision.message,
        decision.code ?? 'PLAN_LIMIT_SEATS',
        403,
      );
    }
    const seat: CommercialSeat = {
      operatorId: `seat-${randomUUID()}`,
      email,
      displayName,
      callsign,
      role: input.role ?? 'trainee',
      passwordHash: hash,
      passwordSalt: salt,
      createdAt: now,
    };
    account.seats.push(seat);
    account.updatedAt = now;
    store.events.push({
      id: randomUUID(),
      at: now,
      kind: 'seat.provisioned',
      accountId: account.accountId,
      detail: { operatorId: seat.operatorId, email: seat.email, role: seat.role },
    });
    return { result: seat, changed: true };
  });
}

/** Read one account. */
export async function getAccount(accountId: string): Promise<CommercialAccount | null> {
  const store = await readStore();
  return store.accounts.find((account) => account.accountId === accountId) ?? null;
}

/** Every account in the ledger. */
export async function listAccounts(): Promise<CommercialAccount[]> {
  const store = await readStore();
  return store.accounts;
}

/** Find the account that holds the seat with this email. */
export async function findAccountByEmail(email: string): Promise<CommercialAccount | null> {
  const store = await readStore();
  const target = normalizeEmail(email);
  for (const account of store.accounts) {
    if (account.seats.some((seat) => seat.email === target)) return account;
  }
  return null;
}

/** Find the seat with this operator id, with its account. */
export async function findAccountByOperatorId(
  operatorId: string,
): Promise<CommercialSeatLookup | null> {
  const store = await readStore();
  for (const account of store.accounts) {
    const seat = account.seats.find((candidate) => candidate.operatorId === operatorId);
    if (seat) return { account, seat };
  }
  return null;
}

/**
 * Verify a login.
 *
 * The lookup failure and the password failure return the same `null`: the
 * caller must not be able to tell "no such email" from "wrong password".
 * An unknown email still pays the cost of one scrypt derivation so the
 * response time does not disclose whether the account exists.
 */
export async function verifySeatPassword(
  email: string,
  password: string,
): Promise<CommercialSeatLookup | null> {
  const store = await readStore();
  const target = normalizeEmail(email);
  let found: CommercialSeatLookup | null = null;
  for (const account of store.accounts) {
    const seat = account.seats.find((candidate) => candidate.email === target);
    if (seat) {
      found = { account, seat };
      break;
    }
  }
  if (!found) {
    // Equalise the cost: a missing account is not faster to discover.
    await deriveKey(typeof password === 'string' ? password : '', randomBytes(16).toString('hex'));
    return null;
  }
  const ok = await verifyPassword(
    typeof password === 'string' ? password : '',
    found.seat.passwordSalt,
    found.seat.passwordHash,
  );
  return ok ? found : null;
}

/**
 * Apply a change to an account and record it, in ONE atomic write.
 *
 * The `dedupeKey` makes the ledger a replay ledger: a provider event that
 * arrives twice changes the account once.
 */
export async function applyAccountChange(
  change: AccountChange,
  event: AccountLedgerEvent,
): Promise<ApplyAccountChangeResult> {
  assertValidExpiresAt(change.expiresAt);
  return mutateStore<ApplyAccountChangeResult>((store) => {
    if (event.dedupeKey && store.events.some((existing) => existing.dedupeKey === event.dedupeKey)) {
      const account = store.accounts.find((candidate) => candidate.accountId === change.accountId) ?? null;
      return { result: { account, applied: false, duplicate: true, reason: 'Already applied' }, changed: false };
    }
    const account = store.accounts.find((candidate) => candidate.accountId === change.accountId);
    if (!account) {
      return {
        result: { account: null, applied: false, duplicate: false, reason: 'Unknown account' },
        changed: false,
      };
    }
    if (change.status && change.status !== account.status) {
      const transition = assertStatusTransition(account.status, change.status, change.expiresAt);
      if (!transition.allowed) {
        return {
          result: { account, applied: false, duplicate: false, reason: transition.reason },
          changed: false,
        };
      }
    }
    if (change.planId) account.planId = change.planId;
    if (change.status) account.status = change.status;
    if (change.expiresAt !== undefined) account.expiresAt = change.expiresAt;
    account.updatedAt = new Date().toISOString();
    store.events.push({ ...event, accountId: account.accountId });
    return { result: { account, applied: true, duplicate: false }, changed: true };
  });
}

/** Change the account's standing. */
export async function setAccountStatus(
  accountId: string,
  status: AccountStatus,
  opts?: { expiresAt?: string | null },
): Promise<ApplyAccountChangeResult> {
  return applyAccountChange(
    { accountId, status, ...(opts?.expiresAt !== undefined ? { expiresAt: opts.expiresAt } : {}) },
    {
      id: randomUUID(),
      at: new Date().toISOString(),
      kind: 'account.status_changed',
      accountId,
      detail: { status },
    },
  );
}

/** Move the account to another plan. */
export async function setAccountPlan(
  accountId: string,
  planId: PlanId,
  opts?: { expiresAt?: string | null },
): Promise<ApplyAccountChangeResult> {
  return applyAccountChange(
    { accountId, planId, ...(opts?.expiresAt !== undefined ? { expiresAt: opts.expiresAt } : {}) },
    {
      id: randomUUID(),
      at: new Date().toISOString(),
      kind: 'account.plan_changed',
      accountId,
      detail: { planId },
    },
  );
}

/** Set (or clear) the end of the current paid period. */
export async function setAccountExpiry(
  accountId: string,
  expiresAt: string | null,
): Promise<ApplyAccountChangeResult> {
  return applyAccountChange(
    { accountId, expiresAt },
    {
      id: randomUUID(),
      at: new Date().toISOString(),
      kind: 'account.expiry_changed',
      accountId,
      detail: { expiresAt },
    },
  );
}

/** Read the audit trail, optionally for one account. */
export async function listLedgerEvents(accountId?: string): Promise<AccountLedgerEvent[]> {
  const store = await readStore();
  if (!accountId) return store.events;
  return store.events.filter((event) => event.accountId === accountId);
}

/** How many named seats the account holds. */
export async function countSeats(accountId: string): Promise<number> {
  const account = await getAccount(accountId);
  return account ? account.seats.length : 0;
}

/**
 * Resolve the entitlements of a seat, RIGHT NOW.
 *
 * This is the function the whole design hangs on:
 *
 *   • the PLAN, the STATUS and the EXPIRY come from the ledger, read on this
 *     call — never from the token, which carries only an `accountId` pointer;
 *   • a seat with no account (or with an `accountId` that does not name an
 *     account it is on) is a TRIAL seat and keeps the platform defaults it
 *     has always had;
 *   • a named seat on a suspended account keeps its records READABLE but
 *     loses the paid capabilities — which is what `suspended` means.
 */
export async function resolveEntitlementsForSeat(
  operatorId: string,
  accountId?: string | null,
): Promise<EntitlementSet> {
  if (!accountId) return trialEntitlements();
  const store = await readStore();
  const account = store.accounts.find((candidate) => candidate.accountId === accountId);
  if (!account) return trialEntitlements();
  const seat = account.seats.find((candidate) => candidate.operatorId === operatorId);
  if (!seat) return trialEntitlements();
  const view: EntitlementAccountView = {
    accountId: account.accountId,
    planId: account.planId,
    status: account.status,
    expiresAt: account.expiresAt,
    namedSeatsUsed: account.seats.length,
    seatNamed: true,
  };
  return resolveEntitlements(view, Date.now());
}

/**
 * The store, as a single object.
 *
 * The route module takes THIS as a dependency rather than importing the
 * concrete module, so the HTTP surface can be exercised against a temporary
 * data directory without booting the server.
 */
export const commercialAccounts: CommercialAccountStore = {
  createAccount,
  provisionSeat,
  getAccount,
  listAccounts,
  findAccountByEmail,
  findAccountByOperatorId,
  verifySeatPassword,
  setAccountStatus,
  setAccountPlan,
  setAccountExpiry,
  applyAccountChange,
  listLedgerEvents,
  resolveEntitlementsForSeat,
  countSeats,
};
