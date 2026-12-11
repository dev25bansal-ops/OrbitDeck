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
  // Subpath-portable production build (future HF Spaces/subpath demo): relative
  // asset URLs so dist/ works mounted under any prefix, while root serving is
  // byte-for-byte unaffected ('./assets/...' resolves identically at '/').
  // Vite resolves base './' to './' ONLY for the client build; dev and vitest
  // resolve it to '/', so import.meta.env.BASE_URL stays '/' there and the
  // Playwright dev server on localhost:5173 is unchanged (Vite 8.2.2
  // resolveConfig: `base === "./" ? !isBuild ? "/" : "./"`). Do not "fix" this
  // to '/' or an absolute subpath — relative is the whole point.
  base: './',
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
    // Loopback-only (was host: true / 0.0.0.0): nothing consumes the dev
    // server over the LAN. The Browser preview pane (Claude.exe) and
    // Playwright (baseURL + webServer.url in playwright.config.ts, and
    // `reuseExistingServer` which probes localhost:5173) all connect via
    // localhost; .claude/launch.json pins no host either. Verified
    // 2026-12-10: with host: '127.0.0.1' the app shell and a lazy chunk
    // (Satellite3DViewerR3F.tsx) serve 200 on 127.0.0.1 while the LAN
    // address (172.20.168.188:5173) refuses connections. Note this binds
    // IPv4 loopback only: `localhost` still resolves (to ::1 first on
    // this machine) and Vite/Node happy-eyeballs falls back to 127.0.0.1.
    // HMR over the preview pane's ::1 connection is unaffected.
    // To expose on the LAN for a phone/tablet, override per-run with
    // `vite --host` — do not re-widen the committed default.
    host: '127.0.0.1',
    fs: {
      // M-11 (scoped): the only outside-root reads are the shared package
      // (src/shared, via the @shared alias above), the archival scenario
      // templates (src/scenarios, globbed by loader.test.ts), and the
      // MLAnomalyMonitorModal import of src/models/ml/mlMetadataHonesty.
      // The old allow list climbed five levels to the repo root, exposing
      // every file in the checkout to ?raw / fs serving; these three
      // directories are the actual vault-equivalent needs. (host is
      // loopback-only — see the server.host comment above.)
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
  // Corrected 2026-12-10 against npm/jsDelivr metadata (7.1.0 installed /
  // 7.2.0 latest): there is NO UMD build — the package is ESM-only
  // ("type": "module", ESM WASM wrappers). The ESM entry is 782B (7.1.0) /
  // 834B (7.2.0) and is only a re-export barrel; the imported JS behind it
  // is ≈167KB unminified. The WASM payloads are lazily dynamic-imported and
  // not paid by the pure-JS path: base WASM ≈127KB single-thread, pthreads
  // WASM ≈285KB. What remains true of the original rationale: the ESM entry
  // exists, the WASM payloads lazy-load, and excluding prevents Vite from
  // pulling the package into optimizeDeps (and avoids the "node:module" /
  // "node:worker_threads" externalize warnings in the build log); together
  // with `worker: { format: 'es' }` above this is the correct ESM posture.
  // The exclude is in ACTIVE use: src/sim/orbitPropagator.ts imports
  // satellite.js.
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
    // W59/ISS-22 (2026-09-18): raise the per-test budget from vitest's 5 s default.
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
    // budget and never the subject.
    //
    // 2026-12-10 retightening (was 20 s): per-test durations measured from the
    // JSON reporter across src/components/mcc under load: p50 0.13 s, p99
    // 2.7 s, max 8.5 s (MissionTimeline.component cold-frame regression —
    // 4.8 s isolated, transiently 8.5 s when sibling agents saturate the box).
    // Every documented casualty above passes at 10 s (branchSimulator's
    // eclipse case measured 3.4 s under load; tsCppParity's slowest test
    // 1.4 s). 10 s testTimeout now sits above the measured loaded max while
    // still turning a genuine hang red well before the 15-minute CI limit.
    // 5 s was tried first and is NOT safe: the slowest measured test exceeds
    // it under load (8.5 s > 5 s), independent of any assertion.
    //
    // KNOWN RESIDUAL at 10 s (2026-12-10, named not chased): under sustained
    // multi-agent box saturation, src/sim/fallbackOrbitModel.test.ts:155
    // ('longitude stays inside [0, 360)...', 20k ticks with a per-tick expect)
    // measured 11.3 s and timed out at 10 s, vs 2.9 s at 20 s in the same
    // session; and the twinStore.boot / twinStoreHooks.stability beforeEach
    // dynamic-import hooks transiently exceeded 10 s under the same load
    // (both pass in ~3-7 s batches). Its sibling 20k-tick test at :142
    // already carries an explicit 60 s for exactly this class.
    // :155 now carries its own explicit 60 s per-test budget (same sibling
    // class; 11.3 s saturated worst), so it no longer relies on the blanket.
    // The suite's own per-file timeouts (60-90 s in
    // fallbackOrbitModel) are untouched by this change.
    //
    // This is a load budget, deliberately not a per-file pile of overrides: the
    // alternative — patching each file as it fails — is how a suite ends up with
    // arbitrary numbers nobody can justify. Tests that legitimately exceed
    // 10 s of simulation keep explicit per-test timeouts (e.g.
    // src/sim/fallbackOrbitModel.test.ts at 60–90 s).
    testTimeout: 10_000,
    // Hook budget (separate from testTimeout; vitest defaults it to 10 s). The
    // W59 stability audit's beforeEach dynamically imports the whole store
    // graph through the mocked react facade (twinStoreHooks.stability.test.tsx
    // :97-103) — measured 2026-12-10: clears at 10 s under load, TIMES OUT at
    // 5 s. The old comment's "exceeds 10 s under cold cache" was not
    // reproducible today, but 5 s provably is too small, and a hook timeout
    // fails the whole file before any assertion runs. 10 s is therefore both
    // the measured floor and vitest's default; the 20 s raise is withdrawn.
    hookTimeout: 10_000,
    coverage: {
      provider: 'v8',
      // Task #21 (Wave 40): 'json-summary' lets tools/generate_health.cjs read
      // real measured coverage into docs/continuous-build/health.json — prose
      // docs link that file instead of restating numbers that then rot.
      reporter: ['text', 'html', 'json-summary'],
      reportOnFailure: true,
      // Complete denominator (reviewer finding): without `include`, Vitest
      // 4.1.11 counts only files LOADED during the run — a source file no
      // suite exercises end-to-end (e.g. src/App.tsx: 8.69% lines, 10/115,
      // measured in the last full run) is invisible at 0% instead of
      // failing the gate. `include` makes every src/ file count, loaded or
      // not; `exclude` drops test suites, type-only declarations, and
      // tests/** — loaded helpers there match `src/` via Vitest's
      // contains-match and would otherwise enter the denominator.
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts', '**/tests/**'],
      // D-14: thresholds are a REAL CI gate now (web job runs test:coverage).
      // Measured 2026-09-21: lines 68.37 % / branches 58.98 % — the aspirational
      // 70/60 never passed, so the floor is set just below measured; any
      // regression below it fails CI instead of silently drifting.
      //
      // Per-directory floors (2026-12-10): the global gate alone lets a
      // critical directory rot while the aggregate stays green, so sim/,
      // state/ and services/ each carry their own aggregate floor (Vitest
      // evaluates glob keys over the matching files' combined coverage; the
      // top-level lines/branches remain the all-files gate on top). sim/ and
      // state/ floors sit ~3 points below the values measured 2026-12-10 by a
      // coverage run scoped to the three directories (thresholds zeroed for
      // the measurement): sim/ lines 83.45 % / branches 71.28 % → 80/68,
      // state/ 86.87 % / 76.08 % → 84/73.
      //
      // services/ 80/65 (was 48/33): the old floor was a colocated-only
      // artifact — measured 2026-12-10 over a scoped run it read 51.30 %
      // lines / 36.41 % branches, but that scope excluded the tests/unit
      // suites that exercise most service modules. Targeted union runs
      // (tests/unit + colocated suites) weight services at ≈85.8 % lines /
      // 72.2 % branches (lower bounds), consistent with the Dec 2 full-run
      // global 87.97/77.76 in docs/continuous-build/health.json — and
      // aarPersist.ts coverage landed after that measurement, raising the
      // true figure further. So 48/33 passed by ~38 points and guarded
      // nothing. Do NOT "fix" this back down from a colocated-only scoped
      // run; the union number is the real one. 80/65 keeps honest headroom
      // below measured reality (~6–7 pts, wider than sim/'s ~3 because the
      // composition of the union — which suites run in CI — is the thing
      // that can shift): the floor catches regression, it must not flake on
      // suite composition. Raise it only when a fresh full-run measurement
      // clears the new number; a floor above measured reality is a broken
      // gate, not a goal.
      thresholds: {
        lines: 68,
        branches: 58,
        'src/sim/**': { lines: 80, branches: 68 },
        'src/state/**': { lines: 84, branches: 73 },
        'src/services/**': { lines: 80, branches: 65 },
      },
    },
  },
})
