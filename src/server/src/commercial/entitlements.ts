/**
 * COMMERCIAL ENTITLEMENTS — the pure resolver (no I/O, no imports of server state).
 *
 * ── Why this file is separate from the account store ─────────────────────────
 * The account store (`./accounts.ts`) is stateful: it reads a file, hashes
 * passwords, writes a file. The RULES — which plan is in force, what the
 * limits are, which code a refusal carries — are not state and must not be
 * entangled with it. This module takes a plain snapshot of an account and
 * answers questions about it. It is therefore:
 *
 *   • PURE — no `fs`, no `Date.now()` inside a decision (the clock is an
 *     argument), no module-level mutable state.
 *   • DEPENDENCY-FREE apart from the shared contract and ONE server constant
 *     (`MAX_TRAINEES` from `roomAdmission.ts`) whose drift must be caught.
 *   • UNIT-TESTABLE without booting the server — which is the whole point:
 *     the security-critical rules are the ones that must be provable.
 *
 * ── The two identity dimensions ─────────────────────────────────────────────
 * `operatorId` is a SEAT and stays exactly what it was. The ACCOUNT is a
 * second, parallel dimension: a pointer carried in the token, with the plan,
 * the status and the expiry resolved HERE, server-side, on every request.
 * The plan is NEVER in the token — a token that carried a plan would keep
 * granting a plan the customer had downgraded, for the token's whole life.
 *
 * ── The room axis (the easy thing to get wrong) ─────────────────────────────
 * `maxRooms` is an ACCOUNT-level ceiling on the organisation's concurrent
 * rooms. The platform's own per-operator cap (8) is a DIFFERENT axis and
 * still applies on top: an account ceiling never grants one operator more
 * rooms than the product allows, and the per-operator cap wins. See
 * `checkRoomLimit` and `effectiveOperatorRoomLimit`.
 *
 * ── The trainee axis ────────────────────────────────────────────────────────
 * 16 trainees per room is a ROOM SAFETY CAP on one live drill, never a seat
 * quota, and it applies to the room as a whole — including seats that belong
 * to no account. The plan's `maxTraineesPerRoom` bounds only the ACCOUNT's
 * own members inside one room. Two different numbers, two different checks.
 */

import {
  BASELINE_FEATURES,
  DEFAULT_PLAN_ID,
  ENTITLEMENT_CODES,
  HARD_MAX_ROOMS_PER_OPERATOR,
  HARD_MAX_SEATS_PER_ACCOUNT,
  HARD_MAX_TRAINEES_PER_ROOM,
  PLANS,
  TRIAL_LIMITS,
  getPlan,
  type AccountStatus,
  type EntitlementCode,
  type EntitlementSet,
  type FeatureKey,
  type LimitDecision,
  type PlanDefinition,
  type PlanId,
  type PlanLimits,
} from '../../../shared/commercial.js';
import { MAX_TRAINEES } from '../roomAdmission.js';

// ─── Import-time contract assertions ────────────────────────────────────────

/**
 * Fail loudly, at import time, on a contract drift.
 *
 * The rule the repo follows everywhere else ("a drift should be a failed test,
 * not a silent policy hole") is enforced here at the point of use: a module
 * that cannot be trusted to be consistent with the platform's own limits
 * should never be loaded.
 */
