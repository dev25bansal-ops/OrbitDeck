/**
 * The pricing surface — the commercial contract as the customer sees it.
 *
 * WHAT THIS FILE PINS
 * ───────────────────
 *  1. The surface renders the catalogue PROGRAMMATICALLY. Every tier in
 *     `PLANS` gets a card, and the card is the contract's own data
 *     (`data-plan-id`), so a tier that is added to the contract cannot be
 *     missing from the surface and a tier that is removed cannot linger.
 *  2. THE COMMERCIAL UNIT IS THE NAMED SEAT. No room count and no trainee
 *     count is ever presented as an allowance, and there is no
 *     "N of 16 seats used" meter. This is the assertion that would catch
 *     the exact misreading the shared contract's own comments warn about
 *     (`maxRooms` is a concurrency bound; `maxTraineesPerRoom` is a room
 *     safety cap — 16 of them).
 *  3. AN INDICATIVE PRICE IS A FROM-PRICE. `priceIsIndicative` renders
 *     "from ₹10,00,000/yr" plus the published band, never a flat price.
 *  4. THE BASELINE IS ON EVERY TIER, INCLUDING TRIAL, and is never
 *     presented as something for sale.
 *  5. The surface ships ZERO dialog semantics (D-43): the shared `<Modal>`
 *     owns `role="dialog"`; the component owns only its overlay root.
 *  6. The training SKU is SURFACED, not purchasable.
 *
 * House rules: @testing-library/react with plain DOM assertions; the
 * transport is stubbed at `fetch` so the structure under test is the
 * pricing surface itself, not the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import {
  BASELINE_FEATURES,
  FEATURE_ENFORCEMENT_SITES,
  PLANS,
  TRAINING_SKU,
  USD_PLANNING_RATE_INR,
} from '@shared/commercial';
import { PricingModal } from './PricingModal';

// The session token: the commercial service asks apiAuth for one. Stubbed so
// the test never reaches for the network.
vi.mock('../../services/apiAuth', () => ({
  getApiToken: vi.fn(async () => 'test-token'),
  clearApiToken: vi.fn(),
}));

const noop = () => {};

/** The commercial API answers normally, except entitlements (which degrade). */
function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/commercial/plans')) {
        return new Response(
          JSON.stringify({
            plans: PLANS,
            training: TRAINING_SKU,
            usdPlanningRateInr: USD_PLANNING_RATE_INR,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // Entitlements: the commercial API is absent on this deployment.
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    }),
  );
}

