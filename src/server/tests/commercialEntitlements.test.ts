/**
 * COMMERCIAL ENTITLEMENTS — unit tests for the PURE resolver.
 *
 * The resolver holds the security-critical rules of the commercial layer:
 * which limit is in force, which code a refusal carries, and whether a
 * lapsed paid period has expired. None of it needs a server, a socket or a
 * disk, so every rule here is exercised as a unit — a rule that can only be
 * reached through a live request is a rule that cannot be pinned.
 *
 * The clock is ALWAYS passed explicitly as `now`. `resolveEntitlements` takes
 * it as an argument precisely so a test can place the clock on either side
 * of an expiry boundary without faking timers; `vi.useFakeTimers()` is
 * deliberately NOT used here.
 *
 * TWO THINGS THIS FILE PINS DELIBERATELY:
 *
 *   1. The TRIAL must never be worse off than the platform defaults it has
 *      always had. Gating a trial would break every shipped classroom
 *      deployment (30 trainees behind one NAT), so the room and trainee
 *      axes of a trial are pinned to the platform ceilings.
 *   2. `checkPlanLadder` must be able to FAIL. A check that cannot fail is
 *      not a check, so a deliberately doctored ladder is fed to it and the
 *      violation is asserted.
 */

import { describe, it, expect } from 'vitest';

import {
  BASELINE_FEATURES,
  DEFAULT_PLAN_ID,
  ENTITLEMENT_CODES,
  FEATURE_KEYS,
  HARD_MAX_ROOMS_PER_OPERATOR,
  HARD_MAX_SEATS_PER_ACCOUNT,
  HARD_MAX_TRAINEES_PER_ROOM,
  PLANS,
  TRIAL_LIMITS,
  getPlan,
  plansWithFeature,
  type PlanDefinition,
} from '../../shared/commercial.js';
import {
  PLAN_LADDER_VIOLATIONS,
  PRODUCED_ENTITLEMENT_CODES,
  checkAccountActive,
  checkFeature,
  checkPlanLadder,
  checkRoomLimit,
  checkSeatLimit,
  checkTraineeLimit,
  clampPlanLimits,
  effectiveOperatorRoomLimit,
  resolveEntitlements,
  trialEntitlements,
  type EntitlementAccountView,
} from '../src/commercial/entitlements.js';
import { MAX_TRAINEES } from '../src/roomAdmission.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** A fixed instant, so every expiry assertion is exact. */
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0, 0);

/** Build an account snapshot for the resolver. */
function view(overrides: Partial<EntitlementAccountView> = {}): EntitlementAccountView {
  return {
    accountId: 'acc-test',
    planId: 'university',
    status: 'active',
    expiresAt: null,
    namedSeatsUsed: 0,
    seatNamed: true,
    ...overrides,
  };
}

/**
 * A plan with the baseline capabilities and a published (non-indicative)
 * price — the shape `checkPlanLadder` expects. Individual tests override
 * the one field they are doctoring.
 */
function doctoredPlan(overrides: Partial<PlanDefinition> = {}): PlanDefinition {
  const base = getPlan('pro')!;
  return {
    ...base,
    priceBasis: 'annual',
    priceInrYear: 1_000_000,
    priceUsdYear: 1_000_000,
    priceIsIndicative: false,
    indicativeRangeInrYear: null,
    ...overrides,
  };
}

// ─── The import-time contract assertion ──────────────────────────────────────

describe('commercial/entitlements — import-time contract assertions', () => {
  it('pins the server trainee ceiling to the shared contract ceiling', () => {
    // Importing this module already ASSERTS this at import time: a drift
    // between the pricing surface's number and the gateway's number throws
    // before a single line of this file runs. The assertion below is the
    // readable form of that guard — if the two copies ever drift, the
    // import itself fails and this test never gets to explain why.
    expect(MAX_TRAINEES).toBe(HARD_MAX_TRAINEES_PER_ROOM);
    expect(HARD_MAX_TRAINEES_PER_ROOM).toBe(16);
  });
});

