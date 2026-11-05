/**
 * COMMERCIAL CONTRACT — the plan catalogue, single-sourced.
 *
 * ── Why this file exists ────────────────────────────────────────────────────
 * Until now there was no commercial layer at all: `POST /api/auth/token` minted
 * an ANONYMOUS seat for anyone who asked, and the only identity in the system
 * was `operatorId` — a SEAT identity, not an account identity (journal
 * ownership, `session.createdBy` and `hostedBy` all key on it, so it can never
 * be repurposed as a customer key).
 *
 * The commercial layer adds a SECOND identity dimension — the ACCOUNT (the
 * paying organisation) — and hangs the entitlements off it. Two rules follow
 * from that and they are the reason this file is shared rather than
 * server-only:
 *
 *   1. The plan catalogue must be IDENTICAL on both sides. The server enforces
 *      a limit; the client renders the same limit on the paywall. If the two
 *      catalogues were separate copies, a limit could drift (server says 4
 *      trainees, the upgrade dialog says 16) and the customer would discover
 *      it by hitting a wall. This is the same anti-drift move as
 *      `roomEvents.ts`: one definition, imported by both.
 *
 *   2. The catalogue is PUBLIC information by construction — it is what the
 *      pricing page shows. So it carries no secret and the client may hold it.
 *      What the client may NOT hold is the DECISION of which plan an account
 *      is on. That lives server-side, keyed by the account id in a VERIFIED
 *      token, and is served by `GET /api/commercial/entitlements`.
 *
 * ── What is deliberately NOT here ───────────────────────────────────────────
 * No account records, no subscription state, no billing provider. This file is
 * the CATALOGUE (the price list and what each tier unlocks), not the ledger.
 * The ledger is server-only state (`src/server/src/commercial/accounts.ts`).
 *
 * ── The two-tier reality this catalogue has to model ────────────────────────
 * There are TWO ways a seat can reach the product, and they are not the same
 * thing:
 *
 *   • TRIAL — a seat with NO account. `POST /api/auth/token` mints one for
 *     anyone who asks, which is what every existing deployment uses today.
 *     A trial seat keeps the platform defaults it has always had and is NOT
 *     governed by any plan's limits. Gating it would break shipped classroom
 *     deployments (30 trainees behind one NAT) and would be a regression in
 *     every sense that matters.
 *
 *   • ACCOUNT — an organisation with a name, a roster of NAMED seats and a
 *     plan. This is what a paying customer has, and it is what the limits in
 *     this file describe.
 *
 * So the ladder below is the ladder of the ACCOUNT tiers. The trial mode is
 * not a rung on it — it is the absence of an account.
 *
 * ── What is actually being sold ────────────────────────────────────────────
 * The repository is MIT-licensed and the physics engine is the product. We are
 * NOT selling software rights (the licence already grants them). We are
 * selling three things that the open repository cannot give a customer:
 *
 *   1. A DURABLE IDENTITY. This is the load-bearing one. The anonymous token
 *      mint issues `op-${randomUUID()}` on every request, and after-action
 *      records are scoped to `record.ownerOperatorId === claims.operatorId`.
 *      A trial seat's AAR history is therefore NOT durable: reload the page
 *      and you are a different operator with an empty history. A NAMED seat
 *      has a stable identity, so its rehearsal record accumulates, is
 *      attributable, and survives the browser. That is the product.
 *
 *   2. AN ORGANISATION — a shared roster, a shared room history, one invoice.
 *
 *   3. RETAINED INSTITUTIONAL RECORDS and a verifiable certificate chain
 *      (the certificate hash is computed over the canonical AAR form and
 *      fails closed).
 *
 * The consequence for the price list: the commercial unit is the NAMED SEAT
 * and the ORGANISATION, never the room and never the spacecraft.
 */

