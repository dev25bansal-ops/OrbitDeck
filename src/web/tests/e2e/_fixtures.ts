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
];

/** True when candidate is acknowledged, exactly or as a sub-path. */
function isAcknowledged(candidate: string): boolean {
  return ACKNOWLEDGED_UNMOCKED_API_PATHS.some(
    (known) => candidate === known || candidate.startsWith(known + '/'),
  );
}

const REPORT_FILE = process.env.E2E_UNMOCKED_REPORT || '';
const STRICT = process.env.E2E_STRICT_UNMOCKED === '1';

/** Every unmocked /api path observed in this worker, for diagnostics. */
export const OBSERVED_UNMOCKED_API_PATHS = new Set<string>();

export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    const unmockedInTest = new Set<string>();
    await page.route('**/api/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      unmockedInTest.add(pathname);
      OBSERVED_UNMOCKED_API_PATHS.add(pathname);
      if (REPORT_FILE) appendFileSync(REPORT_FILE, pathname + '\n');
      await route.abort('connectionrefused');
    });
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
