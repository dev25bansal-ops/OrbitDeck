import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
const TOOLS = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  root: TOOLS,
  dir: TOOLS,
  resolve: { alias: { '@shared': fileURLToPath(new URL('../../../shared', import.meta.url)) } },
  server: { fs: { allow: ['D:/OrbitDeck'] } },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['ts_parity_dump.test.ts', 'ts_parity_fallback.test.ts'],
    testTimeout: 60_000,
  },
});
