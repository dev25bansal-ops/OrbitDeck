/**
 * COLD-ENTRY BANNER — the front door must not eat a deliberate destination.
 *
 * THE CONTRACT THIS PINS.
 *   1. A cold visitor at bare `/` sees the product statement (the gap this
 *      component closes: the cockpit alone never says what OrbitDeck is).
 *   2. A deep link (`?view=mcc`, `?perf=1`, …) NEVER sees it — the banner is
 *      for people with no destination, and the perf/visual harnesses enter at
 *      `?perf=1` where a strip would change the captured frame.
 *   3. Dismissal persists, so a returning operator is not re-onboarded.
 *
 * NON-VACUITY. Assertion 2 fails if `isColdEntry` is loosened to "always true";
 * assertion 3 fails if dismissal is not persisted. Both were written against
 * the shipped implementation, not retrofitted to it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ColdEntryBanner } from '../../src/components/layout/ColdEntryBanner';

/** jsdom gives every test the same URL; set it explicitly per case. */
function setUrl(search: string): void {
  window.history.replaceState(null, '', `/${search}`);
}

describe('ColdEntryBanner', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setUrl('');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('shows the product statement on a cold entry with no query', () => {
    setUrl('');
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    expect(screen.getByTestId('cold-entry-banner')).toBeTruthy();
    expect(screen.getByText(/rehearses satellite faults/i)).toBeTruthy();
  });

  it('DOES NOT SHOW ON A DEEP LINK — a destination is not a cold entry', () => {
    // The perf harness and every e2e visual baseline enter here; a banner in
    // that frame would shift the capture.
    setUrl('?perf=1');
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
  });

  it('does not show for an explicit view deep link', () => {
    setUrl('?view=mcc');
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
  });

  it('PERSISTS DISMISSAL — a returning operator is not re-onboarded', () => {
    setUrl('');
    const { unmount } = render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    fireEvent.click(screen.getByLabelText(/dismiss the orbitdeck introduction/i));
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
    unmount();

    // Remount, as a reload would: the stored flag must suppress it.
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
  });

  it('routes to the console and the adoption guide', () => {
    setUrl('');
    const onNavigate = vi.fn();
    render(<ColdEntryBanner onNavigate={onNavigate} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    fireEvent.click(screen.getByText(/open the mcc console/i));
    expect(onNavigate).toHaveBeenCalledWith('mcc');
    fireEvent.click(screen.getByText(/how a team adopts it/i));
    expect(onNavigate).toHaveBeenCalledWith('adopt');
  });

  it('opens the FMECA intake — the strongest first-contact asset', () => {
    setUrl('');
    const onOpenFmeca = vi.fn();
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={onOpenFmeca} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    fireEvent.click(screen.getByText(/map your fmeca/i));
    expect(onOpenFmeca).toHaveBeenCalledTimes(1);
  });

  /**
   * The limits register is the differentiator for this buyer, not a disclaimer:
   * the research this session recorded (docs/competitive-research-2026-11-29.md)
   * found the builder audience reads build guides and trust registers, and a
   * register that opens "most real anomalies will not map onto seven faults"
   * out-credibles any feature list. It belongs on first contact, not only behind
   * an amber button two clicks into the adoption guide.
   */
  it('surfaces the limits register on first contact', () => {
    setUrl('');
    const onOpenLimits = vi.fn();
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={onOpenLimits} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    fireEvent.click(screen.getByText(/what it cannot do/i));
    expect(onOpenLimits).toHaveBeenCalledTimes(1);
  });

  /**
   * The hint points a visitor at the control that actually starts a run. It
   * names the ON-SCREEN label, not the aria-label: the button's aria-label is
   * "Begin 600-second terminal count" while its visible text is "BEGIN
   * COUNTDOWN", and quoting the aria-label would send someone hunting for words
   * that are not on the screen.
   *
   * Walking the flow on 2026-11-29 also showed the gate is the LAUNCH
   * COUNTDOWN, not scenario selection — picking a scenario leaves the console
   * at PHASE: PRELAUNCH. The companion assertion that the button still carries
   * this label lives in LaunchSequencer's own suite, so this test does not
   * reach into source files (an fs read here would make the file depend on the
   * node environment and break jsdom).
   */
  it('the start hint names the button that actually starts a run', () => {
    setUrl('');
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    const text = screen.getByTestId('cold-entry-banner').textContent ?? '';
    expect(text).toMatch(/BEGIN COUNTDOWN/i);
  });

  /**
   * THE ARTIFACT A BUYER CANNOT OTHERWISE SEE.
   *
   * The AAR is what separates OrbitDeck from every detection tool in the
   * open-source ecosystem, and before this link it was unreachable until a
   * visitor completed a full 600-second countdown plus a fault exercise.
   *
   * Non-vacuity: with the banner link removed, `getByText` throws and this goes
   * RED — the state the product shipped in.
   */
  it('offers the worked after-action record, so the output is visible before a full run', () => {
    setUrl('');
    const onOpenSampleAar = vi.fn();
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={onOpenSampleAar} onOpenPricing={() => {}} onOpenPilot={() => {}} />);

    fireEvent.click(screen.getByText(/worked after-action record/i));
    expect(onOpenSampleAar).toHaveBeenCalledTimes(1);
  });

  it('does not offer the sample record on a deep link either', () => {
    // Consistency with the whole banner: a destination gets no onboarding.
    setUrl('?view=mcc');
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    expect(screen.queryByText(/worked after-action record/i)).toBeNull();
  });

  /**
   * THE PRICE LIST HAD NO DOOR.
   *
   * `PricingModal` was 516 lines with a 380-line test suite of its own, and
   * grepping the tree on 2026-11-29 found NO importer — the modal rendered
   * nowhere in the app. A visitor evaluating OrbitDeck commercially could not
   * see what it costs. This asserts the banner offers the way in.
   *
   * Non-vacuity: with the link removed, getByText throws and this goes RED —
   * the state the product shipped in for the life of the component.
   */
  it('offers plans & pricing, so the price list that existed is reachable', () => {
    setUrl('');
    const onOpenPricing = vi.fn();
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={onOpenPricing} onOpenPilot={() => {}} />);

    fireEvent.click(screen.getByText(/plans & pricing/i));
    expect(onOpenPricing).toHaveBeenCalledTimes(1);
  });

  it('does not offer pricing on a deep link either', () => {
    setUrl('?view=mcc');
    render(<ColdEntryBanner onNavigate={() => {}} onOpenFmeca={() => {}} onOpenLimits={() => {}} onOpenSampleAar={() => {}} onOpenPricing={() => {}} onOpenPilot={() => {}} />);
    expect(screen.queryByText(/plans & pricing/i)).toBeNull();
  });
});