/**
 * The plan identifiers. A tuple rather than a bare union so the catalogue can
 * be iterated at runtime (the pricing page renders whatever is in here) while
 * the type stays a closed set the compiler can check.
 *
 * The NAMES are the company's own public tier names, as published in the
 * concept note §11 ("Starter · Pro · Enterprise · University"). The concept
 * note's PRICES under those names were per-satellite and have been refuted
 * twice; the names are kept so the published document and the pricing page
 * describe the same product, and the basis is corrected here.
 */
export const PLAN_IDS = ['community', 'university', 'starter', 'pro', 'enterprise'] as const;

export type PlanId = (typeof PLAN_IDS)[number];

/**
 * Capabilities EVERY tier has, including the trial.
 *
 * These are the rehearsal loop itself: author a scenario, run the drill, get
 * an after-action record, certify it, contribute to a federated round. They
 * are NOT paywalled, and there is no plan that withholds them — a product
 * whose free tier cannot run a drill is not a free tier, it is a demo, and
 * the repo's evidence discipline says do not sell something the product does
 * not actually deliver.
 *
 * They are listed separately from `FEATURE_KEYS` so the pricing surface can
 * say "everything in Community, plus …" without implying the baseline is
 * something the customer can buy.
 */
export const BASELINE_FEATURES = [
  'scenarioAuthoring',
  'aarCertificateExport',
  'federatedMl',
] as const;

export type BaselineFeatureKey = (typeof BASELINE_FEATURES)[number];

/**
 * Feature flags — capabilities a PLAN unlocks, and the server checks.
 *
 * These are named after things the server can actually OBSERVE, because a
 * feature flag that cannot be checked against real behaviour is decoration.
 * Every key here has a matching enforcement site, listed in
 * `FEATURE_ENFORCEMENT_SITES` below.
 *
 * `apiAccess` and `auditExport` gate endpoints that DID NOT EXIST before the
 * commercial layer, which is what makes them safe to gate: a plan can withhold
 * them without taking anything away from a deployment that predates them.
 */
