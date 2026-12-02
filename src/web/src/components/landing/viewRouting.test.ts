/**
 * resolveInitialView — the initial view contract for App's query string.
 *
 * Split out of App because the defect it guards lives entirely in this pure
 * function: App used to omit `?view=` for BOTH `landing` and `3d`, so the URL
 * after landing → "3D Twin" was bare `/` and a reload fell back to the landing
 * page. The fix is that landing alone omits `view`; every console view,
 * including `3d`, writes it. These cases pin both directions.
 *
 * Literal fixtures: the query strings are written out, not generated.
 */
import { describe, expect, it } from 'vitest';
import {
  resolveInitialView,
  viewParamFor,
  isConsoleView,
  shouldShowColdEntryBanner,
} from './viewRouting';

describe('resolveInitialView', () => {
  it('bare "/" (empty search) is the landing front door', () => {
    expect(resolveInitialView('')).toBe('landing');
  });

  // DOCUMENTED CONTRACT CHANGE (I1): this assertion previously pinned
  // `?utm_source=newsletter` → '3d', which dropped a marketing link's visitor
  // straight into the running cockpit. An unknown/absent view now resolves to
  // the landing front door; only an explicit console `?view=` (or the perf
  // harness's `?perf=1`) leaves it.
  it('a no-`view`, no-`perf` query (utm/analytics) resolves to the landing front door', () => {
    expect(resolveInitialView('?utm_source=newsletter')).toBe('landing');
  });

  it('?perf=1 (no view) is the perf harness 3D destination', () => {
    expect(resolveInitialView('?perf=1')).toBe('3d');
  });

  // R-WEB-6: the shipped adoption guide (connect-your-telemetry.md) and
  // example-cubesat.yaml instruct operators to "open the console with
  // ?profile=<name>". That is an EXPLICIT console intent — the same destination
  // the landing page's "Open the console" CTA reaches ('mcc', App.tsx) — so it
  // must deep-link to the console in one step, not drop the operator on the
  // marketing front door. An operator verifying a per-spacecraft profile.
  it('?profile=<name> (no view) is an explicit console deep link — the G1 verification flow', () => {
    expect(resolveInitialView('?profile=example-cubesat')).toBe('mcc');
  });

  it('a profile deep link survives marketing tags riding along', () => {
    expect(resolveInitialView('?profile=example-cubesat&utm_source=newsletter')).toBe('mcc');
  });

  it('an explicit ?view= still wins over ?profile=', () => {
    expect(resolveInitialView('?view=groundtrack&profile=example-cubesat')).toBe('groundtrack');
  });

  it('the perf harness destination wins over ?profile= (the harness rides ?perf=1)', () => {
    expect(resolveInitialView('?perf=1&profile=example-cubesat')).toBe('3d');
  });

  // The loader's own contract (profileLoader.ts: "empty `?profile=` is an
  // absent request, not an unsafe name") — so an empty profile is not an
  // explicit console intent and resolves like any other helper query.
  it('an empty ?profile= is not an explicit console intent', () => {
    expect(resolveInitialView('?profile=')).toBe('landing');
  });

  it('?view=3d is the 3D console (the landing → 3D deep link)', () => {
    expect(resolveInitialView('?view=3d')).toBe('3d');
  });

  it('?view=landing is accepted so a marketing link resolves to the front door', () => {
    expect(resolveInitialView('?view=landing')).toBe('landing');
  });

  it('?view=mcc resolves to the console workspace', () => {
    expect(resolveInitialView('?view=mcc')).toBe('mcc');
  });

  // DOCUMENTED CONTRACT CHANGE (I1): previously pinned '3d'. A quality override
  // with no view/perf is not a destination — it resolves to landing like any
  // other helper query (the visual-regression harness always sends `?perf=1`
  // alongside it, which still resolves to 3d).
  it('?quality=full (no view) resolves to the landing front door', () => {
    expect(resolveInitialView('?quality=full')).toBe('landing');
  });

  it('the other console deep links resolve to themselves', () => {
    expect(resolveInitialView('?view=groundtrack')).toBe('groundtrack');
    expect(resolveInitialView('?view=wall')).toBe('wall');
    expect(resolveInitialView('?view=adopt')).toBe('adopt');
  });

  it('a leading "?" in the search string is handled', () => {
    expect(resolveInitialView('?view=wall')).toBe('wall');
    expect(resolveInitialView('view=wall')).toBe('wall');
  });
});

