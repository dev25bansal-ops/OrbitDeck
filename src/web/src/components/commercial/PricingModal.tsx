/**
 * PricingModal — the commercial surface of the console.
 *
 * WHAT THIS IS
 * ────────────
 * The page that answers "what am I buying, and what does it cost?". It renders
 * the shared catalogue (`PLANS` in `@shared/commercial`) PROGRAMMATICALLY: the
 * tier list, the prices, the limits and the feature sets are all read out of
 * the contract, never re-typed here. A second copy of a price list is a second
 * source of truth, and the second one is always the one that is wrong.
 *
 * THE TEN RULES THIS FILE EXISTS TO KEEP
 * ──────────────────────────────────────
 *  1. THE COMMERCIAL UNIT IS THE NAMED SEAT. `maxNamedSeats` is what a
 *     customer buys. `maxRooms` is an organisation-level CONCURRENCY bound and
 *     `maxTraineesPerRoom` is the room's own concurrent safety cap — neither is
 *     an allowance, and neither is rendered here. In particular there is no
 *     "N of 16 seats used" meter: 16 is the trainee cap of one live drill, and
 *     presenting it as seats is the exact misreading the contract forbids.
 *  2. AN INDICATIVE PRICE IS A FROM-PRICE. `priceIsIndicative` renders
 *     "from ₹10,00,000/yr" plus the published band — never a flat price.
 *  3. THE PRICE BASIS IS RENDERED AS THE CONTRACT STATES IT: `free`,
 *     `per organisation per year`, or `Talk to sales`.
 *  4. THE BASELINE IS ON EVERY TIER, INCLUDING TRIAL — and it is never
 *     presented as something for sale. It is the rehearsal loop itself.
 *  5. `CONTRACT_FEATURES` (sso, onPremise) are DELIVERY-TIME terms, not
 *     request-time gates, and are labelled as such.
 *  6. TRIAL IS NOT A DOWNGRADE. It is the ABSENCE of an organisation account.
 *     It is presented beside the tiers, never below them.
 *  7. USD COMES FROM `priceUsdYear`. No currency arithmetic happens here.
 *  8. `TRAINING_SKU.available === false` is SURFACED, not purchasable.
 *  9. `FEATURE_ENFORCEMENT_SITES` says where each capability is delivered, so
 *     the claim is checkable rather than asserted.
 * 10. The catalogue is rendered from the contract, not from a local list.
 * 11. This component ships ZERO dialog semantics. The shared `<Modal>`
 *     primitive (ModalChrome.tsx) owns `role="dialog"`, `aria-modal`, the
 *     accessible name, the focus trap and the focus restore. This component
 *     owns exactly its visual overlay root (`fixed inset-0 z-50`) — see
 *     `d43ModalChromeContract.test.tsx` for the contract this keeps.
 * 12. The catalogue is a paper reading surface inside the shared tool backdrop.
 */
import React from 'react';
import { X, ShieldCheck, Users, Landmark, GraduationCap, CircleAlert, Info } from 'lucide-react';
import {
  BASELINE_FEATURES,
  CONTRACT_FEATURES,
  FEATURE_ENFORCEMENT_SITES,
  PLANS,
  TRAINING_SKU,
  USD_PLANNING_RATE_INR,
  type BaselineFeatureKey,
  type ContractFeatureKey,
  type EntitlementSet,
  type FeatureKey,
  type PlanDefinition,
} from '@shared/commercial';
import {
  fetchPlans,
  getCurrentEntitlements,
  refreshEntitlements,
  subscribeEntitlements,
  trialEntitlements,
} from '../../services/commercialService';
import { PlanBadge } from './PlanBadge';

export interface PricingModalProps {
  /** Close the surface (the host wires this to the modal store). */
  onClose: () => void;
}

/** Every capability key the contract knows about. */
type AnyFeatureKey = BaselineFeatureKey | FeatureKey | ContractFeatureKey;

/**
 * Display names for the capability keys.
 *
 * This is a LABEL map, not a catalogue: it says how to spell a key, and it
 * carries no plan, no price, no limit and no statement about what is
 * included. It is typed as the EXHAUSTIVE union of the contract's feature
 * keys, so the compiler refuses to build if the contract ever adds a
 * capability and this map is not updated — the drift is caught at compile
 * time rather than on screen.
 */
