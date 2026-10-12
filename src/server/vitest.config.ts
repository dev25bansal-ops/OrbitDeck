import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
    testTimeout: 15000,
    // beforeAll imports the full server module; cold-start import measured
    // ~11 s on a loaded machine (transform + dependency graph), which flaked
    // against 15s once. Keep test timeout tight (slowest test ≈ 3.4s) but
    // give module-import hooks real headroom.
    hookTimeout: 60000,
    // The session server starts long-lived external stream polls (NOAA,
    // CelesTrak). Run tests serially via a single fork so port collisions
    // and shared timers can't cross-contaminate cases.
    pool: 'forks',
    fileParallelism: false,
    // W59/P0-3: coverage floors. The server suite had NO gate — the web job
    // enforced lines 68 / branches 58 while this half of the product could
    // regress silently, which is exactly the hole a server refactor would
    // fall through. Measured 2026-10-04 on the committed tree: lines 83.73 %
    // / branches 75.56 % / functions 76.43 % / statements 81.27 %.
    //
    // Floors sit ~3 points below measured rather than ON it: the web floors
    // (68/58 vs measured 68.37/58.98) were set flush to measurement and any
    // harmless branch change trips them. A gate whose first honest edit goes
    // red gets deleted; this one is meant to survive ordinary work while
    // still catching a real regression.
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      // server.ts is the 265 KB monolith — counted, but see the refactor
      // plan (PRIORITY_IMPLEMENTATION_PLAN.md #2): extraction will move its
      // lines between files without changing the total, so no per-file
      // floor is pinned here yet.
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/tests/**',
        '**/*.test.ts',
        '**/coverage/**',
      ],
      thresholds: {
        lines: 80,
        branches: 72,
        functions: 73,
        statements: 78,
      },
    },
  },
});