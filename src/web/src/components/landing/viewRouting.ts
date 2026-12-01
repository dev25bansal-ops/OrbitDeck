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
 *  5. Anything else (utm/analytics-ish queries with no view/perf) keeps the
 *     historical 3D default.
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
    // Truly bare `/` — no routing query at all — is the front door.
    if (params.toString() === '') return 'landing';
    return '3d';
  } catch {
    // Malformed query — the historical default.
    return '3d';
  }
}
