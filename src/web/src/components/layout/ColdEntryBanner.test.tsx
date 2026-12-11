/**
 * ColdEntryBanner — first real-render suite for the cold `/` front door.
 *
 * WHY THIS FILE EXISTS. The banner is reachable on every cold `/` visit and is
 * the surface most likely to regress when a landing view takes over bare `/`
 * (the banner component stays; App.tsx is what changes). A dead front door —
 * banner gone, control gone, callback miswired, a price claim leaking into
 * first contact — would be invisible to the suite without these pins. (The
 * former sibling suite (tests/unit/coldEntryBanner.test.tsx) has been merged
 * into this file: its visibility/callback basics are subsumed by PINs 1–3,
 * and its two text-level deep-link checks plus the previously untested
 * pilot-report callback survive as PIN 1b and step 7 of PIN 3.)
 *
 *   1. THE GATE. Renders on an empty search, renders NOTHING with any query
 *      param (`?perf=1` harnesses especially) and renders NOTHING once the
 *      dismissal key is set. The positive case is the control for the two
 *      negatives: same helper, same file, so a broken mount cannot pass the
 *      negatives vacuously.
 *   2. THE DISMISSAL CONTRACT. The click must BOTH hide the banner and write
 *      `orbitdeck.coldEntry.dismissed = '1'` — and the written key must be the
 *      one the mount gate reads (proven by a fresh mount after unmount).
 *   3. CALLBACK ISOLATION. Each of the five callbacks fires exactly once from
 *      its own real control, with the right argument — a click that fires two
 *      callbacks is a wiring defect the per-callback count matrix catches.
 *   4. COPY HONESTY. The rendered copy states what the product is, states what
 *      it is NOT ("not a mission control system, and not connected to any real
 *      vehicle"), surfaces the limits statement — and carries no `$` or `%`
 *      claim. The corpus is measured before any negative claim about it.
 *   5. NAV TARGETS. Every view handed to `onNavigate` is one of the views the
 *      component's prop type declares ('mcc' | 'adopt' | 'wall'); the banner
 *      offers exactly 'mcc' and 'adopt' (its two navigation controls).
 *
 * House rules: zero jest-dom matchers, literal fixtures, cleanup after each,
 * localStorage cleared before each — matching AfterActionReviewModal.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ColdEntryBanner, type ColdEntryBannerProps } from './ColdEntryBanner';
import { ModalLayer } from './ModalLayer';
import { HeaderToolMenu } from './ModalChrome';
import type { ModalCtx } from './modalRegistry';
import { openModalId, useModalStore } from '../../state/modalStore';

/** Literal copy of the component's storage key (`ColdEntryBanner.tsx:35`). If
 *  the key is renamed, this suite goes red — a returning operator must never
 *  be re-onboarded, and a silent rename is exactly how that regresses. */
const DISMISS_KEY = 'orbitdeck.coldEntry.dismissed';

/** The views `ColdEntryBannerProps['onNavigate']` declares. 'wall' is in the
 *  prop type but the banner renders no control for it — pinned in PIN 5. */
const DECLARED_VIEWS = ['mcc', 'adopt', 'wall'] as const;

/** jsdom gives every test the same URL; set it explicitly per case. */
function setUrl(search: string): void {
  window.history.replaceState(null, '', `/${search}`);
}

// ── hermetic chunks ────────────────────────────────────────────────────────
// The modal-registry layer pulls the instructor panel eagerly and each visible
// slot's chunk lazily (modalLayerRegistry.test.tsx precedent). Self-contained
// factories keep vi.mock hoisting safe; the banner itself imports none of this.
vi.mock('../../state/twinStore', () => ({
  twinStore: { transport: { onSnapshot: () => () => {} } },
}));
vi.mock('../instructor/InstructorControlPanel', () => ({
  InstructorControlPanel: () => null,
}));
vi.mock('../commercial/PricingModal', () => ({
  PricingModal: () => null,
}));
// N3: the banner must compute its counts from the SAME modules LandingView
// uses, not from copy typed next to the JSX. The 12-entry fixture is
// deliberately different from the shipped 10 so a hardcoded "ten" cannot pass.
vi.mock('../../scenarios/scenarioLibrary', () => ({
  SCENARIO_LIBRARY: Array.from({ length: 12 }, (_, i) => ({ id: `fixture-${i}` })),
}));

