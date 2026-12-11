# 23 — Web tests, scripts, docs, public assets, and build configuration

Slice: `src/web/tests/**`, `src/web/scripts/**`, `src/web/docs/**`,
`src/web/public/**`, and `src/web` build configuration (package.json, lockfile,
vite/playwright/ts/vitest/oxlint configs, README, index.html).

Enumerated files: 205 (tracked+modified+untracked, from `git ls-files` +
`git status --porcelain` + `find` for `public/brief/`, `public/fonts/` and the
binary model/texture trees). Atlas entries written: 205 (186 `###` headings +
the 19 binary assets described in the single structural table; every non-binary
path has its own entry, and no entry path is outside the enumerated set —
verified by comm-diff). Counts match. Recount 2026-12-10 (git ls-files + git status --porcelain over the slice paths, deleted files excluded): 204 on disk today — `__vacuityProbe.mjs` and `coldEntryBanner.test.tsx` were deleted after the original enumeration, and two files (`__t2b1Capture.test.ts`, `zz-scratch-dpr.test.tsx`) were untracked captures since deleted; their atlas entries are retained above to preserve the 205 enumeration, so the derivable current-tree number is 204 and the 205 header is the at-read-time count.

Breakdown at read time:
- e2e: 17 specs (13 tracked, 4 untracked: web-redesign, startup-pilot,
  startup-drill, spacecraft-film; 6 of the tracked ones modified) + _fixtures.ts
- helpers: tests/setup.ts + 3 helpers (r3fHarness, r3fHostConfig, workerHarness)
- unit: 128 test files (121 `.ts` + 7 `.tsx`), plus `stateHooksDefectReport.md` read as a
  file (129 files total in tests/unit/ on disk; updated 2026-12-10). The vacuity
  probe that formerly sat here as `__vacuityProbe.mjs` (hard-coded
  `D:/OrbitDeck` path, frozen 30-file list) has been deleted; the canonical
  probe is `tools/vacuityProbe.mjs`, enforced inside the suite by
  `vacuityProbe.test.ts` (see § Findings #7 and the gate inventory).
- scripts: 8 (5 tracked; `export-satellite-lod1-glb.mjs` modified;
  `export-satellite-lod1-glb.test.mjs` and `render-spacecraft-film.mjs` untracked)
- docs under src/web/docs: 3 (demo-script tracked; design-coverage and
  design-system untracked)
- public: 30 files — 9 text read in full (manifest.webmanifest, favicon.svg,
  icons.svg, robots.txt, sitemap.xml, profiles/default.yaml,
  profiles/example-cubesat.yaml, brief/spacecraft-plate.md,
  fonts/Instrument-Sans-OFL.txt) and 21 binaries described in the asset table
  (4 fonts, 2 GLB, 4 ONNX, 5 Earth textures, 6 brief media)
- configuration: 11 files (package.json, package-lock.json structure,
  vite.config.ts, 4 tsconfigs, playwright.config.ts, .oxlintrc.json,
  README.md, index.html)

---

## Configuration files

### src/web/package.json (62) [tracked]
- Purpose: web package manifest; ESM (`"type": "module"`), private.
- Scripts (the actual gate commands): `dev: vite`; `build: tsc -b && vite build`;
  `lint: oxlint`; `test: vitest run`; `test:json: node ../../tools/ensure_health_dir.cjs && vitest run --reporter=default --reporter=json --outputFile.json=../../outputs/health/web-vitest.json`;
  `test:coverage: vitest run --coverage`; `test:vacuity: node ../../tools/vacuityProbe.mjs`;
  `e2e: playwright test`;
  `e2e:ci: playwright test --reporter=line`; `adoption:build: node scripts/build-adoption.mjs`;
  `adoption:check: node scripts/build-adoption.mjs --check && node scripts/build-limits-register.mjs --check`.
- Dependencies pinning the architecture: react 19.2, three 0.185, @react-three/fiber 9.7 /
  drei 10.7 / xr 6.6, onnxruntime-web 1.29, satellite.js 7.1, zustand 5.0,
  socket.io-client 4.8, recharts 3.10, yaml 2.9, jspdf 4.2, canvas-confetti,
  lucide-react, clsx, tailwind-merge.
- Dev: vite 8.2 (rolldown-based), vitest 4.1, @vitest/coverage-v8, playwright 1.62,
  testing-library (react 16.3, jest-dom 7, dom 10), jsdom 30, oxlint 1.79,
  typescript ~6.0.2, tailwindcss 4.3 + @tailwindcss/vite, gltf-transform 4.5
  (scripts), react-reconciler 0.33 (test harness).
- Cross-refs: vite.config.ts, playwright.config.ts, scripts/*.

### src/web/package-lock.json (6308) [unmodified]
- Purpose: npm lockfile v3, 444 `node_modules/` entries, 225 KB. Single
  resolved tree; no workspaces (web is its own package; server has its own).
- Observation: lockfile `packages[""]` dependency ranges mirror package.json as
  of the last `npm install` (2026-11-04 mtime) — the redesign-era additions
  (instrument-sans font is a static file, not a dep) require no lock change, but
  any package.json edit since then is not reflected; not verified by any gate.

### src/web/vite.config.ts (265) [tracked]
- Purpose: single source of bundler + vitest configuration. Uses
  `defineConfig` from `vitest/config` deliberately so the `test` block is
  type-checked (K8A-10 header, vite.config.ts:1).
- Decisions:
  - alias `@shared` -> `../shared` (src/shared contract package) (line 20-22).
  - plugins: react(), tailwindcss(), `perf01VendorDynamicImport()` (line 24-34).
  - dev server port **5173**, `strictPort: true` (A15/D01: no silent drift to
    5174 because Playwright baseURL and webServer reuse pin 5173) (line 34-38);
    loopback-only `host: '127.0.0.1'` (was `host: true` / 0.0.0.0) — LAN exposure
    is a per-run `vite --host` override, not the committed default (line 52).
  - `server.fs.allow` scoped (M-11) to `'.', '../shared', '../scenarios',
    '../../models/ml'` (line 70-75) — an explicit allow list REPLACES Vite's
    default rather than extending it, so the `'.'` web-root entry is load-bearing
    (every top-level module 403s in dev without it); the former `.`/`..`/`../..`
    climb to the repo root (OrbitDeckVault `?raw` reads) is gone.
  - proxies: `/api`, `/socket.io` (ws:true), `/.well-known` -> `http://localhost:4000` (line 77-93).
  - `worker: { format: 'es' }` (line 95).
  - build target `es2022` (was `esnext` — no floor at all); `chunkSizeWarningLimit: 1200` KB
    (documented: three-vendor ~1.1 MB deliberately lazy) (line 100).
  - rolldown `manualChunks`: `react-vendor` = react|react-dom|scheduler|zustand|use-sync-external-store;
    `three-vendor` = three|three-stdlib|@react-three/*; everything else unnamed;
    recharts/jspdf intentionally NOT named so the dynamic-import preload helper
    stays in a shared chunk (PERF-01; `rolldownOptions` at line 130,
    `manualChunks` at line 132). A CI "preload-set gate"
    (outside this slice) enforces no heavy vendor chunk in the entry's static
    closure (line 126-127).
  - `optimizeDeps.exclude: ['satellite.js']` (L-2; UMD/pthreads avoidance) (line 153).
  - vitest: `environment: 'jsdom'`, `globals: true`, setup `./tests/setup.ts`,
    include `tests/unit/**/*.test.ts|tsx` AND colocated `src/**/*.test.ts|tsx` (M02),
    `testTimeout: 10_000`, `hookTimeout: 10_000` (2026-12-10 retightening from
    20 s: measured loaded max 8.5 s sits below 10 s while 5 s provably fails;
    rationale documented at lines 163-217), with one explicit per-test override
    class retained — `src/sim/fallbackOrbitModel.test.ts:156` carries
    `{ timeout: 60_000 }` (20k-tick cases; siblings at :127/:142 likewise).
    Coverage v8 with reporters text/html/json-summary, `reportOnFailure: true`
    and a complete-denominator `include: ['src/**/*.{ts,tsx}']` /
    `exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts', '**/tests/**']`
    (vite.config.ts:243, :252-253), plus thresholds
    **lines 68, branches 58** globally plus per-directory floors since
    2026-12-10 (sim/ lines 80/branches 68, state/ 84/73, services/ 80/65 —
    the sim/ and state/ floors sit ~3 points below the colocated-only scoped
    measurement of 83.45/71.28 and 86.87/76.08 (vite.config.ts:264-267);
    full-run aggregates are sim/ 96.59/86.93, state/ 95.79/86.43, services/
    93.53/81.85 and global 89.42/80.23 against floors 80/68, 84/73, 80/65
    and 68/58 respectively — per-directory headroom 11.8–18.9 pts, global
    21.4/22.2 pts; services/ 80/65 replaces the colocated-only 48/33, which
    read 51.30/36.41 on a scoped run that excluded the tests/unit suites
    exercising most service modules — the tests/unit + colocated union
    measures ≈85.8/72.2, so 80/65 keeps honest headroom below measured
    reality; global gate measured 68.37/58.98 on 2026-09-21; D-14 real CI
    gate) (thresholds block at vite.config.ts:286-292).
- Cross-refs: scripts/vite-plugin-perf01-vendor-dynamic-import.ts (imported with
  `.js` extension because tsconfig.node uses nodenext), Playwright webServer.
- Observations:
  - `test` block still carries `// @ts-ignore` at line 154 despite the K8A-10
    header claiming the vitest/config import removed the need for casts — the
    ignore remains (harmless but stale prose).
  - Coverage thresholds are global plus per-directory floors, not per-file, so
    a large new untested directory outside sim/, state/ and services/ can
    still be masked by aggregate coverage. Since the include-lane fix the
    floors are evaluated against the COMPLETE denominator (`include:
    ['src/**/*.{ts,tsx}']`, `exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts',
    '**/tests/**']`, `reportOnFailure: true`; vite.config.ts:243, :252-253);
    historically, before `include`, only files loaded during the run entered
    the denominator, so an unexercised file was invisible instead of failing
    the gate.

### src/web/playwright.config.ts (38) [tracked]
- Purpose: e2e runner config. `E2E_STRICT_UNMOCKED ??= '1'` — the unmocked-API
  guard in tests/e2e/_fixtures.ts is ON unless explicitly disabled (line 6).
- Decisions: testDir `./tests/e2e`; `fullyParallel: false`; `forbidOnly` in CI;
  `retries: 1` in CI only (W32); **workers: 1** (global audio/socket state);
  reporters list+html; baseURL `http://localhost:5173`; single chromium project;
  webServer `npm run dev`, url 5173, `reuseExistingServer: !CI` (K8A-09),
  timeout 120 s.
- Cross-refs: tests/e2e/_fixtures.ts, vite.config.ts strictPort.

### src/web/tsconfig.json (7) [tracked]
- Purpose: solution file; references tsconfig.app.json + tsconfig.node.json only.
  **It does not reference tsconfig.tests.json** — so `tsc -b` (the build script)
  does not type-check tests. tsconfig.tests.json must be run explicitly — CI
  does (`.github/workflows/ci.yml:148-149`); no npm script does.

### src/web/tsconfig.app.json (34) [tracked]
- target/lib es2023 + DOM; module esnext, moduleResolution bundler; types
  `vite/client`; paths `@shared/* -> ../shared/*` (baseUrl intentionally absent,
  TS 6 deprecation note); jsx react-jsx; noEmit; resolveJsonModule; include `src`.
  NOT strict (no `strict` key) — the app project is deliberately unflipped; see
  `docs/tsconfig-strict-burndown-plan.md`.

### src/web/tsconfig.node.json (24) [tracked]
- module nodenext, types node, `"strict": true` (:8); include only `vite.config.ts` and
  `scripts/vite-plugin-perf01-vendor-dynamic-import.ts`. Note: the other
  `scripts/*.mjs` are plain JS and are not type-checked anywhere.

### src/web/tsconfig.tests.json (35) [tracked]
- Purpose: type-check project for tests. `"strict": true` (:14);
  moduleResolution bundler, types
  vite/client+node, jsx react-jsx, `@shared/*` path, include `tests`,
  `playwright.config.ts`, `src/**/*.test.ts|tsx`, `src/types/**/*.d.ts`.
- Observation: not referenced from tsconfig.json (see above), and no npm script
  in this package runs it — but CI does: `.github/workflows/ci.yml:148-149`
  runs `npx tsc --noEmit -p tsconfig.tests.json` (the "Typecheck tests" step;
  D-12 comment at ci.yml:143-147). So the "web-test TypeScript checks passed"
  claim in docs/design-coverage.md:31 is backed by CI, while a local
  `npm run build`/`npm test` never type-checks the test tree. (tsconfig.app.json
  is deliberately NOT flipped to strict — see
  `docs/tsconfig-strict-burndown-plan.md` for the burndown path; node and
  tests projects are strict today.) *(Corrected 2026-12-11.)*

### src/web/.oxlintrc.json (11) [tracked]
- Purpose: lint config. Plugins react/typescript/oxc. rules-of-hooks = error;
  only-export-components = warn (allowConstantExport); set-state-in-effect,
  purity, exhaustive-deps disabled.
- Observation: `react-hooks/exhaustive-deps` OFF means stale-closure hook
  dependencies are not gated.

### src/web/README.md (38) [modified]
- Purpose: package overview and command table; command claims mirror
  package.json; points at docs/design-system.md and docs/design-coverage.md
  (untracked), plus root docs. Describes the LOD validator invocation and its
  `node --test` regression.
- Observation: line 15 says suite counts live in docs/continuous-build/health.json
  — deliberately not restated (good anti-drift practice).

### src/web/index.html (15) [modified]
- Purpose: Vite entry HTML. Title/meta rewritten for the startup pivot:
  "OrbitDeck — Rehearse satellite faults before launch"; description references
  sample drill/pilot/local coverage; theme-color `#f3f6f9` matches brief-paper
  token; loads `/src/main.tsx`; favicon `/favicon.svg`.

### src/web/.env examples / postcss / tailwind config
- None exist as files. Tailwind v4 is configured entirely through
  `@tailwindcss/vite` + CSS (`src/index.css` — outside this slice); there is no
  tailwind.config.* or postcss.config.*. No .npmrc, no .env.example in src/web.

---

## src/web/docs

### src/web/docs/demo-script.md (20) [tracked]
- Purpose: 60-second stakeholder demo script for the 3D viewer (6 steps: LVLH
  default, ECI toggle, RW-2 fault injection, FLIR thermal, wireframe, Kp aurora).
- Cross-refs: src/components/3d (toolbar icons Thermometer/Layers/LVLH), NOAA
  SWPC Kp feed.
- Observation: says three demos "require no operator action" (line 21) while the
  steps themselves require injecting a fault and waiting for Kp>=5 — prose
  contradiction, cosmetic.

### src/web/docs/design-system.md (34) [untracked]
- Purpose: the "Flight Test" design system contract — two surfaces (public
  brief paper palette vs operating workspace mcc palette) with exact hex tokens
  (brief-paper #f3f6f9, brief-ink #14243a, mcc-void #0c1621, mcc-panel #142230,
  status colors #80d2a9/#f0bd75/#ffa398/#85ced7), typography rules (Instrument
  Sans body/controls, JetBrains Mono measurements, >=13 px controls), geometry
  (8 px/6 px radii, 24–32 px desktop gaps), control classes (`od-control`,
  `od-public-button`, dialog hooks `od-dialog-*`), and a change protocol
  (visual-only; preserve test contracts; check 1440 + 390 px).
- Cross-refs: src/index.css, src/components/layout/Modal.tsx (dialog semantics
  ownership), tests/e2e/web-redesign.spec.ts.

### src/web/docs/design-coverage.md (33) [untracked]
- Purpose: per-surface inventory of the redesign (Home/pilot, shell, adoption,
  ground track/procedures/replay, MCC, instruments, 3D/XR, rehearsal tools,
  reports, analysis, technical reference), with main code pointers; provenance of
  fonts (Instrument Sans OFL) and archival stills (NASA GSFC Dellingr, NASA JSC
  Orion); "How to check" routes (`/`, `/#pilot`, `?view=adopt|groundtrack|3d|mcc|wall`);
  local verification counts (3,143 tests/159 suites; 12 browser smoke; 390/1440 px).
