# OrbitDeck — Open-Source Licences and Data Attribution

Licence fields are read from the installed packages' `package.json` files
(`src/web/node_modules/`, `src/server/node_modules/`). Versions match the
lockfiles at the time of writing.

## Significant direct dependencies

| Package | Version (installed) | Licence | Repository |
|---|---|---|---|
| react | 19.2.8 | MIT | https://github.com/facebook/react |
| react-dom | 19.2.8 | MIT | https://github.com/facebook/react |
| three | 0.185.1 | MIT | https://github.com/mrdoob/three.js |
| @react-three/fiber | 9.7.0 | MIT | https://github.com/pmndrs/react-three-fiber |
| @react-three/drei | 10.7.8 | MIT | https://github.com/pmndrs/drei |
| onnxruntime-web | 1.29.0 | MIT | https://github.com/microsoft/onnxruntime |
| zustand | 5.0.15 | MIT | https://github.com/pmndrs/zustand |
| satellite.js | 7.1.0 | MIT | https://github.com/shashwatak/satellite-js |
| recharts | 3.10.1 | MIT | https://github.com/recharts/recharts |
| jspdf | 4.2.1 | MIT | https://github.com/parallax/jsPDF |
| yaml | 2.9.0 | ISC | https://github.com/eemeli/yaml |
| socket.io-client | 4.8.3 | MIT | https://github.com/socketio/socket.io |
| socket.io (server) | 4.8.3 | MIT | https://github.com/socketio/socket.io |
| express | 4.22.3 | MIT | https://github.com/expressjs/express |
| zod | 4.4.3 | MIT | https://github.com/colinhacks/zod |
| jsonwebtoken | 9.0.3 | MIT | https://github.com/auth0/node-jsonwebtoken |
| cors | 2.8.6 | MIT | https://github.com/expressjs/cors |
| helmet | 8.3.0 | MIT | https://github.com/helmetjs/helmet |
| express-rate-limit | 8.6.2 | MIT | https://github.com/express-rate-limit/express-rate-limit |
| ioredis | 5.11.1 | MIT | https://github.com/redis/ioredis |
| pg | 8.23.0 | MIT | https://github.com/brianc/node-postgres |
| csv-parse | 7.0.2 | MIT | https://github.com/adaltas/node-csv |
| pino | 10.3.1 | MIT | https://github.com/pinojs/pino |
| dotenv | 16.6.1 | BSD-2-Clause | https://github.com/motdotla/dotenv |
| lucide-react | 1.34.0 | ISC | https://github.com/lucide-icons/lucide |
| tailwindcss | 4.3.3 | MIT | https://github.com/tailwindlabs/tailwindcss |
| vite | 8.2.2 | MIT | https://github.com/vitejs/vite |
| vitest | 4.1.11 | MIT | https://github.com/vitest-dev/vitest |
| typescript | 6.0.3 (web) / 5.9.3 (server) | Apache-2.0 | https://github.com/microsoft/TypeScript |
| playwright / @playwright/test | 1.62.1 | Apache-2.0 | https://github.com/microsoft/playwright |

Build-time and utility packages not listed above (clsx, tailwind-merge,
canvas-confetti, tsx, supertest, msw, testing-library, etc.) are MIT or ISC;
their `license` fields can be inspected the same way.

## Python ML stack (`src/models/ml`)

| Package | Licence | Notes |
|---|---|---|
| scikit-learn | BSD-3-Clause | IsolationForest detectors, metrics, StandardScaler pipeline. |
| numpy | BSD-3-Clause | Featurisation over channel arrays. |
| pandas | BSD-3-Clause | Dataset loading and windowing. |
| joblib | BSD-3-Clause | Model persistence. |
| skl2onnx | Apache-2.0 | sklearn → ONNX conversion for browser inference. |
| onnxruntime | Apache-2.0 (MIT for onnxruntime-web on the client) | Parity checking of converted graphs. |

## C++ twin (`src/models/twin`)