const FEATURE_LABELS: Record<AnyFeatureKey, string> = {
  scenarioAuthoring: 'Scenario authoring',
  aarCertificateExport: 'After-action record & certificate export',
  federatedMl: 'Federated ML',
  apiAccess: 'Usage API access',
  auditExport: 'Organisation-wide audit export',
  sso: 'Single sign-on (SSO)',
  onPremise: 'On-premise deployment',
};

/** INR grouped the Indian way (10,00,000) — the catalogue is quoted in INR. */
const inrFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
/** USD grouped the international way. */
const usdFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** ₹1,00,000 style. */
const inr = (amount: number): string => `₹${inrFormat.format(amount)}`;
/** US$1,000 style — the USD figure is the catalogue's own, never converted here. */
const usd = (amount: number): string => `US$${usdFormat.format(amount)}`;

/** Is this capability part of the baseline every tier carries? */
const isBaseline = (feature: AnyFeatureKey): boolean =>
  (BASELINE_FEATURES as readonly string[]).includes(feature);
/** Is this capability a delivery-time contract term? */
const isContract = (feature: AnyFeatureKey): boolean =>
  (CONTRACT_FEATURES as readonly string[]).includes(feature);

/**
 * The price of a tier, as the contract states it.
 *
 * `priceBasis` decides the WORD; `priceIsIndicative` decides whether the
 * figure is a from-price with a band or a published single price. A tier that
 * is BOTH quote-only and indicative (Enterprise) therefore shows the from
 * figure, the published band AND "Talk to sales" — which is exactly what it
 * is: a starting point that has to be quoted.
 */
interface PriceView {
  /** The headline figure. */
  figure: string;
  /** The catalogue's own USD figure, when there is one worth showing. */
  usdFigure: string | null;
  /** The published band, for an indicative price. */
  band: string | null;
  /** The basis caption, verbatim from the contract's three cases. */
  basisCaption: string | null;
}

function priceView(plan: PlanDefinition): PriceView {
  if (plan.priceBasis === 'free') {
    // Free means free: no INR figure, no USD figure, no band.
    return { figure: 'Free', usdFigure: null, band: null, basisCaption: null };
  }
  // Quote-only with no published figure: the only honest thing is the words.
  // A null price on ANY non-free basis is quote-only — never coerce it to 0,
  // which would render a dishonest "₹0/yr" for a plan that costs real money.
  if (plan.priceInrYear === null) {
    return { figure: 'Talk to sales', usdFigure: null, band: null, basisCaption: null };
  }
  const inrYear = plan.priceInrYear;
  const usdFigure =
    typeof plan.priceUsdYear === 'number' && Number.isFinite(plan.priceUsdYear)
      ? `${plan.priceIsIndicative ? 'from ' : ''}${usd(plan.priceUsdYear)}/yr`
      : null;
  const band =
    plan.priceIsIndicative && plan.indicativeRangeInrYear
      ? `${inr(plan.indicativeRangeInrYear.min)} – ${inr(plan.indicativeRangeInrYear.max)}`
      : null;
  return {
    figure: plan.priceIsIndicative ? `from ${inr(inrYear)}/yr` : `${inr(inrYear)}/yr`,
    usdFigure,
    band,
    basisCaption: plan.priceBasis === 'annual' ? 'per organisation per year' : 'Talk to sales',
  };
}

/** The named-seat allowance of a tier, as one sentence. */
function seatAllowance(maxNamedSeats: number | null): string {
  return maxNamedSeats === null
    ? 'Named seats: by contract'
    : `Named seats: ${maxNamedSeats}`;
}

/**
 * The organisation-wide after-action VISIBILITY window.
 *
 * Deliberately worded as visibility and not as retention: the number bounds
 * the pooled organisation view (it hides older records from that view) and it
 * never deletes anything — a seat keeps its own records for as long as the
 * platform store keeps them.
 */
function visibilityWindow(orgAarVisibilityDays: number | null): string {
  return orgAarVisibilityDays === null
    ? 'By contract'
    : `${orgAarVisibilityDays} days`;
}

/** One capability line: its name and where it is actually delivered. */
const FeatureLine: React.FC<{ feature: AnyFeatureKey }> = ({ feature }) => (
  <li className="flex items-start gap-2">
    <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brief-mark" aria-hidden="true" />
    <span className="min-w-0">
      <span className="font-medium text-brief-ink">{FEATURE_LABELS[feature]}</span>
      <span className="block text-[13px] leading-relaxed text-brief-muted">
        {FEATURE_ENFORCEMENT_SITES[feature]}
      </span>
    </span>
  </li>
);