// ─── Trial vs community ──────────────────────────────────────────────────────

describe('commercial/entitlements — a trial keeps the platform defaults', () => {
  it('resolves a trial seat (no account) to the same ROOM and TRAINEE limits as a community account', () => {
    const trial = resolveEntitlements(null, NOW);
    const community = resolveEntitlements(view({ planId: 'community' }), NOW);

    // THE invariant: the trial is never worse off than the platform
    // defaults it has always had on the room and trainee axes. Gating a
    // trial here would break every shipped classroom deployment.
    expect(trial.limits.maxRooms).toBe(community.limits.maxRooms);
    expect(trial.limits.maxTraineesPerRoom).toBe(community.limits.maxTraineesPerRoom);
    expect(trial.limits.maxRooms).toBe(HARD_MAX_ROOMS_PER_OPERATOR);
    expect(trial.limits.maxTraineesPerRoom).toBe(HARD_MAX_TRAINEES_PER_ROOM);
  });

  it('resolves a trial seat to TRIAL_LIMITS verbatim, not to the default plan limits', () => {
    const trial = trialEntitlements();
    expect(trial.limits).toEqual(TRIAL_LIMITS);
    expect(trial.trial).toBe(true);
    expect(trial.status).toBe('trial');
    expect(trial.planId).toBe(DEFAULT_PLAN_ID);
    // A trial seat belongs to no organisation: no roster, no seat count.
    // `null` (not applicable), not `0` (which would read as "this account
    // may hold zero seats").
    expect(trial.namedSeatsTotal).toBeNull();
    expect(trial.named).toBe(false);
    expect(trial.expiresAt).toBeNull();
  });

  it('DOCUMENTS the deliberate difference between a trial and a community account', () => {
    // NOT a bug — the source is explicit about it: the trial's limits are
    // `TRIAL_LIMITS` verbatim and NOT the default plan's limits, because
    // the default plan caps named seats at 2 and hides org history after
    // 30 days. A trial seat has no organisation, so neither cap applies
    // to it. This test pins the difference so nobody "fixes" the trial
    // into the community limits by accident.
    const trial = trialEntitlements();
    const community = resolveEntitlements(view({ planId: 'community' }), NOW);
    expect(trial.limits.maxNamedSeats).toBeNull();
    expect(community.limits.maxNamedSeats).toBe(2);
    expect(trial.limits.orgAarVisibilityDays).toBeNull();
    expect(community.limits.orgAarVisibilityDays).toBe(30);
  });

  it('keeps the room and trainee axes of every account tier at the platform ceilings', () => {
    for (const plan of PLANS) {
      const resolved = resolveEntitlements(view({ planId: plan.id }), NOW);
      expect(resolved.limits.maxTraineesPerRoom).toBeLessThanOrEqual(HARD_MAX_TRAINEES_PER_ROOM);
      // The per-OPERATOR room allowance is min(platform cap, account
      // ceiling) and is pinned to the platform cap for every tier.
      expect(effectiveOperatorRoomLimit(plan.limits.maxRooms)).toBe(HARD_MAX_ROOMS_PER_OPERATOR);
    }
  });
});

// ─── Features ────────────────────────────────────────────────────────────────

