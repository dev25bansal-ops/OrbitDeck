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
npm test               # vitest run (suite counts: repo-root docs/continuous-build/health.json)
npm run test:json      # vitest + JSON reporter into outputs/health/ — feeds tools/generate_health.cjs
npm run test:watch     # vitest in watch mode
npm run test:coverage  # vitest with v8 coverage (CI gate: thresholds from vite.config.ts)
npm run e2e            # Playwright chromium (specs/tests: health.json e2e fields; vite dev server auto-started by config; CI job with 1 retry)
npm run lint           # oxlint
```

To validate the exported satellite LOD models without rebuilding them, run
`node scripts/export-satellite-lod1-glb.mjs` from this directory. This checks
that the default scenes contain triangles and that LOD1 keeps all required
nodes with no more than half of LOD0's triangles. Run the validator's own
regressions with `node --test scripts/export-satellite-lod1-glb.test.mjs`.

The server package lives at `../server` and must be running on
`http://localhost:4000` for live sessions; see the repository root
[`README.md`](../../README.md) and [`docs/installation.md`](../../docs/installation.md)
for setup, environment variables and token minting.

Design: [Flight Test design system](docs/design-system.md) · [surface coverage and browser checks](docs/design-coverage.md).

Further documentation: [`docs/technical-stack.md`](../../docs/technical-stack.md),
[`docs/salient-features.md`](../../docs/salient-features.md),
[`docs/open-source-licenses.md`](../../docs/open-source-licenses.md).