/** A titled group of capability lines. */
const FeatureGroup: React.FC<{
  title: string;
  note?: string;
  features: AnyFeatureKey[];
}> = ({ title, note, features }) => {
  if (features.length === 0) return null;
  return (
    <div className="space-y-2 border-t border-brief-line pt-3 text-sm">
      <p className="font-semibold text-brief-ink">{title}</p>
      {note ? <p className="text-[13px] leading-relaxed text-brief-muted">{note}</p> : null}
      <ul className="space-y-2">
        {features.map((feature) => (
          <FeatureLine key={feature} feature={feature} />
        ))}
      </ul>
    </div>
  );
};

/** One tier card, rendered entirely from its `PlanDefinition`. */
const PlanCard: React.FC<{ plan: PlanDefinition; currentPlanId: string }> = ({ plan, currentPlanId }) => {
  const price = priceView(plan);
  const baseline = plan.features.filter(isBaseline);
  const unlocked = plan.features.filter((f) => !isBaseline(f) && !isContract(f));
  const contractTerms = plan.features.filter(isContract);
  const isCurrent = plan.id === currentPlanId;

  return (
    <li
      className={`grid min-w-0 content-start gap-4 rounded-lg border border-t-[3px] bg-brief-sheet p-4 [overflow-wrap:anywhere] sm:p-5 ${
        isCurrent ? 'border-brief-mark' : 'border-brief-line'
      }`}
      data-plan-id={plan.id}
    >
      <header className="sm:min-h-[5.5rem]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h4 className="font-display text-xl font-semibold tracking-tight">{plan.name}</h4>
          {isCurrent && (
            <span className="rounded-md bg-brief-tint px-2 py-1 text-[13px] font-semibold text-brief-mark">Your tier</span>
          )}
        </div>
        <p className="mt-1 text-sm leading-relaxed text-brief-muted">{plan.tagline}</p>
      </header>

      <div className="rounded-md bg-brief-tint px-4 py-3 sm:min-h-[8.5rem]">
        <p className="font-display text-2xl font-semibold leading-tight tracking-tight tabular-nums">{price.figure}</p>
        {price.usdFigure && <p className="mt-1 text-sm tabular-nums text-brief-muted">{price.usdFigure}</p>}
        {price.basisCaption && <p className="mt-1 text-sm font-medium text-brief-ink">{price.basisCaption}</p>}
        {price.band && (
          <p className="mt-1.5 text-[13px] leading-relaxed text-brief-muted">
            Published band: <span className="tabular-nums text-brief-ink">{price.band}</span>
          </p>
        )}
      </div>

      <dl className="divide-y divide-brief-line text-sm leading-snug">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3 pb-2.5">
          <dt className="text-brief-muted">Named seat allowance</dt>
          <dd className="text-right font-semibold tabular-nums">{seatAllowance(plan.limits.maxNamedSeats)}</dd>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3 py-2.5">
          <dt className="text-brief-muted">After-action visibility</dt>
          <dd className="text-right">
            <span className="block font-semibold tabular-nums">{visibilityWindow(plan.limits.orgAarVisibilityDays)}</span>
            <span className="mt-0.5 block text-[13px] text-brief-muted">planned — not enforced today</span>
          </dd>
        </div>
        <div className="grid grid-cols-[minmax(0,.7fr)_minmax(0,1.4fr)] gap-3 pt-2.5">
          <dt className="text-brief-muted">Onboarding</dt>
          <dd className="text-right">
            {plan.selfServe ? (
              <>
                <span className="block font-semibold">Self-serve onboarding</span>
                <span className="mt-0.5 block text-[13px] leading-relaxed text-brief-muted">
                  ask us for an account — paid tiers activate through a billing event, not a cart
                </span>
              </>
            ) : (
              <span className="font-semibold">Quote only</span>
            )}
          </dd>
        </div>
      </dl>

      <FeatureGroup title="Unlocked by this tier" features={unlocked} />
      <FeatureGroup
        title="Contract terms (delivery-time, not request-time)"
        note="Carried by the contract and delivered when the contract is signed — the request path does not check them."
        features={contractTerms}
      />
      <FeatureGroup
        title="Included on every tier"
        note="The rehearsal loop itself — not a paid add-on, and not something a tier withholds."
        features={baseline}
      />
    </li>
  );
};