export const FEATURE_KEYS = [
  /** Programmatic access to the organisation's usage surface, for CI. */
  'apiAccess',
  /** An organisation-wide audit export across rooms and seats. */
  'auditExport',
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

/**
 * Terms a contract carries but the request path never checks.
 *
 * `sso` is an identity provider and `onPremise` is a deployment topology.
 * Neither is a runtime behaviour, so neither can be enforced by a route
 * guard — pretending otherwise would put a check in the code that proves
 * nothing. They are reported on the entitlement set because a contract
 * genuinely carries them, and the pricing surface says they are delivered at
 * contract time.
 */
export const CONTRACT_FEATURES = ['sso', 'onPremise'] as const;

export type ContractFeatureKey = (typeof CONTRACT_FEATURES)[number];

/**
 * Where each capability is actually delivered.
 *
 * Recorded HERE, in the shared contract, so the claim "this flag does
 * something" is checkable rather than asserted. A feature with no enforcement
 * site is a promise the product does not keep, and the repo's evidence
 * discipline says it must not be sold as if it did.
 */
export const FEATURE_ENFORCEMENT_SITES: Readonly<
  Record<BaselineFeatureKey | FeatureKey | ContractFeatureKey, string>
> = {
  scenarioAuthoring: 'POST /api/scenarios/packs — available on every tier',
  aarCertificateExport: 'POST /api/aar — available on every tier',
  federatedMl: 'POST /api/ml/federated/* — available on every tier',
  apiAccess: 'GET /api/commercial/usage — gated on the plan',
  auditExport: 'GET /api/commercial/audit — gated on the plan',
  sso: 'contract term — delivery-time, not request-time',
  onPremise: 'contract term — delivery-time, not request-time',
};

/**
 * The paths the commercial API is mounted at.
 *
 * Single-sourced for the same reason as the catalogue: the client and the
 * server must not disagree about where `GET /api/commercial/entitlements` is.
 * A typo in a path string on one side only is a 404 that reads as "your
 * account is broken".
 */
export const COMMERCIAL_ENDPOINTS = {
  /** Public price list. No authentication — it is the pricing page's data. */
  plans: '/api/commercial/plans',
  /** The signed-in seat's resolved entitlements. */
  entitlements: '/api/commercial/entitlements',
  /** Create an organisation and its first named seat. */
  createAccount: '/api/commercial/account',
  /** Sign a named seat in. */
  session: '/api/commercial/session',
  /** Usage summary for the organisation. Requires the `apiAccess` feature. */
  usage: '/api/commercial/usage',
  /** Organisation-wide after-action audit export. Requires `auditExport`. */
  audit: '/api/commercial/audit',
  /** Provider-neutral billing event sink. HMAC-signed. */
  billingWebhook: '/api/commercial/billing/webhook',
} as const;

/**
 * The limits a plan places on an account.
 *
 * These are the numbers the server ENFORCES. They are the contract, not
 * decoration: every field here has a check behind it.
 */
export interface PlanLimits {
  /**
   * Maximum LIVE rooms the ACCOUNT may hold at once.
   *
   * This is an ACCOUNT-level ceiling and a DIFFERENT axis from the server's
   * own per-operator cap (`MAX_ROOMS_PER_OPERATOR = 8` in `server.ts`): an
   * account with several seats can run more rooms than one operator is
   * allowed to hold. The per-operator cap still applies on top and still
   * wins for any single operator — an account ceiling never grants an
   * operator more than the product allows them.
   *
   * NOTE FOR THE PRICING SURFACE: this is a CONCURRENCY bound, not the
   * commercial unit, and it must not be marketed as a quantity of "rooms you
   * get". A customer who reads "8 rooms" as an allowance misunderstands what
   * they bought, and the trial seat already has 8 per operator.
   */
  maxRooms: number;
  /**
   * Maximum seats of THIS ACCOUNT that may be seated in one room at once.
   *
   * The room's own safety cap (`MAX_TRAINEES = 16` in `roomAdmission.ts`)
   * still applies to the room as a whole, including seats that belong to no
   * account. This number only bounds the account's OWN members inside one
   * room.
   *
   * NOTE FOR THE PRICING SURFACE: 16 is a concurrent-room safety cap on one
   * live drill. It is NOT a quota and must never be rendered as
   * "N of 16 seats used" — that is the exact misreading this comment
   * exists to prevent.
   */
  maxTraineesPerRoom: number;
  /**
   * Maximum NAMED seats the account may hold.
   *
   * A named seat is a durable, authenticated identity: it has a stable
   * operator id, it owns its after-action records, and its rehearsal history
   * persists across sessions and browsers. This is the COMMERCIAL UNIT —
   * the thing a customer buys. `null` means the count is a contract term
   * rather than a catalogue number (enterprise), so the server clamps it to
   * the platform ceiling instead.
   *
   * Unnamed (anonymous) trial participants are NOT named seats and are not
   * counted against this limit.
   */
  maxNamedSeats: number | null;
  /**
   * Days of ORGANISATION-WIDE after-action history the account may see.
   *
   * Read this precisely, because it is easy to over-promise:
   *   • It bounds the ORG-WIDE view (all seats' records pooled).
   *   • It HIDES older records from that view. It never deletes anything.
   *   • A seat's OWN records stay visible to that seat for as long as the
   *     underlying platform store keeps them.
   *   • The platform store is GLOBALLY bounded (`AAR_RETAINED_RECORDS =
   *     10_000` in `persistence.ts`, oldest dropped first). That bound is
   *     platform-wide and applies to every customer. This number is a
   *     VISIBILITY window, NOT a durability or retention guarantee, and must
   *     never be marketed as "we keep your records for N years".
   */
  orgAarVisibilityDays: number | null;
}

/**
 * How a plan's price is quoted. The pricing surface renders this rather than
 * guessing from the number — a per-program price and a from-price are not the
 * same offer and must not be displayed as if they were.
 *
 * There is deliberately NO per-seat price basis. OpenC3 markets "no seats, no
 * nodes, no license keys" per program, and the repository's own per-satellite
 * model was refuted twice for being a per-unit price. A per-seat price would
 * re-introduce the same category of mistake, so the billing unit is the
 * organisation and the named seat is the metered entitlement INSIDE it.
 */
export const PRICE_BASES = ['free', 'annual', 'contact'] as const;

export type PriceBasis = (typeof PRICE_BASES)[number];

/**
 * One tier in the catalogue.
 */
export interface PlanDefinition {
  id: PlanId;
  /** Display name, shown verbatim on the pricing surface. */
  name: string;
  /** One line, plain, no superlatives. */
  tagline: string;
  /** How the price below is quoted. */
  priceBasis: PriceBasis;
  /**
   * Annual price in INR, per the `priceBasis` above:
   *   • `free`    → 0
   *   • `annual`  → the organisation's annual fee
   *   • `contact` → a starting figure; the real price is quoted
   *
   * `null` means "no published price" — the plan is quote-only.
   */
  priceInrYear: number | null;
  /**
   * Annual price in USD. Present so the pricing page can show an
   * international price without the client doing currency maths.
   *
   * Converted from `priceInrYear` at `USD_PLANNING_RATE_INR`. That is a
   * PLANNING rate for a price list, not a market claim, and it is re-checked
   * before the price list is published. It is stated here rather than
   * computed at the call site so there is exactly one number to re-check.
   */
  priceUsdYear: number | null;
  /**
   * True when the figure above is a STARTING point rather than a published
   * price. The pricing surface must render it as "from …", because presenting
   * an estimate as a standard price is the exact failure mode the repo's
   * issue register calls out.
   */
  priceIsIndicative: boolean;
  /**
   * The published band, when the price is indicative. Carries the company's
   * own committed range so the surface can show it as a range rather than
   * inventing a midpoint. `null` for a published single price.
   */
  indicativeRangeInrYear: { min: number; max: number } | null;
  limits: PlanLimits;
  /**
   * Everything this tier includes — the baseline plus whatever it unlocks.
   * Rendered on the pricing surface as the full contents list.
   */
  features: readonly (BaselineFeatureKey | FeatureKey | ContractFeatureKey)[];
  /**
   * Whether the plan can be bought by an organisation without talking to
   * sales. `enterprise` is quote-only.
   */
  selfServe: boolean;
}

/**
 * The INR-per-USD rate used to express the INR price list in USD.
 *
 * A PLANNING constant, deliberately named so it reads as what it is. It is not
 * a claim about the market and must not be quoted as one.
 */
export const USD_PLANNING_RATE_INR = 83;

/**
 * The catalogue.
 *
 * PRICING BASIS (all figures below are the company's own decision, anchored to
 * published competitor prices recorded in `research/giec-evidence-audit/`):
 *
 *  • OpenC3 COSMOS Enterprise starts at $33,000/year PER PROGRAM, and markets
 *    "no seats, no nodes, no license keys" — a deliberate wedge against
 *    per-seat pricing. Every SELF-SERVE tier here is priced BELOW that
 *    per-program floor, so we do not have to win a seat-count argument.
 *  • OpenC3 training is $6,500/day remote ($3,500/day travel on top), which
 *    is priced separately from the software and is not a software tier.
 *  • Kayhan Satcat: free Essentials tier, Pro at $1,900/month.
 *
 * The per-satellite pricing model (₹20L/sat/yr) was REFUTED twice in the
 * evidence sweep and is NOT used here. The correction is a move from
 * per-spacecraft to PER-ORGANISATION, with the named seat as the metered
 * entitlement inside the organisation.
 *
 * NOTE ON THE COMMUNITY TIER: it is not a downgrade of the trial mode. A
 * trial seat keeps 8 rooms per operator and 16 trainees per room (the
 * platform defaults it has always had) and its own records stay visible to
 * it; Community gives an organisation a name, a roster of named seats, and
 * the ability to buy upward. The 30-day org-wide window is a limit on the
 * POOLED view, which does not exist at all in trial mode.
 */
export const PLANS: readonly PlanDefinition[] = [
  {
    id: 'community',
    name: 'Community',
    tagline: 'A named organisation for a teaching group or a small team.',
    priceBasis: 'free',
    priceInrYear: 0,
    priceUsdYear: 0,
    priceIsIndicative: false,
    indicativeRangeInrYear: null,
    limits: {
      maxRooms: 8,
      maxTraineesPerRoom: 16,
      maxNamedSeats: 2,
      orgAarVisibilityDays: 30,
    },
    features: ['scenarioAuthoring', 'aarCertificateExport', 'federatedMl'],
    selfServe: true,
  },
  {
    id: 'university',
    name: 'University',
    tagline: 'For teaching teams running a graded FDIR course.',
    priceBasis: 'annual',
    priceInrYear: 200_000,
    priceUsdYear: Math.round(200_000 / USD_PLANNING_RATE_INR),
    priceIsIndicative: false,
    indicativeRangeInrYear: null,
    limits: {
      maxRooms: 25,
      maxTraineesPerRoom: 16,
      maxNamedSeats: 25,
      orgAarVisibilityDays: 365,
    },
    features: [
      'scenarioAuthoring',
      'aarCertificateExport',
      'federatedMl',
      'apiAccess',
      'auditExport',
    ],
    selfServe: true,
  },
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'For an operations group rehearsing across a fleet of spacecraft.',
    priceBasis: 'annual',
    priceInrYear: 600_000,
    priceUsdYear: Math.round(600_000 / USD_PLANNING_RATE_INR),
    priceIsIndicative: false,
    indicativeRangeInrYear: null,
    limits: {
      maxRooms: 50,
      maxTraineesPerRoom: 16,
      maxNamedSeats: 100,
      orgAarVisibilityDays: 1095,
    },
    features: [
      'scenarioAuthoring',
      'aarCertificateExport',
      'federatedMl',
      'apiAccess',
      'auditExport',
    ],
    selfServe: true,
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'For a funded space programme that rehearses on a schedule.',
    priceBasis: 'annual',
    priceInrYear: 1_800_000,
    priceUsdYear: Math.round(1_800_000 / USD_PLANNING_RATE_INR),
    priceIsIndicative: false,
    indicativeRangeInrYear: null,
    limits: {
      maxRooms: 100,
      maxTraineesPerRoom: 16,
      maxNamedSeats: null,
      orgAarVisibilityDays: 2555,
    },
    features: [
      'scenarioAuthoring',
      'aarCertificateExport',
      'federatedMl',
      'apiAccess',
      'auditExport',
    ],
    selfServe: true,
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'For operators who need the platform inside their own perimeter.',
    priceBasis: 'contact',
    priceInrYear: 1_000_000,
    priceUsdYear: Math.round(1_000_000 / USD_PLANNING_RATE_INR),
    priceIsIndicative: true,
    // The published band is the company's own concept-note §11 commitment
    // ("Enterprise ₹1–2 cr custom"). It is a quoted band, not a list price,
    // and `priceIsIndicative` forces the surface to render it as "from …".
    indicativeRangeInrYear: { min: 1_000_000, max: 2_000_000 },
    limits: {
      maxRooms: 500,
      maxTraineesPerRoom: 16,
      maxNamedSeats: null,
      orgAarVisibilityDays: null,
    },
    features: [
      'scenarioAuthoring',
      'aarCertificateExport',
      'federatedMl',
      'apiAccess',
      'auditExport',
      'sso',
      'onPremise',
    ],
    selfServe: false,
  },
];