/** Minimal ModalCtx — only the fields ModalLayer's paths read. */
const makeCtx = (): ModalCtx => ({ aarRecord: null, clearAarRecord: vi.fn() }) as unknown as ModalCtx;

const noop = () => undefined;

/** Mount with every callback wired (overridable) so a missing prop in a test
 *  body cannot throw for the wrong reason. */
function mount(overrides: Partial<ColdEntryBannerProps> = {}) {
  const props: ColdEntryBannerProps = {
    onNavigate: () => undefined,
    onOpenFmeca: noop,
    onOpenLimits: noop,
    onOpenSampleAar: noop,
    onOpenPricing: noop,
    onOpenPilot: noop,
    ...overrides,
  };
  return render(<ColdEntryBanner {...props} />);
}

/** Whole-render text, whitespace-collapsed — the corpus for copy assertions.
 *  `document.body.textContent` (not a leaf walk) so a claim spliced between
 *  element children cannot hide from the scan. */
const renderedText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

beforeEach(() => {
  window.localStorage.clear();
  setUrl('');
  // The modal store is a module-level singleton shared across suites; reset so
  // one case's open flags cannot leak into the Escape-layering cases below.
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
});

// ─── PIN 1 · the banner renders only on a genuine cold entry ───────────────────
describe('PIN 1 · the banner renders only on a genuine cold entry', () => {
  it('renders on a cold entry (empty search) and states what the product is', () => {
    mount();
    const banner = screen.getByTestId('cold-entry-banner');
    expect(banner).toBeDefined();
    expect(banner.textContent ?? '').toMatch(/rehearses satellite faults/i);
    // The same element is the labelled region a screen reader hears.
    expect(screen.getByRole('region', { name: 'About OrbitDeck' })).toBe(banner);
  });

  it('renders NOTHING when a previous visit dismissed it (localStorage flag set)', () => {
    // The positive case above is this negative's control — same helper, same
    // file. If mounting broke, that test fails and this one is not mistaken
    // for a working suppression.
    window.localStorage.setItem(DISMISS_KEY, '1');
    mount();
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
  });

  it.each(['?perf=1', '?view=mcc', '?view=adopt&section=__limits__'])(
    'renders NOTHING when the URL carries any query parameter (%s)',
    (search) => {
      setUrl(search);
      mount();
      expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
    },
  );
});

// ─── PIN 1b · the doors themselves vanish on a deep link (merged from tests/unit) ──
describe('PIN 1b · no onboarding door leaks onto a deep link (text-level)', () => {
  // Survived from the merged tests/unit suite. PIN 1 asserts the banner
  // container is absent under `?view=mcc`; these two assert the individual
  // doors are absent by their visible text, so a future refactor that renders
  // a stray control outside the gated section still goes red.
  it('does not offer the sample record on a deep link either', () => {
    setUrl('?view=mcc');
    mount();
    expect(screen.queryByText(/worked after-action record/i)).toBeNull();
  });

  it('does not offer pricing on a deep link either', () => {
    setUrl('?view=mcc');
    mount();
    expect(screen.queryByText(/plans & pricing/i)).toBeNull();
  });
});