export const PricingModal: React.FC<PricingModalProps> = ({ onClose }) => {
  // The catalogue: the shared contract until (if) the server's public price
  // list answers. `fetchPlans()` never throws — an unmounted commercial API
  // resolves to the shared catalogue — so this surface always has a catalogue.
  const [plans, setPlans] = React.useState<readonly PlanDefinition[]>(PLANS);
  const [training, setTraining] = React.useState(TRAINING_SKU);
  const [usdRate, setUsdRate] = React.useState(USD_PLANNING_RATE_INR);
  const [plansLoading, setPlansLoading] = React.useState(true);
  const [plansError, setPlansError] = React.useState<string | null>(null);

  // The seat this surface is being read by. Starts from the cached
  // entitlement set (a seat with no resolved set is a trial seat) and follows
  // the cache from then on.
  const [seat, setSeat] = React.useState<EntitlementSet>(() => getCurrentEntitlements());

  React.useEffect(() => {
    let cancelled = false;
    setPlansLoading(true);
    void fetchPlans()
      .then((response) => {
        if (cancelled) return;
        setPlans(response.plans);
        setTraining(response.training);
        setUsdRate(response.usdPlanningRateInr);
        setPlansError(null);
      })
      .catch((err) => {
        // `fetchPlans` degrades to the shared catalogue; this catch only exists
        // so a future change to it can never take the surface down.
        if (cancelled) return;
        setPlansError(err instanceof Error ? err.message : 'Price list request failed; using shared catalogue');
      })
      .finally(() => {
        if (!cancelled) setPlansLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    const unsubscribe = subscribeEntitlements(setSeat);
    // Re-resolve on open. A missing commercial API degrades to the trial
    // entitlements instead of failing, so this can never block the surface.
    void refreshEntitlements().catch(() => {});
    return unsubscribe;
  }, []);

  // The trial seat, straight from the contract's trial shape.
  const trialSeat = trialEntitlements();

  const seatIsTrial = seat.trial;
  const seatSeatAllowance = seat.trial
    ? 'No named seat — this seat is anonymous'
    : seat.namedSeatsTotal === null
      ? 'Named seats: by contract'
      : `Named seats: ${seat.namedSeatsTotal} · ${seat.namedSeatsUsed} in use`;

  return (
    <div className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
      <div className="od-dialog-surface od-public flex max-h-[min(56rem,calc(100dvh-2rem))] w-full max-w-6xl flex-col overflow-hidden border-brief-line bg-brief-paper text-brief-ink [color-scheme:light]">
        <header className="od-dialog-header flex shrink-0 items-start justify-between gap-3 border-brief-line bg-brief-sheet px-4 py-4 sm:gap-6 sm:px-6 sm:py-5">
          <div className="min-w-0">
            <p className="mb-1 flex items-center gap-2 text-sm font-semibold text-brief-mark">
              <Landmark className="size-4 shrink-0" aria-hidden="true" /> Organisation accounts
            </p>
            <h2 className="font-display text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">Plans &amp; pricing</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-brief-muted sm:text-base">
              Priced per organisation. The named seat is the unit you buy.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close plans and pricing" className="od-public-button size-11 shrink-0 p-0">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain p-4 sm:space-y-8 sm:p-6">
          {plansLoading && <p role="status" className="text-sm text-brief-muted">Loading price list…</p>}
          {plansError && (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-brief-line bg-brief-tint px-4 py-3 text-sm [overflow-wrap:anywhere]">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-brief-mark" aria-hidden="true" />
              <span>Showing cached catalogue — {plansError}</span>
            </p>
          )}

          <div className="grid min-w-0 gap-4 md:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
            <section className="min-w-0 rounded-lg border border-brief-line bg-brief-sheet p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-lg font-semibold">
                  <Users className="size-4 shrink-0 text-brief-mark" aria-hidden="true" /> Your seat
                </h3>
                <PlanBadge entitlements={seat} appearance="paper" />
              </div>
              <p className="mt-3 text-sm text-brief-muted">
                Status: <span className="font-semibold text-brief-ink">{seat.status}</span>
                {seat.expiresAt && <> · Current period ends: <time dateTime={seat.expiresAt}>{seat.expiresAt.slice(0, 10)}</time></>}
              </p>
              <dl className="mt-3 divide-y divide-brief-line border-y border-brief-line text-sm leading-relaxed">
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 py-2">
                  <dt className="text-brief-muted">Named seat allowance</dt>
                  <dd className="font-medium">{seatSeatAllowance}</dd>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3 py-2">
                  <dt className="text-brief-muted">After-action visibility</dt>
                  <dd className="font-medium">
                    {seat.trial ? 'No organisation-wide view yet' : visibilityWindow(seat.limits.orgAarVisibilityDays)}
                  </dd>
                </div>
              </dl>
              {seatIsTrial && (
                <p className="mt-3 text-sm leading-relaxed text-brief-muted">
                  A trial seat is not a reduced tier — it is the absence of an organisation account.
                  The platform defaults and the full baseline apply exactly as they always have.
                </p>
              )}
            </section>

            <section className="min-w-0 space-y-3 rounded-lg border border-brief-line bg-brief-sheet p-4 sm:p-5">
              <h3 className="flex items-start gap-2 text-lg font-semibold">
                <Info className="mt-1 size-4 shrink-0 text-brief-mark" aria-hidden="true" /> Trial — no organisation account
              </h3>
              <p className="text-sm leading-relaxed text-brief-muted">
                The trial seat is not a rung on the ladder below — it is the absence of an organisation account.
                A named seat is a durable identity: a stable operator ID that owns its after-action records across sessions and browsers.
                A trial seat is anonymous, so its rehearsal history is not durable — reload the page and you are a different operator with an empty history.
              </p>
              <dl className="space-y-1.5 text-sm leading-relaxed">
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] gap-3">
                  <dt className="text-brief-muted">Named seat allowance</dt>
                  <dd className="font-medium">{seatAllowance(trialSeat.limits.maxNamedSeats)}</dd>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] gap-3">
                  <dt className="text-brief-muted">After-action visibility</dt>
                  <dd className="font-medium">No organisation-wide view — there is no organisation to pool across</dd>
                </div>
              </dl>
              <FeatureGroup
                title="Included on every tier"
                note="The rehearsal loop itself — never withheld, never sold separately."
                features={trialSeat.features.filter(isBaseline)}
              />
            </section>
          </div>

          <section aria-labelledby="pricing-tier-heading">
            <div className="mb-4">
              <h3 id="pricing-tier-heading" className="font-display text-2xl font-semibold tracking-tight">Compare organisation tiers</h3>
              <p className="mt-1 text-sm leading-relaxed text-brief-muted">Compare named seat allowances, onboarding and additional capabilities.</p>
            </div>
            <ul className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {plans.map((plan) => (
                <PlanCard key={plan.id} plan={plan} currentPlanId={seat.planId} />
              ))}
            </ul>
          </section>

          <section className="rounded-lg border border-brief-line bg-brief-sheet p-4 sm:p-5">
            <h3 className="flex items-start gap-2 text-lg font-semibold">
              <GraduationCap className="mt-1 size-4 shrink-0 text-brief-mark" aria-hidden="true" /> Services — instructor-led training
            </h3>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
              <p className="font-semibold">{training.name}</p>
              <p className="tabular-nums text-brief-muted">
                {inr(training.priceInr)} / {training.unit} · {usd(training.priceUsd)} / {training.unit}
              </p>
              {!training.available && (
                <p className="flex items-center gap-1.5 rounded-md bg-brief-tint px-2 py-1 text-[13px] font-semibold">
                  <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" /> Not currently available
                </p>
              )}
            </div>
            <p className="mt-2 max-w-[75ch] text-sm leading-relaxed text-brief-muted">
              Priced separately from the software and delivered against your own scenarios.
              On-site travel surcharge: {usd(training.onsiteTravelSurchargeUsd)}.
              {training.available ? '' : ' This engagement is surfaced for reference and is not purchasable yet.'}
            </p>
            <p className="mt-1 text-[13px] leading-relaxed text-brief-muted">{training.sourceNote}</p>
          </section>

          <p className="max-w-[82ch] text-[13px] leading-relaxed text-brief-muted">
            USD figures are the catalogue's own planning-rate values (₹
            {usdRate}/US$), not a market quote. The visibility window bounds the pooled
            organisation-wide view; it never deletes a record, and a seat keeps its own
            records for as long as the platform store keeps them.
          </p>
        </div>
      </div>
    </div>
  );
};

export default PricingModal;