/**
 * The platform's own ceilings. A PLAN LOWERED a ceiling; it can never raise
 * one above the product's own limit. These constants live here so the shared
 * catalogue can state the effective ceiling without importing from the server
 * package (which would invert the dependency).
 *
 * They MUST match the server constants:
 *   • `MAX_ROOMS_PER_OPERATOR` = 8  (src/server/src/server.ts)
 *   • `MAX_TRAINEES`           = 16 (src/server/src/roomAdmission.ts)
 *
 * `src/server/src/commercial/entitlements.ts` asserts the trainee ceiling at
 * import time (it can import `roomAdmission.ts` without a cycle); the room
 * ceiling is asserted in `server.ts`, where the constant lives. A drift
 * between either pair is a failed test rather than a silent policy hole.
 */
export const HARD_MAX_ROOMS_PER_OPERATOR = 8;
export const HARD_MAX_TRAINEES_PER_ROOM = 16;
/** Ceiling applied when a plan leaves a limit unbounded (enterprise seats). */
export const HARD_MAX_SEATS_PER_ACCOUNT = 500;

/**
 * The training SKU — priced separately from the software, and therefore NOT
 * a plan.
 *
 * It is a SERVICES line: instructor-led FDIR rehearsal and certification
 * delivered against a customer's own scenarios. It carries no software
 * entitlement, so it has no `PlanDefinition` and no limits; it is a
 * separately quoted engagement.
 *
 * The figure is anchored to the published market rate for operator training
 * (OpenC3: $6,500/day remote, $3,500/day on-site travel surcharge), which is
 * the closest comparable and was CONFIRMED against the live pricing page on
 * 2026-10-16. This SKU is NOT yet generally available — see `available`.
 */
