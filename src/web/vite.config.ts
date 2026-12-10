// K8A-10: vitest/config's defineConfig types the 'test' block, so a typo inside it
// is a tsc error. vite's defineConfig has no such key, which is why this file used
// to be cast 'as any' and nothing in the build/test config was ever checked.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
// `.js` extension is required: tsconfig.node.json uses moduleResolution nodenext.
import { perf01VendorDynamicImport } from './scripts/vite-plugin-perf01-vendor-dynamic-import.js'


// https://vite.dev/config/
export default defineConfig({
  // ENH-10: the shared twin-event contract package (src/shared) is imported by
  // both the web app and the server; alias it so bundler + vitest resolution
  // works uniformly from any depth (server consumes it via relative path).
  // INF-02: fileURLToPath with import.meta.url replaces legacy __dirname,
  // eliminating Vite configLoader 'native' deprecation warnings cleanly.
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    // PERF-01 (W60): strip @pmndrs/xr's ONE dynamic import (the WebXR
    // emulator) so rolldown no longer picks three-vendor as the home for Vite's
    // shared preload helper — which was making the eager entry statically
    // import three for a ~50-byte symbol. The emulator is unreachable here
    // (`emulate: false` in Satellite3DViewerR3F.tsx); see the plugin header.
    perf01VendorDynamicImport(),
  ],
  server: {
    port: 5173,
    // A15/D01: fail fast when 5173 is taken instead of silently drifting to
    // 5174 — the Playwright webServer (reuseExistingServer) and baseURL pin 5173.
    strictPort: true,
    host: true,
    fs: {
      // M-11 (scoped): the only outside-root reads are the shared package
      // (src/shared, via the @shared alias above), the archival scenario
      // templates (src/scenarios, globbed by loader.test.ts), and the
      // MLAnomalyMonitorModal import of src/models/ml/mlMetadataHonesty.
      // The old allow list climbed five levels to the repo root, exposing
      // every file in the checkout to ?raw / fs serving; these three
      // directories are the actual vault-equivalent needs. host stays true
      // (the Browser preview pane binds the dev server on the LAN address).
      //
      // The '.' entry is load-bearing: an explicit allow list REPLACES
      // Vite's default (root + workspace roots), it does not extend it.
      // Without the web root listed, every top-level source module — the
      // entry included, and every lazy chunk behind it — 403s in dev
      // ("outside of Vite serving allow list"). Tests and the production
      // build never enforce fs.allow, so only a live dev-server check
      // catches this.
      allow: [
        fileURLToPath(new URL('.', import.meta.url)),
        fileURLToPath(new URL('../shared', import.meta.url)),
        fileURLToPath(new URL('../scenarios', import.meta.url)),
        fileURLToPath(new URL('../../models/ml', import.meta.url)),
      ],
    },
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
      // ENH-07: the room socket (socket.io) talks to window.location.origin —
      // forward it (with WebSocket upgrade) to the session gateway.
      '/socket.io': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        ws: true,
      },
      '/.well-known': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  worker: { format: 'es' },
  build: {
    // 'es2022' (was 'esnext'): every evergreen browser supports ES2022;
    // 'esnext' promised no floor at all, so a syntax slip would ship
    // silently to older engines. No browserslist rework (out of scope).
    target: 'es2022',
    // PERF-01 triage: three-vendor (~1.1 MB) is deliberately >500 KB and lazy-only
    // (React.lazy 3D viewer); LineChart (~350 KB) and jspdf (~400 KB) are also
    // lazy-only dynamic chunks. Keeping the default 500 KB warning would train
    // readers to ignore it. 1,200 KB keeps three-vendor from warning while still
    // firing on any chunk that outgrows it (e.g. a future xr-vendor leak).
    chunkSizeWarningLimit: 1200,
    // WEB-P1 / PERF-01 (2026-09-13): vendor code-splitting. The eager entry had grown
    // because heavy vendors and app code shared it. The split:
    //   - react-vendor: react + react-dom + scheduler + zustand (+ use-sync-external-
    //     store). Matched FIRST so the React core — shared by the entry, recharts, and
    //     @react-three/fiber — lands here rather than being absorbed into a heavier
    //     vendor chunk. Including zustand matters: it was previously co-located into
    //     three-vendor, so the eager telemetryStore pulled all ~970 KB of three just to
    //     get zustand's store factory. Carving it out keeps the entry off three-vendor.
    //   - three-vendor: three + three-stdlib + @react-three/*. Reached only via the
    //     React.lazy 3D viewer, so it stays off the first-paint path.
    //   - recharts and jspdf/html2canvas are deliberately NOT named: they are reached
    //     only via React.lazy, so rolldown already isolates them into dynamic chunks.
    //     Naming them instead forced rolldown to co-locate the shared dynamic-import
    //     preload helper INSIDE those vendor chunks, which made the eager entry STATICALLY
    //     import the ~600 KB pdf + ~395 KB charts chunks just to grab a ~50-byte helper.
    //     Leaving them unnamed is what keeps charts/pdf/three off the critical path.
    //   - ml (onnxruntime-web) is intentionally NOT named: it is dynamically imported
    //     inside the inference worker, so ORT already lands in its own lazy chunk
    //     (ort.bundle.min-*.js, ~405 KB) and a named group would only rename it.
    // The CI "preload-set gate" enforces the invariant: no heavy vendor chunk may be in
    // the entry's static-import closure (a chunk-size cap would not catch this leak).
    // Vite 8 is rolldown-based: `rolldownOptions` is the supported spelling of the
    // classic `rollupOptions.output.manualChunks` API.
    rolldownOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|zustand|use-sync-external-store)[\\/]/.test(id)) return 'react-vendor';
          if (/[\\/]node_modules[\\/](three|three-stdlib|@react-three[\\/][^\\/]+)[\\/]/.test(id)) return 'three-vendor';
          // PERF-01 (2026-09-13): NO named chunks for recharts or jspdf/html2canvas.
          // Both are reached ONLY via React.lazy (TelemetryDashboard, MissionDebriefModal,
          // MissionTheaterModal, QualificationCertificateModal), so rolldown already places
          // them in their own dynamic chunks. Naming them forced rolldown to co-locate the
          // shared dynamic-import preload helper INSIDE those vendor chunks, which made the
          // eager entry STATICALLY import the 600 KB pdf + 395 KB charts chunks just to grab
          // a ~50-byte helper. Omitting the groups keeps the helper in a shared chunk and
          // keeps charts/pdf off the critical path (the CI preload-set gate enforces this).
          return undefined;
        },
      },
    },
  },
  // L-2 fix: document why satellite.js is excluded from pre-bundle
  // satellite.js ships 200KB UMD (base-release/index.js + pthreads-release) vs 3.1KB ESM entry.
  // Excluding prevents Vite from pulling WASM/pthreads UMD into optimizeDeps, keeps treeshakable ESM path
  // and avoids "node:module"/"node:worker_threads" externalize warnings (see vite build log).
  optimizeDeps: { exclude: ['satellite.js'] },
  // @ts-ignore — vitest `test` prop extends Vite UserConfig at runtime (needs vitest/config types)
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    // M02 (2026-09-18): also collect module-colocated tests under src/
    // (fleet MCC packages place their suites next to the module they test,
    // e.g. src/state/missionClock.test.ts). Additive — tests/unit is unchanged.
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    // W59/ISS-22: raise the per-test budget from vitest's 5 s default.
    //
    // Observed, reproducibly: running this suite alongside the server suite (the
    // way a developer runs both, and the way a loaded CI runner does) stretched a
    // 34 s run to 85 s, and several tests then failed on TIMEOUT rather than on
    // anything they assert. The specific casualties were all LOAD, not logic:
    //
    //   src/state/twinStore.boot.test.ts  — awaits a dynamic import of twinStore
    //   src/components/ai/AICoPilotModal.test.tsx — 1.6 s baseline
    //   tests/unit/branchSimulator.test.ts — 2.3 s baseline
    //   tests/unit/tsCppParity.test.ts     — builds the 1000-step vector twice
    //
    // None of those assertions is wall-clock dependent — they check hashes,
    // finiteness, log output and physics values — so a timeout here is always the
    // budget and never the subject. 20 s is ~10x the slowest baseline measured
    // (2.3 s) while still turning a genuine hang red well before the 15-minute
    // CI job limit.
    //
    // This is a load budget, deliberately not a per-file pile of overrides: the
    // alternative — patching each file as it fails — is how a suite ends up with
    // arbitrary numbers nobody can justify.
    testTimeout: 20_000,
    // Same load sensitivity applies to beforeEach/afterEach (hookTimeout is a
    // SEPARATE budget from testTimeout; vitest defaults it to 10 s). The W59
    // stability audit's beforeEach dynamically imports the whole store graph
    // through the mocked react facade, which under a cold transform cache or a
    // loaded CI runner exceeds 10 s and fails the file on TIMEOUT, not logic.
    // Raising it to the same 20 s as testTimeout keeps a genuine hang red well
    // before the 15-minute CI limit while ignoring load, not assertions.
    hookTimeout: 20_000,
    coverage: {
      provider: 'v8',
      // Task #21 (Wave 40): 'json-summary' lets tools/generate_health.cjs read
      // real measured coverage into docs/continuous-build/health.json — prose
      // docs link that file instead of restating numbers that then rot.
      reporter: ['text', 'html', 'json-summary'],
      // D-14: thresholds are a REAL CI gate now (web job runs test:coverage).
      // Measured 2026-09-21: lines 68.37 % / branches 58.98 % — the aspirational
      // 70/60 never passed, so the floor is set just below measured; any
      // regression below it fails CI instead of silently drifting.
      thresholds: { lines: 68, branches: 58 },
    },
  },
})