/** Render the surface and let the catalogue fetch settle. */
async function renderSurface(): Promise<HTMLElement> {
  const { container } = render(<PricingModal onClose={noop} />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

/** The card of one tier, located by the contract's own plan id. */
function planCard(container: HTMLElement, planId: string): HTMLElement {
  const card = container.querySelector(`[data-plan-id="${planId}"]`);
  expect(card, `no card rendered for plan "${planId}"`).not.toBeNull();
  return card as HTMLElement;
}

/** The display labels the surface uses for the capability keys. */
const FEATURE_LABELS: Record<string, string> = {
  scenarioAuthoring: 'Scenario authoring',
  aarCertificateExport: 'After-action record & certificate export',
  federatedMl: 'Federated ML',
  apiAccess: 'Usage API access',
  auditExport: 'Organisation-wide audit export',
  sso: 'Single sign-on (SSO)',
  onPremise: 'On-premise deployment',
};

beforeEach(() => {
  stubFetch();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('pricing surface — the catalogue renders from the contract', () => {
  it('renders a card for every tier in PLANS, and only those tiers', async () => {
    const container = await renderSurface();

    const rendered = [...container.querySelectorAll('[data-plan-id]')].map(
      (el) => el.getAttribute('data-plan-id'),
    );
    expect(rendered).toEqual(PLANS.map((plan) => plan.id));

    for (const plan of PLANS) {
      const card = planCard(container, plan.id);
      expect(within(card).getByText(plan.name)).toBeTruthy();
    }
  });

  it('never presents a room count or a trainee count as an allowance', async () => {
    const container = await renderSurface();
    const text = container.textContent ?? '';

    // No "<n> rooms" and no "<n> trainees" anywhere in the surface.
    expect(text).not.toMatch(/\b\d+\s+(live\s+|concurrent\s+)?rooms?\b/i);
    expect(text).not.toMatch(/\b\d+\s+(concurrent\s+|live\s+)?trainees?\b/i);
    // No "N of M seats" meter of any shape — the exact misreading the
    // contract's own `maxTraineesPerRoom` comment exists to prevent.
    expect(text).not.toMatch(/\b\d+\s+of\s+\d+\s+seats?\b/i);

    // Per card: the words "room" and "trainee" do not appear at all. Neither
    // is a commercial quantity, so a tier card has no reason to name either.
    for (const plan of PLANS) {
      const cardText = planCard(container, plan.id).textContent ?? '';
      expect(cardText, `${plan.id} mentions rooms`).not.toMatch(/\brooms?\b/i);
      expect(cardText, `${plan.id} mentions trainees`).not.toMatch(/\btrainees?\b/i);
    }
  });

  it('shows the named-seat allowance as the commercial unit', async () => {
    const container = await renderSurface();

    for (const plan of PLANS) {
      const card = planCard(container, plan.id);
      const expected =
        plan.limits.maxNamedSeats === null
          ? 'Named seats: by contract'
          : `Named seats: ${plan.limits.maxNamedSeats}`;
      expect(within(card).getByText(expected)).toBeTruthy();
    }
  });

  it('shows the organisation-wide after-action visibility window', async () => {
    const container = await renderSurface();

    for (const plan of PLANS) {
      const card = planCard(container, plan.id);
      const expected =
        plan.limits.orgAarVisibilityDays === null ? 'By contract' : `${plan.limits.orgAarVisibilityDays} days`;
      expect(within(card).getByText(expected)).toBeTruthy();
    }
  });

  it('renders an indicative price as "from …" plus the published band, never flat', async () => {
    const container = await renderSurface();
    const indicative = PLANS.filter((plan) => plan.priceIsIndicative);
    expect(indicative.length, 'no indicative tier in the catalogue — the case is untested').toBeGreaterThan(0);

    for (const plan of indicative) {
      const card = planCard(container, plan.id);
      const expected = `from ₹${new Intl.NumberFormat('en-IN').format(plan.priceInrYear ?? 0)}/yr`;
      expect(within(card).getByText(expected)).toBeTruthy();
      // NOT a flat price: the bare figure, without "from", is absent.
      expect(
        within(card).queryByText(`₹${new Intl.NumberFormat('en-IN').format(plan.priceInrYear ?? 0)}/yr`),
      ).toBeNull();

      if (plan.indicativeRangeInrYear) {
        const fmt = new Intl.NumberFormat('en-IN');
        const band = `₹${fmt.format(plan.indicativeRangeInrYear.min)} – ₹${fmt.format(plan.indicativeRangeInrYear.max)}`;
        expect(within(card).getByText(band)).toBeTruthy();
      }
    }
  });

  it('renders the price basis the contract states', async () => {
    const container = await renderSurface();

    const free = PLANS.find((plan) => plan.priceBasis === 'free');
    expect(free).toBeDefined();
    expect(within(planCard(container, free!.id)).getByText('Free')).toBeTruthy();

    const annual = PLANS.filter((plan) => plan.priceBasis === 'annual');
    expect(annual.length).toBeGreaterThan(0);
    for (const plan of annual) {
      expect(within(planCard(container, plan.id)).getByText('per organisation per year')).toBeTruthy();
    }

    const contact = PLANS.filter((plan) => plan.priceBasis === 'contact');
    expect(contact.length).toBeGreaterThan(0);
    for (const plan of contact) {
      expect(within(planCard(container, plan.id)).getByText('Talk to sales')).toBeTruthy();
    }
  });

  it('takes the USD figure from priceUsdYear and states the planning rate', async () => {
    const container = await renderSurface();

    for (const plan of PLANS) {
      if (typeof plan.priceUsdYear !== 'number') continue;
      if (plan.priceBasis === 'free') continue;
      const card = planCard(container, plan.id);
      const prefix = plan.priceIsIndicative ? 'from ' : '';
      const expected = `${prefix}US$${new Intl.NumberFormat('en-US').format(plan.priceUsdYear)}/yr`;
      expect(within(card).getByText(expected)).toBeTruthy();
    }

    // The rate is a PLANNING rate and says so.
    expect(container.textContent ?? '').toContain(`₹${USD_PLANNING_RATE_INR}/US$`);
  });

  it('puts the baseline on every tier and on the trial seat', async () => {
    const container = await renderSurface();

    for (const plan of PLANS) {
      const card = planCard(container, plan.id);
      // The baseline is presented as INHERENT, not as something the tier sells.
      expect(within(card).getByText('Included on every tier')).toBeTruthy();
      for (const feature of BASELINE_FEATURES) {
        expect(within(card).getByText(FEATURE_LABELS[feature])).toBeTruthy();
      }
    }

    // The trial seat carries the baseline too.
    expect(screen.getAllByText('Included on every tier').length).toBeGreaterThanOrEqual(PLANS.length);
  });

  it('shows where each capability is delivered', async () => {
    const container = await renderSurface();
    const text = container.textContent ?? '';

    for (const site of Object.values(FEATURE_ENFORCEMENT_SITES)) {
      expect(text).toContain(site);
    }
  });

  it('labels the contract features as delivery-time terms, not request-time gates', async () => {
    const container = await renderSurface();
    const enterprise = PLANS.find((plan) => plan.features.includes('sso'));
    expect(enterprise).toBeDefined();

    const card = planCard(container, enterprise!.id);
    expect(within(card).getByText('Contract terms (delivery-time, not request-time)')).toBeTruthy();
    expect(within(card).getByText(FEATURE_LABELS.sso)).toBeTruthy();
    expect(within(card).getByText(FEATURE_LABELS.onPremise)).toBeTruthy();
  });

  it('presents the trial as the absence of an account, not as a lower tier', async () => {
    const container = await renderSurface();
    const text = container.textContent ?? '';

    expect(text).toContain('Trial — no organisation account');
    expect(text).toContain('not a rung on the ladder');
    expect(text).toContain('absence of an organisation account');

    // The trial section itself carries no price and no purchase line: it is
    // not a rung on the ladder, so it has nothing to buy.
    const heading = screen.getByText('Trial — no organisation account');
    const trialSection = heading.closest('section');
    expect(trialSection).not.toBeNull();
    const trialText = trialSection!.textContent ?? '';
    expect(trialText).not.toContain('Talk to sales');
    expect(trialText).not.toContain('Self-serve');
    expect(trialText).not.toContain('Quote only');
    expect(trialText).not.toMatch(/₹/);
  });

  it('surfaces the training SKU without offering it for purchase', async () => {
    const container = await renderSurface();
    expect(TRAINING_SKU.available).toBe(false);

    expect(within(container).getByText(TRAINING_SKU.name)).toBeTruthy();
    expect(within(container).getByText('Not currently available')).toBeTruthy();
    expect(container.textContent ?? '').toContain('not purchasable');
    // No purchase affordance for a SKU that is not available.
    expect(within(container).queryByRole('button', { name: /buy|purchase|order|checkout/i })).toBeNull();
  });

  it('ships zero dialog semantics and owns only its overlay root (D-43)', async () => {
    const container = await renderSurface();

    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelector('[aria-modal="true"]')).toBeNull();
    expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
  });

  it('closes on the close control', async () => {
    const onClose = vi.fn();
    render(<PricingModal onClose={onClose} />);
    const button = screen.getByRole('button', { name: 'Close plans and pricing' });
    await act(async () => {
      button.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders an annual plan with priceInrYear: null as "Talk to sales", never ₹0/yr', async () => {
    const quoteOnly = {
      ...PLANS.find((p) => p.priceBasis === 'annual')!,
      id: 'quote-only-annual',
      priceInrYear: null,
      priceUsdYear: null,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/commercial/plans')) {
          return new Response(
            JSON.stringify({
              plans: [quoteOnly],
              training: TRAINING_SKU,
              usdPlanningRateInr: USD_PLANNING_RATE_INR,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }),
    );
    const container = await renderSurface();
    const card = planCard(container, 'quote-only-annual');
    expect(within(card).getByText('Talk to sales')).toBeTruthy();
    expect(card.textContent ?? '').not.toContain('₹0');
  });

  it('shows the signed-in seat’s own allowance, not a trial one', async () => {
    // A seat with an account resolves to its plan: the badge names the plan,
    // the seat allowance is the ACCOUNT's, and the trial wording is gone.
    const signedIn = {
      planId: 'university',
      planName: 'University',
      status: 'active',
      trial: false,
      limits: { maxRooms: 25, maxTraineesPerRoom: 16, maxNamedSeats: 25, orgAarVisibilityDays: 365 },
      features: ['scenarioAuthoring', 'aarCertificateExport', 'federatedMl', 'apiAccess', 'auditExport'],
      namedSeatsUsed: 3,
      namedSeatsTotal: 25,
      expiresAt: '2027-01-01T00:00:00.000Z',
      named: true,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/commercial/plans')) {
          return new Response(
            JSON.stringify({ plans: PLANS, training: TRAINING_SKU, usdPlanningRateInr: USD_PLANNING_RATE_INR }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(signedIn), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const container = await renderSurface();

    expect(screen.getByLabelText('Current plan: University')).toBeTruthy();
    expect(container.textContent ?? '').toContain('Named seats: 25 · 3 in use');
    // The trial section is still shown (the trial is what a seat without an
    // account has), but the SEAT block now describes the signed-in seat.
    expect(container.textContent ?? '').toContain('365 days');
  });
});

describe('pricing surface — no self-serve PURCHASE claim (N7)', () => {
  /*
   * N7 (RED FIRST — fails on the shipped "Purchase: Self-serve" row): the
   * contract's `selfServe: true` means "can be bought without talking to
   * sales" (`src/shared/commercial.ts:325-329`), but no checkout UI and no
   * self-service upgrade endpoint exist — the billing path is a verified
   * provider webhook, and the adoption guide's licensing-costs.md says so
   * itself ("There is no self-service upgrade endpoint"). The card therefore
   * must not offer "Self-serve" under a "Purchase" heading. What is true today
   * is self-serve ONBOARDING: an account is created by taking one, and paid
   * tiers arrive through a billing event, not a cart. The row states that.
   */
  it('does not claim a self-serve purchase, and states the truthful onboarding path instead', async () => {
    const container = await renderSurface();
    const text = container.textContent ?? '';

    // The defect: a purchase affordance that does not exist.
    expect(text).not.toMatch(/Purchase/i);
    expect(text).not.toMatch(/Self-serve\s*$/m);
    expect(text).not.toMatch(/Buy now|Checkout|Add to cart/i);
    // The truthful replacement is present on every card.
    for (const plan of PLANS) {
      const cardText = planCard(container, plan.id).textContent ?? '';
      if (plan.selfServe) {
        expect(cardText).toContain('Self-serve onboarding');
        expect(cardText).toContain('ask us for an account');
      } else {
        expect(cardText).toContain('Quote only');
      }
    }
  });
});