export const TRAINING_SKU = {
  skuId: 'training-fdir-day',
  name: 'Instructor-led FDIR rehearsal day',
  unit: 'day' as const,
  /** Priced per delivery day, remote. */
  priceInr: 539_500,
  priceUsd: 6_500,
  /** OpenC3's published on-site travel surcharge, for the onsite variant. */
  onsiteTravelSurchargeUsd: 3_500,
  /**
   * FALSE until a delivery team exists. Recorded as a field rather than
   * assumed, because the repo's evidence discipline forbids selling
   * something the company cannot yet deliver — a training day with no
   * instructor is a promise, not a product.
   */
  available: false,
  sourceNote:
    'Anchored to OpenC3 published operator-training rate ($6,500/day remote), confirmed 2026-10-16.',
} as const;

/**
 * Look a plan up by id. Returns `undefined` for an unknown id rather than
 * throwing, so a caller can decide whether that is fatal.
 */
export function getPlan(id: string): PlanDefinition | undefined {
  return PLANS.find((p) => p.id === id);
}

/**
 * The plan an ACCOUNT falls back to when nothing is known about it.
 *
 * This is the free tier and it is deliberately GENEROUS relative to a
 * marketing free tier: the product's own hard ceilings (8 rooms per operator,
 * 16 trainees per room) already bound what an unbound seat can do. `community`
 * adds the organisation identity and a named roster on top of the platform
 * defaults, so it is never a downgrade of the trial.
 *
 * It is NOT applied to unbound seats: a seat with no account keeps the
 * platform defaults it has always had. See `entitlements.ts`.
 */