// ─── PIN 2 · dismissal hides the banner AND persists the key ──────────────────
describe('PIN 2 · dismissal hides the banner AND persists the key', () => {
  it('the dismiss control sets orbitdeck.coldEntry.dismissed and removes the banner', () => {
    const { unmount } = mount();

    // Measured pre-state: the key must be absent BEFORE the click, or the
    // persistence assertion could pass on a value something else wrote.
    expect(window.localStorage.getItem(DISMISS_KEY)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the OrbitDeck introduction' }));

    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
    expect(window.localStorage.getItem(DISMISS_KEY)).toBe('1');

    // The written key is the one the mount gate reads: a fresh mount (what a
    // reload does) stays hidden.
    unmount();
    mount();
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
  });
});

// ─── PIN 3 · each callback fires exactly once from its own real control ──────
describe('PIN 3 · each callback fires exactly once from its own real control', () => {
  it('routes every control to exactly one callback, with the right argument', () => {
    const onNavigate = vi.fn<ColdEntryBannerProps['onNavigate']>();
    const onOpenFmeca = vi.fn();
    const onOpenLimits = vi.fn();
    const onOpenSampleAar = vi.fn();
    const onOpenPricing = vi.fn();
    const onOpenPilot = vi.fn();
    mount({ onNavigate, onOpenFmeca, onOpenLimits, onOpenSampleAar, onOpenPricing, onOpenPilot });

    // Counts in mount order: [navigate, fmeca, limits, sampleAar, pricing, pilot].
    const counts = () =>
      [onNavigate, onOpenFmeca, onOpenLimits, onOpenSampleAar, onOpenPricing, onOpenPilot].map((f) => f.mock.calls.length);

    // 1. "Open the MCC console" -> onNavigate('mcc')
    fireEvent.click(screen.getByRole('button', { name: /open the mcc console/i }));
    expect(counts()).toEqual([1, 0, 0, 0, 0, 0]);
    expect(onNavigate).toHaveBeenLastCalledWith('mcc');

    // 2. "How a team adopts it" -> onNavigate('adopt')
    fireEvent.click(screen.getByRole('button', { name: /how a team adopts it/i }));
    expect(counts()).toEqual([2, 0, 0, 0, 0, 0]);
    expect(onNavigate).toHaveBeenLastCalledWith('adopt');

    // 3. "See a worked after-action record" -> onOpenSampleAar
    fireEvent.click(screen.getByRole('button', { name: /see a worked after-action record/i }));
    expect(counts()).toEqual([2, 0, 0, 1, 0, 0]);

    // 4. "Plans & pricing" -> onOpenPricing
    fireEvent.click(screen.getByRole('button', { name: /plans & pricing/i }));
    expect(counts()).toEqual([2, 0, 0, 1, 1, 0]);

    // 5. "Map your FMECA" -> onOpenFmeca
    fireEvent.click(screen.getByRole('button', { name: /map your fmeca/i }));
    expect(counts()).toEqual([2, 1, 0, 1, 1, 0]);

    // 6. "What it cannot do" -> onOpenLimits
    fireEvent.click(screen.getByRole('button', { name: /what it cannot do/i }));
    expect(counts()).toEqual([2, 1, 1, 1, 1, 0]);

    // 7. "Your pilot report" -> onOpenPilot. Neither predecessor suite clicked
    // this control: the layout suite's count matrix omitted the sixth callback
    // and the tests/unit suite only stubbed it. Pinned here so a dead pilot
    // door cannot ship unnoticed.
    fireEvent.click(screen.getByRole('button', { name: /your pilot report/i }));
    expect(counts()).toEqual([2, 1, 1, 1, 1, 1]);
  });
});

// ─── PIN 9 · the shipped counts are computed, not typed into the copy (N3) ────
describe('PIN 9 · the shipped counts come from the same modules LandingView uses (N3)', () => {
  it('renders the scenario count from SCENARIO_LIBRARY, not a hardcoded word', () => {
    // THE DEFECT THIS PINS. The banner's second paragraph hardcoded "seven
    // fault models, ten scenarios" while the real numbers live in
    // SUPPORTED_FAULT_TYPES and SCENARIO_LIBRARY — the exact imports
    // LandingView computes its own counts from. Adding or removing a scenario
    // (or a fault) silently made the first-contact copy lie.
    //
    // The module is vi.mock'ed above to 12 entries; pre-fix the banner reads
    // "ten" and this assertion fails. Non-vacuity on the other side: a banner
    // that rendered the fixture's count by coincidence would have to contain
    // "12" while the shipped corpus has never had twelve scenarios (the
    // content-drift suite pins the real number at ten).
    mount();
    const text = renderedText();
    expect(text).toContain('12');
    expect(text).not.toMatch(/\bten\b/);
  });
});

// ─── PIN 10 · the start hint says WHERE the control lives (N10) ──────────────
describe('PIN 10 · the start hint names the desk the countdown control lives on (N10)', () => {
  it('the BEGIN COUNTDOWN hint names the FLIGHT desk and its rail', () => {
    // THE DEFECT THIS PINS. The hint said only "press BEGIN COUNTDOWN in the
    // launch sequence", but that control exists solely on the FLIGHT desk —
    // MccWorkspace mounts LaunchSequencer in the "Flight director rail" aside
    // and nowhere else. A visitor who opens the MCC console on GNC/EPS/TTC/…
    // (the default desk persists per session) reads a hint pointing at a
    // control that is not on their screen. Pre-fix this corpus has no "FLIGHT"
    // mention, so the assertion is RED on the shipped copy.
    mount();
    const text = renderedText();
    // Non-vacuity: the hint itself rendered before its destination is asserted.
    expect(text).toMatch(/BEGIN COUNTDOWN/i);
    expect(text).toMatch(/FLIGHT desk/i);
  });
});

// ─── PIN 4 · the copy is honest about what the product is and is not ──────────
describe('PIN 4 · the copy is honest about what the product is and is not', () => {  it('states the product, the negation and the limits — with no price or percentage claim', () => {
    mount();
    const text = renderedText();

    // Measure the corpus first: every claim below (positive or negative) is
    // vacuous over an empty or partial render.
    expect(text.length).toBeGreaterThan(300);
    const lower = text.toLowerCase();

    // What it is, and who it is for.
    expect(lower).toContain('orbitdeck rehearses satellite faults');
    expect(lower).toContain('for the team building the spacecraft, before launch');

    // The negation: it is not a mission control system and not wired to a
    // vehicle.
    expect(lower).toContain('not a mission control system');
    expect(lower).toContain('not connected to any real vehicle');

    // The limits statement in the copy, and the door to the full register.
    expect(lower).toContain('nothing here is flight data');
    expect(screen.getByRole('button', { name: /what it cannot do/i })).toBeDefined();

    // No commercial or precision claim on first contact: the price list is
    // behind a door, not in the copy.
    expect(text).not.toContain('$');
    expect(text).not.toContain('%');
  });
});

// ─── PIN 5 · navigation targets are confined to the declared views ────────────
describe('PIN 5 · navigation targets are confined to the declared views', () => {
  it("every target handed to onNavigate is one of the component's offered views", () => {
    const onNavigate = vi.fn<ColdEntryBannerProps['onNavigate']>();
    mount({ onNavigate });

    // Click every control the banner actually renders (the dismissal control
    // does not navigate and is excluded).
    for (const name of [
      /open the mcc console/i,
      /how a team adopts it/i,
      /see a worked after-action record/i,
      /plans & pricing/i,
      /map your fmeca/i,
      /what it cannot do/i,
    ]) {
      fireEvent.click(screen.getByRole('button', { name }));
    }

    const targets = onNavigate.mock.calls.map((call) => call[0]);
    // Measured first: a scan over zero calls proves nothing.
    expect(targets.length).toBe(2);
    const declared: readonly string[] = DECLARED_VIEWS;
    for (const target of targets) {
      expect(declared).toContain(target);
    }
    // The banner offers exactly these two of the three declared views; 'wall'
    // is in the prop type but has no control here.
    expect([...new Set(targets)].sort()).toEqual(['adopt', 'mcc']);
  });
});

// ─── PIN 7 · caller-owned placement (I2) ─────────────────────────────────────
describe('PIN 7 · the caller decides placement (I2: App owns the contract)', () => {
  it('placement=true renders even with a `?view=` query in the live URL', () => {
    // THE DEFECT THIS PINS: App must render the strip on a visitor's first
    // console entry (its own URL-sync has already written `?view=3d`), which
    // the legacy no-query-at-all gate would suppress forever.
    setUrl('?view=3d');
    mount({ placement: true });
    expect(screen.getByTestId('cold-entry-banner')).toBeDefined();
  });

  it('placement=false renders nothing even on a bare "/"', () => {
    mount({ placement: false });
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
  });

  it('placement never overrides a persisted dismissal', () => {
    window.localStorage.setItem(DISMISS_KEY, '1');
    mount({ placement: true });
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
  });
});

// ─── PIN 6 · Escape layering: the banner yields to an open dialog (I3) ───────
describe('PIN 6 · Escape does not dismiss the banner while a dialog is layered above it', () => {
  it('Escape with a registry modal open closes nothing here and keeps the banner', () => {
    // The scenario: the visitor opened a dialog (e.g. plans & pricing) from the
    // banner, then pressed Escape meaning "close the dialog". Both listeners
    // fire on window; the banner must NOT treat that keypress as its dismissal
    // and persist `dismissed = 1` forever. Before the fix the banner hid and
    // wrote localStorage on ANY Escape — a revisited page lost its onboarding
    // because the visitor closed the pricing dialog.
    openModalId('pricing');
    mount();

    // The banner was visible before the keypress (non-vacuity: a banner that
    // never rendered would pass the "still visible" assertion below silently).
    expect(screen.getByTestId('cold-entry-banner')).toBeDefined();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.getByTestId('cold-entry-banner')).toBeDefined();
    expect(window.localStorage.getItem(DISMISS_KEY)).toBeNull();
  });

  it('Escape with NO modal open still dismisses and persists (the layering gate is not a dead switch)', () => {
    // The positive control for the negative above: same helper, same key,
    // same storage read — without a modal, Escape is genuinely meant for the
    // banner and must keep its old behaviour.
    mount();
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
    expect(window.localStorage.getItem(DISMISS_KEY)).toBe('1');
  });

  it('the gate is read per keypress, not captured at mount (a modal opened mid-session is honoured)', () => {
    mount();
    // Open a modal AFTER the banner mounted — a stale capture of the open map
    // at mount time would still dismiss here.
    openModalId('fmeca');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('cold-entry-banner')).toBeDefined();
    expect(window.localStorage.getItem(DISMISS_KEY)).toBeNull();
  });
});

