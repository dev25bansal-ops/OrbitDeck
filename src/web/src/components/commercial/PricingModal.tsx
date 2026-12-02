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
 * 12. The console is a dark MCC surface: the token classes from
 *     `index.css` (`bg-mcc-void`, `bg-mcc-panel`, `border-mcc-line`,
 *     `text-mcc-text`, `text-mcc-dim`, `mcc-panel`, `mcc-inset`, `mcc-label`,
 *     `mcc-readout`, `font-mono`), never a light card.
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
    <ShieldCheck className="w-3 h-3 mt-0.5 shrink-0 text-mcc-nominal" aria-hidden="true" />
    <span className="min-w-0">
      <span className="text-mcc-text">{FEATURE_LABELS[feature]}</span>
      <span className="block text-[10px] text-mcc-dim font-normal normal-case leading-tight">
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
    <div className="mt-3">
      <div className="mcc-label">{title}</div>
      {note ? <div className="text-[10px] text-mcc-dim leading-tight mb-1.5">{note}</div> : null}
      <ul className="space-y-1.5">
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
      className={`mcc-panel bg-mcc-panel/70 p-3 flex flex-col gap-2 ${
        isCurrent ? 'border-mcc-accent' : ''
      }`}
      data-plan-id={plan.id}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-mcc-text truncate">{plan.name}</h3>
            {isCurrent ? (
              <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-mcc-accent border border-mcc-accent/60 rounded px-1 py-0.5 shrink-0">
                Your tier
              </span>
            ) : null}
          </div>
          <p className="text-[10px] text-mcc-dim leading-tight mt-0.5">{plan.tagline}</p>
        </div>
      </div>

      <div className="mcc-inset rounded px-2 py-1.5">
        <div className="mcc-readout text-base text-mcc-text leading-tight">{price.figure}</div>
        {price.usdFigure ? (
          <div className="mcc-readout text-[10px] text-mcc-dim">{price.usdFigure}</div>
        ) : null}
        {price.basisCaption ? (
          <div className="text-[10px] text-mcc-info mt-0.5">{price.basisCaption}</div>
        ) : null}
        {price.band ? (
          <div className="text-[10px] text-mcc-dim mt-0.5">
            Published band: <span className="mcc-readout text-mcc-text">{price.band}</span>
          </div>
        ) : null}
      </div>

      <dl className="text-[10px] space-y-0.5">
        <div className="flex justify-between gap-2">
          <dt className="text-mcc-dim">Named seat allowance</dt>
          <dd className="mcc-readout text-mcc-text text-right">{seatAllowance(plan.limits.maxNamedSeats)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-mcc-dim">After-action visibility</dt>
          <dd className="mcc-readout text-mcc-text text-right">
            <span className="block">
              {plan.limits.orgAarVisibilityDays === null
                ? 'By contract'
                : `${plan.limits.orgAarVisibilityDays} days`}
            </span>
            <span className="block text-[10px] text-mcc-dim font-normal normal-case leading-tight">
              planned — not enforced today
            </span>
          </dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-mcc-dim">Onboarding</dt>
          <dd className="text-mcc-text text-right">
            {plan.selfServe ? (
              <>
                <span className="block">Self-serve onboarding</span>
                <span className="block text-[10px] text-mcc-dim font-normal normal-case leading-tight">
                  ask us for an account — paid tiers activate through a billing event, not a cart
                </span>
              </>
            ) : (
              'Quote only'
            )}
          </dd>
        </div>
      </dl>

      <FeatureGroup
        title="Included on every tier"
        note="The rehearsal loop itself — not a paid add-on, and not something a tier withholds."
        features={baseline}
      />
      <FeatureGroup title="Unlocked by this tier" features={unlocked} />
      <FeatureGroup
        title="Contract terms (delivery-time, not request-time)"
        note="Carried by the contract and delivered when the contract is signed — the request path does not check them."
        features={contractTerms}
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
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 font-mono">
      <div className="mcc-panel bg-mcc-void w-full max-w-6xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* ── header ─────────────────────────────────────────────────────── */}
        <div className="px-4 py-3 border-b border-mcc-line flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <Landmark className="w-4 h-4 text-mcc-info shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-mcc-text tracking-wide truncate">
                PLANS &amp; PRICING
              </h2>
              <p className="text-[10px] text-mcc-dim truncate">
                Priced per organisation. The named seat is the unit you buy.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <PlanBadge entitlements={seat} />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close plans and pricing"
              className="p-1 rounded border border-mcc-line bg-mcc-panel2 text-mcc-dim hover:text-mcc-text hover:bg-mcc-line transition"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto p-4 space-y-4">
          {plansLoading ? (
            <div role="status" className="text-[10px] text-mcc-dim">Loading price list…</div>
          ) : null}
          {plansError ? (
            <div role="alert" className="rounded border border-mcc-caution/50 bg-mcc-caution/10 px-3 py-2 text-[10px] text-mcc-caution">
              Showing cached catalogue — {plansError}
            </div>
          ) : null}
          {/* ── your seat ─────────────────────────────────────────────────── */}
          <section className="mcc-inset rounded p-3">
            <div className="flex items-center gap-2 mb-1.5">
              <Users className="w-3.5 h-3.5 text-mcc-info shrink-0" aria-hidden="true" />
              <h3 className="mcc-label">Your seat</h3>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-sm font-bold text-mcc-text">{seat.planName}</span>
              <span className="text-[10px] text-mcc-dim">status: {seat.status}</span>
              {seat.expiresAt ? (
                <span className="text-[10px] text-mcc-dim">
                  current period ends: {seat.expiresAt.slice(0, 10)}
                </span>
              ) : null}
            </div>
            <dl className="text-[10px] space-y-0.5 mt-1.5">
              <div className="flex justify-between gap-2">
                <dt className="text-mcc-dim">Named seat allowance</dt>
                <dd className="mcc-readout text-mcc-text text-right">{seatSeatAllowance}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-mcc-dim">After-action visibility</dt>
                <dd className="mcc-readout text-mcc-text text-right">
                  {seat.trial
                    ? 'No organisation-wide view yet'
                    : visibilityWindow(seat.limits.orgAarVisibilityDays)}
                </dd>
              </div>
            </dl>
            {seatIsTrial ? (
              <p className="text-[10px] text-mcc-dim leading-tight mt-1.5">
                A trial seat is not a reduced tier — it is the absence of an organisation
                account. The platform defaults and the full baseline apply exactly as they
                always have.
              </p>
            ) : null}
          </section>

          {/* ── trial ─────────────────────────────────────────────────────── */}
          <section className="mcc-inset rounded p-3">
            <div className="flex items-center gap-2 mb-1.5">
              <Info className="w-3.5 h-3.5 text-mcc-info shrink-0" aria-hidden="true" />
              <h3 className="mcc-label">Trial — no organisation account</h3>
            </div>
            <p className="text-[10px] text-mcc-dim leading-tight">
              The trial seat is not a rung on the ladder below — it is the absence of an
              organisation account. A named seat is a durable identity: a stable operator
              id that owns its after-action records across sessions and browsers. A trial
              seat is anonymous, so its rehearsal history is not durable — reload the page
              and you are a different operator with an empty history.
            </p>
            <dl className="text-[10px] space-y-0.5 mt-1.5">
              <div className="flex justify-between gap-2">
                <dt className="text-mcc-dim">Named seat allowance</dt>
                <dd className="mcc-readout text-mcc-text text-right">
                  {seatAllowance(trialSeat.limits.maxNamedSeats)}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-mcc-dim">After-action visibility</dt>
                <dd className="mcc-readout text-mcc-text text-right">
                  No organisation-wide view — there is no organisation to pool across
                </dd>
              </div>
            </dl>
            <FeatureGroup
              title="Included on every tier"
              note="The rehearsal loop itself — never withheld, never sold separately."
              features={trialSeat.features.filter(isBaseline)}
            />
          </section>

          {/* ── the tiers ─────────────────────────────────────────────────── */}
          <section>
            <div className="flex items-center gap-2 mb-2">
              <Landmark className="w-3.5 h-3.5 text-mcc-info shrink-0" aria-hidden="true" />
              <h3 className="mcc-label">Organisation tiers</h3>
            </div>
            <ul className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {plans.map((plan) => (
                <PlanCard key={plan.id} plan={plan} currentPlanId={seat.planId} />
              ))}
            </ul>
          </section>

          {/* ── training ──────────────────────────────────────────────────── */}
          <section className="mcc-inset rounded p-3">
            <div className="flex items-center gap-2 mb-1.5">
              <GraduationCap className="w-3.5 h-3.5 text-mcc-info shrink-0" aria-hidden="true" />
              <h3 className="mcc-label">Services — instructor-led training</h3>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-sm font-bold text-mcc-text">{training.name}</span>
              <span className={`mcc-readout text-xs ${training.available ? 'text-mcc-text' : 'text-mcc-faint line-through'}`}>
                {inr(training.priceInr)} / {training.unit}
              </span>
              <span className={`mcc-readout text-[10px] ${training.available ? 'text-mcc-dim' : 'text-mcc-faint line-through'}`}>
                {usd(training.priceUsd)} / {training.unit}
              </span>
              {training.available ? null : (
                <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-mcc-caution border border-mcc-caution/60 rounded px-1.5 py-0.5 flex items-center gap-1">
                  <CircleAlert className="w-3 h-3" aria-hidden="true" />
                  Not currently available
                </span>
              )}
            </div>
            <p className="text-[10px] text-mcc-dim leading-tight mt-1.5">
              Priced separately from the software and delivered against your own
              scenarios. On-site travel surcharge: {usd(training.onsiteTravelSurchargeUsd)}.
              {training.available ? '' : ' This engagement is surfaced for reference and is not purchasable yet.'}
            </p>
            <p className="text-[10px] text-mcc-dim leading-tight mt-1 opacity-80">{training.sourceNote}</p>
          </section>

          <p className="text-[10px] text-mcc-dim leading-tight">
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
