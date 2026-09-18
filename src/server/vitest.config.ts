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
  },
});