- Cross-refs: tests/e2e/web-redesign.spec.ts, startup-drill.spec.ts,
  startup-pilot.spec.ts, public/fonts/Instrument-Sans-OFL.txt,
  public/brief/spacecraft-plate.md.
- Observation: line 31 concedes "The full CI matrix and every browser/device
  size were not run" — honest but means the 390 px claim rests on local runs
  only. Line 3 states tokens are "shared by the app, not duplicated in a
  marketing mockup".

---

## src/web/public — text and structural

### src/web/public/manifest.webmanifest (29) [modified]
- PWA manifest: name "OrbitDeck — Satellite Ops Rehearsal", short_name
  "OrbitDeck", start_url `.` and scope `.` (relative, so it resolves under any
  mount path), display standalone, background/theme `#f3f6f9`,
  `prefer_related_applications: false`, and 3 icons — `/icon-192.png`
  (192x192), `/icon-512.png` (512x512), `/favicon.svg` (any) — linked from
  `index.html:6` (`<link rel="manifest">`). No service worker is registered
  anywhere (no SW code under `src/web/src`, no PWA plugin in vite.config.ts),
  so the manifest carries install metadata only; the app is not
  offline-capable. *(Corrected 2026-12-11: replaces the earlier "icons: []
  (empty array)" claim.)*

### src/web/public/favicon.svg (6) [modified]
- 32×32 mark: rounded navy `#14243a` tile, white orbit ellipse + core circle,
  accent dot `#8abaff` on the orbit. Matches mcc-info accent token.

### src/web/public/icons.svg (24) [tracked]
- SVG sprite with 6 symbols: bluesky-icon, discord-icon, documentation-icon,
  github-icon, social-icon, x-icon. Fills `#08060d` / strokes `#aa3bff`.
- Observation: the palette (#aa3bff purple) matches NONE of the design-system
  tokens — sprite appears to be a shared template artifact unrelated to the
  Flight Test palette; no reference found in index.html.

### src/web/public/robots.txt (2) [tracked]
- `User-agent: * / Allow: /`.

### src/web/public/sitemap.xml (4) [tracked]
- Single URL `https://orbitdeck.example.com/` — placeholder domain, priority 1.0.
  No route entries for the query-param views (they aren't real paths).

### src/web/public/profiles/default.yaml (246) [tracked]
- Purpose: the bundled default spacecraft profile as data — the proof that a
  profile compiles to equivalence with the compiled CHANNEL_CATALOG
  (src/web/src/data/channelCatalog.ts). 35 channels (32 telemetered + 3 dark
  SCIENCE) with id/title/unit/range/
  limits/nominalValue/extractor; ends with `faults.enabled` listing all 7
  supported faults (RW2_BEARING_DEGRADATION, BATTERY_CELL2_THERMAL_RUNAWAY,
  STAR_TRACKER_LOCK_LOSS, PROPULSION_OVERPRESSURE, COMMS_LINK_LOSS,
  POWER_RAIL_FAILURE, SENSOR_RAIL_DROPOUT).
- Contracts pinned: header (lines 3-8) names
  `src/web/src/data/spacecraftProfile.equivalence.test.ts` as the failure gate
  for any drift between this file and the catalog.
- Observation: `sci-cam-current`, `sci-data-rate`, `sci-nadir-error` have no
  `extractor` key — three of the 35 declared channels are actually DARK
  declarations even in the default profile; worth noting when counting the
  telemetered set.

### src/web/public/profiles/example-cubesat.yaml (114) [tracked]
- Purpose: worked example (fictional 3U CubeSat) demonstrating profile
  capabilities: re-label/re-range/re-limit shipped signals (ttc-snr→Eb/N0,
  eps-batt-t2 widened, comms-tx with LOW bands for PA failure), declare DARK
  channels (adcs-mag-x, adcs-gyro-bias, sci-det-counts — extractor omitted on
  purpose → NO DATA stubs), and select a 3-fault subset with
  `defaults: { COMMS_LINK_LOSS: 1.2 }` (clamped to [0.1, 2]).
- Contracts pinned: profile name grammar `^[a-z0-9-]+$` (line 5); closed
  32-extractor registry — a 33rd signal requires a vendor build (line 14-15);
  profile REPLACES the catalog rather than merging (line 18-19); docs pointer
  `docs/g1-spacecraft-profile-spec.md`.

### src/web/public/brief/spacecraft-plate.md (15) [untracked]
- Purpose: provenance note for the hero assets: `spacecraft-plate.webp`
  (1200×900 still) and `spacecraft-orbit.webp`/`.mp4` (960×640, 30 fps,
  9-second silent H.264 loop) are offline Three.js renders of the repo's
  satellite.glb — explicitly not flight imagery; renderer is
  `scripts/render-spacecraft-film.mjs` with mode args (study/sample/full) and
  optional `ORBITDECK_RENDER_CHROMIUM`.

### src/web/public/fonts/Instrument-Sans-OFL.txt (93) [untracked]
- SIL Open Font License 1.1 text for Instrument Sans (self-hosted).

### Binary assets (structural descriptions)

Paths are repo-relative under src/web.

| Path | Size | Producer | Consumer |
|---|---|---|---|
| src/web/public/fonts/instrument-sans-latin.woff2 | 30,092 B | OFL download (untracked, new) | @font-face Instrument Sans (src/index.css / flight-brief.css) — the design-system primary face |
| src/web/public/fonts/jetbrains-mono-latin.woff2 | 40,404 B | OFL download | JetBrains Mono for measurements/packet fields |
| src/web/public/fonts/plus-jakarta-sans-latin.woff2 | 27,444 B | legacy | pre-redesign face; retained but superseded per design-system.md |
| src/web/public/fonts/space-grotesk-latin.woff2 | 22,284 B | legacy | pre-redesign display face; retained |
| src/web/public/models/satellite/satellite.glb | 289,656 B | tools/blender/build_satellite.py + scripts/optimize-satellite-glb.mjs | GLTFLoader in SatelliteModelGLTF.tsx; film renderer |
| src/web/public/models/satellite/satellite-lod1.glb | 183,892 B | Blender at ORBITDECK_LOD_SCALE=0.5 + optimize script | ProceduralLod1Layer fallback target / distant LOD |
| src/web/public/models/onnx/detector_adcs.onnx | 642,322 B | ML training pipeline (src/models/ml) | onnxruntime-web inference worker |
| src/web/public/models/onnx/detector_power_eps.onnx | 730,199 B | same | same |
| src/web/public/models/onnx/detector_sensor_solar.onnx | 614,773 B | same | same |
| src/web/public/models/onnx/detector_thermal.onnx | 676,600 B | same | same |
| src/web/public/textures/earth/earth_atmos_2048.jpg | 512,606 B | third-party Earth texture set | Earth/atmosphere material |
| src/web/public/textures/earth/earth_clouds_2048.png | 1,020,712 B | same | cloud shell |
| src/web/public/textures/earth/earth_lights_2048.png | 410,160 B | same | night-lights emissive |
| src/web/public/textures/earth/earth_normal_2048.jpg | 336,774 B | same | normal map |
| src/web/public/textures/earth/earth_roughness_2048.jpg | 316,929 B | same | roughness map |
| src/web/public/brief/spacecraft-plate.webp | 67,954 B | scripts/render-spacecraft-film.mjs (study/full still) | landing hero fallback still |
| src/web/public/brief/spacecraft-orbit.webp | 39,104 B | same (poster frame, ffmpeg libwebp q88, scale 1200:800) | hero poster |
| src/web/public/brief/spacecraft-orbit.mp4 | 771,698 B | same (libx264 crf22 yuv420p +faststart, 270 frames @30fps) | hero looped video, self-hosted |
| src/web/public/brief/archive-dellingr.jpg | 43,512 B | NASA GSFC image archive | landing archival reference |
| src/web/public/brief/archive-orion.jpg | 29,058 B | NASA JSC image archive | landing archival reference |

- Observations:
  - untracked public/fonts instrument-sans + OFL and the whole public/brief/
    directory are required by the landing page but not yet committed.
  - satellite-lod1.glb (183,892 B) is under the 300 KiB CI budget mentioned in
    the charter; satellite.glb 289,656 B also under it.
  - manifest icons [] means the PWA is not installable with an icon; low impact.
  - icons.svg palette (#aa3bff) contradicts design-system tokens; likely stale.

---

## src/web/scripts

### src/web/scripts/build-adoption.mjs (280) [tracked]
- Purpose: compiles `src/data/adoption/content/manifest.json` + `<slug>.md`
  bodies into two generated TS files: `src/data/adoption/adoptionRegistry.ts`
  (ADOPTION_SECTIONS table) and `src/components/adoption/adoptionContent.ts`
  (`?raw` imports + lookup map). `--check` verifies committed outputs match
  content (exit 1 on drift).
- Validation rules: required fields slug/title/audience/group/summary/order;
  audience ∈ {universities, teams, both}; slug kebab-case `^[a-z0-9-]+$`;
  duplicate slugs rejected; missing .md rejected; orphan .md rejected
  (except reserved `__limits__.md`).
- Cross-refs: package.json `adoption:build`/`adoption:check`; build-limits-register.mjs.

### src/web/scripts/build-limits-register.mjs (84) [tracked]
- Purpose: generates `__limits__.md` by concatenating each section's
  `## Honest limits` subsection (H1 title becomes the entry heading). `--check`
  exits 1 if the committed aggregate is stale; header documents the
  2026-11-29 incident where the register was two commits stale (a 78%
  modelling-gap paragraph had never reached it).
- Cross-refs: adoption content dir; consumed by adoptionContent.ts reserved slug.

### src/web/scripts/export-satellite-lod1-glb.mjs (154) [modified]
- Purpose: VALIDATOR (producer role retired — the header explains the measured
  failure of weld+simplify on isolated flat-shaded islands: 8266→7254 tris, 12%
  vs 50% gate) for `satellite-lod1.glb`. Two gates: (1) LOD1/LOD0 triangle ratio
  <= **0.5** (MAX_TRI_RATIO, line 57), counting UNIQUE geometry not instances;
  (2) the W104 contract node names all present in the default scene:
  BUS, RADIATOR, RW_1..RW_4, SOLAR_ARRAY_PORT/STARBOARD, ST_1_LENS, ST_2_LENS,
  DISH, LED_BEACON (lines 94-98). Exit 0/1.
- Cross-refs: tests/unit/gltfPipeline.test.ts, optimize-satellite-glb.mjs,
  tools/blender/build_satellite.py (outside slice); README documents running it
  as validation.
- Observation: the missing-LOD1 error text (line 105) says the viewer "falls
  back to ProceduralLod1Layer, so this is not fatal" — yet the script exits 1,
  so a CI use of this as a gate would be fatal despite the prose. The README
  treats exit 1 as failure; the two statements coexist ambiguously.

### src/web/scripts/optimize-satellite-glb.mjs (58) [tracked]
- Purpose: dedup + prune + quantize (position 14, normal 10, texcoord 12) a GLB,
  in-place by default with a `.bak` rollback copy. Writes with a PLAIN writer
  (no meshopt extension) because the viewer wires no meshopt decoder and a
  meshopt-compressed output previously failed to parse (Wave 52 audit note,
  lines 48-54). Registers EXTTextureWebP, KHRMaterialsSpecular, KHRMaterialsVolume.
- Observation: imports `MeshoptEncoder/Decoder/Simplifier` and registers them as
  dependencies but never calls simplify — the dependency registration is inert
  for the current transform list (harmless, misleading).

### src/web/scripts/vite-plugin-perf01-vendor-dynamic-import.ts (110) [tracked]
- Purpose: Vite pre-transform that replaces @pmndrs/xr's single dynamic import
  (`const { emulate } = await import('./emulate.js');` in
  `@pmndrs/xr/dist/store.js`) with a rejecting promise, so rolldown stops
  choosing three-vendor as the home of Vite's shared preload helper and the
  eager entry stops statically importing three. Throws loudly (build failure) if
  the upstream statement disappears (upgrade drift guard).
- Verified claims recorded in header: closure 58→57, gate "Preload-set OK",
  two independent experiments.
- Cross-refs: vite.config.ts plugin list; Satellite3DViewerR3F.tsx `emulate: false`.

### src/web/scripts/export-satellite-lod1-glb.test.mjs (68) [untracked]
- Purpose: `node --test` regression suite for the LOD validator (not part of
  vitest/CI by default — README instructs running it manually). Three tests:
  shipped LOD1 passes; a named-but-blank default scene with geometry in another
  scene is rejected ("no triangles in the default scene"); required nodes absent
  from the default scene are rejected ("contract nodes lost: BUS").

### src/web/scripts/render-spacecraft-film.mjs (211) [untracked]
- Purpose: offline hero-film renderer. Serves a generated Three.js page from an
  ephemeral 127.0.0.1 server (only `/`, `/satellite.glb`, and `/three/*.js`
  paths, with path-traversal containment via `file.startsWith(three + sep)`),
  drives headless Chromium (swiftshader WebGL), composites framing guides on a
  2D canvas over a transparent render on `#0c1621`, and pipes PNG frames to
  FFmpeg. Outputs: `spacecraft-orbit.webp` poster (1200×800 w/ webp q88;
  ffmpeg arg text says scale=1200:800) + `spacecraft-orbit.mp4` (960×640, 30 fps,
  9 s = 270 frames, libx264, crf 22, yuv420p, faststart); `study` mode writes
  five framing PNGs, `sample` encodes 36 frames.
- Material treatment table (finishes) and two onBeforeCompile shader treatments
  (SOLAR_CELL grid, MLI_GOLD grain) are the illustration-only styling; renders
  the checked-in satellite.glb, documented as not flight imagery.
- Observations:
  - `spacecraft-plate.md` says the fallback still is 1200×900, while the poster
    encoder scales to 1200×800 — the 1200×900 plate is not produced by this
    script's poster path (it comes from the study/still path at 960×640 or a
    prior render); provenance text and encoder disagree on dimensions.
  - `page.on('pageerror', console.error)` only logs; a shader compile failure
    would still produce frames (possibly black) without failing the render.

---

## src/web/tests/e2e

Run by `npm run e2e` / `e2e:ci` under playwright.config.ts (chromium only, 1 worker,
baseURL http://localhost:5173, vite dev server auto-started, 1 CI retry). Every
spec imports `test`/`expect` from `./_fixtures` (never `@playwright/test` directly).

### src/web/tests/e2e/_fixtures.ts (99) [tracked]
- Purpose: shared page fixture + unmocked-API guard for the whole e2e tier. Installs a
  catch-all `page.route('**/api/**')` BEFORE each test body; aborts with
  `connectionrefused` (identical browser-side behaviour to the real absent gateway on
  :4000) and records the pathname. After the test, any path not in
  `ACKNOWLEDGED_UNMOCKED_API_PATHS` throws `E2E-UNMOCKED-API` when
  `E2E_STRICT_UNMOCKED=1` (default set by playwright.config.ts), else warns.
- Acknowledged paths: `/api/auth/token`, `/api/scenarios/packs`, `/api/spaceweather`,
  `/api/streams/live`, `/api/telemetry/datasets` (W59/ISS-04 rationale). Entries cover
  sub-paths.
- Contracts pinned: reverse route-registration order means a spec's own page.route
  wins over this fallback; `E2E_UNMOCKED_REPORT` env appends observed paths to a file;
  `OBSERVED_UNMOCKED_API_PATHS` exported for diagnostics.
- Observation: W59/ISS-21 oxlint-disable on the Playwright `use(page)` call (line 82) —
  documented narrow suppression.

### src/web/tests/e2e/web-redesign.spec.ts (140) [untracked]
- Purpose: the central redesign sweep. `screenSizes` = 390x844 and 1440x900; each
  size runs the same two tests.
- Test 1 "public brief, walkthrough, adoption and operating views fit {w}px" (60 s):
  beforeEach emulates reduced-motion and aborts ALL non-origin requests; asserts hero
  region "OrbitDeck overview" with h1 "Rehearse satellite faults before launch.",
  "Run a sample drill" in viewport, hero `<img>` naturalWidth === **1200**, and that a
  loaded font family "Instrument Sans" exists (document.fonts). Then the interactive
  preview (`data-testid=landing-interactive-preview`): focus Inject fault + Enter ->
  role=status contains CRITICAL -> Recover becomes FOCUSED -> Enter -> RECOVERED.
  Routes `/?view=adopt&section=licensing-costs` (nav "Adoption guide sections", article
  "Guide section" with heading "Honest limits"), `/?view=groundtrack` (regions "FDIR
  Checklist and Procedures", "Orbit Ground Track Map"; button "Switch to 3D digital
  twin view" -> region "3D Digital Twin Viewport" -> text "Spacecraft imaging" within
  15 s), `/?view=mcc` (console-tab-FLIGHT aria-selected, EPS click, wm-mode-toggle ->
  wm-taskbar, then "Switch to video wall big-screen mode" -> video-wall).
  `noPageOverflow` asserts root/documentElement scrollWidth <= viewport+1 and main's
  scrollWidth <= clientWidth after every step.
- Test 2 "registered tools open legibly and restore keyboard focus at {w}px" (100 s):
  opens each of 12 tool menuitems by exact accessible name (SARASWATI AI co-pilot,
  NASA-trained ML anomaly monitor, real-time ingest feeds, PSLV-C59 campaign
  orchestrator, alarm history review, space weather monitor, flight operations
  rulebook, CCSDS telemetry packet inspector, Simulink aerospace architecture viewer,
  multiplayer training room, mission theater session replay, pilot report); asserts
  exactly ONE role=dialog, a close button in viewport, no overflow, Escape closes,
  launcher regains focus. Then fleet overview dialog, instructor deck (bounding box
  inside viewport) -> scenario authoring studio dialog. Before this, fulfills 503 for
  unavailable public feeds (`/api/streams/tles`, esaadb-*, nasa-telemanom summary,
  opssat).
- Cross-refs: docs/design-coverage.md:25 names this spec; LandingView,
  FaultRehearsalPreview, PilotSection, MissionHeader, ModalLayer.

### src/web/tests/e2e/startup-pilot.spec.ts (118) [untracked]
- Purpose: two-test pilot-flow smoke on the startup-pivot homepage.
- Test 1 (390x844): hero h1 + "Open the console" + link "Scope a pilot" in viewport;
  Enter on the link -> URL `/#pilot`; region "Start with one spacecraft."; "Check fault
  coverage" in viewport and survives reload. Then intercepts ALL fetch/xhr/ping/non-GET
  requests after that point and asserts the whole coverage flow makes **zero** such
  requests (`coverageRequests` empty — private/local computation contract). FMECA
  mapper dialog ("Map your FMECA"): close button in viewport, dialog itself FOCUSED,
  "Map my FMECA" disabled and export absent until "Load sample lines"; after mapping,
  "Exact vocabulary match", "Suggested from wording", and the unmatched line "Solar
  array deployment hinge stuck" shows "No match found from this wording."; download
  suggestedFilename `orbitdeck-pilot-coverage.txt` with three pinned mapping lines
  (POWER_RAIL_FAILURE exact; Dropout -> COMMS_LINK_LOSS suggested; solar array hinge ->
  no match). Escape -> dialog gone, trigger refocused.
- Test 2 (1440x900): deep link `/#pilot`; honesty line "Simulation only. No live
  spacecraft connection or flight qualification."; email link gated on
  `E2E_EXPECT_PILOT_EMAIL` (mailto protocol, search params exactly [body, subject],
  subject "OrbitDeck pilot fit conversation", body contains "Subsystem to rehearse",
  text /opens a draft and never attaches/) — else asserts NO contact configured; plans
  dialog with 503 on `/api/commercial/plans` still opens ("Plans & Pricing") and
  restores focus; "How a team adopts it" -> `?view=adopt`; "Open the console" from `/`
  -> view=mcc + mcc-workspace visible.
- Observation: test 1's `coverageRequests` listener is registered AFTER the reload and
  only around the coverage click — correct scoping, but the "no request" claim covers
  only that window, not boot probes (comment says so).

### src/web/tests/e2e/startup-drill.spec.ts (48) [untracked]
- Purpose: the bundled reaction-wheel sample drill end-to-end without a gateway (1440x900,
  reduced motion, NASA image host aborted).
- Pins: "Run a sample drill" -> `?view=groundtrack`; FDIR Checklist region FOCUSED;
  "Reaction Wheel Bearing Degradation & Stalling"; RW-2 alarm text within 15 s;
  Confirm & Proceed -> step 2 "Perform Subsystem Diagnostics & Cross-Check Friction
  Model"; Uplink Recovery CMD -> step 3; second Uplink -> AAR heading; report dialog
  "After-Action Review (AAR) Debrief" with Operator Readiness Score `\d+/100`,
  Checklist steps **4/4**, "Not stored (offline)", RW-4 text; "View Official
  Certificate" -> certificate dialog whose Close button passes `click({trial:true})`
  (proves not buried behind the report); signed-export limitation text; print
  emulation shows only `.certificate-print-body` (primary nav hidden); Escape closes
  certificate and refocuses "View Official Certificate".
- Cross-refs: docs/design-coverage.md:25.

### src/web/tests/e2e/spacecraft-film.spec.ts (89) [untracked]
- Purpose: the self-hosted hero film contract.
- Pins: video `data-testid=spacecraft-film` metadata exactly
  `{width:960,height:640,seconds:9,muted:true,loop:true,inline:true}`; ONLY media
  request is `/brief/spacecraft-orbit.mp4`; at 2x playback wraps (currentTime >7.8 then
  <2); scrolled offscreen (past `#rehearsal`) it auto-pauses; scrolled back the Pause
  button is visible again; reduced-motion pauses, no-preference shows Pause; manual
  Pause keeps `Play animation` FOCUSED and survives scroll away/back (user pause
  preserved); phone + reduced motion or `navigator.connection.saveData` loads the
  `spacecraft-orbit.webp` poster (naturalWidth 1200) with NO mp4 request and no `src`
  attribute until Play; a 503 on the mp4 leaves role=status "Video unavailable", poster
  img visible, film hidden, and "Run a sample drill" still enabled.
- Cross-refs: public/brief/spacecraft-plate.md, scripts/render-spacecraft-film.mjs.

### src/web/tests/e2e/campaign-runner.spec.ts (86) [modified]
- Purpose: PSLV-C59 campaign runner via `?view=mcc`. Header documents verified selector
  map (MissionHeader.tsx:263, ModalLayer.tsx:218, CampaignRunner) and the FEAT-14
  zero-size `role=dialog` wrapper limitation (assertions scope to overlay content).
- Pins: campaign title "PSLV-C59 ISRO IMS-1 MicroSat — 12-Hour LEOP Rehearsal";
  SCN-ADCS-01 first, "RW-2 Bearing Friction — Separation Tip-Off", SCN-EPS-02;
  provenance footer /campaigns\/pslv-c59\.yaml/; pristine "0/10 completed" and Pause
  disabled before start; start -> "[Campaign] Started"; waits for a RUNNING row (not
  T+00:00 text — race documented); "Complete Current (AAR)" -> AAR modal heading
  "After-action review" and "[AAR]" log; Escape closes AAR, campaign modal persists
  with "1/10 completed"; zero pageerrors.
- Observation: comment says the runner always executes bundled pslv-c59.json; parity
  with the YAML is pinned elsewhere (campaignYamlParity unit test).

### src/web/tests/e2e/fdir.spec.ts (155) [modified]
- Purpose: three tests — full RW-2 recovery walk + G2 input-to-render latency; ground
  track render; CCSDS inspector.
- Test 1 (45 s): boot auto-injects RW2_BEARING_DEGRADATION 1.5 s after mount
  (useSatelliteState.ts); annunciator within 25 s; then a BOUNDED 4-step recovery
  click loop with documented detach-mid-click handling (K5-01: only detached-node
  errors swallowed; everything else rethrown with step number), asserting either the
  current-step action button ("Uplink Recovery CMD"|"Confirm & Proceed") or the AAR
  heading; recovery proof RW-4 text; AAR opens; RW-2 MOTOR CURRENT polls < **0.05 A**
  within 20 s (canvas-free health-rebound proxy); then G2 measurement: instructor
  inject ST-1 Lock Loss click -> alarm text visible, asserts < **5000 ms** and logs
  `[G2 input-to-render]`, attaches `g2-inject-to-alarm-latency`. Header explains the
  50 ms twin gate vs the browser budget and why STAR_TRACKER_LOCK_LOSS is used
  (immediate alarm, no ramp).
- Test 2: default `/` -> "Switch to ground-track map view" -> "2D ORBITAL GROUND TRACK",
  region "Orbit Ground Track Map", "Ground station passes", BLR1 first, IN PASS (AOS)|
  Pass in.
- Test 3: `?view=groundtrack` -> CCSDS inspector; VALID row within 30 s (400 ms packet
  cadence, SwiftShader warmup rationale), "(PASSED)" CRC badge.
- Observation: the header calls the budget "<500ms (10x margin over 50ms)"
  (fdir.spec.ts:9) while the assertion is `toBeLessThan(5000)` (fdir.spec.ts:124) —
  prose overstates what is enforced.

### src/web/tests/e2e/launch-sequencer-e2e.spec.ts (118) [tracked]
- Purpose: launch sequencer auto-hold at T-60 via mocked clock (90 s budget).
  `page.addInitScript` wraps `Date.now()` with `window.__d01ShiftMs`; jump +541 s
  (600 s terminal count - 59 s) so the next 1 Hz tick crosses the T-60 HOLD_POINT
  inside the 30 s HOLD_GRACE_S.
- Pins: begin-countdown-btn -> hero-clock text /^T-\d{2}:\d{2}$/ and
  `aria-live="off"` (A05 NIT-12); auto-hold-banner contains "STAGE 1 PRESSURE NORMAL";
  RELEASE GO clicked via ONE in-page evaluate round-trip (documented render-backlog
  pathology in DEV MCC: page.evaluate RTT 2s->17s->52s; framed as a genuine app bug
  filed separately); resumed clock must DECREASE (K5-13 parses T-MM:SS rather than
  asserting "changed"); banner unmounts; zero page errors.
- Observation: the header's "genuine app bug, filed separately to team-lead" note
  (lines 22-29) is an open defect reference with no issue id in the file.

### src/web/tests/e2e/mcc-keyboard.spec.ts (306) [tracked]
- Purpose: keyboard-only MCC operation (section 5.2 gap-2 / 1.7 M1 contract) — 3 tests,
  all pointer-free after `focus()`.
- Pins: Enter opens START (aria-expanded true); Tab from trigger reaches the menu;
  K5-11: `tabsInside >= 2` of 5 Tabs must stay inside (old code computed and threw the
  measurement away); Escape closes and MUST refocus `wm-start` (K5-10 made the old
  conditional assertion unconditional); Ctrl+Alt+G dispatches through the
  `wm-keydown` marker -> data-handled="1", data-action="tile-grid". Test 2: docked<->windows
  round trip unmounts TCC window + MOVE popover, `#mcc-console-FLIGHT` returns in
  docked, marker still wired after remount. Test 3 (K5-12): unsent TCC draft typed
  ("EPS_SET_BATTERY_LIMIT v="), hard-precondition input enabled
  (CommandConsole.tsx:663 `!uplinkAvailable || busy || readOnly`), round-trip,
  re-opened console is enabled and accepts "DISPLAY_MODE "; draft text survival is
  deliberately NOT asserted (component state destroyed by unmount).
- Observation: test 3 blurs the input before the final WM-binding check because a WM
  shortcut while focused in a text field does not fire (measured, documented).

### src/web/tests/e2e/mission-timeline.spec.ts (53) [modified]
- Purpose: docked MissionTimeline strip via `?view=mcc` (fresh context, so orbitdeck.wmMode is unset and the docked grid is default).
- Pins: `mission-timeline` and `timeline-svg` visible; `timeline-revs-badge` appears within 20 s (wired from live twin ground track) and reads /^\d+ orbital revolutions$/; window controls change the span — AUTO label, FIT leaves Auto, shift-forward differs again, AUTO restores; zero uncaught page errors.

### src/web/tests/e2e/mcc-view.spec.ts (56) [tracked]
- Pins: `?view=mcc` -> mcc-workspace; six tab testids FLIGHT/GNC/EPS/TTC/COMMS/SCIENCE;
  default FLIGHT aria-selected; clicking EPS writes `console=eps` (replaceState,
  lowercase) and survives reload; header ground-track toggle unmounts the workspace
  (`toHaveCount(0)`, not hidden) and sets MCC button aria-pressed=false; positive
  control "2D ORBITAL GROUND TRACK".

### src/web/tests/e2e/mcc-visual-regression.spec.ts (397) [modified]
- Purpose: MCC pixel-envelope + structural SVG regression (section 5.2 gap-1) with NO
  golden diff (toHaveScreenshot can never settle on animated canvases; header documents
  the Wave 52 lesson). Captures once via `locator.screenshot()` and computes in-page
  pixel stats.
- Envelope: LUM_FLOOR 8, NON_BLACK_FLOOR_PCT 5, MEAN_LUM_FLOOR 5, SPREAD_FLOOR 4,
  MAX_LUM_FLOOR 120 (strip paper #0b1220 lum ~17.5; axis/trace ~175).
- Determinism work: K5-08 fulfils THREE routes for the Kp badge —
  `**/noaa-planetary-k-index.json` (SWPC tuple shape), `**/api/spaceweather`
  `{kpIndex:6.7,xray:null}`, and `**/api/streams/live` full LiveStreamData with
  `kp.latest.kp=6.7` — because the badge is actually fed by the server's live-stream
  aggregate (ConsoleLayout:309 -> telemetryStore:86 -> liveTelemetryService:527).
  Kp 6.7 -> band label "STORM G1+"; label presence is mandatory (never degrades to an
  annotation).
- Structural: GroundTrackWall >=2 coastline polygons, >=4 `station-*` markers each
  data-visible ^[01]$, MissionTimeline gantt has LAUNCH/REV lane labels, AUTO window
  label, and >=1 of segment bars (rect[rx=2]) / `timeline-hold-*` / `timeline-empty-*`
  (never a silently empty gantt). NOW line: bounded 10 s wait, absence attaches
  evidence (honest stopped-clock branch). `settleIntoView`/`captureWithRetry` handle
  1 Hz re-render detach.

### src/web/tests/e2e/perf.spec.ts (343) [tracked]
- Purpose: 3D frame-budget gate reading `window.__orbitdeckPerf` /
  `__orbitdeckPerfQuality` on `/?perf=1`. Budgets: `PERF_P95_BUDGET_MS` default **200**,
  `PERF_ABS_CEILING_MS` default **1000**, both env-overridable.
- Logic: tier labels in {safe,reduced,full}; frame loop liveness (updatedAt advances);
  45 s warmup to >5 fps; skip permitted ONLY when quality source==='probe' AND
  label==='safe' AND budget NOT pinned; every skip still asserts the 1000 ms ceiling and
  emits a machine-readable `ORBITDECK_PERF_GATE_STATUS {json}` line + attachment;
  K5-02: an unacknowledged skip FAILS unless `PERF_ALLOW_DEGRADED_SKIP=1`; after
  `orbitdeck:perf-reset` dispatch + 6 s, strict p95 < 200 ms asserted otherwise.
- Test 2: `?perf=1&quality=safe&view=groundtrack` -> `__orbitdeckPerfQuality`
  `{tier:0,label:'safe',source:'query-param'}`.

### src/web/tests/e2e/remount-soak.spec.ts (273) [tracked]
- Purpose: 20 in-place 3D-viewer mount/unmount cycles (view switch, no reload) with JS
  heap growth < **20 MB** and tail slope < **1.0 MB/cycle**.
- Heap channel: CDP `Runtime.getHeapUsage` after forced `HeapProfiler.collectGarbage`;
  the header documents K5-10: `performance.memory` is frozen in Playwright Chromium
  (measured 0.0 MB growth against a 200 MB live allocation; CDP measured 765 MB), so
  the old soak was decorative. 5-sample median (was 3), 700 ms spacing.
- Structural: canvas count 0 after unmount, exactly 1 after soak; perf probe still
  published; honest limitation documented (no renderer.info handle -> GPU-side leak not
  directly observed). Skips honestly if CDP heap is unavailable.

### src/web/tests/e2e/strip-motion.spec.ts (249) [tracked]
- Purpose: D-36 — prove the StripChart pen actually travels in a real browser by
  instrumenting canvas 2D calls (moveTo/lineTo between clip() and restore()) via
  addInitScript, plus a control test that kills rAF mid-run and asserts ZERO frames
  after.
- Pins: at least one painting strip travels (head never steps backward, ends right of
  start, >=2 distinct positions); >1 painted frame in the 4.5 s window; cadence
  evidence (frames painted vs distinct head positions) attached; strips must be
  scrolled into view first (IntersectionObserver gate measured: offscreen strip paints
  ~12 strokes vs ~700 on-screen).
- Cross-refs: tests/unit/stripChartMotion.test.tsx (jsdom counterpart).

### src/web/tests/e2e/trend-recorder.spec.ts (122) [modified]
- Purpose: trend recorder floating-window spec via WM START menu
  (`data-open-panel="trend-recorder"`).
- Pins: chips for 6 known channels exist (`trend-channel-<id>`); default selection
  eps-bus-v primary; REC shows Recording|Standby with honest STBY branch (no pulsing
  dot, `trend-no-history` + "Recorder armed, waiting for telemetry."); REC branch
  waits for first 1 Hz samples then "BUS VOLTAGE strip chart" img; C10 multi-trace:
  second click keeps BOTH pressed, last click becomes primary (BODY RATE X title),
  first chip aria-label /overlay trace/; deselection releases only the clicked chip.
- Observation: chart-title assertions are gated on `recState === 'Recording'`; on a
  paused twin the C10 title contract is untested in that run (branch, not skip).

### src/web/tests/e2e/video-wall.spec.ts (43) [tracked]
- Purpose: `?view=wall` big screen. Adapts to cold clock: arms the shared mission
  clock from `?view=mcc` first (BEGIN COUNTDOWN), then switches to the wall; asserts
  video-wall + videowall-groundtrack visible, NO "Telemetry replay position" slider
  (App.tsx:344 gates replay bar off wall), clock hero /^T-\d{2}:\d{2}$/ changes
  within 3 s (poll).

### src/web/tests/e2e/visual-regression.spec.ts (258) [tracked]
- Purpose: 3D render LIVENESS gate (explicitly NOT a golden/pixel diff; K5-07 header
  retracts the old false claims). Forced tier-2 via `?perf=1&quality=full`;
  asserts published quality `{tier:2,label:'full',source:'query-param'}` BEFORE
  capture; settle loop captures/re-measures until pctBlue >= 10 % (60 s deadline;
  measured healthy band 11.1-16.2 % with one 5.1 % failure that motivated polling).
- Floors: NON_BLACK_FLOOR_PCT 5, BLUE_FLOOR_PCT 10, SPREAD_FLOOR 12 (lumSpread was
  previously computed and never asserted). Blue classifier `b>60 && b>r*1.3 && b>=g*0.9`.
- Documented blind spot: hue retint (blue->teal) keeps all three stats green.

### src/web/tests/e2e/scenario-authoring.spec.ts (54) [modified]
- Purpose: editor-first YAML studio. Pins: canonical template
  `scenario_id: SCN-ADCS-05`, metadata "SCN-ADCS-05 / ADCS-RW-005", "Pass (YAML +
  canonical scenario schema + supported fault)"; Flight Test runs headless twin
  (maxSimSeconds 240) -> "Flight-tested . N steps" within 30 s; NEGATIVE legacy DSL
  (`fdir_checklist:` dialect) -> "Legacy DSL — migrate to steps" + "Legacy DSL" in
  Schema Check + "Compile & Load to Simulator" DISABLED. Zero page errors.

### src/web/tests/e2e/wm-toggle.spec.ts (53) [tracked]
- Purpose: WM docked<->floating toggle and persistence. Pins: default docked
  (`#mcc-console-FLIGHT` visible, no mcc-window-mode); toggle -> aria-pressed=true,
  mcc-window-mode + wm-taskbar visible, docked grid removed; localStorage
  `orbitdeck.wmMode` = '1' survives reload -> floating; toggle back -> '0' and docked
  grid returns.

---

## src/web/tests — harness and setup

### src/web/tests/setup.ts (2) [tracked]
- Global vitest setup: imports `@testing-library/jest-dom` matchers only.

### src/web/tests/helpers/r3fHarness.ts (282) [tracked]
- Purpose: jsdom mock for `@react-three/fiber`/`drei`. `createR3FHarness()` captures
  every `useFrame` callback; `frame(delta,i)`/`tick()` invoke them against a hand-built
  `R3FState` (full gl/scene/camera/viewport/clock surface in `makeR3FState`, gl dispose
  counted). `makeR3FMock(h, dreiNames)` returns the module object: useFrame, useThree
  (selector-aware), useLoader, extend, Canvas (div passthrough), 20 drei host components
  rendered as lowercase intrinsic tags with `data-host-intrinsic`, `useGLTF` with
  `__calls` spy and clonable scene, `useTexture` stub. three.js deliberately NOT mocked
  so NaN/geometry math is real. `R3F_MOCK_SETUP` exports the standard hoisted
  vi.mock incantation.
- Documented rationale: source-contract scanning shipped four false-green tests in this
  repo; this harness executes real component bodies.

### src/web/tests/helpers/r3fHostConfig.ts (740) [tracked]
- Purpose: a REAL React renderer for R3F component tests — builds a reconciler from the
  standalone `react-reconciler` package (R3F 9.7 pins ^0.33.0 / react ^19.2) with a
  custom scene host config mapping JSX host elements to three.js classes. Provides
  `createSceneRoot()` (mount/update/unmount wrapped in act), `builtObjects()` disposal
  log, and `getSceneHostFactory()` with a non-vacuity probe.
- Host catalogue: group/mesh/points/line/sprite, 5 light types, 2 cameras, instancedMesh
  (special-cased with count from args[1]); 8 geometries (incl. cone/circle added after
  a real reconciler threw); 8 materials (incl. shaderMaterial). `applySceneProps` copies
  Vector/Euler/Color props, `fromArray` for array props, `set` for numeric color props;
  Geometry/Material children attach to their parent Mesh/Points/Line via placeholders.
- Contracts pinned by comments (measured, not assumed): `commitUpdate` must take FIVE
  args (a sixth bound newProps to a Fiber — silent corruption); `appendChild` (not
  `appendChildToParentInstance`) is the hook react-reconciler 0.33 reads;
  insertBefore/insertInContainerBefore must reorder; removeChildFromContainer must
  actually remove or unmount leaves a stale tree; event-lane and update-priority hooks
  are mandatory on first mount.
- Observation: module-level `BUILD_LOG` is shared across tests — suites must call
  `clearBuiltObjects()` or assert only on their own `created` sink; the header of the
  docstring carries a stale claim (r3fHarness "verified on FrameBudgetProbe") but the
  file is otherwise self-consistent.

### src/web/tests/helpers/workerHarness.ts (114) [tracked]
- Purpose: executes REAL worker handler bodies (`physics.worker.ts`,
  `mlInference.worker.ts`) in jsdom. Stubs global `self` with an onmessage/addEventListener
  faux, `vi.resetModules()`, imports the module for its side effect, and returns
  `{posted, send, sendAsync, last, ofType}`. `sendAsync` drains microtasks/macrotasks up
  to 50 turns until the worker posts (both workers respond asynchronously).
  `workerUrl(srcPath)` builds the specifier relative to the helper, not the caller.
- Contracts pinned: workers capture `const ctx = self` at module-evaluation time, so
  the stub must exist before import; resetModules is required for re-loading.

---

## src/web/tests/unit

Vitest (jsdom, globals) collects `tests/unit/**/*.test.ts(x)` plus colocated
`src/**/*.test.ts(x)`. 128 unit test files below (plus
`stateHooksDefectReport.md`, which is not a vitest suite; updated 2026-12-10 —
the former `__vacuityProbe.mjs` member has been deleted, its canonical
replacement `tools/vacuityProbe.mjs` is enforced by `vacuityProbe.test.ts`
below). Files are listed in
alphabetical order; each entry records what is gated.

### src/web/tests/unit/3dScene.test.ts (175) [tracked]
- Gates: Satellite3DViewerR3F exported as a function; GPU capability probe shape (6 fields, feature flags = !isSoftware), memoisation with a fake GL renderer (A16-M2), context-less probe NOT cached + one warning; three procedural texture generators return real THREE.CanvasTexture via a stubbed 2D context.

### src/web/tests/unit/__t2b1Capture.test.ts (42) [untracked]
- TEMPORARY pre-fix capture (header says "deleted after the golden is recorded"): drives a 50-tick twin in Nadir/Sun/Target attitude modes, logs PREFIX_SAME and GS probe to stdout. Asserts nothing (no expect) — a capture script parked in the suite. *(Update 2026-12-10: the file has since been deleted from the tree; its entry is kept only to preserve the atlas's enumeration.)*

### src/web/tests/unit/vacuityProbe.test.ts (82) [untracked]
- Enforcement wrapper for the canonical vacuity probe `tools/vacuityProbe.mjs` (283 lines): asserts the probe exists at the expected repo-relative path (a moved script fails loudly instead of silently never running), asserts `npm run test:vacuity` chains it, and shells it under the standard suite expecting exit 0 — so CI's whole-suite runs fail when the probe finds an unasserted named spy or a vacuous it/test body; no ci.yml edit needed. Exit codes: 1 on findings, 2 when an audited directory is missing. Scope: BOTH suite trees scanned dynamically — `src/web/tests/unit` AND the `src/`-colocated suites (widened 2026-12-10 after classifying the naive colocated flags: classes A direct-mock read, B helper-parameter read, B′ counter/capture assertion, C environment stubs — console/Math.random/Date clock pins recognised as `[env-stub]` and counted, never problems; `it.each`/`test.each` bodies scanned too) — the wrapper pins the widened scope in its verdict assertions (`colocated under src/`, `environment stubs (console/Math.random/Date clock pins`). The former `__vacuityProbe.mjs` in this directory (hard-coded `D:/OrbitDeck` path, frozen 30-file list, always exit 0) was deleted 2026-12-10 and must not be reintroduced as a second copy.

### src/web/tests/unit/aarObservations.test.ts (128) [tracked]
- Gates FEAT-3/W62/ISS-14: evaluator observations derive from real AARRecord fields (subsystem, step counts, reaction time), never RW-2 fabricated prose even for RW-2 runs ("cold spare RW-4", "CCSDS S-Band downlink" must be absent); `baselineQualifier` must say planning estimate / not measured / not stated and never ISTRAC; DEFAULT_AAR_BASELINE.basis='planning_estimate' with 95/165 figures unchanged.

### src/web/tests/unit/aarPersist.test.ts (180) [tracked]
- Gates services/aarPersist: `toPersistedAarBody` carries every cert-hash field incl. seniorBaselineComparison (ISS-18) and projected certNumber/successAssessment; absent optional keys omitted (not null) for historical hash safety; `persistAar` POSTs /api/aar with token, returns {ok,id,storedAt}; no-token → {ok:false,reason:'no-token'} without fetch; HTTP 400 and network throw both reported as failures.

### src/web/tests/unit/adcsFaultTripThreshold.test.ts (132) [tracked]
- Gates `isRw2Fault` reading ADCS_FAULT_TRIP_CURRENT_AMPS (0.6) from @shared/fodThresholds with strict `>`; temperature (36 °C) and friction (0.031) arms still trip. The load-bearing proof: a second module graph via vi.doMock displaces the shared constant to 1.5 A and shows a 1.0 A wheel no longer trips — the gate follows the constant, not a literal.

### src/web/tests/unit/adoptionCitations.test.ts (93) [tracked, @vitest-environment node]
- Gates compiled adoption markdown: every `src|docs|tools|deploy|data/...:NNN` citation names an existing file and an in-range line; dedupe keyed on path:start-end (the per-path bug fix), plus a non-vacuity case asserting a file is cited at >1 line.

### src/web/tests/unit/adoptionContentDrift.test.ts (274) [tracked]
- Gates the shipped guide against live vocabulary: no stale fault-count/parameter-count/FLIGHT_COMMANDS-count word forms, positive direction requires the current count named somewhere, role-matrix section must list every TRAINEE_ALLOWED_COMMANDS entry, backticked fault names must resolve via normalizeFaultType; and no section may claim third-party certificate verification (review board/auditor/procurement-checkable) without negation.

### src/web/tests/unit/apiAuth.test.ts (245) [tracked]
- Gates src/services/apiAuth: mint POST /api/auth/token, cache, null on non-ok/missing/empty token/network error, in-flight dedup (3 concurrent → 1 fetch), 90-min fallback expiry; clearApiToken forces re-mint; ENH-06 proactive re-mint inside 5-min margin; races: clear during in-flight mint never caches the stale token; 3 concurrent callers over one failed mint count ONE strike.

### src/web/tests/unit/archivalPropPackSatisfiable.test.ts (188) [tracked]
- Flies the archival PROP-VALVE-004 pack on the real twin: the two proven-unsatisfiable criteria ("valve Open", "below 21.0 Bar with no re-excursion") absent and fail on a perfect run (red-on-revert); remaining criteria pass on the recovered 16.5 Bar state; stampClock re-stamps history to 1 Hz for the wall-clock stabilized window.

### src/web/tests/unit/archivalScenarioValidation.test.ts (116) [tracked]
- Validates all src/scenarios packs with zero issues; K2-04 mirror parity both directions against ENGINE_FAULT_PARAMETERS; negative packs (unknown parameter, mismatched code suffix) rejected.

### src/web/tests/unit/archivalValidatorNegative.test.ts (135) [tracked]
- Hole-class negatives for validate_archival_packs: code without a 3-digit suffix rejected ("no 3-digit suffix") including trailing-char form; onset_time_s coercion (true/"45"/[]/-5) rejected at /inject/onset_time_s, 0 and absent accepted.

### src/web/tests/unit/audioManager.test.ts (210) [tracked]
- Gates mute state machine, subscriber idempotence (L-8), suppression ref-counting via a fake AudioContext oscillator counter (push/pop depth, over-pop clamp), singleton identity, no-throw init without AudioContext.

### src/web/tests/unit/audioWebxrLogic.test.ts (98) [tracked]
- W31 logic-only: audioManager mute/toggle/subscribe semantics and play* guards without AudioContext; webxrManager no-XR guard paths (isSupported false, isActive false, exitAR no-op).

### src/web/tests/unit/branchSimulator.test.ts (561) [tracked]
- ADV-01: checkpoint/restore fidelity over 400 ticks; counterfactual determinism (identical requests → bit-identical series), divergence on an earlier spare switch; journal-merged branch semantics (empty branch == baseline; mid-fault fork keeps the ramp; reconstructed checkpoints drop cleared faults and model purge at engine magnitude 1.5 bar); epoch sourcing (NaN-epoch pathology pinned by finite SoC over a 95-min orbit); restore re-inits propagator per checkpointed model; branch twins silent. D-45 block: worker timeout rejects with BranchSimulationTimeoutError, terminates worker once, no main-thread physics; ok:false reply and post-announce onerror → BranchSimulationRuntimeError; no-Worker and never-started cases still degrade to sync.

### src/web/tests/unit/campaignOrchestrator.test.ts (966) [tracked]
- Gates CampaignOrchestrator: YAML parse (WEB-B13); offset chronology anchored to last valid entry; fault alias normalization/rejection; authored inject params forwarded to twin.injectFault; FDIR timing bridge once-then-clears plus cross-campaign leak guard; loadCampaign timer cleanup (REVIEW-4); AAR metrics from real stepCompletions (3/5 steps, reaction 7 s, integrity 80) and demo fallback; pause/resume remainder arithmetic incl. BUG-06 sub-second inject non-drop/dup/reorder, orphaned inject timer, pause-before-start and double-restart cycles; MINOR-7 effective limit max(campaign, step budget+30 s); MINOR-8 score 87.5 matches computeFdirScore('campaign'); FEAT-8 unknown-id skip with warning vs missing-id library[0] fallback recorded in skipped; D05 lifecycle, callbacks, campaignComplete-once, empty campaign.

### src/web/tests/unit/campaignYamlParity.test.ts (120) [tracked]
- Deep parity of campaigns/pslv-c59.yaml against BOTH JSON copies (src/campaigns/pslv-c59.json and src/web/src/data/pslv-c59.json) on flattened fields, byte-identical JSON copies, and pins aar_baseline.basis='planning_estimate' with 95/165 (ISS-14).

### src/web/tests/unit/ccsds.test.ts (15) [tracked]
- crc16Ccitt CCITT-FALSE vector 0x29B1 and header stability.

### src/web/tests/unit/ccsdsSequence.test.ts (29) [tracked]
- nextSequenceCount per-APID monotonic 14-bit counter with independent maps and wrap at 16384 (FEAT-13, CCSDS 133.0-B-2).

### src/web/tests/unit/certificateHash.test.ts (199) [tracked]
- buildCertificateHashInput canonical JSON: exact field set incl. certNumber and seniorBaselineComparison; deterministic; changes on score and baseline values and basis qualifier; invariant to nested key order (canonicalDeep deep sort, with a non-vacuity control showing raw stringify differs); composite digest equality skipIf no crypto; baseline absent → byte-compatible historical string ending "telemetryLogCount":512}.

### src/web/tests/unit/certificateHashAgreement.test.ts (171) [tracked]
- The three-surface digest agreement: H1 (modal/PDF) == H2 (server recompute over toPersistedAarBody projection incl. ownerOperatorId) when record carries certNumber+successAssessment; non-vacuity: dropping successAssessment changes H2; a bare record projects byte-identically to the historical literal and hashes identically (no mass invalidation).

### src/web/tests/unit/coldEntryBanner.test.tsx (176) [tracked]
- Gates ColdEntryBanner: shown on bare `/` with product statement; hidden on any deep link (?perf=1, ?view=mcc) so the perf/visual harness frames are never shifted; dismissal persists via localStorage; routes to console/adopt; opens FMECA, limits register, sample AAR, plans & pricing; start hint names "BEGIN COUNTDOWN" (on-screen label, not aria-label); none of the offerings appear on deep links.

### src/web/tests/unit/commandEchoLayer.test.ts (130) [tracked]
- D-35 pool: 4 preallocated echo slots sharing ONE RingGeometry with per-slot materials, per-pool id scoping (two pools independent), recycle-oldest at cap, opacity/scale/energy curve (energy 1→0.75 at half-life →0 at 1600 ms), dispose releases geometry once and each material once.

### src/web/tests/unit/commandVocabulary.test.ts (73) [tracked]
- FLIGHT_COMMANDS unique and includes ADCS_SWITCH_SECONDARY_STAR_TRACKER; every command has VOICE_COMMAND_PHRASES; TRAINEE_ALLOWED_COMMANDS is a strict subset, exactly [ADCS_SWITCH_SECONDARY_STAR_TRACKER, COMMS_REACQUIRE_SIGNAL, TELEMETRY_QUERY_ADCS_SUBSYSTEM], and excludes the six instructor-only commands.

### src/web/tests/unit/consolePositionsDocumented.test.ts (98) [tracked, node env]
- Derives from CONSOLE_POSITIONS: every callsign present in the classroom guide's station TABLE (not whole doc — a stray mention must not satisfy it); no ghost stations (SOM/SOE1/SOE2/SPACON) claimed as OrbitDeck; uplink-capable set derived from panels with kind 'telemetry' must match the guide's "Not every station can uplink" paragraph exactly.

### src/web/tests/unit/dataModelFieldParity.test.ts (203) [tracked]
- Web ↔ Unity field-name parity: every C# field in OrbitDeckState.cs (12 mapped classes incl. RdwMirrorState) must exist in the corresponding TS interface/inline object (JsonUtility silently defaults unknown names); anti-vacuity minimum field counts per side; mirror envelope keys {state, alarms, missionTimeSeconds, from, ts} pinned both sides. Reverse direction (TS fields C# omits) deliberately not asserted.

### src/web/tests/unit/determinismRun.test.ts (359) [tracked]
- W51: three 1000-tick scripted runs hash identically per tick (FNV-1a over 21+ fields) AND every tick hash distinct (a flat run fails); scripted mission exercises the full fault lifecycle (RW-2 latched 100→cleared at 300, cell-2 400→cleared 600, alarms, health trough + recovery); G2 update avg <5 ms. DETERMINISM-1 block: tick-cursor seeded noise — solar panels not aliased streams, dt-schedule-independent draws, checkpoint round-trip resumes the exact noise stream, noise actually present.

### src/web/tests/unit/exampleCubesatProfile.test.ts (146) [tracked]
- The customer copy-paste profile: compiles with zero problems and 6 channels; schemaVersion 1 and id grammar; exact dark set {adcs-mag-x, adcs-gyro-bias, sci-det-counts} with defs kept but no extractor; relabelled ttc-snr/eps-batt-t2/comms-tx carry customer titles and resolve to shipped extractor FUNCTION identities; comms-tx has warnLow 25 / redlineLow 20; faults.enabled a proper subset incl. COMMS_LINK_LOSS.

### src/web/tests/unit/f2RenderBacklog.test.ts (76) [tracked]
- frameCoalescedSubscribe folds 10 Hz bursts into ONE listener pass per rAF; rAF-absent sync fallback; WeakMap identity stability per base subscribe.

### src/web/tests/unit/faultParameterContract.test.ts (171) [tracked]
- K2-04/K2-01/K2-02: SUPPORTED_FAULT_PARAMETERS exactly the 7 faults with non-empty key lists; normalizeInjectParams binds to the resolved fault (aliases resolve first; intensity always allowed; legacy single-arg pass-through kept); every library pack declares only its fault's keys and still compiles; loader EXCLUDES a pack with a foreign key naming key+fault; non-numeric onset_time_s excluded; absent onset → 0.

### src/web/tests/unit/faultRouting.test.ts (227) [tracked]
- SUPPORTED_FAULT_TYPES exact 7; normalizeFaultType case-insensitive aliases and rejection of unknown/''/number; resolveScenarioFault: authored fault wins (even over a library id), alias mapping, fallback DEFAULT_FALLBACK_FAULT for unknown id, declaredFaultType surfaced for unsupported ones, blank treated as absent, intensity sanitized to [0.1 clamp… ] (5→2, -1→1.0, absent→1.0), injectParams deep-copied; compileInjectBlock onset 0 preserved (MINOR-5), intensity clamped to [0.1,2] (MINOR-6), numeric/boolean params kept, strings/nested dropped.

### src/web/tests/unit/fdirChecklistCompletion.test.tsx (270) [tracked]
- WITNESS: real ConsoleLayout (TTC) + lazy FDIRChecklistPanel + real twinStore + real main-thread twin; stubs only network boundaries (socket, pack fetch, aarPersist, apiAuth) and display tiles. Four action clicks after advancing the clock 3 s; asserts record durations come from forwarded timing (durationSeconds=3 AND reactionTimeSeconds=3 — both fail under the pre-6ee7a86c no-timing fallback of 1), steps 4/4, no premature AAR, action buttons withdrawn at completion; control: mounting without walking produces no AAR.

### src/web/tests/unit/federatedDimensionOrder.test.ts (136) [tracked]
- W61 wire contract: client emits channelIndices [6..11] (rw1_amps, rw2_amps, rw2_temp, bus_V, soc, pressure); every server subsystem prior (adcs/eps/thermal/sensor_solar) equals EXPECTED_PRIOR slot-for-slot, so a permuted prior (the old eps [28,85,24.1,...]) fails; documents that a multiset check cannot see the permutation; arithmetic shows a +0.5 A wheel delta moves slot 0, not the bus-voltage slot.

### src/web/tests/unit/federatedLearningService.test.ts (287) [tracked]
- clipDeltaL2 (no-op inside budget, unit-norm clip preserving direction, non-finite entries zeroed, zero vector safe); WEB-B14 runtime baseline (first window → Δ≈0; drift measured; clipped unit norm; noise after clip); WEB-B16 contributing-frames means (NaN excluded — 95 → +1.0 clipped vs NaN-as-0 → negative); <50 samples rejected; privacy disclaimer text (NOT formal DP, no sensitivity clipping/budget accounting, JWT-authenticated, room-scoped, demo global path separately labelled, no "unauthenticated"); D-47 client id memory-only, legacy localStorage key cleared (incl. prototype-spy storage-denied case).

### src/web/tests/unit/federatedRounds.test.ts (224) [tracked]
- ADV-05 aggregateRound: sample-weighted FedAvg; shuffle-order bit-identical; subsystem partitioning; single op dedupe contract; median×4 influence cap (hostile 10000-sample claim capped at 230; raw total retained); out-of-bound/non-finite deltas THROW (unit-norm enforced server-side too); l2ClipUnit; empty round; roundResultCanonical order-independent.

### src/web/tests/unit/fmecaMapping.test.ts (111) [tracked]
- Startup §6 honesty: exact vocabulary + aliases map with matchedBy 'exact'; prose maps 'keyword'; unmapped lines retained and counted (the assertion that stops vacuous marketing); blank input unmapped; mapFmeca keeps gaps; SHIPPED_FAULTS = 7 including COMMS_LINK_LOSS and SENSOR_RAIL_DROPOUT.

### src/web/tests/unit/fodPhysicsBehavior.test.ts (42) [tracked]
- Twin behaviour: battery cell-2 emergency alarm requires BOTH >45 °C and <3.2 V (temperature alone insufficient); STAR_TRACKER_LOCK_LOSS consumes authored corrupted_pattern_matching/tracked_stars_drop_to; PROPULSION_OVERPRESSURE stays 'warning' with no invented critical tier.

### src/web/tests/unit/fodThresholdPhysicsContract.test.ts (17) [tracked]
- physicsEngine THRESHOLDS delegates to @shared/fodThresholds for rw2Current/rw2Temp/batteryCell2Temp; tankPressure has no critBar.

### src/web/tests/unit/fodThresholds.test.ts (65) [tracked]
- The shared FOD table values pinned (rw 0.35/0.45/0.55/3 frames/0.85 A/45 °C; battery 15-25 °C, 45 °C, 3.2 V; bus 27.5-28.5/24.5 V, persistence 1.5 s; propulsion warning 21 bar, no critical/burst); isFodAdcsWarning at the persistence boundary (3 frames true, 2 false); battery emergency conjunct; propulsion warning-only.

### src/web/tests/unit/frameBudgetChip.a11y.test.tsx (86) [tracked]
- C3D-04: FrameBudgetChip (mounted under ?perf=1 with seeded stats) has role=status, aria-live=polite, and an aria-label carrying the live numbers ("60 frames per second", p50/p95 ms, draw calls, triangles, heap MB, tier); heap clause omitted when performance.memory absent.

### src/web/tests/unit/frameBudgetOverlay.test.ts (87) [tracked]
- D-34: isPerfOverlayEnabled OFF by default and with unrelated params; ON only with ?perf=1. frameStatsStore publish/subscribe/clear/unsubscribe semantics.

### src/web/tests/unit/g1SpacecraftProfile.test.ts (230) [tracked]
- G1 spike contract: sample YAML compiles to ChannelDef list; def with no extractor is untelemetered but defined; shipped extractor resolves and is telemetered; getChannel prototype-safe (constructor/__proto__/…); unknown extractor name rejected with code 'profile/unknown-extractor' naming channel and name (spike defect correction: names dd-roll); empty string treated as typo; duplicate id, min>=max range, warn outside redline, unsupported schemaVersion all rejected with coded problems.

### src/web/tests/unit/g2FaultContribution.test.ts (230) [tracked]
- G2 spike: FAULT_MODELS keyed by every SUPPORTED_FAULT_TYPES; every consumedParameters key must appear as a real `params.<key>` member access in physicsEngine.ts?raw (ZERO_PARAMETER_EXEMPTIONS = {BATTERY_CELL2_THERMAL_RUNAWAY} documented); observable channel exists in CHANNEL_CATALOG AND is telemetered; EFFECT_EPSILON declared per fault; recoveryCommands non-empty and in FLIGHT_COMMANDS; alarms non-empty; no function-valued model fields (declarative metadata only). Header states it proves non-vacuity/visibility/recoverability, NOT physical correctness.

### src/web/tests/unit/g2FaultGate.test.tsx (325) [tracked]
- G2 D1 enforcement: resolveScenarioFault refuses a profile-excluded fault with problem.code 'fault/not-selected' naming the refused fault (authored branch, library-mapped branch, and fallback branch); null selection = full set; shipped default.yaml enables all 7 and changes NO resolution (baseline equality over 12 cases); instructor inject picker (MultiplayerRoomModal with mocked gateway) offers only admitted faults and a stale excluded selection never reaches the wire.

### src/web/tests/unit/gltfPipeline.test.ts (647) [tracked]
- W104 node matching variants (RW_1/RW1/RW-1/RW 1 paths, RW_20/RW_24_HOUSING excluded); D-30 dish reflector exact-name rank (DISH rank 0, rejects all 21 DISH_* sub-parts, path-segment matching); satellite.glb hero asset MUST exist (K5-16) with all 12 contract nodes (raw GLB JSON parse); Wave 52 material dedupe (static meshes share one prepared clone, stateful nodes private clones, hasPerMeshMaterialState set); eclipse panel shading (umbra kills ramp, beats X-flare, albedo shift); LOD chain (swap distance between 14 and 96 units, no EXT_meshopt in shipped GLBs, LOD1 contract when present, otherwise pins the procedural proxy <1000 tris with 8 LOD1_* meshes); lodSwapDecision flips at threshold; K4-26 six thermal writes through one scratch ref (5 direct + applyRwThermal arg; comments stripped before counting) plus a replay ordering test; K4-41 xray boost seeded from getState() BEFORE subscribe.

### src/web/tests/unit/gpuCapabilities.test.ts (181) [tracked]
- D11: renderer/vendor/maxTextureSize extraction, software detection for SwiftShader/llvmpipe/Microsoft Basic/Mesa softpipe/VirGL (Intel UHD not flagged), debug-extension fallback, caching, reset; contextless probe defaults (2048 px, hardware-shaped) is NOT cached and warns once.

### src/web/tests/unit/groundPassPlanner.test.ts (165) [tracked]
- W31 SGP4 pass windows against a station pinned under the track: single near-zenith pass, LOS truncation at windowEnd, antipodal none, minElevationDeg shortening, determinism, non-positive stepSeconds TypeError (A06 T1); toPlannerStation field mapping; planCampaignPasses ≤3 chronological passes keyed by station id.

### src/web/tests/unit/groundStationCones.test.ts (144) [tracked]
- C05: horizon central angle acos(Re/(Re+h)) (~22.998° at 550 km), monotonic, zero at/below surface, →90°; cone radius = psi×SCENE_EARTH_RADIUS; latLonToSceneVec3 matches THREE.Spherical convention (theta = lon+90°, the bug-fixed convention) and puts every registry station on the sphere; antipodal longitudes distinct; radius lift keeps direction.

### src/web/tests/unit/groundStations.test.ts (224) [tracked]
- D06 registry: field completeness, unique ids/shortCodes (≤6 chars), physical bounds, the five physicsEngine LEGACY_IDS first and unchanged; agency partition exactness (NASA trio, only svalbard private); minElevation strictly in (0,90); polar coverage; both hemispheres/longitudes; DSN trio ≥60° apart; getStation identity + case sensitivity; networkFor phase→role sets (DEEP_SPACE=DSN trio; LEOP leop+primary+istrac; NOMINAL primary+istrac+backup).

### src/web/tests/unit/groundTrack.test.ts (99) [tracked]
- D25 groundTrackLatitudeDeg: bounds ±90 for inclinations incl. SSO and retrograde, equatorial 0, polar quarter-period reach, period oscillation, symmetry, large-time stability.

### src/web/tests/unit/groundWallCommandMediumAudit.test.ts (131) [tracked]
- K3-55: formatUtcHms allocates ZERO Date objects for NaN/±Infinity (counting Date subclass) and exactly one for a finite epoch; placeholder '--:--:--' incl. out-of-range epochs. K3-43: kpOverlayInfo value/stale/no-data semantics + structural assertion the dead ternary arm is gone. K3R-28: structural assertion the dead `?? ''` fallback is gone from one call site.

### src/web/tests/unit/injectFaultProfileGate.test.tsx (199) [untracked]
- G2 D1-enforcement: the store-level gate on `twinStore.injectFault` — the profile consult sits at the TOP of the method, BEFORE `transport.injectFault`, the activeFaultLedger write and the journal event, so a profile-excluded refusal leaves ledger, journal and transport untouched and surfaces the named diagnostic as a warning toast. Pins the four bypasses that funnelled through the unguarded store method (instructor deck manual inject, unconditional boot fault, multiplayer host receiver, campaign orchestrator) while null selection (`setActiveProfile(null)`) and admitted faults keep prior behaviour byte-for-byte; the boot fault is suppressed when its fault (`RW2_BEARING_DEGRADATION`) is excluded. Harness: twinStore fake-timer pattern + the compile-and-activate profile helper from `g2FaultGate.test.tsx`.

### src/web/tests/unit/libraryPacksFlightTest.test.ts (89) [tracked]
- A11 MINOR-9: all ten canonical library scenarios flight-test PASS at authored intensity with zero failures, all steps reachable, alarm fired at/after onset; explicit spacecraftModel honored. Depends on MINOR-9 replay semantics (a trainee acts after the fault manifests).

### src/web/tests/unit/lightSurfaceContrast.test.ts (115) [tracked, node env]
- Source guard over components/*.tsx quoted class strings: `text-slate-400|gray-400|slate-300` never paired with a light background token (bg-white/slate-50/…/brief-*) unless the enclosing tag is a disabled control (WCAG exemption); positive direction: Real Ingest attributions (NOAA SWPC, GOES-18, NASA WIND RSW, CelesTrak GP) still render in text-mcc-faint, not 8px slate-400/600.

### src/web/tests/unit/limitsRegisterFreshness.test.ts (95) [tracked, node env]
- Shells build-limits-register.mjs --check (exit 0, "is current") AND build-adoption.mjs --check, and asserts package.json adoption:check chains BOTH scripts — the "unused --check" closure.

### src/web/tests/unit/liveTelemetryService.test.ts (825) [tracked]
- parseKpFromNoaa both NOAA shapes (string-tuple incl. header index/legacy column-1 fallback, object form, lowercase kp, string-encoded), null for empty/non-numeric/out-of-domain/infinite (JSON 1e400); Kp caching with 30 s gate; fetchLiveSatelliteCoordinates boundary validation (25 rejected payloads → null, never partial; valid frame finite with lng 0..360 and km/h→km/s; poles/±180/0..360 accepted; non-2xx, throw, bad JSON all null; 4 s cadence); Kp/X-ray no non-finite caching; D-51 every public-internet fetch carries a live AbortSignal, timeout rejection lands in the no-data path keeping the cached value; OPS-SAT/ESA-ADB readers: 11 unusable cell shapes → NODATA/null, genuine zero preserved; A-05 wedge/in-flight-collapse/TTL per-field expiry (NEW-LTS-1: X-ray expires while healthy Kp keeps serving) and dataset probe failures not memoised.

### src/web/tests/unit/mccCoastlines.test.ts (117) [tracked]
- D18 coastline registry: ≥6 groups, closed outlines (except Antarctica), [lon,lat] finite in bounds, total vertices 200–350 with per-shape ≤85 (wall budget), Africa/Eurasia/Americas present.

### src/web/tests/unit/mccTimelineStripMath.test.ts (382) [tracked]
- Boundary tests for timelineMath/stripMath: parseCampaignAt anchored grammar with minute/second <60 and rejection of embedded stamps, plus every real pslv-c59 stamp still parses; abbreviateHoldLabel idempotent (no doubled HOLD); formatMetClock/formatTickLabel/seekFlashText invalid markers for non-finite; signedNowSeconds/autoWindow cold fallbacks; nearestHistoryIndex unordered-history correctness and ties; advanceSweepClock/wrapTimeToX non-finite epoch guards; sampleToY NaN for non-finite; limitBandRects edge-inclusive but drops out-of-range limits; downsampleSamples keeps first+newest.

### src/web/tests/unit/mlAnomalyDetectorService.test.ts (983) [tracked]
- MLF-3/MLF-5/MLF-6/WEB-B17/PERF-02/D-06/A12-M5/K1-04: resolveNormalization train constants vs window fallback incl. below-floor std (1.11e-16) rejected via isUsableChannelStd; end-to-end normalization (train-constants flags a constant 15 as anomalous; old schema stays nominal); deployed metadata never divides by below-floor std; label-domain probe protocol (0/1 vs -1/+1 vs ambiguous-throws); score = -score_samples squashed around threshold; worker-only inference (no Worker → z-score never onnx); honest pending statuses; batch per-subsystem isolation; window heuristic vs 26-dim scaler; threshold 0.57/0.55; warming-up; trained-channel disclaimer; bookkeeper id correlation/timeouts/per-call override/failAll; M5 sticky worker disable after 3 consecutive timeouts with reset-on-answer; K1-04 the two windows advance in lockstep (wedged ticks add one slot, not two); degraded reason introspection.

### src/web/tests/unit/mlWorkerHandler.test.ts (154) [tracked]
- Executes the REAL mlInference.worker handler via workerHarness with onnxruntime-web mocked: model-URL trust gate (/models/onnx/*.onnx only, traversal refused) with no ORT session created; wrong-width feature vector refused (MAX_FEATURES=26); correct vector returns result; failing probe → error not guessed sessionInfo; session caching (second init reuses); probe zero-pads the 8 pad dims; batch isolation (one bad item doesn't sink others).

### src/web/tests/unit/mlWorkerProtocol.test.ts (190) [tracked]
- MAX_FEATURES 26; resolveLabelDomain four outcomes; isAnomalyFromLabel per domain incl. ambiguous throws; isLabelDomainResolved; buildProbeRows zeros in pad dims; only the four bundled detector paths accepted; assertInferenceInput width and URL gates; WorkerCallBookkeeper begin/handleResponse/unknown-id/error/failAll/pendingCount/timeout.

### src/web/tests/unit/nginxCspParity.test.ts (128) [tracked, node env]
- Reads deploy/nginx.conf (≥3 CSP copies) and asserts every policy allows https://images-assets.nasa.gov for media-src AND img-src, style-src 'unsafe-inline' (React inline styles), and drops no host the server CSP (mirrored REQUIRED_HOSTS) depends on. Docs that the two CSP sources are the Express server and nginx.

### src/web/tests/unit/onnxDeployedDigests.test.ts (86) [tracked]
- A12/H1 evidence chain: mlTrainedModelsMetadata.onnx.deployedDigests has {file, bytes, sha256} per detector; public/models/onnx files byte-match recorded digest AND the parity source src/models/ml/onnx (full sha256); deployed size within ±5% of metadata sizeKb. CI drift gate named: python tools/sync_onnx_to_public.py --check.

### src/web/tests/unit/orbitPropagator.test.ts (92) [tracked]
- D28 OrbitPropagator: null without TLE, constructor/setTle enable propagation, output bounds (lat ±90, lng [0,360), ISS altitude 200-500 km, velocity 7-8 km/s), temporal continuity (per-second and per-orbit).

### src/web/tests/unit/orbitalGeometry.test.ts (46) [tracked]
- Pins EARTH_RADIUS_KM=6378.137; zenith/antipodal look-angle behaviour; lookAngles vs passLut.computeElevationDeg agreement to 1e-9 (duplication fence).

### src/web/tests/unit/packFlightTest.test.ts (423) [tracked]
- ADV-06 flight-test compiler: good pack passes; determinism; unreachable step carries engine "CMD REJ" message; too-low intensity fails "no alarms"; sim cap aborts at exactly ceil(maxSim/tick) ticks with cap verdict; alarm timings ≥ onset, subsystem adcs; async wrapper falls back to sync in jsdom; parseCommandSnippet bare/params/query-only; D-56 a checklist-rejected snippet ("Malformed parameter") makes the step unreachable. D-45 block: worker timeout → FlightTestTimeoutError with zero twin.update/injectFault; terminate once, late reply ignored; success clears guard (handle 11) and forwards full config; ok:false → FlightTestRuntimeError; post-announce onerror runtime error; no-Worker and never-started degrade to sync.

### src/web/tests/unit/panelRegistry.test.ts (569) [tracked]
- D07/D-39/K5-14: exactly the 10 expected panel ids with title/size/load and minSize ⊆ size; unique kebab ids and titles; getPanelComponent lazy per-id memoized, null for unknown/empty/case/Prototype keys and malformed entries (load missing/non-function, cleaned up after); active console position store (default FLIGHT, uppercase normalization, invalid input ignored); D-39 telemetry-strips roster per console (EPS 8 channels, SCIENCE 4 with 2 dark at 0 samples, FLIGHT 4, unknown→FLIGHT fallback) with live samples from a store double; recording load/clear re-runs the memo (G3 revision dep); K5-14 over the REAL useTwinSlice: commit repaints (2→3 points, values 92,550,7.58,2.4), same signature keeps the cached slice (tampered 999 km frame not painted), newer timestamp drops cache and paints 999.

### src/web/tests/unit/panelRegistryGroundWallAudit.test.ts (262) [tracked]
- K3-26: resetActiveConsolePosition restores FLIGHT and wakes a mounted telemetry-strips panel to the FLIGHT roster. K3-27: wall pass derivation runs ONCE per 10 s bucket (5→1 calls) while altitude prop keeps advancing (554), re-derives on bucket roll with current altitude 561. K3-28: a cold frame with no spacecraftModel renders (no TypeError in the dep array); model arriving later re-derives.

### src/web/tests/unit/parityHashTruth.test.ts (74) [tracked]
- Docs may only cite measured parity hashes: goldens contain d9fc6b24cd4adac0 (TS) and 8834ee2acbb4375e (C++); no adoption content cites a 16-hex hash absent from the goldens; also pins tsCppParity.test.ts derives the twin dir from __dirname (NOT process.cwd(), the I7 silent-degradation bug).

### src/web/tests/unit/physicsEngine.test.ts (680) [tracked]
- Broad engine gates: model-specific period, RW-2 ramp determinism on mission time, SAA region bounds, setSpacecraftModel period swap, propulsion ramp/purge clearing, authored propulsion params; RW-2 warning debounce survives checkpoint; load shedding persists; WEB-B1/B2/B23 recovery tails (spare switch → RW-2 0 A and RW-4 1800 rpm deterministic; clearFault decays; battery cell-2 cools to ~24.5 °C; model swap resets shed latch and stale penalty; frozen THRESHOLDS exact values); T-04 vis-viva band, westward longitude, eclipse gate reachable (synthetic inEclipse), look angles; WEB-B20 battery power balance (sunlit net +15..40 W, 3.73 A bus, eclipse −35.5 %/h with SOC strictly decreasing and net = −ORBITDECK_BASE_LOAD_W, thermal fault adds 12 W heater and cell-2 +1.0 A); propulsion stays warning with no crit alarm; spare switch damps pitch rate; secondary ST clears lock loss; shedding disable restores payload 18.2 °C; deterministic alarm ids; multiple purges accumulate relief; parseLiveSpaceWeather validator (accepts 0..9; 10 malformed shapes → no data; malformed xray dropped keeping Kp) and live-feed ingestion (empty {} keeps seeded kp 1.0; a valid reading lands).

### src/web/tests/unit/physicsGolden.test.ts (238) [tracked]
- W31/M3 golden smoke: 200×0.1 s nominal run — all numeric telemetry finite (path-reporting walk), RW currents in [0,1.2] A, mission clock exactly 20 s, ground track strictly westward with per-tick ≥ −0.2° and no eastward backtrack (>1e-9°); injected RW-2 crosses 0.55 A then 0.85 A within the window; non-finite walk negative control catching state.battery.cells.1.volt/velocityKmS; walk-coverage contract (own + inherited enumerable, not non-enumerable, Dates skipped). Header documents measured 2920-epoch sweep and the enableLiveFeeds:false quarantine.

### src/web/tests/unit/physicsWorkerHandler.test.ts (161) [tracked]
- Executes REAL physics.worker via workerHarness under fake timers: start posts 3 snapshots in 300 ms (10 Hz), repeated start does not double the ticker, stop halts, request pushes without advancing; injectFault returns ok with an immediate snapshot AFTER result; unknown method → ok:false "unknown method 'nope'" with no snapshot; unknown command returns a failed result payload (not a throw); response ids correlate; snapshot checkpoint carries tickIndex > 0 (DETERMINISM-1).

### src/web/tests/unit/proceduralTextures.test.ts (475) [tracked]
- Report 2: every generator returns a CanvasTexture with positive size and the correct colorSpace (sRGB albedo vs NoColorSpace data maps), cached identity; sun lens flare 1024×1024, anisotropic normal 512×512; T-04 thermal ramp stops/end clamping/monotonic luminance, getThermalColorFromString band ordering and 'offline' gray sentinel; night-lights resolution; Kapton texture cache keyed per dimension (1024 vs 2048 distinct, same-size shared) with a documented 20 s timeout for the 4M-pixel case under coverage.

### src/web/tests/unit/proceduralTexturesEarthGrade.test.ts (132) [tracked]
- D-33 worker path: requestEarthAlbedoGrade posts type earth_albedo_grade with width/height and transfers the ImageData buffer (zero-copy); replies map by id so concurrent requests stay independent; worker error rejects (caller falls back to sync grade).

### src/web/tests/unit/proceduralTexturesParity.test.ts (476) [tracked]
- §5.3: applyEarthGradeSync vs handleEarthAlbedoGrade byte-identical over seeded 64×64 and 256×256 inputs on a SHARED fake rasterizer (documented model: multiply compositing, bilinear drawImage; Math.random seeded with mulberry32), with a non-uniform-output guard; the noise-tile test captures the four 128×128 tiles and proves per-pixel variance changes bytes (uniform tile differs); real-rasterizer case skipIf no Canvas2D/OffscreenCanvas (skipped in jsdom).

### src/web/tests/unit/proceduralTexturesWorker.test.ts (272) [tracked]
- A16-H1/K4-07: the Kapton worker path resolves a CanvasTexture from a getter-only ImageBitmap without mutating it (the strict-mode TypeError that killed the old path), exposes __bitmapWidth/Height, caches per SIZE (1024 and 256×128 independent, failure at one size leaves the other intact), shares in-flight promises (one worker, one post), closes the cached bitmap on reset, dead-worker retry spawns a fresh worker and terminates the dead one once, hung worker rejects via a ~5 s reply timeout and is replaced.

### src/web/tests/unit/qualityTiers.test.ts (133) [tracked]
- ENH-02: software→tier 0 safe (all heavy off, dpr≤1, stars<500), hardware→tier 2 full (dpr [1,2], stars≥1500), tier 1 reduced keeps normal maps; ?quality= beats localStorage, garbage overrides ignored; frameTimeQuantile hand-computed index math (p50=6, p95=10 on the fixed array, clamping, empty→0, no mutation).

### src/web/tests/unit/recordingDrivesConsole.test.ts (99) [tracked]
- G3: a loaded recording takes over getPanelExtractor (value from recording clock, simulator state ignored); a channel the recording lacks resolves undefined (NO DATA); clear restores the shipped extractor FUNCTION identity; revision advances on load/clear; absent sample surfaces as NaN, never 0.

### src/web/tests/unit/recordingImportButton.test.tsx (102) [tracked]
- G3 importer: a file over MAX_RECORDING_BYTES (25 MB) refused WITHOUT calling text(), alert names the limit; at-cap accepted (inclusive); a throwing parse is reported ("could not parse the file: …") and no recording loads.

### src/web/tests/unit/recordingRoundTrip.test.ts (186) [tracked]
- G3: Export CSV → Load recording round trip; header contract `time,flt-alt,flt-vel,flt-health,flt-kp,gnc-roll,…,eps-batt-t`; history-sourced values round-trip at exporter rounding (1e-4); ring-sourced export carries only ring channels and leaves history-only columns absent (undefined), never 0.

### src/web/tests/unit/rulebookCommands.test.ts (85) [tracked]
- W42 lint: every FOD rulebook immediate-action command executes on the twin (no "Unknown command"); every SARASWATI tool-enum command executes; every scenario checklist commandSnippet implemented and TELEMETRY_QUERY returns real data (/RW-1:.*A\/\d+rpm/); the query is read-only (state unchanged).

### src/web/tests/unit/sampleAarRecord.test.ts (86) [tracked]
- SAMPLE_AAR_RECORD honesty: isSynthetic true, DEMO- scenario id (cannot collide), baseline basis planning_estimate; imperfect outcome (0<score<100, Mission Impaired, mistakes/hesitations >0); duration equals its own start/end; userTimeSeconds == durationSeconds; step counts possible and < total; integrity pcts 0-100; fault is a supported engine fault.

### src/web/tests/unit/saraswatiToolUseService.test.ts (269) [tracked]
- WEB-S1/P0-01: execute_command NEVER executes without out-of-band context.userConfirmed — model-supplied input.confirmed (even literal true) is ignored (prompt-injection immunity); strict boolean only; no executor with confirmation → "Twin not available" error; the tool schema does not expose `confirmed` and the description documents requires-human-confirmation. Regressions: query_telemetry ADCS, rulebook matching (multi-token, rule-id, blank → "No direct FOD match"), ADV-03 substring false positives closed ("what is the status", "intensity on rw-2"), whole-word matches kept. D-10: stream confidence derived (high exact keyword / low stem / none), no fabricated CCSDS verification; explain_physicsAnomaly quotes live bus voltage/rates and RW-2 values instead of hardcoded 28.12 V / <0.005.

### src/web/tests/unit/satelliteViewerFrameContract.test.ts (252) [tracked]
- E-3d SOURCE contracts with hardened slicing (CRLF-aware split, MAX_SLICE_LINES 400, brace balance): K4-35 FrameClampRig allocates nothing per frame (no ALLOCATION regex incl. bare Vector3/clone/JSON round-trip; CLAMP_SCRATCH declared module-scope and used exactly twice); K4-36 flareMatRef cleared on unmount and effect keyed on [active]; K4-33 ViewerUnavailable shows the caught error and states the GPU cause only in the causeKnown arm (ternary arms position-checked), local ViewerErrorBoundary wires it; K4-32 AR button gated on xrSupported !== true matching the VR gate (scoped slices, not file-wide toContain).

### src/web/tests/unit/scenarioLibrary.test.ts (99) [tracked]
- D26: ≥4 scenarios with ids/titles/subsystems (adcs,eps,propulsion,thermal,comms)/difficulties (Standard,Elevated,Critical), ≥3 steps, summaries, step fields and phases (detect/isolate/recover/verify), unique codes.

### src/web/tests/unit/scenarioLoader.test.ts (192) [tracked]
- W39/W40 flake fix documented: SHIPPED_LIBRARY_DIAGNOSTICS snapshotted at module scope so the "10 scenarios compiled clean" claim is shuffle-order-independent; exact library id order (SCN-ADCS-01…SCN-ADCS-10); SCN-ADCS-01 public shape (code, difficulty, trigger 5, 4 step ids, criteria, lookup, spare-switch snippet); every library scenario's faultType is supported and equals LIBRARY_SCENARIO_FAULTS; every pslv-c59.json scenario_id resolves; broken YAML lands in diagnostics; schema validation: valid minimal doc, missing /title, bad subsystem, duplicate step id, bad phase, unsupported fault excluded.

### src/web/tests/unit/scenarioPackService.test.ts (263) [tracked]
- D08: fetchScenarioPacks success/warn messages on HTTP 500 and network, non-array → []; loadScenarioPacks compiles valid packs attaching packId, routes pre-errored and uncompilable packs to invalid; publishScenarioPack POST with auth, 422 structured errors, 401 clears token, network → "Server unreachable"; deleteScenarioPack encodes ids, distinguishes unauthorized(403)/network-or-cors/no-token, retries once on 401, and never sends an anonymous DELETE.

### src/web/tests/unit/scenarioPacksWeb.test.ts (272) [tracked]
- ENH-04/ENH-06: pack round trip with packId derived from fixtures (K5-04), offline degrade, 422 errors, 201 success; apiAuth records expiresInSeconds, re-mints inside the 5-min margin, serves cache at 90 min, null on failed mint with no retry loop, MAX_CONSECUTIVE_REFRESH_FAILURES=3 plateau (1 mint + 3 refreshes = 4 fetches) then keeps serving the last good token. Header documents the file-scope module-graph warm-up that removed the 20-way-contention timeout flake.

### src/web/tests/unit/scenarioTemplates.test.ts (54) [tracked]
- D-28: walks repo src/scenarios/** — the four named templates present; every YAML validates against the shared schema and compiles with steps and success criteria.

### src/web/tests/unit/scenarioThresholdConsistency.test.ts (102) [tracked]
- Each of 8 YAML pack copies pins telemetry_signatures to FOD_THRESHOLDS values (ADCS current/temp, EPS cell temp/voltage/bus, ST stars, PROP pressure warning, no burst threshold), plus a narrative guard that the pack summary's "(>NN °C)" runaway figure equals emergencyTempC=45.

### src/web/tests/unit/scenarioYamlCompiler.test.ts (63) [tracked]
- H-2: valid scenario YAML parses to usable data; the "missing required keys" case asserts the FULL 5-key missing set without a conditional guard (the pre-fix guard skipped every assertion).

### src/web/tests/unit/scoring.test.ts (94) [tracked]
- A11 MINOR-8: computeFdirScore('campaign'|'console') matches legacy formulas case-for-case (incl. fractional campaign not rounded, console Math.round 96.5→97, both saturate/floor), ignores the other model's inputs, defaults hesitation 0.

### src/web/tests/unit/seatOccupancyIdentity.test.ts (102) [tracked]
- K3-36/37/65: occupancy keys on operatorId (two Guests not double-seated; genuine double-seat reported by id; swap preserves identity); swapSeats rejects prototype keys (toString/constructor) returning the same reference; initialsOf handles nobiliary particles (van der Berg→BE, Juan de la Cruz→JC) and pre-existing shapes.

### src/web/tests/unit/socketService.test.ts (235) [tracked]
- D16: role null until connect; configureRoomRole accepts instructor+secret/observer; disconnected send* no-throw; all five on* return unsubscribes; disconnect idempotent and clears room id; D-11 secret hygiene: mint carries role+registrationSecret while held, after disconnect no privileged mint (Bearer trainee token only), a later instructor role carries no inherited secret, no privileged token/role/room readable.

### src/web/tests/unit/socketWakeReauthBudget.test.ts (87) [tracked]
- W56: WAKE_REAUTH_MIN_INTERVAL_MS=30_000; first wake allowed (-Infinity sentinel), second inside window refused, exactly at the edge allowed, 1000 flapping wakes → at most 1 grant, NaN/Infinity clock fails closed, caller-supplied window honoured. Each assertion documented RED without the fix.

### src/web/tests/unit/spacecraftModels.test.ts (107) [tracked]
- D09: ≥5 models with full typed fields, unique ids, masses 1-1000 kg, LEO altitudes 200-2000 km, inclinations 0-180, periods 90-120 min, TLE lines 69 chars / correct prefixes, TLE line-2 inclination within 0.1° of the card, first model pixxel-firefly-01, category set {16U CubeSat, 100kg MicroSat}, ≥3 SSO models with inclination 90-100.

### src/web/tests/unit/spacecraftProfileEquivalence.test.ts (110) [tracked]
- G1 gate: shipped public/profiles/default.yaml through the real parser has 35 channels (self-test), telemetered set exactly Object.keys(CHANNEL_EXTRACTORS), every def equals the bundled catalog def both directions AND in order, the three SCIENCE channels stay dark, getExtractor returns the SHIPPED function OBJECT identities.

### src/web/tests/unit/spacecraftProfileWiring.test.ts (351) [tracked]
- G1 loader (profileLoader.ts): text/html 200 response is 'not-found' without parsing (nginx SPA fallback), even without Content-Type; failed custom profile falls back to default and reports 'not-found' with both URLs; ?profile= traversal/unsafe names rejected before any URL built (10 cases) and 'unsafe-name' reported while default still loads; empty ?profile= is absent (no warning); well-formed name fetched and activated; name guard exactly ^[a-z0-9-]+$; each failure kind (network-error/http-status/not-found/parse-error/compile-problems) leaves bundled resolution intact (gnc-roll resolves, getActiveFaultSelection null) with a "[spacecraftProfile]" diagnostic; successful default replaces the catalog (own channel resolves, bundled gnc-roll does not) and exposes fault selection read-only.

### src/web/tests/unit/spacecraftTleIntegrity.test.ts (86) [tracked]
- NORAD checksum validator on known-good ISS TLEs, altered element rejected, malformed/empty rejected, TLE_CHECKSUMS_OK; every model TLE both lines valid; K8B-02 epoch altitude tolerance TIGHTENED to 10 km (pre-50 km pinned so a widening fails) — header records the re-measured per-craft errors (≤3.54 km).

### src/web/tests/unit/stateHooksDefectReport.md (258) [tracked]
- Prose defect report (not a test): three findings from the W59 state/hooks sweep — HIGH useSeatOccupancy async-attach subscription leak (useSeatOccupancy.ts:151-170, RED test sketch); MEDIUM pollSequencer cache .clear() eviction; LOW trendRecorder writes counter (documented design). Records 191 passing tests and the file list of colocated state/hooks suites. Its DEFECT #1 remains unfixed-by-test as far as this slice shows.

### src/web/tests/unit/stripChartMotion.test.tsx (368) [tracked]
- D-36 jsdom half: recording canvas + hand-pumped rAF queue; Case A advancing history → pen x strictly increases every frame and geometry differs (STRIPCHART_FREEZE=1 is the known-bad sensitivity mode); Case B/C static history → exactly ONE paint, no travel; observer half: ANY-intersecting restarts the loop even when the last entry is off-screen; Wave 54: stripPaperCacheKey changes on size/range/limits, annotationPointY monotone.

### src/web/tests/unit/subsystemsGrading.test.ts (86) [tracked]
- gradeChannel: two-sided limits nominal/caution/critical; one-sided comms-tx collapsing DOWNWARD grades critical (0/12), overdrive 44 critical, 30 nominal; null/undefined/NaN → nodata; untelemetered sci-cam-current nodata; worstGrade critical/caution wins, all-dark only nodata, partial (nodata+nominal) → 'partial' (2026-12-01 W7 contract); the six SUBSYSTEMS name a witness among their own channels with unique ids.

### src/web/tests/unit/telemetryCsv.test.ts (108) [tracked]
- WEB-B22 pure export helpers: T+MM:SS zero-padded and clamped (negative/NaN → T+00:00); source choice history only when strictly longer (tie → ring); G3 round-trip contract change pinned — numeric mission seconds column + catalog ids, ring cells it cannot supply EMPTY (exact row strings); export neutralizes formula-injection timestamps including leading whitespace/tab; non-finite timeSec falls back to missionTimeSeconds, both non-finite → row skipped.

### src/web/tests/unit/telemetryFeedHealth.test.ts (211) [tracked]
- W59/ISS-04: successful poll → live, timestamp, 0 failures; failed poll keeps last good snapshot; stale only after TELEMETRY_STALE_AFTER_FAILURES, live=false; recovery clears counter; datasetsMissing only when the gateway CONFIRMED none installed (probed:false never blames datasets); a later success clears datasetsMissing (mid-session install).

### src/web/tests/unit/telemetryRecording.test.ts (181) [tracked]
- G3 parser: valid file channels/samples; scientific notation, zeros and blanks preserved (blank → undefined, emptyCells counted); BOM/CRLF/blank lines tolerated; malformed input fails WHOLE file with per-line errors (bad header, non-numeric time/value, overflow 1e999 with exact 3-error list, every bad line reported, wrong column count, backwards time, duplicate channel, header-only, empty); sampleAt nearest neighbour, clamp outside span, undefined for absent channel and for an empty nearest sample.

### src/web/tests/unit/telemetryRingBuffer.test.ts (121) [tracked]
- I1/W31: wraparound without allocation, 32-channel zero-fill, clear resets; two full wraps keep timestamp ordering (frame 0 oldest); fill-phase indexing; null out-of-range; subarray views correct after wrap; long arrays truncate; shorter arrays zero-fill only fresh slots (documented stale-tail semantics); clear+refill re-enters fill-phase.

### src/web/tests/unit/telemetrySignaturesContract.test.ts (134) [tracked]
- K2-03: every shipped pack compiles its declared telemetry_signatures exactly (8 files); ADCS_ST1_TRACKED_STARS critical 3 / envelope [12,20]; per-pack keys expected_nominal/fault_value preserved; absent field → []; malformed entries EXCLUDE the pack with path-qualified diagnostics (not array, missing parameter, non-object, non-numeric threshold/envelope).

### src/web/tests/unit/telemetryStore.test.ts (195) [tracked]
- D24: initial state version 0/nulls, TELEMETRY_POLL_MS=5000; _setSnapshot replaces (not merge); _reset; selectors; refresh success increments version and is skipped when fetch null; WEB-B21 in-flight guard (2 concurrent → 1 fetch); K5-15 the guard flag is true during the fetch and callCount proves engagement.

### src/web/tests/unit/thermalPaletteParity.test.ts (153) [tracked]
- Web ↔ Unity FLIR ramp: both tables parse to exactly 6 stops, finite, identical positions (strictly ascending) and RGB stop-for-stop, spanning pos 0..1 ([-20,100] °C envelope). Explicit rationale for source-scanning cross-language data with a 6-stop anti-vacuity requirement.

### src/web/tests/unit/tickChain.test.ts (151) [tracked]
- THE join test: startTicker() → real transport ticks → twinStore history grows with real bus voltage; stopTicker halts; the 2026-11-30 three-teardown-defect regression: dispose() then startTicker() must produce frames again (StrictMode) and the store must re-acquire a fresh transport after dispose. Uses fake timers and __resetTwinTransport.

### src/web/tests/unit/tleRegistrySingleSource.test.ts (108) [tracked]
- W59/A14-dupe: validateTleChecksum is ONE function (identity with @shared/tleRegistry), every bundled TLE both lines valid and TLE_CHECKSUM_VALID_IDS.size == BUNDLED_TLE_REGISTRY.size; SPACECRAFT_MODELS elements byte-identical to the served registry; served table = 5 fleet + ISS(25544); per-craft mean motion (not the canned 14.85); provenance real-stale (ISS) / representative (fleet).

### src/web/tests/unit/toast.test.ts (184) [tracked]
- D12 showToast: root created (fixed, z 9999) and reused; role=status/aria-live=polite; FOUR palettes pinned by exact rgb triples + cross-variant distinctness (the audit that made the variant argument observable); opacity/transform animation via asserted rAF spy; 3000+220 ms auto-dismiss; stacking; console.log fallback when DOM createElement throws.

### src/web/tests/unit/trendRecorder.test.ts (143) [tracked]
- C10 toggleChannel multi-select: default single, append primary=last, secondary removal, primary falls back, last trace cannot be removed, TREND_TRACE_CAP=4 rejection and boundary, explicit caps incl. cap<=0 clamped to 1, purity. D-41 reseedSweepClock: first primary seeds null clock, primary change clears the epoch, same primary keeps the SAME object, full chip walk never carries an epoch.

### src/web/tests/unit/tsCppParity.test.ts (381) [tracked]
- ARCH-02/G6 harness: mirrors verify_twin.cpp parity_run (1000 steps @ dt 0.01, RW-2 fault rate 0.0015, spare switch at step 250) in the TS engine, 21 doubles/step, byte-exact FNV-1a 64 (little-endian). Gates: TS determinism (two runs identical bytes, all finite); friction ramp arithmetic exact at step 249 (0.01475); DOCUMENTS the real divergence (C++ snaps μ at spare switch, TS decays over a 10 s tail — asserted as decaying shape); commits parity_golden_ts.txt ONLY on first capture or ORBITDECK_REBASELINE_G6=1, otherwise the current hash must equal the committed `# tsHash` (d9fc6b24cd4adac0); G6 C++==TS stays honestly RED/documented (C++ binary reports 8834ee2acbb4375e vs golden d9fc6b24cd4adac0 — noted as unreconciled); divergence sources quantified (noise term, orbit model).

### src/web/tests/unit/ttyExportFidelity.test.ts (231) [tracked]
- K3-18 wrapLine width guard (non-finite/infinite width never blanks or loses a row); wrapLine join === original for 250 chars; header carries every field incl. CONSOLE UNKNOWN for blank/undefined position (K3-56); K3-39 stamp bounds degrade to now instead of RangeError, plausible far-future 2099 honoured, misread MET rejected; K3-54 TTY_LINES_PER_PAGE is DERIVED from page geometry (still 90), shorter page fewer rows, degenerate → 1, painted layout maximal and clearing the footer gutter.

### src/web/tests/unit/tuning.test.ts (171) [tracked]
- D13: plausibility/alignment of the 3D tuning module — compression options increasing and label-aligned, radii/velocities sane, emissive/pulse/LED ranges, dish sway (<1 Hz, <10°), golden-ratio ratio, solar constants, ≥15 COLOR_* constants valid hex ints, axis colours distinct, WHITE=0xffffff/BLACK=0.

### src/web/tests/unit/twinStore.test.ts (318) [tracked]
- ENH-01: ref-counted ticker (StrictMode double start + single stop), paused state identity frozen + live re-sync, plain vs throttled tiers, snapshot referential stability + version bump on acknowledgeAlarm; D-29 repeated listener identities independent and idempotent unsubscribe across plain/throttled/scenario/AAR tiers; D-50 throwing subscriber isolation in scenario and AAR fan-outs; scenario lifecycle: runId bump, RW-2 alarm within 10 s (K5-05 replaced a tautology), authored onset + superseded timer cancel, startup fault armed after 1.5 s; overrideState one-shot.

### src/web/tests/unit/twinStoreHooks.test.ts (185) [tracked]
- D14 frameCoalescedSubscribe: WeakMap cache identity, different bases differ, 3 notifications → 1 rAF, listener once per flush, cancelAnimationFrame on unsubscribe, base unsubscribe, sync fallback when rAF missing; multi-subscriber folds; post-unsubscribe silence.

### src/web/tests/unit/twinStoreRoom.test.ts (303) [tracked]
- ENH-07: one handler registered per room surface; mirrored snapshots ingested only while FOLLOWING and older frames rejected by ts; host streams commits and never ingests mirrors; host release on switching to FOLLOW (sendHostRelease('ROOM-1')); the local ticker does not tear mirrored state while following and local ingest resumes after stopFollowing; D-29 hosting teardown retires only the mirror push; host_command intents (inject normalizes unknown → RW2 fallback, clear clears, unknown command settles synchronously — W59 notes the old .resolves assertion was unfulfillable and RBAC/trainee inject blocked only while hosting); K5-18 host APPLIES remote effects, non-host only toasts.

### src/web/tests/unit/twinStoreScenarioPackBoundary.test.ts (102) [tracked]
- K1-13: refreshScenarioPacks never throws on a resolver missing `invalid`/`scenarios`, null, or non-array invalid; bundled library kept; malformed invalid entries without errors[] tolerated (toast detail path).

### src/web/tests/unit/twinStoreSuccessAssessment.test.ts (227) [tracked]
- W56 S1: criteria-free pack omits the successAssessment key entirely (historical hashes verify; canonical input still ends "telemetryLogCount":512}); a criteria-bearing pack gets a machine verdict in canonical form inside the hash; objectively failed criterion → not-met; the real store record for the default bundled scenario carries a string verdict that is NOT 'verified' nominally; ISS-14c the console AAR carries basis planning_estimate with 95/165 unchanged; undefined assessment hashes byte-identically.

### src/web/tests/unit/twinStoreTicker.test.tsx (92) [tracked]
- D-48: useTwinTicker starts on mount/stops on unmount, per-instance ref balance (two consumers → 2 starts; closing one releases exactly one), StrictMode-safe pairing across remounts.

### src/web/tests/unit/twinTransport.test.ts (733) [tracked]
- ENH-03/D-45: MainThreadTwinTransport pushes snapshots per tick and after mutations, requestSnapshot no-advance, dispose cancels ticker AND polling interval + releases subscribers, command result shape, deep-cloned checkpoint seed preserving mission clock, RW-2 debounce counter ≥ 3 carried in the seed, fallback restores mission clock 42.25, M2 regression the alarm list is restored (pre-fix acknowledgeAlarm was a silent no-op). AutoTwinTransport failover: main mode without worker; worker death after healthy boot transitions to main and the fallback twin continues the FAULT (friction grows after failover — checkpoint carries the private fault, not just visible values); pending commands settled exactly once after timeout/crash/serialization; disposal rejects pending commands without a fallback; 8 s boot watchdog; liveness watch re-arms; deliberate pause does not downgrade; repeated onerror downgrades once; BUG-12 flush acknowledgements (waits earlier mutations only, concurrent flush boundaries, rejects on crash/dispose/timeout/error-reply, M8 mutation queue capped at 500 keeping the RECENT window). VITE_TWIN_TRANSPORT=main documented (jsdom has no Worker).

### src/web/tests/unit/unityTuningParity.test.ts (149) [tracked]
- Web ↔ Unity: 19 hand-mapped constant pairs (17 in SrdSatelliteRenderer.cs + 2 orbit constants in SrdViewerBootstrap.cs, SRD-14), parsed from `private const float NAME = vf;` and merged; map covers every declared constant (anti-vacuity length 19); values byte-identical; each constant cites "// tuning.ts <NAME>" in one of the two Unity files. Colour constants deliberately excluded (covered by the FLIR parity suite; status colours mid-re-architecture).

### src/web/tests/unit/viewerContextLoss.test.ts (155) [tracked]
- C3D-03: context-lost and context-restored handlers both registered; lost preventDefaults and routes to recovery; restored also routes to lost recovery (black-context case); THE FIX — unmount removes both handlers so remounts cannot accumulate stale setState-on-unmounted closures (adds==removes per cycle). Implemented as a local listener harness mirroring the source registration, not mounting the viewer.

### src/web/tests/unit/voiceIO.test.ts (345) [tracked]
- ADV-03: exact phrases match without confirm, fuzzy near-miss unambiguous executes, free dictation and confirm words rejected by grammar; every VOICE_COMMAND_PHRASES entry round-trips to its command; alpha-spelling; confirm state machine (set/tryResolve/cancel/clear, wrong-burst cannot resolve, dispose clears); PushToTalkSession cumulative resultIndex no double-execute and confidence selection; annunciation diffing (once-only, ack-skip, mute, disabled no-op, reset on new run, eviction never re-speaks resident alarms at the 400 cap).

### src/web/tests/unit/voiceLoopSafety.test.ts (175) [tracked]
- K3-17/K3-57/K3-58/K3-59: formatMissionStamp finite guard ('--:--' never T+NaN:NaN; signed stamps byte-identical); loopbackLevel [0,1] clamp with non-finite tx → 0 and non-finite gain → unity; frozen DEFAULT_LOOP_CHANNELS (3 channels) and DEFAULT_CALLSCRIPT (10 unique ids incl. vo-liftoff) reject mutation at every depth; voiceSession subscribed callouts still drive; unsubscribe returns undefined (idempotent) and detaches.

### src/web/tests/unit/w104ContractParity.test.ts (152) [tracked]
- Five copies of the 12 W104 node names (this folder's gltfPipeline.test.ts array, w104-manifest.json, SatelliteGlbImporter.cs REQUIRED_NODES, SrdSatelliteRenderer.cs BindNodes switch incl. StartsWith roots, SrdSceneBuilder.cs SATELLITE_REQUIRED_NODE_NAMES) each parse to exactly 12 unique entries and agree node-for-node; renderer binds every contract node (the silent-miss guard from REVIEW.md #3).

### src/web/tests/unit/webxrManager.test.ts (358) [tracked]
- D15: isSupported matrix; enterAR toasts for no-XR and unsupported; requestSession features {requiredFeatures:['hit-test','local']}; session-change callback true/false and not-on-failure; exitAR ends session, cleans overlay, is total even when session.end() returns undefined (production note says pre-fix it was not); singleton-reset discipline documented in afterEach; D-47 thermal overlay renders hostile id/name/status as inert text (no img/script/b elements parsed) on THIS call's overlay.

### src/web/tests/unit/xrViewerContract.test.ts (107) [tracked]
- A52: applyXrGating returns the SAME object when XR inactive (memo identity); active → new object with dpr [1,1], ibl/cloudLayer false, all other fields unchanged for every tier; tier derivation regression guard (hardware→2 full dpr [1,2], software→0 safe).

### src/web/tests/unit/zz-scratch-dpr.test.tsx (91) [tracked]
- SCRATCH (named zz- to sort last): mounts the REAL R3F <Canvas> with a FakeRenderer, stubs ResizeObserver/getBoundingClientRect, changes dpr prop and asserts setPixelRatio was called at least once. Logs only otherwise; documented as a scratch probe into R3F re-application of a changed dpr prop. *(Update 2026-12-10: the file has since been deleted from the tree; its entry is kept only to preserve the atlas's enumeration.)*

---

## Findings (ranked most severe first)

1. **A stale capture test ships in the unit suite.** `src/web/tests/unit/__t2b1Capture.test.ts` (untracked) has zero assertions and logs whole state vectors; its own header says "TEMPORARY pre-fix capture — deleted after the golden is recorded". It runs on every `vitest run` and will silently keep passing (or add noise) after its purpose is gone. *(Update 2026-12-10: the file has since been deleted; finding closed.)*
2. **The G2 latency gate is 10x looser than its prose.** `tests/e2e/fdir.spec.ts:9` advertises "<500ms (10x margin over 50ms)" but the assertion at `fdir.spec.ts:124` is `toBeLessThan(5000)` — a 5 s budget, not 500 ms. A 9x regression from the documented contract would pass.
3. **Test type-checking is CI-only, not wired into this package.** `src/web/tsconfig.json:3-6` references only app+node projects, and no package.json script runs `tsc -p tsconfig.tests.json` — but CI does (`.github/workflows/ci.yml:148-149`, the "Typecheck tests" step; D-12 comment at :143-147), so the "web-test TypeScript checks passed" claim in `src/web/docs/design-coverage.md:31` is backed in CI while a local `npm run build`/`npm test` never type-checks the test tree. *(Corrected 2026-12-11: supersedes the earlier "no gate wired" claim — see corrections.md, addendum batch 6.)*
4. **`g1SpacecraftProfile.test.ts`'s header claim is stale.** It says the suite "FAILS BY DESIGN TODAY" because `src/data/spacecraftProfile` does not exist (lines 4-9), but the module exists and the suite imports it successfully; the header misstates current reality (doc drift inside a test file whose job is truth).
5. **e2e suite is single-worker and CI-retried past sensitive measurements.** `playwright.config.ts:15` forces `workers: 1` and `:14` retries once in CI; combined with wall-clock gates (perf p95, remount soak heap, G2 latency) this makes retries the de facto flake absorber for timing measurements — several specs go to lengths (K5-02 status lines, CDP heap, settle loops) precisely because of it.
6. **`tsCppParity.test.ts` writes into the source tree on first capture.** `tsCppParity.test.ts:313-316` writes `src/models/twin/parity_golden_ts.txt` whenever no committed golden exists (`bootstrapping`), so a fresh clone's vitest run mutates the repo — and the G6 claim stays honestly RED with two unreconciled hashes (d9fc…golden vs 8834…binary) recorded in a comment at lines 356-358.
7. **The vacuity probe was unenforced; the hardcoded copy is now deleted and the canonical probe is gated.** *(Resolved 2026-12-10; replaces the original finding that `__vacuityProbe.mjs` hardcoded `D:/OrbitDeck` at line 9 and was excluded from every gate.)* The canonical probe is `tools/vacuityProbe.mjs` (283 lines, repo-relative), dynamically scanning BOTH suite trees — `tests/unit` and the `src/`-colocated suites — via `TREES`/`collectTestFiles` instead of the original frozen 30-file list; it exits 1 on an unasserted named spy or vacuous body and 2 when an audited directory is missing. Enforcement: `npm run test:vacuity` (`package.json:15`) runs it directly, and `tests/unit/vacuityProbe.test.ts` shells it under vitest, so CI's whole-suite `test:json`/`test:coverage` runs fail on findings. Classes B′ (counter/capture assertion), the environment-stub rule (console/Math.random/Date clock pins counted as `[env-stub]`, never problems) and `it.each` body scanning were added when the scope widened on 2026-12-10. The deleted `src/web/tests/unit/__vacuityProbe.mjs` copy (hard-coded `D:/OrbitDeck` path, frozen list, always exit 0) must not be reintroduced.
8. **`stateHooksDefectReport.md` documents an unfixed HIGH defect.** `src/web/tests/unit/stateHooksDefectReport.md:22-81` records a useSeatOccupancy async-attach subscription leak with a RED test sketch; no corresponding test exists in this slice, so the leak is documented but unpinned.
9. **The web-redesign sweep aborts ALL cross-origin requests** (`web-redesign.spec.ts:25`) and the pilot spec aborts external media (`startup-pilot.spec.ts:9`); the archival-still paths are exercised only through the 503/abort branches, so the live NASA asset wiring has no passing-path e2e coverage.
10. **Coverage thresholds were global-only until 2026-12-10** (`vite.config.ts:286-292`: lines 68 / branches 58 measured 2026-09-21, plus per-directory floors sim/ 80/68, state/ 84/73, services/ 80/65). A large new untested directory could be masked by aggregate coverage; the per-directory floors now bind the three critical trees individually (services/ 80/65 replaces the colocated-only 48/33 artifact floor — the tests/unit + colocated union measures ≈85.8/72.2, so 80/65 is a measured ratchet with honest headroom, not a target). The new untracked redesign specs are Playwright-only and add zero vitest coverage.

## Gate inventory

| Gate | Command | Source |
|---|---|---|
| Vitest unit suite | `npm test` → `vitest run` (jsdom, tests/unit + colocated src/**/*.test) | package.json:11, vite.config.ts:174-294 |
| Vitest + health JSON | `npm run test:json` (outputs/health/web-vitest.json) | package.json:12 |
| Coverage gate (global lines 68 / branches 58; per-directory sim/ 80/68, state/ 84/73, services/ 80/65) | `npm run test:coverage` | package.json:14, vite.config.ts:286-292 |
| Vacuity probe | `npm run test:vacuity` → `node ../../tools/vacuityProbe.mjs`; also shelled by tests/unit/vacuityProbe.test.ts under `npm test` (exit 1 on findings, 2 if audited dir missing) | package.json:15 |
| TypeScript build | `npm run build` → `tsc -b && vite build` (app + node projects only) | package.json:8, tsconfig.json:3-6 |
| Tests type-check (CI-only; no npm script) | `npx tsc --noEmit -p tsconfig.tests.json` (CI step "Typecheck tests") | .github/workflows/ci.yml:148-149, tsconfig.tests.json |
| Lint | `npm run lint` → `oxlint` | package.json:9, .oxlintrc.json |
| Playwright e2e | `npm run e2e` / `e2e:ci` (chromium, 1 worker, :5173, strict unmocked-API) | playwright.config.ts, tests/e2e/_fixtures.ts |
| Perf frame budget (inside e2e) | p95 < 200 ms (PERF_P95_BUDGET_MS), abs ceiling 1000 ms, degraded-skip acknowledgement PERF_ALLOW_DEGRADED_SKIP | tests/e2e/perf.spec.ts |
| Remount soak (inside e2e) | heap growth < 20 MB, tail slope < 1.0 MB/cycle | tests/e2e/remount-soak.spec.ts |
| Visual liveness (inside e2e) | non-black ≥5 %, blue ≥10 %, luminance spread ≥12 (no golden) | tests/e2e/visual-regression.spec.ts, mcc-visual-regression.spec.ts |
| G2 input-to-render e2e | inject→alarm < 5000 ms (prose says 500 ms) | tests/e2e/fdir.spec.ts:124 |
| Adoption generators freshness | `npm run adoption:check` → build-adoption --check + build-limits-register --check, also shelled by limitsRegisterFreshness.test.ts | package.json:18 |
| LOD validator | `node scripts/export-satellite-lod1-glb.mjs` + `node --test scripts/export-satellite-lod1-glb.test.mjs` (manual, not in npm scripts) | README.md:23-27 |
| Preload-set gate (external CI) | "no heavy vendor chunk in the entry's static-import closure" — enforced outside this slice; the vite plugin exists to satisfy it | vite.config.ts:90-91, scripts/vite-plugin-perf01-vendor-dynamic-import.ts |
| Parity G6 (red by design) | `npm test` tsCppParity — TS golden reproduced; C++==TS unreconciled | tests/unit/tsCppParity.test.ts |
| ONNX drift gate (external CI) | `python tools/sync_onnx_to_public.py --check` (named, mirrored by onnxDeployedDigests.test.ts) | tests/unit/onnxDeployedDigests.test.ts:15-16 |
| CSP parity | nginxCspParity.test.ts (source-level; Playwright header check named as the runtime gate) | tests/unit/nginxCspParity.test.ts |
| Hero asset presence | gltfPipeline.test.ts hard-fails on missing satellite.glb; LOD1 contract or documented deferral | tests/unit/gltfPipeline.test.ts:150-188, 381-436 |