// ─── PIN 8 · one Escape, one consumer (I12 contract, banner half) ────────────
//
// THE DEFECT THIS PINS. The I3 defence above (isAnyModalOpen) only covers a
// modal that is STILL open when the banner's listener runs. But listener order
// is deterministic and unfavourable: ModalLayer's window listener registers at
// App mount (App.tsx:432 — ModalLayer renders unconditionally) while the
// banner's registers when the strip mounts on first console entry (App.tsx:314).
// So on one Escape: ModalLayer closes the pricing modal and synchronously
// empties the open map, THEN the banner's listener reads isAnyModalOpen() ===
// false and dismisses itself — persisting localStorage forever. A cold visitor
// closes the pricing dialog and loses the onboarding for good.
//
// The contract (I12, now extended): a keypress consumer that ACTED calls
// event.preventDefault(); later listeners skip on event.defaultPrevented.
// ModalLayer must mark the Escape it consumed, and the banner must check the
// mark before acting. isAnyModalOpen stays as the defence for PROGRAMMATIC
// closes that never saw a keypress at all.
describe('PIN 8 · one Escape is consumed once across the real listener stack (I12)', () => {
  /** Render the real ModalLayer (listener at mount, like App) THEN the banner
   *  (listener later, like the console view). */
  function mountLayerThenBanner() {
    const layer = render(<ModalLayer ctx={makeCtx()} />);
    const banner = mount();
    return { layer, banner };
  }

  it('Escape with pricing open closes pricing only: banner stays, storage untouched; second Escape dismisses', () => {
    openModalId('pricing');
    mountLayerThenBanner();
    expect(screen.getByTestId('cold-entry-banner')).toBeDefined();
    expect(useModalStore.getState().open.pricing).toBe(true);

    // ONE Escape. Dispatched on document.body so it travels the real path —
    // document listeners and then window listeners — where the ordering bug
    // lives (fireEvent.keyDown(window) skips document targets entirely).
    const first = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    fireEvent(document.body, first);

    expect(useModalStore.getState().open.pricing, 'the pricing modal did not close').toBeUndefined();
    expect(
      screen.queryByTestId('cold-entry-banner'),
      'the banner ate the Escape that closed the pricing dialog and persisted its dismissal',
    ).not.toBeNull();
    expect(window.localStorage.getItem(DISMISS_KEY), 'dismissal was persisted by a modal-closing Escape').toBeNull();
    // The consumer that acted must have claimed the keypress.
    expect(first.defaultPrevented, 'ModalLayer closed a target without preventDefault — later listeners cannot know').toBe(true);

    // SECOND Escape: nothing is layered above now, so it is genuinely the banner's.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('cold-entry-banner')).toBeNull();
    expect(window.localStorage.getItem(DISMISS_KEY)).toBe('1');
  });

  it('Escape with the Tools menu open closes the menu only (same defaultPrevented check, no second mechanism)', () => {
    mount();
    render(<HeaderToolMenu />);
    expect(screen.getByTestId('cold-entry-banner')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Tools/i }));
    expect(screen.getByRole('menu')).toBeTruthy();
    // The menu focuses its first row on open; a real Escape lands there and
    // bubbles through document (menu handler) to window (banner handler).
    const focused = (document.activeElement ?? document.body) as HTMLElement;

    fireEvent.keyDown(focused, { key: 'Escape' });

    expect(screen.queryByRole('menu'), 'the menu did not close').toBeNull();
    expect(
      screen.queryByTestId('cold-entry-banner'),
      'the banner ate the Escape that closed the Tools menu',
    ).not.toBeNull();
    expect(window.localStorage.getItem(DISMISS_KEY)).toBeNull();
  });
});