describe('commercial/entitlements — feature sets', () => {
  it('gives every tier — and the trial — the baseline capabilities', () => {
    for (const plan of PLANS) {
      const resolved = resolveEntitlements(view({ planId: plan.id }), NOW);
      for (const baseline of BASELINE_FEATURES) {
        expect(resolved.features).toContain(baseline);
      }
    }
    const trial = trialEntitlements();
    for (const baseline of BASELINE_FEATURES) {
      expect(trial.features).toContain(baseline);
    }
  });

  it('does NOT give the trial or the community tier a paid feature key', () => {
    // The trial is the FREE tier plus the organisation identity; it must
    // not unlock the programmatic-access or audit-export endpoints.
    for (const resolved of [trialEntitlements(), resolveEntitlements(view({ planId: 'community' }), NOW)]) {
      for (const key of FEATURE_KEYS) {
        expect(resolved.features).not.toContain(key);
      }
    }
  });

  it('grants the paid feature keys only to the tiers the catalogue says', () => {
    for (const key of FEATURE_KEYS) {
      const granted = plansWithFeature(key);
      expect(granted).toEqual(['university', 'starter', 'pro', 'enterprise']);
      for (const planId of granted) {
        const resolved = resolveEntitlements(view({ planId }), NOW);
        expect(resolved.features).toContain(key);
      }
    }
  });

  it('withholds the paid capabilities from a suspended account but keeps its records readable', () => {
    const suspended = resolveEntitlements(view({ planId: 'pro', status: 'suspended' }), NOW);
    expect(suspended.status).toBe('suspended');
    // The plan stays on record...
    expect(suspended.planId).toBe('pro');
    // ...but the paid capabilities are withheld; the baseline remains.
    for (const key of FEATURE_KEYS) {
      expect(suspended.features).not.toContain(key);
    }
    for (const baseline of BASELINE_FEATURES) {
      expect(suspended.features).toContain(baseline);
    }
  });

  it('drops a cancelled account to the free floor', () => {
    const cancelled = resolveEntitlements(view({ planId: 'pro', status: 'cancelled' }), NOW);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.planId).toBe(DEFAULT_PLAN_ID);
    expect(cancelled.limits).toEqual(clampPlanLimits(getPlan(DEFAULT_PLAN_ID)!.limits));
  });
});

// ─── The plan ladder ─────────────────────────────────────────────────────────

describe('commercial/entitlements — checkPlanLadder', () => {
  it('reports NO violations for the real catalogue', () => {
    expect(checkPlanLadder(PLANS)).toEqual([]);
    // The import-time assertion ran the same check and threw if it had
    // failed, so this export is always empty. It is exported so a test can
    // prove the machinery actually ran.
    expect(PLAN_LADDER_VIOLATIONS).toEqual([]);
  });

  it('DOES report a violation for a deliberately non-monotonic ladder', () => {
    // The check is fed a ladder where the HIGHER tier holds FEWER rooms
    // than the tier below it. Every other dimension stays monotonic, so
    // the only violation is the room one — which proves the monotonicity
    // branch is live rather than incidentally satisfied.
    const lower = doctoredPlan({
      id: 'pro',
      limits: { maxRooms: 100, maxTraineesPerRoom: 16, maxNamedSeats: 100, orgAarVisibilityDays: 365 },
    });
    const higher = doctoredPlan({
      id: 'enterprise',
      limits: { maxRooms: 50, maxTraineesPerRoom: 16, maxNamedSeats: 100, orgAarVisibilityDays: 365 },
    });

    const violations = checkPlanLadder([lower, higher]);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.some((v) => v.includes('maxRooms=50 is below pro.maxRooms=100'))).toBe(true);
  });

  it('reports a violation for a tier that drops a baseline capability', () => {
    const withoutBaseline = doctoredPlan({
      id: 'pro',
      features: ['apiAccess', 'auditExport'],
    });
    const violations = checkPlanLadder([withoutBaseline]);
    expect(violations.some((v) => v.includes('missing baseline capability'))).toBe(true);
  });

  it('reports a violation for a tier that exceeds the room safety cap', () => {
    const overCap = doctoredPlan({
      id: 'pro',
      limits: { maxRooms: 100, maxTraineesPerRoom: 17, maxNamedSeats: 100, orgAarVisibilityDays: 365 },
    });
    const violations = checkPlanLadder([overCap]);
    expect(violations.some((v) => v.includes('exceeds the room safety cap'))).toBe(true);
  });

  it('reports a violation for a tier that exceeds the account seat ceiling', () => {
    const overCap = doctoredPlan({
      id: 'pro',
      limits: { maxRooms: 100, maxTraineesPerRoom: 16, maxNamedSeats: 501, orgAarVisibilityDays: 365 },
    });
    const violations = checkPlanLadder([overCap]);
    expect(violations.some((v) => v.includes('exceeds the account seat ceiling'))).toBe(true);
  });

  it('reports a violation for a tier that lowers the per-operator room allowance', () => {
    // A plan may not narrow a single operator below the platform default.
    const narrowed = doctoredPlan({
      id: 'pro',
      limits: { maxRooms: 4, maxTraineesPerRoom: 16, maxNamedSeats: 100, orgAarVisibilityDays: 365 },
    });
    const violations = checkPlanLadder([narrowed]);
    expect(violations.some((v) => v.includes('is not the platform cap'))).toBe(true);
  });
});

