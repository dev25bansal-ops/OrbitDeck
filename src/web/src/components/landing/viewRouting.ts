/**
 * resolveInitialView — the query-string → initial view contract for App.
 *
 * WHY IT LIVES BESIDE THE LANDING PAGE. The landing page is the only view that
 * omits `?view=` from the URL (it is the front door at bare `/`); every console
 * view writes it. That asymmetry is the whole of this contract, so it is owned
 * by the front-door module and unit-tested without mounting App (App's import
 * graph pulls the twin store and a worker transport).
 *
 * THE RULES, in order:
 *  1. An explicit `?view=` in the allowlist wins (`landing`, `groundtrack`,
 *     `mcc`, `wall`, `adopt`). `?view=landing` is accepted so a marketing link
 *     can point at the front door; App's URL-sync then normalises it back to
 *     bare `/` (landing still strips `view`), so the clean URL is preserved
 *     after the first paint without breaking the deep link.
 *  2. Any OTHER explicit `?view=` (e.g. `?view=3d`) means the 3D console.
 *  3. `?perf=1` with no `?view=` is the perf harness's deliberate destination
 *     (perf.spec.ts:102, remount-soak.spec.ts:128) — the 3D dashboard.
 *  4. Truly bare `/` — no query at all — is the landing front door. This
 *     matches ColdEntryBanner's definition of a cold entry.
 *  5. Any OTHER query with no `?view=` (utm/analytics tags on a marketing
 *     link, `?quality=` overrides) is still the front door. A newsletter link
 *     must land a visitor on the landing page, not in the running cockpit;
 *     only an explicit `?view=` (rule 1/2) or the perf harness's `?perf=1`
 *     (rule 3) leaves it. (I1: previously these fell back to `3d`.)
 *
 * REGRESSION THIS PREVENTS: App used to omit `view` for BOTH `landing` and
 * `3d`, so landing → "3D Twin" wrote no query and a reload re-opened the
 * landing page, breaking "a reload re-opens the same screen". With rule 2,
 * entering 3D from the landing page writes `?view=3d` and reload is stable.
 */
export type AppViewMode = 'landing' | '3d' | 'groundtrack' | 'mcc' | 'wall' | 'adopt';

/**
 * The inverse of resolveInitialView for URL SHAPING: which `?view=` value App
 * should write for a given live view. Landing alone writes nothing (it stays
 * bare `/`); every console view — `3d` included — writes its own name.
 *
 * This is the half of the round-trip that regressed. The old code returned ''
 * for both `landing` and `3d`, so landing → "3D Twin" left the URL bare and a
 * reload resolved back to the landing page. Pinned by viewRouting.test.ts.
 */
export function viewParamFor(mode: AppViewMode): string {
  return mode === 'landing' ? '' : mode;
}

/**
 * The console views — the views where the cold-entry onboarding strip belongs
 * on a session's FIRST console entry (I2). `landing` is excluded because the
 * landing page IS the onboarding; `wall` and `adopt` are deliberate
 * destinations that keep their exclusion (a strip under them is noise).
 */
export function isConsoleView(mode: AppViewMode): boolean {
  return mode === '3d' || mode === 'groundtrack' || mode === 'mcc';
}

/**
 * The cold-entry banner's placement contract (I2).
 *
 * THE DEFECT THIS REPLACES. The banner used to decide visibility from
 * `window.location.search` at its own mount time: "no query at all". After the
 * landing page took over bare `/`, that gate could never open on a console
 * view — App's URL-sync writes `?view=` the moment the visitor enters one — so
 * a true cold entry that walked landing → console got no onboarding strip at
 * all, and the embedded pricing/FMECA/pilot doors went with it.
 *
 * THE CONTRACT NOW. The strip shows when BOTH hold:
 *   1. The session STARTED at the front door — the INITIAL search (captured
 *      before URL-sync rewrote it) resolves to `landing`. That covers bare
 *      `/`, `?view=landing`, and marketing links (`?utm_…`, which I1 also
 *      resolves to landing). A deep link straight into a console view
 *      (`?view=mcc`, `?view=3d`, `?perf=1`) is a deliberate destination and
 *      never gets the strip.
 *   2. The live view is a console view, and the strip has not been retired
 *      for this session. Retirement is App's latch: once the visitor leaves
 *      the console views (or the strip is dismissed — the component's own
 *      localStorage flag), it never pops back mid-session. A banner that
 *      reappeared after a detour would be worse than no banner.
 *
 * Pure and unit-tested so the placement cannot silently regress with App
 * (which mounts the twin store + worker transport and is not unit-mounted).
 */
export function shouldShowColdEntryBanner(args: {
  /** `window.location.search` as captured at App mount, before URL-sync. */
  initialSearch: string;
  /** The live view mode. */
  currentView: AppViewMode;
  /** True once this session has left the console views (App's latch). */
  consoleOnboardingRetired: boolean;
}): boolean {
  if (args.consoleOnboardingRetired) return false;
  if (!isConsoleView(args.currentView)) return false;
  return resolveInitialView(args.initialSearch) === 'landing';
}

export function resolveInitialView(search: string): AppViewMode {
  try {
    const params = new URLSearchParams(search);
    const v = params.get('view');
    if (v === 'landing' || v === 'groundtrack' || v === 'mcc' || v === 'wall' || v === 'adopt') {
      return v;
    }
    // Any other explicit view param (e.g. `?view=3d`) means the 3D console.
    if (v !== null) return '3d';
    // A bare `/` with `?perf=1` is the perf harness's deliberate destination.
    if (params.get('perf') === '1') return '3d';
    // Any other query with no explicit view/perf (utm tags, quality overrides)
    // is a marketing/helper link to the front door, not a console deep link.
    return 'landing';
  } catch {
    // Malformed query — the front door (I1: was the historical 3D default,
    // which dropped malformed-link visitors into the running cockpit).
    return 'landing';
  }
}
