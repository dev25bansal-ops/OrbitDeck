import { appendFileSync } from 'node:fs';
import { test as base, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/**
 * Shared page fixture for the whole tests/e2e tier.
 * 
 * See outputs/audit-2026-09-30/reports/I-tests/report-e2e-executable.md.
 * 
 * playwright.config.ts starts vite ONLY. Vite proxies /api and /socket.io to
 * http://localhost:4000 and no gateway listens there during an e2e run, so every API
 * request the app makes dies with ECONNREFUSED. That failure was silent: a spec whose
 * fixture could never be satisfied still type-checked and no gate executed it.
 * 
 * This fixture installs a catch-all page.route BEFORE the test body runs. Playwright
 * matches routes in reverse registration order, so a spec own page.route (registered
 * later, in the body) still wins; this one is the fallback of last resort. It aborts
 * with connectionrefused so browser-side behaviour is identical to the ECONNREFUSED
 * it replaces, and it RECORDS the path. A recorded path that is not in
 * ACKNOWLEDGED_UNMOCKED_API_PATHS fails the test when E2E_STRICT_UNMOCKED=1, which is
 * what turns a missing mock from a silent ECONNREFUSED into a red test.
 */

/**
 * API paths this tier is KNOWN to request with no mock, because the gateway is
 * deliberately absent. An entry also covers sub-paths.
 * 
 * Extend this list only when the absent API is the behaviour under test. Everything
 * else must be mocked inside the spec.
 */
export const ACKNOWLEDGED_UNMOCKED_API_PATHS: readonly string[] = [
  '/api/auth/token',
  '/api/scenarios/packs',
  '/api/spaceweather',
  '/api/streams/live',
  // W59/ISS-04: App.tsx now calls refreshDatasetPresence() once at boot, which
  // hits /api/telemetry/datasets to distinguish "datasets not installed" from
  // "backend unreachable" (see telemetryStore.refreshDatasetPresence — it keys
  // on `presence.probed`, which is exactly the absent-gateway case). The absent
  // API IS the behaviour under test here, and this suite runs with no gateway
  // on :4000 by design, so the request can never be satisfied. Mocking it would
  // hide the very fallback this path exists to exercise.
  '/api/telemetry/datasets',
  // Room-socket chrome is the behaviour under test in web-redesign: the
  // multiplayer tool must open/close and restore focus with no gateway
  // listening, so the /socket.io attempt is acknowledged explicitly here
  // instead of being invisible to the guard.
  '/socket.io',
  // Same explicit acknowledgement for /.well-known/** discovery probes,
  // recorded by the same catch-all pattern below.
  '/.well-known',
];

/** True when candidate is acknowledged, exactly or as a sub-path. */
function isAcknowledged(candidate: string): boolean {
  return ACKNOWLEDGED_UNMOCKED_API_PATHS.some(
    (known) => candidate === known || candidate.startsWith(known + '/'),
  );
}

const REPORT_FILE = process.env.E2E_UNMOCKED_REPORT || '';
// CI tightening: E2E_STRICT_UNMOCKED defaults ON via playwright.config.ts
// (?? '1'), but a workflow could still set it to 0 and downgrade every
// unmocked-API failure to a warning in CI. That downgrade is never
// effective when CI is set: strictness is forced on in CI, and a
// downgrade request is logged with a greppable marker at collection.
// Locally, E2E_STRICT_UNMOCKED=0 still downgrades while authoring a spec.
const STRICT_REQUESTED = process.env.E2E_STRICT_UNMOCKED === '1';
const STRICT = STRICT_REQUESTED || !!process.env.CI;
if (!STRICT_REQUESTED && process.env.CI) {
  console.log(
    'ORBITDECK_E2E_STRICT_REFUSED_IN_CI E2E_STRICT_UNMOCKED!=1 is not effective when ' +
      'CI is set: unmocked-API failures stay strict in CI.'
  );
}

/** Every unmocked /api path observed in this worker, for diagnostics. */
export const OBSERVED_UNMOCKED_API_PATHS = new Set<string>();

export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    const unmockedInTest = new Set<string>();
    const recordUnmocked = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
      const pathname = new URL(route.request().url()).pathname;
      unmockedInTest.add(pathname);
      OBSERVED_UNMOCKED_API_PATHS.add(pathname);
      if (REPORT_FILE) appendFileSync(REPORT_FILE, pathname + '\n');
      await route.abort('connectionrefused');
    };
    await page.route('**/api/**', recordUnmocked);
    await page.route('**/socket.io/**', recordUnmocked);
    await page.route('**/.well-known/**', recordUnmocked);
    // W59/ISS-21: `react-hooks(rules-of-hooks)` fired on this line and made
    // `oxlint` exit 1 — which meant the CI lint step was RED on a clean
    // checkout, for a construct that is correct.
    //
    // `use(page)` is React's `use()` API, called here inside a Playwright
    // fixture. It is genuinely not a hook call in a component or a custom
    // hook — it is Playwright's own await-the-page helper, whose name merely
    // collides with React's. The rule cannot tell the difference, and the two
    // must not be conflated: this file is not a React module at all.
    //
    // Suppressed narrowly (this line only) with the reason recorded, rather
    // than by renaming `use` to dodge the pattern — renaming would hide the
    // fact that this is Playwright's API and would break if it ever were React's.
    // oxlint-disable-next-line react-hooks/rules-of-hooks
    await use(page);
    const unacknowledged = [...unmockedInTest].filter((x) => !isAcknowledged(x)).sort();
    if (unacknowledged.length === 0) return;
    const msg =
      'E2E-UNMOCKED-API: unmocked API routes reached: ' +
      unacknowledged.join(', ') +
      '. vite serves /api but no gateway listens on :4000, so these can never be ' +
      'satisfied. Mock the route in the spec, or add the path to ' +
      'ACKNOWLEDGED_UNMOCKED_API_PATHS in tests/e2e/_fixtures.ts when the absent' +
      'API is the behaviour under test.';
    if (STRICT) throw new Error(msg);
    console.warn('[e2e] ' + msg);
  },
});

export { expect };
export type { Locator, Page };
