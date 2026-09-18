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
npm test               # vitest run — 261 unit tests expected green
npm run test:watch     # vitest in watch mode
npm run test:coverage  # vitest with v8 coverage
npm run e2e            # Playwright — 3 specs (installs/starts its own dev server if needed)
npm run lint           # oxlint
```

The server package lives at `../server` and must be running on
`http://localhost:4000` for live sessions; see the repository root
[`README.md`](../../README.md) and [`docs/installation.md`](../../docs/installation.md)
for setup, environment variables and token minting.

Further documentation: [`docs/technical-stack.md`](../../docs/technical-stack.md),
[`docs/salient-features.md`](../../docs/salient-features.md),
[`docs/open-source-licenses.md`](../../docs/open-source-licenses.md).