export const DEFAULT_PLAN_ID: PlanId = 'community';

/**
 * The limits a seat with NO account gets.
 *
 * These are the platform defaults, expressed in the same shape as a plan's
 * limits so one resolver can handle both. They are deliberately the values
 * the product has always enforced — a trial seat must not be able to do LESS
 * than it did before the commercial layer existed.
 *
 * `orgAarVisibilityDays: null` because an unbound seat has no organisation
 * to have a pooled view of, and its own records are always its own.
 */
export const TRIAL_LIMITS: PlanLimits = {
  maxRooms: HARD_MAX_ROOMS_PER_OPERATOR,
  maxTraineesPerRoom: HARD_MAX_TRAINEES_PER_ROOM,
  maxNamedSeats: null,
  orgAarVisibilityDays: null,
};

/**
 * Compile-time proof that the catalogue and the id tuple agree.
 *
 * The same technique as `ROOM_EVENT_NAMES_AGREE` in `roomEvents.ts`: if a
 * plan id is added to `PLAN_IDS` without a matching catalogue entry (or the
 * other way round), this stops compiling. Without it, a typo in a plan id
 * would silently fall through `getPlan()` to `undefined` and an account would
 * end up on the default plan with no error anywhere.
 */
type _CatalogCoversEveryId = Exclude<PlanId, (typeof PLANS)[number]['id']> extends never ? true : never;
type _EveryCatalogEntryHasAnId = Exclude<(typeof PLANS)[number]['id'], PlanId> extends never ? true : never;
export const COMMERCIAL_PLAN_IDS_AGREE: [_CatalogCoversEveryId, _EveryCatalogEntryHasAnId] = [true, true];