First-party code (no third-party runtime dependencies); built with CMake and
tested with CTest, which are Apache-2.0/BSD licensed tooling and not
redistributed in the product.

## Datasets

| Dataset | Licence | Attribution |
|---|---|---|
| OPSSAT-AD | CC BY 4.0 | OPSSAT-AD telemetry dataset, ESA OPS-SAT anomaly-detection benchmark, Zenodo, DOI [10.5281/zenodo.15108715](https://doi.org/10.5281/zenodo.15108715). Contains data from the OPSSAT-AD dataset (CC BY 4.0). |
| NASA Telemanom (SMAP/MSL benchmark data and code) | Apache-2.0 (code) | Hundman, K., Constantinou, V., Laporte, M., Colwell, I., Söderström, T. (2018). "Detecting Spacecraft Anomalies Using LSTMs and Nonparametric Dynamic Thresholding." Proceedings of the 24th ACM SIGKDD International Conference on Knowledge Discovery & Data Mining. Code: https://github.com/khundman/telemanom (NASA/JPL, Apache-2.0). |
| ESA-ADB | No licence declared | ESA Anomaly Detection Benchmark, Zenodo records [12528696](https://zenodo.org/records/12528696) / [15237121](https://zenodo.org/records/15237121) (Airbus / KP Labs / ESA A2I). Publicly available research benchmark; no licence field on either Zenodo record — attribute as "ESA Anomaly Dataset" and do not describe as open data (see `datasets/LICENSE_NOTE.md`). |

Space-weather context (Kp index, GOES X-ray flux, solar wind, F10.7) is fetched
at runtime from the public NOAA Space Weather Prediction Center feeds
(services.swpc.noaa.gov) and is not redistributed in this repository.

Dataset licence triage notes, including the reason only the three datasets above
are used in the product, are recorded in `datasets/LICENSE_NOTE.md`. Specifically,
optical imagery tiles from ESA Kelvins ("The OPS-SAT case") carry an unresolved
CC BY-NC-SA 4.0 non-commercial licence conflict and are strictly excluded from
commercial use in this product. Only verified CC BY 4.0 telemetry is consumed.

## Fonts (self-hosted in `src/web/public/fonts/`)

| Typeface | Licence | Source |
|---|---|---|
| Space Grotesk | SIL Open Font License 1.1 | `@fontsource-variable/space-grotesk` 5.2.5 (`space-grotesk-latin-wght-normal.woff2`) |
| Plus Jakarta Sans | SIL Open Font License 1.1 | `@fontsource-variable/plus-jakarta-sans` 5.2.5 (`plus-jakarta-sans-latin-wght-normal.woff2`) |
| JetBrains Mono | SIL Open Font License 1.1 | `@fontsource-variable/jetbrains-mono` 5.2.5 (`jetbrains-mono-latin-wght-normal.woff2`) |
| Instrument Sans | SIL Open Font License 1.1 | [Instrument Sans](https://github.com/Instrument/instrument-sans), [Google Fonts Latin WOFF2 400–700](https://fonts.gstatic.com/s/instrumentsans/v4/pxiTypc9vsFDm051Uf6KVwgkfoSxQ0GsQv8ToedPibnr0SZe1Q.woff2); notice in [`Instrument-Sans-OFL.txt`](../src/web/public/fonts/Instrument-Sans-OFL.txt). |

## Repository application code licence (TD-07, resolved 2026-09-09)

The application code in this repository is released under the **MIT License** —
see [`LICENSE`](../LICENSE) at the repository root. Third-party dependencies and
datasets keep their own licences and attributions (tables above; dataset triage
in `datasets/LICENSE_NOTE.md`).

## Full dependency tree

A complete Software Bill of Materials for the npm packages can be generated at
any time from the package roots:

```bash
cd src/web   && npm ls --all > web-sbom.txt
cd src/server && npm ls --all > server-sbom.txt
```

For a machine-readable SPDX/CycloneDX SBOM, `npx @cyclonedx/cyclonedx-npm` can be
run against the same lockfiles.