function assertContract(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[commercial/entitlements] CONTRACT VIOLATION: ${message}`);
  }
}

/**
 * The trainee ceiling must be ONE number.
 *
 * `HARD_MAX_TRAINEES_PER_ROOM` is the shared contract's copy; `MAX_TRAINEES`
 * is the server's copy, and the server is the one that actually refuses the
 * 17th trainee into a room. If these drift, the pricing surface would promise
 * a room size the gateway does not enforce (or, worse, the gateway would
 * enforce a size nobody published).
 *
 * The import is cycle-free: `roomAdmission.ts` imports nothing from this
 * package, and this module imports nothing from the server except that one
 * constant.
 */
assertContract(
  HARD_MAX_TRAINEES_PER_ROOM === MAX_TRAINEES,
  `trainee ceiling drift: shared HARD_MAX_TRAINEES_PER_ROOM=${HARD_MAX_TRAINEES_PER_ROOM} but roomAdmission.MAX_TRAINEES=${MAX_TRAINEES}. ` +
    'Both copies must state the same number.',
);

/**
 * The plan ladder checker.
 *
 * Returns the list of violations (empty = consistent). Exported so the unit
 * test can feed it a DELIBERATELY BROKEN ladder and observe it failing —
 * an assertion that cannot fail is not an assertion.
 */
export function checkPlanLadder(plans: readonly PlanDefinition[]): string[] {
  const violations: string[] = [];

  // Every plan must sit inside the platform's own ceilings.
  for (const plan of plans) {
    if (plan.limits.maxTraineesPerRoom > HARD_MAX_TRAINEES_PER_ROOM) {
      violations.push(
        `${plan.id}: maxTraineesPerRoom=${plan.limits.maxTraineesPerRoom} exceeds the room safety cap ${HARD_MAX_TRAINEES_PER_ROOM}`,
      );
    }
    if (plan.limits.maxNamedSeats !== null && plan.limits.maxNamedSeats > HARD_MAX_SEATS_PER_ACCOUNT) {
      violations.push(
        `${plan.id}: maxNamedSeats=${plan.limits.maxNamedSeats} exceeds the account seat ceiling ${HARD_MAX_SEATS_PER_ACCOUNT}`,
      );
    }
    // The per-operator room axis. A plan's `maxRooms` is the ACCOUNT ceiling
    // and may be larger; the per-operator allowance is
    // min(platform cap, account ceiling) and must therefore EQUAL the
    // platform cap for every plan — a plan may not lower a single operator
    // below the platform default, and it may never raise it above the cap.
    if (effectiveOperatorRoomLimit(plan.limits.maxRooms) !== HARD_MAX_ROOMS_PER_OPERATOR) {
      violations.push(
        `${plan.id}: effective per-operator room allowance ${effectiveOperatorRoomLimit(plan.limits.maxRooms)} is not the platform cap ${HARD_MAX_ROOMS_PER_OPERATOR}`,
      );
    }
    // Every plan keeps the baseline capabilities.
    for (const feature of BASELINE_FEATURES) {
      if (!plan.features.includes(feature)) {
        violations.push(`${plan.id}: missing baseline capability ${feature}`);
      }
    }
  }

  // Monotonicity: each tier is at least the tier below it. `null` means
  // "unbounded / contract term" and is therefore the TOP of the ladder.
  for (let i = 1; i < plans.length; i++) {
    const lower = plans[i - 1];
    const higher = plans[i];
    if (higher.limits.maxRooms < lower.limits.maxRooms) {
      violations.push(
        `${higher.id}: maxRooms=${higher.limits.maxRooms} is below ${lower.id}.maxRooms=${lower.limits.maxRooms}`,
      );
    }
    if (higher.limits.maxTraineesPerRoom < lower.limits.maxTraineesPerRoom) {
      violations.push(
        `${higher.id}: maxTraineesPerRoom=${higher.limits.maxTraineesPerRoom} is below ${lower.id}.maxTraineesPerRoom=${lower.limits.maxTraineesPerRoom}`,
      );
    }
    if (ladderValue(higher.limits.maxNamedSeats) < ladderValue(lower.limits.maxNamedSeats)) {
      violations.push(
        `${higher.id}: maxNamedSeats=${String(higher.limits.maxNamedSeats)} is below ${lower.id}.maxNamedSeats=${String(lower.limits.maxNamedSeats)}`,
      );
    }
    if (ladderValue(higher.limits.orgAarVisibilityDays) < ladderValue(lower.limits.orgAarVisibilityDays)) {
      violations.push(
        `${higher.id}: orgAarVisibilityDays=${String(higher.limits.orgAarVisibilityDays)} is below ${lower.id}.orgAarVisibilityDays=${String(lower.limits.orgAarVisibilityDays)}`,
      );
    }
    for (const feature of lower.features) {
      if (!higher.features.includes(feature)) {
        violations.push(`${higher.id}: drops capability ${feature} that ${lower.id} grants`);
      }
    }
    // Prices rise along the ladder, except where the price is a quote.
    // `contact` prices are not comparable (enterprise's published figure is a
    // starting point inside a band), so they are excluded from the
    // comparison and checked against their own band instead.
    if (lower.priceBasis !== 'contact' && higher.priceBasis !== 'contact') {
      const lowerPrice = lower.priceInrYear ?? 0;
      const higherPrice = higher.priceInrYear ?? 0;
      if (higherPrice < lowerPrice) {
        violations.push(`${higher.id}: priceInrYear=${higherPrice} is below ${lower.id}.priceInrYear=${lowerPrice}`);
      }
    }
  }

  // An indicative price must sit inside its own published band.
  for (const plan of plans) {
    if (!plan.priceIsIndicative) continue;
    const band = plan.indicativeRangeInrYear;
    if (!band) {
      violations.push(`${plan.id}: priceIsIndicative without an indicativeRangeInrYear band`);
      continue;
    }
    if (band.min > band.max) {
      violations.push(`${plan.id}: indicative band ${band.min}–${band.max} is inverted`);
    }
    const price = plan.priceInrYear;
    if (price !== null && (price < band.min || price > band.max)) {
      violations.push(`${plan.id}: priceInrYear=${price} is outside its own band ${band.min}–${band.max}`);
    }
  }

  return violations;
}

/** `null` on a limit means "unbounded / contract term" — the TOP of the ladder. */
function ladderValue(value: number | null): number {
  return value === null ? Number.POSITIVE_INFINITY : value;
}

/**
 * Run the ladder check against the REAL catalogue, at import time.
 *
 * A catalogue that violates its own ladder must not be loadable: the pricing
 * page renders whatever is in here, and a non-monotonic ladder would sell a
 * tier that is worse than the tier below it.
 */
const IMPORT_TIME_VIOLATIONS = checkPlanLadder(PLANS);
assertContract(
  IMPORT_TIME_VIOLATIONS.length === 0,
  `plan ladder is not consistent:\n  - ${IMPORT_TIME_VIOLATIONS.join('\n  - ')}`,
);

/**
 * The violations found at import time — always empty, because the import
 * above would have thrown. Exported so a test can assert the assertion
 * machinery ran (and can be re-run against a doctored ladder).
 */
export const PLAN_LADDER_VIOLATIONS: readonly string[] = IMPORT_TIME_VIOLATIONS;

/**
 * The per-operator live-room allowance.
 *
 * Two ceilings apply and the TIGHTER one wins:
 *   • the platform's per-operator cap (8) — the product's own limit, which no
 *     plan can raise, and
 *   • the account's own room ceiling — which is a different axis and may be
 *     larger (enterprise may hold 500 rooms across its seats) or smaller.
 *
 * The per-operator cap is what a single operator may hold; the account
 * ceiling is what the organisation may hold in total. An account ceiling
 * never grants an operator more than the product allows.
 */
export function effectiveOperatorRoomLimit(accountRoomLimit: number): number {
  return Math.min(HARD_MAX_ROOMS_PER_OPERATOR, accountRoomLimit);
}

// ─── Limits ──────────────────────────────────────────────────────────────────

/**
 * Clamp a plan's limits to the platform's ceilings.
 *
 * `maxNamedSeats: null` means "the count is a contract term rather than a
 * catalogue number" (pro, enterprise) — the shared contract says the server
 * clamps it to the platform ceiling instead of leaving it unbounded, and this
 * is that clamp. The EFFECTIVE number is what the client renders and what the
 * server enforces, so both read the same value; reporting `null` in one place
 * and `500` in the other is precisely the "denied a seat they were told they
 * had" failure the shared contract warns about.
 *
 * `maxRooms` is NOT clamped to 8: it is the account axis, a different axis
 * from the per-operator cap.
 */
export function clampPlanLimits(limits: PlanLimits): PlanLimits {
  return {
    maxRooms: limits.maxRooms,
    maxTraineesPerRoom: Math.min(limits.maxTraineesPerRoom, HARD_MAX_TRAINEES_PER_ROOM),
    maxNamedSeats:
      limits.maxNamedSeats === null
        ? HARD_MAX_SEATS_PER_ACCOUNT
        : Math.min(limits.maxNamedSeats, HARD_MAX_SEATS_PER_ACCOUNT),
    orgAarVisibilityDays: limits.orgAarVisibilityDays,
  };
}

// ─── The snapshot the resolver works from ────────────────────────────────────

/**
 * Everything the resolver is allowed to know about an account.
 *
 * Deliberately a plain data shape: the resolver must not be able to reach
 * into the store, and the store must not be able to change a rule.
 */
export interface EntitlementAccountView {
  accountId: string;
  planId: PlanId;
  /** The stored status. `suspended`/`cancelled` are resolved below. */
  status: AccountStatus;
  /** ISO date the current paid period ends, or null (free / no expiry). */
  expiresAt: string | null;
  /** Named seats currently provisioned on the account. */
  namedSeatsUsed: number;
  /** True when the CALLING seat is one of the account's named seats. */
  seatNamed: boolean;
}

// ─── The resolver ────────────────────────────────────────────────────────────

/**
 * The entitlement set of a seat that has NO account.
 *
 * These are the platform defaults the product has always enforced — a trial
 * seat must never be worse off than it was before the commercial layer
 * existed, so the limits are `TRIAL_LIMITS` verbatim and NOT the default
 * plan's limits (which would cap named seats at 2 and hide org history after
 * 30 days). The plan id is the default plan because it is the plan in force;
 * the `trial` flag is what says "this is not an account".
 */
export function trialEntitlements(): EntitlementSet {
  const plan = getPlan(DEFAULT_PLAN_ID)!;
  return {
    planId: DEFAULT_PLAN_ID,
    planName: plan.name,
    status: 'trial',
    trial: true,
    limits: { ...TRIAL_LIMITS },
    features: [...plan.features],
    namedSeatsUsed: 0,
    // A trial seat belongs to no organisation, so there is no roster and no
    // seat count to report — `null` (unbounded / not applicable), not `0`,
    // which would read as "this account may hold zero seats".
    namedSeatsTotal: null,
    expiresAt: null,
    named: false,
  };
}

/**
 * Resolve the entitlements of a seat.
 *
 * `view` is null for a seat with no account (the trial mode). For a seat with
 * an account, the plan, the status and the expiry are read from the view —
 * which the caller has just loaded from the account store. The plan is never
 * read from the token.
 *
 * @param now epoch milliseconds, passed in so the function stays pure and so
 *   a test can place the clock on either side of an expiry.
 */
export function resolveEntitlements(
  view: EntitlementAccountView | null,
  now: number = Date.now(),
): EntitlementSet {
  if (!view) return trialEntitlements();

  const plan = getPlan(view.planId) ?? getPlan(DEFAULT_PLAN_ID)!;
  const expired = view.expiresAt !== null && Date.parse(view.expiresAt) <= now;

  // A lapsed paid period is reported as `suspended`: the account stays
  // readable (its records are the customer's) but the paid capabilities are
  // withheld, which is exactly what the contract says `suspended` means.
  // `cancelled` is the closed state and drops the plan to the free floor.
  const effectiveStatus: AccountStatus =
    view.status === 'active' && expired ? 'suspended' : view.status;

  if (effectiveStatus === 'cancelled') {
    // The closed state: the account stays for the record, the plan drops to
    // the free floor.
    const floor = getPlan(DEFAULT_PLAN_ID)!;
    return {
      planId: DEFAULT_PLAN_ID,
      planName: floor.name,
      status: 'cancelled',
      trial: false,
      limits: clampPlanLimits(floor.limits),
      features: [...floor.features],
      namedSeatsUsed: view.namedSeatsUsed,
      namedSeatsTotal: clampPlanLimits(floor.limits).maxNamedSeats,
      expiresAt: view.expiresAt,
      named: view.seatNamed,
    };
  }

  const limits = clampPlanLimits(plan.limits);
  // A suspended account keeps the plan on record but the paid capabilities
  // are withheld: the baseline (the rehearsal loop itself) remains.
  const features =
    effectiveStatus === 'suspended'
      ? ([...BASELINE_FEATURES] as EntitlementSet['features'])
      : ([...plan.features] as EntitlementSet['features']);

  return {
    planId: plan.id,
    planName: plan.name,
    status: effectiveStatus,
    trial: false,
    limits,
    features,
    namedSeatsUsed: view.namedSeatsUsed,
    namedSeatsTotal: limits.maxNamedSeats,
    expiresAt: view.expiresAt,
    named: view.seatNamed,
  };
}

// ─── Limit decisions ─────────────────────────────────────────────────────────

function allow(current: number, requested: number, message: string): LimitDecision {
  return { allowed: true, code: null, limit: null, current, requested, message };
}

function refuse(
  code: EntitlementCode,
  limit: number | null,
  current: number,
  requested: number,
  message: string,
): LimitDecision {
  return { allowed: false, code, limit, current, requested, message };
}

/**
 * May the account hold `requested` more named seats?
 *
 * The named seat is the commercial unit. `null` on the limit means unbounded
 * (contract term) — but the EFFECTIVE limit is always a number (see
 * `clampPlanLimits`), so this check always has a bound to compare against.
 */
export function checkSeatLimit(limits: PlanLimits, used: number, requested = 1): LimitDecision {
  const effective = clampPlanLimits(limits).maxNamedSeats;
  if (effective === null) {
    return allow(used, requested, 'Named seats are unbounded on this plan');
  }
  if (used + requested <= effective) {
    return allow(used, requested, `${used + requested} of ${effective} named seats in use`);
  }
  return refuse(
    'PLAN_LIMIT_SEATS',
    effective,
    used,
    requested,
    `This plan allows ${effective} named seat${effective === 1 ? '' : 's'}; the account already has ${used}`,
  );
}

/**
 * May the account hold `requested` more live rooms?
 *
 * TWO AXES, and both are checked:
 *   • the ACCOUNT ceiling (`maxRooms`) — the organisation's concurrent rooms;
 *   • the PER-OPERATOR ceiling (8) — the platform's own cap, which still
 *     applies on top and still wins.
 *
 * The per-operator axis is checked FIRST, because that is the axis the
 * product's own limit lives on: an account ceiling must never be the reason
 * a refusal is reported when the operator cap is the binding constraint.
 */
export function checkRoomLimit(input: {
  /** Live rooms currently held by the ACCOUNT. */
  accountRoomsLive: number;
  /** Live rooms currently held by the CALLING OPERATOR. */
  operatorRoomsLive: number;
  /** The account's room ceiling. */
  accountLimit: number;
  /** How many rooms the caller wants to open. */
  requested?: number;
}): LimitDecision {
  const requested = input.requested ?? 1;
  const operatorLimit = effectiveOperatorRoomLimit(input.accountLimit);

  if (input.operatorRoomsLive + requested > operatorLimit) {
    return refuse(
      'PLAN_LIMIT_ROOMS',
      operatorLimit,
      input.operatorRoomsLive,
      requested,
      `This operator already holds ${input.operatorRoomsLive} live room${input.operatorRoomsLive === 1 ? '' : 's'}; the per-operator limit is ${operatorLimit}`,
    );
  }
  if (input.accountRoomsLive + requested > input.accountLimit) {
    return refuse(
      'PLAN_LIMIT_ROOMS',
      input.accountLimit,
      input.accountRoomsLive,
      requested,
      `This organisation already holds ${input.accountRoomsLive} live room${input.accountRoomsLive === 1 ? '' : 's'}; its plan allows ${input.accountLimit}`,
    );
  }
  return allow(
    input.accountRoomsLive,
    requested,
    `${input.accountRoomsLive + requested} of ${input.accountLimit} organisation rooms in use`,
  );
}

/**
 * May one more trainee join this room?
 *
 * The ROOM SAFETY CAP (16) applies to the room as a whole — including seats
 * that belong to no account — and is absolute. The plan's
 * `maxTraineesPerRoom` bounds only the ACCOUNT's own members inside this one
 * room. Both refusals carry `PLAN_LIMIT_TRAINEES`; the reported limit says
 * which axis bound.
 */
export function checkTraineeLimit(input: {
  /** Trainees already in the room, whoever they belong to. */
  roomTrainees: number;
  /** Of those, how many are members of THIS account. */
  accountTrainees: number;
  /** The account's per-room trainee bound. */
  accountLimit: number;
  /** How many trainees the caller wants to admit. */
  requested?: number;
  /** The room's own safety cap. Defaults to the platform ceiling. */
  roomLimit?: number;
}): LimitDecision {
  const requested = input.requested ?? 1;
  const roomLimit = Math.min(input.roomLimit ?? HARD_MAX_TRAINEES_PER_ROOM, HARD_MAX_TRAINEES_PER_ROOM);

  if (input.roomTrainees + requested > roomLimit) {
    return refuse(
      'PLAN_LIMIT_TRAINEES',
      roomLimit,
      input.roomTrainees,
      requested,
      `This room already holds ${input.roomTrainees} trainee${input.roomTrainees === 1 ? '' : 's'}; the room safety cap is ${roomLimit}`,
    );
  }
  if (input.accountTrainees + requested > input.accountLimit) {
    return refuse(
      'PLAN_LIMIT_TRAINEES',
      input.accountLimit,
      input.accountTrainees,
      requested,
      `This organisation already has ${input.accountTrainees} member${input.accountTrainees === 1 ? '' : 's'} in this room; its plan allows ${input.accountLimit}`,
    );
  }
  return allow(
    input.roomTrainees,
    requested,
    `${input.roomTrainees + requested} of ${roomLimit} trainees in this room`,
  );
}

/**
 * Is a capability in force for this seat?
 *
 * A missing feature is a refusal, not a silent omission: the client
 * classifies failures by code, so a refusal without a code reads as a generic
 * error.
 */
export function checkFeature(entitlements: EntitlementSet, feature: FeatureKey): LimitDecision {
  if (entitlements.features.includes(feature)) {
    return allow(1, 0, `Feature ${feature} is in force`);
  }
  return refuse(
    'PLAN_FEATURE_REQUIRED',
    null,
    0,
    1,
    `The ${entitlements.planName} plan does not include ${feature}`,
  );
}

/**
 * Is the account in good standing?
 *
 * Checked BEFORE the feature gate: a suspended or cancelled account must
 * report `PLAN_INACTIVE`, not a misleading "this plan does not include that
 * feature" — the customer is not on a plan that lacks the feature, their
 * account is not in good standing. A trial seat is in good standing (it just
 * has no account), so the feature gate is what refuses it.
 */
export function checkAccountActive(entitlements: EntitlementSet): LimitDecision {
  if (entitlements.trial) {
    return allow(1, 0, 'Trial seat — no account');
  }
  if (entitlements.status === 'active') {
    return allow(1, 0, 'Account is active');
  }
  return refuse(
    'PLAN_INACTIVE',
    null,
    0,
    1,
    entitlements.status === 'suspended'
      ? 'This account is suspended: its records stay readable, but its paid capabilities are withheld'
      : 'This account is cancelled: it stays for the record, but the paid capabilities are closed',
  );
}

/**
 * The entitlement codes this resolver can produce.
 *
 * Exported so a test can assert that every refusal carries a code the client
 * knows how to classify — the shared contract says a refusal without a code
 * is a refusal the client cannot explain.
 */
export const PRODUCED_ENTITLEMENT_CODES: readonly EntitlementCode[] = [
  'PLAN_LIMIT_ROOMS',
  'PLAN_LIMIT_SEATS',
  'PLAN_LIMIT_TRAINEES',
  'PLAN_FEATURE_REQUIRED',
  'PLAN_INACTIVE',
];