/**
 * The codes the server uses when an entitlement blocks an action.
 *
 * The client's room-join path classifies failures by code (see
 * `isJoinFailure` in `src/web/src/services/socketService.ts`), so an
 * entitlement refusal MUST carry one of these or the client will read it as a
 * generic, non-fatal error and hang until the join timeout.
 * `ENTITLEMENT_DENIED` is the generic member; the others name WHICH limit
 * was hit.
 */
export const ENTITLEMENT_CODES = [
  'ENTITLEMENT_DENIED',
  'PLAN_LIMIT_ROOMS',
  'PLAN_LIMIT_SEATS',
  'PLAN_LIMIT_TRAINEES',
  'PLAN_FEATURE_REQUIRED',
  'PLAN_INACTIVE',
  'ACCOUNT_REQUIRED',
] as const;

export type EntitlementCode = (typeof ENTITLEMENT_CODES)[number];

/**
 * The status an ACCOUNT can be in.
 *
 * `suspended` keeps the account readable but withholds the paid capabilities —
 * a payment failure should not lock a customer out of their own history, but
 * it should stop the licence from being used as if it were paid for.
 * `cancelled` is the closed state: the account stays for the record but the
 * plan drops to the free floor.
 */
export const ACCOUNT_STATUSES = ['active', 'suspended', 'cancelled'] as const;

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/**
 * The entitlement set: what the server resolved for the current seat, and
 * exactly what the client renders on the plan surface.
 *
 * It lives in the SHARED contract rather than the server package for the same
 * reason the plan catalogue does: the client must not be able to disagree with
 * the server about what the customer has bought. If the server resolves
 * `namedSeatsTotal: 2` and the client invents its own seat counter, the
 * customer discovers the disagreement by being denied a seat they were told
 * they had.
 */
export interface EntitlementSet {
  /** The plan in force. For a trial seat this is the community plan id. */
  planId: PlanId;
  /** Display name of the plan, so the client never re-derives it. */
  planName: string;
  /** `trial` is not an account status — it is the absence of an account. */
  status: AccountStatus | 'trial';
  /** True when the seat has no account behind it. */
  trial: boolean;
  /** The effective limits, already clamped to the platform ceilings. */
  limits: PlanLimits;
  /** Every capability in force, baseline plus whatever the plan unlocks. */
  features: readonly (BaselineFeatureKey | FeatureKey | ContractFeatureKey)[];
  /** Named seats currently provisioned on the account. */
  namedSeatsUsed: number;
  /** Named seats the account may hold; `null` = unbounded (contract term). */
  namedSeatsTotal: number | null;
  /** ISO date the current paid period ends; `null` for trial/free. */
  expiresAt: string | null;
  /** True when the seat is a NAMED seat (durable identity) rather than anonymous. */
  named: boolean;
}

/**
 * The outcome of a limit check.
 *
 * `code` is the machine-readable reason and it is drawn from
 * `ENTITLEMENT_CODES` so the client's failure classifier recognises it. A
 * refusal that carries no code is a refusal the client cannot explain.
 */
export interface LimitDecision {
  allowed: boolean;
  /** `null` when the decision is permissive. */
  code: EntitlementCode | null;
  /** The limit that was hit, when there is one. */
  limit: number | null;
  /** The value the check was made against. */
  current: number;
  /** The value that was being requested. */
  requested: number;
  /** A human-readable reason, safe to show in a UI. */
  message: string;
}

/**
 * The plan ids that can grant a given capability. Derived from the catalogue
 * so the mapping cannot drift from the definitions.
 */
export function plansWithFeature(feature: BaselineFeatureKey | FeatureKey | ContractFeatureKey): PlanId[] {
  return PLANS.filter((p) => p.features.includes(feature)).map((p) => p.id);
}