describe('viewParamFor — the URL-shaping half of the round-trip', () => {
  it('landing alone writes no view param (bare "/")', () => {
    expect(viewParamFor('landing')).toBe('');
  });

  it('the 3D view WRITES its param (the regression: landing → 3D → reload)', () => {
    expect(viewParamFor('3d')).toBe('3d');
  });

  it('every other console view writes its own name', () => {
    expect(viewParamFor('groundtrack')).toBe('groundtrack');
    expect(viewParamFor('mcc')).toBe('mcc');
    expect(viewParamFor('wall')).toBe('wall');
    expect(viewParamFor('adopt')).toBe('adopt');
  });

  it('round-trips: a written param resolves back to the same view', () => {
    for (const mode of ['3d', 'groundtrack', 'mcc', 'wall', 'adopt'] as const) {
      const qs = `?view=${viewParamFor(mode)}`;
      expect(resolveInitialView(qs)).toBe(mode);
    }
  });
});

// ─── I2 · cold-entry banner placement ─────────────────────────────────────────
// The banner used to key on the URL at its own mount time, so a visitor who
// arrived at bare `/` (now resolving to the landing page, which is itself the
// onboarding) never saw it on the console: App renders the banner while the
// URL already says `?view=mcc`, and the "no query at all" gate hid it. The
// placement contract is now: a session that STARTED at the front door gets the
// strip on its FIRST entry to a console view; a deep link straight to a console
// is a deliberate destination and never gets it.

describe('isConsoleView — the views that carry the onboarding strip (I2)', () => {
  it('3d, groundtrack and mcc are console views', () => {
    expect(isConsoleView('3d')).toBe(true);
    expect(isConsoleView('groundtrack')).toBe(true);
    expect(isConsoleView('mcc')).toBe(true);
  });

  it('landing, wall and adopt are not (landing IS the onboarding; the others are deliberate destinations)', () => {
    expect(isConsoleView('landing')).toBe(false);
    expect(isConsoleView('wall')).toBe(false);
    expect(isConsoleView('adopt')).toBe(false);
  });
});

describe('shouldShowColdEntryBanner — first console entry after the front door (I2)', () => {
  const base = { consoleOnboardingRetired: false } as const;

  it('shows on the first console entry when the session STARTED at the front door', () => {
    // The live URL says ?view=3d by the time App renders the strip (URL sync);
    // the INITIAL search is what decides, and bare `/` resolves to landing.
    expect(
      shouldShowColdEntryBanner({ initialSearch: '', currentView: '3d', ...base }),
    ).toBe(true);
    // The landing page's primary CTA goes to the MCC workspace.
    expect(
      shouldShowColdEntryBanner({ initialSearch: '', currentView: 'mcc', ...base }),
    ).toBe(true);
  });

  it('shows for a marketing link, because I1 resolves unknown queries to the front door', () => {
    expect(
      shouldShowColdEntryBanner({
        initialSearch: '?utm_source=newsletter',
        currentView: 'groundtrack',
        ...base,
      }),
    ).toBe(true);
  });

  it('NEVER shows for a deep link — a deliberate destination gets no onboarding', () => {
    for (const initialSearch of ['?view=mcc', '?view=3d', '?view=groundtrack', '?perf=1']) {
      expect(
        shouldShowColdEntryBanner({ initialSearch, currentView: '3d', ...base }),
        `deep link ${initialSearch} must not carry the strip`,
      ).toBe(false);
    }
  });

  it('NEVER shows for a profile deep link — the G1 verification flow is a destination (R-WEB-6)', () => {
    expect(
      shouldShowColdEntryBanner({
        initialSearch: '?profile=example-cubesat',
        currentView: 'mcc',
        ...base,
      }),
    ).toBe(false);
  });

  it('never shows outside the console views', () => {
    for (const currentView of ['landing', 'wall', 'adopt'] as const) {
      expect(
        shouldShowColdEntryBanner({ initialSearch: '', currentView, ...base }),
        `${currentView} must not carry the strip`,
      ).toBe(false);
    }
  });

  it('stays retired once the user has left the console — it never pops back mid-session', () => {
    expect(
      shouldShowColdEntryBanner({
        initialSearch: '',
        currentView: '3d',
        consoleOnboardingRetired: true,
      }),
    ).toBe(false);
  });
});