// ─── Room limit ──────────────────────────────────────────────────────────────

describe('commercial/entitlements — checkRoomLimit', () => {
  it('refuses with PLAN_LIMIT_ROOMS when the OPERATOR axis is exceeded', () => {
    const decision = checkRoomLimit({
      accountRoomsLive: 0,
      operatorRoomsLive: 8,
      accountLimit: 25,
      requested: 1,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_LIMIT_ROOMS');
    expect(decision.limit).toBe(HARD_MAX_ROOMS_PER_OPERATOR);
    expect(decision.current).toBe(8);
  });

  it('refuses with PLAN_LIMIT_ROOMS when the ACCOUNT axis is exceeded', () => {
    const decision = checkRoomLimit({
      accountRoomsLive: 25,
      operatorRoomsLive: 0,
      accountLimit: 25,
      requested: 1,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_LIMIT_ROOMS');
    // The ACCOUNT ceiling is the binding one here, so it is the one
    // reported — the operator (0 rooms) is nowhere near its own cap.
    expect(decision.limit).toBe(25);
    expect(decision.current).toBe(25);
    expect(decision.message).toContain('organisation');
  });

  it('lets the OPERATOR axis win when BOTH axes are exceeded', () => {
    const decision = checkRoomLimit({
      accountRoomsLive: 30,
      operatorRoomsLive: 8,
      accountLimit: 25,
      requested: 1,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_LIMIT_ROOMS');
    // The account axis would have reported 25; the OPERATOR axis is
    // reported instead, and the per-operator limit is the platform cap.
    expect(decision.limit).toBe(HARD_MAX_ROOMS_PER_OPERATOR);
    expect(decision.limit).not.toBe(25);
    expect(decision.current).toBe(8);
    expect(decision.message).toContain('per-operator limit');
  });

  it('allows a room when both axes have headroom', () => {
    const decision = checkRoomLimit({
      accountRoomsLive: 3,
      operatorRoomsLive: 1,
      accountLimit: 25,
      requested: 1,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.code).toBeNull();
    expect(decision.limit).toBeNull();
  });

  it('clamps the per-operator allowance to the platform cap however large the account ceiling is', () => {
    expect(effectiveOperatorRoomLimit(25)).toBe(HARD_MAX_ROOMS_PER_OPERATOR);
    expect(effectiveOperatorRoomLimit(500)).toBe(HARD_MAX_ROOMS_PER_OPERATOR);
    // ...and to the account ceiling when the account ceiling is tighter.
    expect(effectiveOperatorRoomLimit(2)).toBe(2);
  });
});

// ─── Seat, trainee, feature, standing ────────────────────────────────────────

describe('commercial/entitlements — checkSeatLimit', () => {
  it('refuses with PLAN_LIMIT_SEATS past the plan cap', () => {
    const limits = getPlan('community')!.limits;
    const decision = checkSeatLimit(limits, 2, 1);
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_LIMIT_SEATS');
    expect(decision.limit).toBe(2);
    expect(decision.current).toBe(2);
  });

  it('allows a seat inside the plan cap', () => {
    const decision = checkSeatLimit(getPlan('community')!.limits, 1, 1);
    expect(decision.allowed).toBe(true);
    expect(decision.code).toBeNull();
  });

  it('clamps an unbounded (contract-term) seat count to the platform ceiling', () => {
    // `pro` publishes `maxNamedSeats: null` (a contract term, not a
    // catalogue number). The EFFECTIVE number is the platform ceiling —
    // reporting `null` in one place and 500 in the other is the "denied a
    // seat they were told they had" failure the shared contract warns about.
    const decision = checkSeatLimit(getPlan('pro')!.limits, 0, 1);
    expect(decision.allowed).toBe(true);
    expect(clampPlanLimits(getPlan('pro')!.limits).maxNamedSeats).toBe(HARD_MAX_SEATS_PER_ACCOUNT);
  });
});

describe('commercial/entitlements — checkTraineeLimit', () => {
  it('refuses with PLAN_LIMIT_TRAINEES past the room safety cap', () => {
    const decision = checkTraineeLimit({
      roomTrainees: 16,
      accountTrainees: 16,
      accountLimit: 16,
      requested: 1,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_LIMIT_TRAINEES');
    expect(decision.limit).toBe(HARD_MAX_TRAINEES_PER_ROOM);
  });

  it('refuses with PLAN_LIMIT_TRAINEES when the ACCOUNT bound binds first', () => {
    const decision = checkTraineeLimit({
      roomTrainees: 2,
      accountTrainees: 16,
      accountLimit: 16,
      requested: 1,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_LIMIT_TRAINEES');
    expect(decision.current).toBe(16);
  });

  it('counts trainees who belong to NO account against the room safety cap', () => {
    // The room cap applies to the room as a whole, including seats that
    // belong to no account — that is the safety property.
    const decision = checkTraineeLimit({
      roomTrainees: 15,
      accountTrainees: 0,
      accountLimit: 16,
      requested: 1,
    });
    expect(decision.allowed).toBe(true);
    const refused = checkTraineeLimit({
      roomTrainees: 15,
      accountTrainees: 0,
      accountLimit: 16,
      requested: 2,
    });
    expect(refused.allowed).toBe(false);
    expect(refused.code).toBe('PLAN_LIMIT_TRAINEES');
  });
});

describe('commercial/entitlements — checkFeature', () => {
  it('refuses with PLAN_FEATURE_REQUIRED when the capability is not in force', () => {
    const community = resolveEntitlements(view({ planId: 'community' }), NOW);
    const decision = checkFeature(community, 'apiAccess');
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_FEATURE_REQUIRED');
  });

  it('allows a capability the plan grants', () => {
    const university = resolveEntitlements(view({ planId: 'university' }), NOW);
    expect(checkFeature(university, 'apiAccess').allowed).toBe(true);
  });
});

describe('commercial/entitlements — checkAccountActive', () => {
  it('refuses a suspended account with PLAN_INACTIVE', () => {
    const suspended = resolveEntitlements(view({ planId: 'pro', status: 'suspended' }), NOW);
    const decision = checkAccountActive(suspended);
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_INACTIVE');
  });

  it('refuses a cancelled account with PLAN_INACTIVE', () => {
    const cancelled = resolveEntitlements(view({ planId: 'pro', status: 'cancelled' }), NOW);
    const decision = checkAccountActive(cancelled);
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('PLAN_INACTIVE');
  });

  it('treats a TRIAL seat as in good standing (it simply has no account)', () => {
    const decision = checkAccountActive(trialEntitlements());
    expect(decision.allowed).toBe(true);
    expect(decision.code).toBeNull();
  });

  it('allows an active account', () => {
    const active = resolveEntitlements(view({ planId: 'pro' }), NOW);
    expect(checkAccountActive(active).allowed).toBe(true);
  });

  it('DOCUMENTS that no server path produces ACCOUNT_REQUIRED', () => {
    // The shared contract declares `ACCOUNT_REQUIRED` and the web client
    // renders a message for it, but the SERVER never emits it: a seat with
    // no account is a TRIAL seat, and `checkAccountActive` explicitly
    // allows a trial. The paid endpoints then refuse a trial with
    // `PLAN_FEATURE_REQUIRED` (the feature is genuinely not in force),
    // never with `ACCOUNT_REQUIRED`.
    //
    // This test pins the CURRENT behaviour so the gap is visible rather
    // than silent. It is reported, not fixed.
    expect(ENTITLEMENT_CODES).toContain('ACCOUNT_REQUIRED');
    expect(PRODUCED_ENTITLEMENT_CODES).not.toContain('ACCOUNT_REQUIRED');
    expect(checkAccountActive(trialEntitlements()).code).not.toBe('ACCOUNT_REQUIRED');
  });
});

// ─── The expiry boundary ─────────────────────────────────────────────────────

describe('commercial/entitlements — expiry boundary', () => {
  it('treats an account whose expiresAt is EXACTLY the current instant as EXPIRED', () => {
    // The source compares `Date.parse(expiresAt) <= now` — a `<=`, so the
    // boundary instant itself is EXPIRED. A paid period that ends AT the
    // current instant has ended.
    const expiresAt = new Date(NOW).toISOString();
    const resolved = resolveEntitlements(view({ planId: 'pro', expiresAt }), NOW);
    expect(resolved.status).toBe('suspended');
    expect(checkAccountActive(resolved).code).toBe('PLAN_INACTIVE');
  });

  it('treats an account expiring one millisecond LATER as still active', () => {
    // The other side of the same boundary: one millisecond of paid period
    // left is still paid for.
    const expiresAt = new Date(NOW + 1).toISOString();
    const resolved = resolveEntitlements(view({ planId: 'pro', expiresAt }), NOW);
    expect(resolved.status).toBe('active');
    expect(checkAccountActive(resolved).allowed).toBe(true);
  });

  it('reports the plan on record even once the paid period has lapsed', () => {
    const expiresAt = new Date(NOW - 1).toISOString();
    const resolved = resolveEntitlements(view({ planId: 'pro', expiresAt }), NOW);
    expect(resolved.status).toBe('suspended');
    expect(resolved.planId).toBe('pro');
    expect(resolved.expiresAt).toBe(expiresAt);
  });

  it('never expires an account with no expiry', () => {
    const resolved = resolveEntitlements(view({ planId: 'pro', expiresAt: null }), NOW);
    expect(resolved.status).toBe('active');
  });

  it('does not resurrect a cancelled account because its period lapsed', () => {
    const resolved = resolveEntitlements(
      view({ planId: 'pro', status: 'cancelled', expiresAt: new Date(NOW - 1).toISOString() }),
      NOW,
    );
    expect(resolved.status).toBe('cancelled');
  });
});

// ─── The code contract ───────────────────────────────────────────────────────

describe('commercial/entitlements — the refusal-code contract', () => {
  it('produces only codes the shared contract knows', () => {
    for (const code of PRODUCED_ENTITLEMENT_CODES) {
      expect(ENTITLEMENT_CODES).toContain(code);
    }
  });

  it('produces no refusal code OUTSIDE the shared contract', () => {
    // An exhaustive sweep rather than a spot check: every refusal this
    // module can emit is collected by actually reaching it, and each one
    // is checked against the shared list.
    const emitted = new Set<string>();

    const seat = checkSeatLimit(getPlan('community')!.limits, 99, 1);
    if (seat.code) emitted.add(seat.code);

    const room = checkRoomLimit({ accountRoomsLive: 99, operatorRoomsLive: 99, accountLimit: 2, requested: 1 });
    if (room.code) emitted.add(room.code);

    const trainee = checkTraineeLimit({
      roomTrainees: 99,
      accountTrainees: 99,
      accountLimit: 2,
      requested: 1,
    });
    if (trainee.code) emitted.add(trainee.code);

    const feature = checkFeature(resolveEntitlements(view({ planId: 'community' }), NOW), 'auditExport');
    if (feature.code) emitted.add(feature.code);

    const inactive = checkAccountActive(resolveEntitlements(view({ status: 'suspended' }), NOW));
    if (inactive.code) emitted.add(inactive.code);

    expect(emitted.size).toBeGreaterThan(0);
    for (const code of emitted) {
      expect(ENTITLEMENT_CODES).toContain(code);
    }
    // Every code the module advertises was actually reached by the sweep.
    for (const code of PRODUCED_ENTITLEMENT_CODES) {
      expect(emitted.has(code)).toBe(true);
    }
  });
});
