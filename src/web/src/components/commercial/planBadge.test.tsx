/**
 * PlanBadge — what it says, and what it must never say.
 *
 * THE TWO THINGS THIS PINS
 * ────────────────────────
 *  1. TRIAL IS NOT A DOWNGRADE. A seat with no account reads "Trial" — never
 *     "Limited", never "Free", never a shortfall, and never a "trial tier" of
 *     the catalogue. The badge's own title says why: a trial seat keeps the
 *     platform defaults it has always had.
 *  2. THE COMMERCIAL UNIT IS THE NAMED SEAT. The badge's only number is the
 *     NAMED-SEAT usage. It never shows a ROOM count and never shows a
 *     TRAINEE count — `maxRooms` is an organisation-level concurrency bound
 *     and `maxTraineesPerRoom` is a room's own concurrent safety cap, so
 *     neither is an allowance and neither may be rendered as one. In
 *     particular there is no "N of 16 seats used" meter.
 *
 * The badge is PASSIVE by default: it follows the entitlement cache and does
 * not fetch. When an explicit `entitlements` prop is supplied it renders
 * exactly that and does not subscribe — which is how these cases are driven
 * without a network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { DEFAULT_PLAN_ID, getPlan, type EntitlementSet } from '@shared/commercial';
import { PlanBadge } from './PlanBadge';

/** An entitlement set in the shape the server resolves. */
function seat(over: Partial<EntitlementSet> = {}): EntitlementSet {
  const plan = getPlan(DEFAULT_PLAN_ID)!;
  return {
    planId: DEFAULT_PLAN_ID,
    planName: plan.name,
    status: 'active',
    trial: false,
    limits: { ...plan.limits },
    features: [...plan.features],
    namedSeatsUsed: 3,
    namedSeatsTotal: 25,
    expiresAt: null,
    named: true,
    ...over,
  };
}

afterEach(cleanup);

describe('PlanBadge — the label', () => {
  it('reads the plan name for a seat with an account', () => {
    render(<PlanBadge entitlements={seat({ planId: 'university', planName: 'University' })} />);
    expect(screen.getByLabelText('Current plan: University')).toBeTruthy();
  });

  it('reads "Trial" for a seat with no account — never a downgrade word', () => {
    render(
      <PlanBadge
        entitlements={seat({
          status: 'trial',
          trial: true,
          named: false,
          namedSeatsUsed: 0,
          namedSeatsTotal: null,
        })}
      />,
    );
    const badge = screen.getByLabelText('Current plan: Trial');
    expect(badge).toBeTruthy();
    const text = badge.textContent ?? '';
    expect(text).not.toMatch(/limited|restricted|downgrade|free tier/i);
  });

  it('shows the subscription status when the account is not active', () => {
    render(<PlanBadge entitlements={seat({ status: 'suspended' })} />);
    expect(screen.getByText('suspended')).toBeTruthy();
  });
});

describe('PlanBadge — the number it is allowed to show', () => {
  it('shows the named-seat usage, and nothing else', () => {
    render(<PlanBadge entitlements={seat()} />);
    const badge = screen.getByLabelText(/^Current plan:/);
    const text = badge.textContent ?? '';

    expect(text).toContain('3/25 named seats');
    // No room count, no trainee count, no "N of M seats" meter.
    expect(text).not.toMatch(/\b\d+\s+rooms?\b/i);
    expect(text).not.toMatch(/\b\d+\s+trainees?\b/i);
    expect(text).not.toMatch(/\b\d+\s+of\s+\d+\b/i);
  });

  it('says "seats by contract" when the seat total is unbounded', () => {
    render(<PlanBadge entitlements={seat({ namedSeatsTotal: null })} />);
    expect(screen.getByLabelText(/^Current plan:/).textContent).toContain('seats by contract');
  });

  it('shows no seat number at all for a trial seat', () => {
    render(
      <PlanBadge
        entitlements={seat({
          status: 'trial',
          trial: true,
          named: false,
          namedSeatsUsed: 0,
          namedSeatsTotal: null,
        })}
      />,
    );
    const text = screen.getByLabelText(/^Current plan:/).textContent ?? '';
    expect(text).not.toMatch(/\d/);
  });
});

describe('PlanBadge — the interactive form', () => {
  it('becomes a button with an accessible name when it can be clicked', () => {
    const onClick = vi.fn();
    render(<PlanBadge entitlements={seat()} onClick={onClick} />);
    const button = screen.getByRole('button', { name: /Current plan: .*Open pricing and plans\./ });
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('is a passive pill when there is nothing to click', () => {
    render(<PlanBadge entitlements={seat()} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
