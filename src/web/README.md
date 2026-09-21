# OrbitDeck web client

Browser front end for OrbitDeck, the satellite FDIR rehearsal platform:
Vite + React 19 + React Three Fiber mission-control console, 3D satellite
twin, ML anomaly monitor (onnxruntime-web), CCSDS packet inspector,
campaign runner and after-action review.

## Commands

```bash
npm install            # install dependencies
npm run dev            # Vite dev server on http://localhost:5173
npm run build          # tsc -b && vite build (output in dist/)
npm run preview        # serve the production build locally
npm test               # vitest run — 100 files / 1,730 tests green (verified 2026-09-21)
npm run test:watch     # vitest in watch mode
npm run test:coverage  # vitest with v8 coverage (CI gate: lines 68 / branches 58)
npm run e2e            # Playwright — 10 specs / 15 tests, chromium (vite dev server auto-started by config; CI job with 1 retry)
npm run lint           # oxlint
```

The server package lives at `../server` and must be running on
`http://localhost:4000` for live sessions; see the repository root
[`README.md`](../../README.md) and [`docs/installation.md`](../../docs/installation.md)
for setup, environment variables and token minting.

Further documentation: [`docs/technical-stack.md`](../../docs/technical-stack.md),
[`docs/salient-features.md`](../../docs/salient-features.md),
[`docs/open-source-licenses.md`](../../docs/open-source-licenses.md).
