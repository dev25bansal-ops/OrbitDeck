import { defineConfig, devices } from '@playwright/test';

// The unmocked-API guard in tests/e2e/_fixtures.ts is ON by default, so an e2e spec
// that reaches an API route nothing mocks fails instead of logging a silent ECONNREFUSED.
// Set E2E_STRICT_UNMOCKED=0 to downgrade it to a warning while authoring a new spec.
process.env.E2E_STRICT_UNMOCKED = process.env.CI ? '1' : (process.env.E2E_STRICT_UNMOCKED ?? '1');

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // W32: 1 retry in CI — the suite measures real latencies and drives shared sim state,
  // so a single retry absorbs CI load spikes without masking real regressions.
  retries: process.env.CI ? 1 : 0,
  workers: 1, // app has global audio/socket state — one worker only
  // list reporter prints measured latencies (e.g. the G2 inject→alarm budget) to stdout;
  // html report keeps traces/attachments for digests.
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  // Multi-engine projects (chromium/firefox/webkit). workers:1 above is
  // unchanged — the app has global audio/socket state, so suites stay serial
  // per engine; expect ~3x duration at workers:1 vs chromium-only.
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    // K8A-09: reuse an already-running vite dev server on a dev machine, but
    // never in CI — there a stale listener on :5173 would silently serve the
    // run against whatever that process was last serving.
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
  },
});
