import { defineConfig, devices } from '@playwright/test';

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
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    // Reuse an already-running vite dev server (dev machines / fleet agents);
    // Playwright starts one itself when nothing listens on the port.
    reuseExistingServer: true,
    timeout: 120 * 1000,
  },
});
