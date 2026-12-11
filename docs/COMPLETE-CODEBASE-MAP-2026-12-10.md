# OrbitDeck — Complete Codebase Map (line-by-line read, 2026-12-10)
> Erratum (2026-12-10): `ConsoleButton` was deleted by the queue10 wave; mentions of it below are a dated snapshot and no longer describe live files.

> Method: deterministic inventory first (`git ls-files` = **1,495 tracked files**,
> 334,466 text lines excl. lockfiles / 382,168 incl., 32.4 MiB), then ten parallel
> slice readers each reading every file in scope in full, plus a mechanical extractor
> (`.sweep-extract/digest.md`, 2.5 MB — per-file lines/hash/header/exports/routes/
> socket events/test names/TODOs for all 1,495 files) as backstop. Gaps the readers
> honestly flagged (export-swept bodies) were closed by direct reads of
> `windowManager.ts`, `campaignOrchestrator.ts`, `loader.ts` (in full).
> Every file is accounted for below by slice (§9 reconciliation).

---

## 1. What OrbitDeck is

A satellite mission-operations training product with four runtime surfaces sharing one
physics truth:

1. **Web console** (`src/web`) — React 19 + R3F 3D viewer, MCC (Mission Control Center)
   window system, FDIR drills, campaigns, AAR/certification, multiplayer rooms, AI copilot, ML monitor.
2. **Server** (`src/server`) — Express + Socket.IO gateway: auth (RS256/HS256 JWT), rooms,
   hash-chained signed journals, AAR store, scenario packs, telemetry datasets, federated ML, commercial accounts.
3. **C++ fallback twin** (`src/models/twin`) — reference re-implementation of the TS engine,
   parity-verified by FNV-1a hash (G6 currently red-by-design, descoped in CI).
4. **Unity SRD viewer** (`unity-srd-viewer`) — Sony Spatial Reality Display volumetric mirror
   of the web twin over the same socket protocol.

Plus ML detectors (IsolationForest → ONNX, browser inference), shared contracts
(`src/shared`) as the single source of truth both web and server import, a 30-file tool
suite, a 307-file docs/research/vault corpus, and an 18-agent `.claude` fleet definition set.

---

## 2. Shared contracts — `src/shared/` (15 files, the load-bearing layer)

Both halves import via relative `.js` specifiers; design pattern is repeated everywhere:
compile-time agreement proofs, fail-closed degradation, backward-compatible hash fields appended last.

| File | Lines | Contract |
|---|---|---|
| `faultNames.ts` | 108 | `SUPPORTED_FAULT_TYPES` (7) `:26`, library alias map (10) `:52`, `normalizeFaultType:104`; fallback `RW2_BEARING_DEGRADATION:39` |
| `commandVocabulary.ts` | 137 | `FLIGHT_COMMANDS` (12) `:38`; `TRAINEE_ALLOWED_COMMANDS` (3) `:101`; voice phrases `:118`; header count "9" stale vs actual 12 |
| `commandVocabularyValidation.ts` | 146 | Uplink-surface gap audit; `ok=false` whenever gaps cited `:98` |
| `scenarioSchema.ts` | 284 | Scenario DSL validator SSOT; `validateScenarioDocument:186`; intensity [0.1,2] `:120` |
| `successCriteria.ts` | 446 | ~19-rule evaluator; `unevaluable≠pass` `:14`; two rules permanently unevaluable |
| `successCriteriaWiring.ts` | 197 | Criteria→certificate reduction; empty=`not-assessed`, any unevaluable=`indeterminate` |
| `aarCanonicalization.ts` | 205 | Certificate SHA-256 canonicalization; non-finite throws; trailing-field hash preservation `:188` |
| `roomEvents.ts` | 264 | Typed socket contract both directions; agree-proof `:263` |
| `missionJournal.ts` | 460 | Hash-chained journal + RS256 head signing; pure-JS SHA-256 fallback `:110` |
| `federatedRounds.ts` | 238 | FedAvg contract; explicitly NOT formal DP `:10`; norm guards throw |
| `commercial.ts` | 691 | Plan catalogue SSOT: University ₹200k / Starter ₹600k / Pro ₹1.8M / Enterprise ₹1–2cr `:389`; `USD rate=83:337`; `TRAINING_SKU.available=false:536` |
| `tleRegistry.ts` | 159 | Bundled TLE SSOT (5 fleet + ISS fallback); prior server copy was all-checksum-invalid |
| `fodThresholds.ts` | 104 | Frozen FOD thresholds/predicates; friction 0.011/0.085/0.0015 `:16` |

Scenarios/campaigns (reader: root slice): archival packs under `src/scenarios/` (validator
CLI `validate_archival_packs.ts:178`, 4 YAML templates pinned to FOD thresholds), canonical
`src/campaigns/pslv-c59.yaml` (10 entries, 12h LEOP) + byte-identical compiled JSON copy (CI gate).

---

## 3. Web console

### 3.1 Physics engine — `src/web/src/sim/` (28 files, 9,009 lines)

`SatelliteDigitalTwin` (`physicsEngine.ts:204`, 2,136 lines, read fully) is the **sole physics
authority**. Walked end to end:

- Thresholds (`:26`): RW-2 warn 0.55A (needs consecutive frames)/crit 0.85A+45°C; battery emergency = temp≥threshold **AND** voltage≤threshold; tank warn-only (no crit tier, by design).
- Orbit: SGP4 (`orbitPropagator.ts`, satellite.js non-finite latch is load-bearing) else sine fallback; SAA box (alt 200–600km, lat (−50,0)); eclipse phase-centred box model via `solarBetaRad` (density 2.1e-13 vs 4.8e-13); solar incidence cosθ=√(1−sin²β·sin²u); wings ±0.3° stagger.
- Passes: LOS countdown re-arms from `NOMINAL_PASS_DURATION_S` (580/620/540/510/590s, `groundStationSeed.ts:54`); RF lock iff in-pass ∧ elevation≥min; SNR=max(0,28−slant/500).
- Arrays: 1361 W/m² or 0 in eclipse; I=(G/1361)·2.1·cosθ.
- 7 fault arms with exact rates/caps/penalties: RW-2 friction (min(0.085, 0.011+elapsed·rate·intensity), rate 0.0015/s, −35HP crit/−15HP warn), cell-2 thermal (−45HP emergency conjunction), ST-1 unlock (−25HP, stars=`tracked_stars_drop_to`??1), overpressure (clamp 12→terminal??24.5 bar, warn-only), comms TX decay 1.5dB/s (−30HP <20dBm), bus rail slew 2.0V/s (−35HP <24V), sensor rail drift (−30HP <−5°C).
- Recovery tails: one factory `buildRecoveryTail:715` for all 8 keys, τ=2.5s/10s exponential approach.
- Commands (`executeCommand:911`): spare switch, safe hold, cell isolate, shed latch (−30W), telemetry query, ST reset→16 stars (deliberately ≠18 nominal), purge (+1.5bar, clears ≤21.0bar), attitude modes (6-allowlist); unknown→`CMD REJ`.
- Thermal relax τ=20s; attitude τ_ctrl=8s; battery WEB-B20 one-topology (totalVoltageV display-only, never a power operand); health=max(5,100−penalties); `CHECKPOINT_VERSION=2:2100`, version-refusing restore.
- **13 of 23 allow-listed fault parameters are inert** (`faultRouting.ts:92-106`) — documented, G2 spike scope.

Transport (`twinTransport.ts` 1,011 + `physics.worker.ts` 241): worker RPC 5s deadline, mutation-ack 10s, boot grace 8s, liveness 3s, mutation log cap **500** (late failover replays recent window only — counted, not hidden). Branching (`branchSimulator.ts`) and headless pack flight-test (`packFlightTest.ts`, tick clamp [1e-3,10]s, 600s cap) share the checkpoint contract.

### 3.2 State / services / utils / hooks / types / data (181 files)

- **twinStore** (`state/twinStore.ts` 1,256): module singleton; ingest → 600×32 ring, 1Hz history cap 120, 5k-event journal; signature-cached rAF-coalesced slice hooks (`twinStoreHooks.ts`). Residual: console AAR formula inlined here (`:1107`) instead of calling `scoring.ts`.
- **missionClock** (pure 1Hz core + singleton), **pollSequencer** (seeded GO/NO-GO, NOGO_P=0.08), **telemetryStore** (Zustand, 5s visibility-aware poll), **trendRecorder** (30-min Float64 rings, resolver-seam sampling), **windowManager** (1,239 lines, read fully: pure ops never mutate, no-op returns same ref; desks MAIN/REDUNDANT/BACKUP; D-40 real focus `focusedId`; strict deserialize bounds 8192px/20000 origin, min-size clamp on load; token subscriptions D-29; per-position persistence `orbitdeck.wm.<position>`, v2 envelope + v1 legacy).
- **Services** (30): apiAuth (cached-mint JWT, generation-guarded, NaN-clock fail-closed), socketService (room client; event contract aliased from shared), liveTelemetryService (NOAA/CelesTrak/ISS/OPS-SAT/ESA-ADB with per-field TTL gates), mlAnomalyDetectorService (ONNX worker + z-score fallback; trained channel is family-level Telemanom — honestly labelled), federatedLearningService (privacy-noise, **not** DP — labelled), commercialService (missing API silently = trial by design), scenarioPackService, saraswatiToolUseService (simulated stream, never self-executes), voiceIOService (Levenshtein≤2, confirm interlock).
- **utils** (25): orbitalGeometry (canonical lookAngles; passLut keeps an independent copy fenced by 1e-9 tests), sunGeometry (UTC-only doy, T2-6 fix), groundTrack/mccTrack/passLut, audioManager/mccTones, webxrManager, telemetryRingBuffer (getFrame returns subarray view — aliasing hazard noted in-file).
- **data** (54): channelCatalog (35 channels, 3 SCIENCE deliberately untelemetered), channelResolver (single resolution seam recording→profile→bundled), spacecraftProfile compiler (all-or-nothing), profileLoader (SPA-fallback guard), groundStations (frozen), mlTrainedModelsMetadata.json (3,103 lines), adoption content (31 prose sections + manifest + generated limits register).

### 3.3 MCC console — `components/mcc/` (100 files: 16,362 src + 21,080 test lines)

- One command grammar/gate reused by terminal, checklist snippets, voice uplink (`commandConsoleLogic.ts:246,425,497`): parse (single numeric coercion, K3-23 cross-surface parity) → seat fail-closed (trainee = server's exact 3) → route → ACK (5s, command+params+seat; **no wire nonce**) → echo only on OK. Known-but-forbidden = NOT AUTHORIZED.
- Timeline (`timelineMath.ts` 1,022): one signed-MET axis, anchored once; seek outside retained buffer = OUT_OF_BUFFER (no clamp, no fabricated T+0); malformed rows degrade per-row.
- Docked + floating share one panel registry + one sampling fold (`panelSampling.ts`); persistence per-position 500ms debounce.
- Modal chrome: MCC dialogs defer Escape to registry layer when hosted (buried modal neither closes nor claims).
- Risks: duplicated `lapCaption` (component vs leaf, different wording); annotation overlay mounted only with `annotations=[]` (dead feature); alarm CLEAR path dead live (engine latch debt, `alarmLogic.ts:282`); naming traps in two test files.

### 3.4 3D viewer — `components/3d/` (67 files)

Scene: XR → GPU/quality contexts → Earth env (`RealisticSpaceEnvironment.tsx` 1,024: photo-2K→procedural, clouds, atmo shader, 3,500 debris tier-2, orbit ring, sole `sceneSunState` writer) → LVLH/ECI rig → GLB-or-procedural satellite + echo pool → cones/beams → camera rigs. W104 node contract in `satelliteGltfPipeline.ts:148` (BUS/RADIATOR/RW_[1-4]/ST_[12](_LENS)?/PANEL_[PORT|STARBOARD]_[123]/LED_BEACON; dish whole-segment ranking). Tiers: software rasteriser→tier0 (no IBL/normals); LOD swap 25u; `?perf=1` frame probe. Zero-per-frame-alloc contracts pinned by tests.
Risks: **ConstellationFleetView + spatialSeatModel orphaned** (built/tested, never mounted); `disposeTextureCache` dead claim (no caller); procedural↔GLB parity drift (eclipse panels, ST-2 blink, dish sway GLB-only); NaN temp renders white-hot in thermalPalette (caller-guard only); session-cached asset probes; `Math.random()` clouds; `THREE.Cache.enabled` global toggle race; render-time ref write in keymap.

### 3.5 Remaining components (130 files)

- **layout/** (15): shared Modal primitive (trap/restore/refcounted scroll-lock), ModalLayer single Escape dispatcher, registry of 19 modals (`modalRegistry.tsx:181`, escapeOrder uniqueness asserted), MissionHeader, WorkspaceGrid (seat-aware uplink routing), ColdEntryBanner.
- **console/** (12): TelemetryDashboard (NO DATA honesty, 250ms alarm floor pinned), OrbitGroundTrackMap (NO POSITION FIX, never fabricated), ReactionWheelChart/Sparkline (NaN→gap).
- **landing/** (10): hero film gated by visibility/reduced-motion/saveData, rehearsal preview, pilot section (mailto only), viewRouting (landing omits `?view=`).
- **adoption/** (8): generated registry (31 sections), safe markdown renderer (href whitelist, no innerHTML), FMECA mapper (unmatched lines first-class). Drift risk: hard-coded "seven fault models" prose (`FmecaMappingModal.tsx:207`).
- **aar/** (8): AAR modal + qualification certificate (hash-bound cert number, synthetic records barred from export/print/sign, baseline always qualified as planning estimate). Duplicate `BENCHMARK_DISPLAY_SCALE_SECONDS=180` in two files.
- **ccsds/** (6): synthetic frame inspector (BCD time, CRC-16-CCITT, 2% corruption must read CRC FAIL). Caveat in-file: payload random, parsed values from live state — an inspector, not a decoder.
- **theater/** (5): journal replay with signed-vs-chain verification (never silently downgrades signed→chain).
- **fleet/** (5): static 6-sat demo fleet, honestly footered.
- **debrief/** (5): counterfactual fork debrief (branchSimulator consumer).
- **scenarios/** (4): authoring modal — publish gated on flight-test of exact current text.
- **replay/** (4): transport bar + strict CSV import (25MB cap, failed parse loads nothing).
- **pilot/** (4): self-fetching pilot report (empty≠unreadable≠failed states).
- **multiplayer/** (4): two-seat room modal; role pickers mirror server RBAC exactly; dead observer host-command path (unreachable, pinned).
- **live/** (4): external feeds monitor; header badges distinguish connecting/live/stale/datasets-missing; sentinels never presented as readings.
- **fdir/** (4): sequential checklist, uplink-gated steps, §3.A auto-verify debounce (one `W59-FDIR-BAND-TO-DO` marker).
- **commercial/** (4): catalogue rendered programmatically from shared contract; named-seat is the only unit; visibility window labelled "planned — not enforced today".
- **ui/** (3): ConsoleButton (**zero consumers**), SeverityChip.
- **spaceweather/** (3): HUD with per-feed freshness badge; shielding honestly "not modelled".
- **mathworks/** (3): Simulink reference viewer (static stub by design; disabled SLX button carries a dead onClick).
- **fod/** (3): rulebook modal; 4 of 9 triggers still literal prose (drift risk).
- **ai/** (3): SARASWATI copilot — never claims an LLM; per-bubble engine stamps; gateway-loss reasons surfaced.
- **ml/** (2): anomaly monitor — weakest honesty point in the slice: absent RW-2/cell/node inputs seeded nominal into inference vectors instead of skipping (only solar-1 skips).
- **instructor/** (2): injection deck; "24 V redline" literal vs shared 24.5V (drift risk).
- **campaign/** (2): PSLV-C59 runner over orchestrator.
- **ErrorBoundary** (2+1): two tiers (root retry-in-place uncapped / route retry capped at 3→reload).
- Loose contract suites pin dialog semantics (exactly one dialog per tool) — mocks went stale silently before, hence the guards.

### 3.6 Tests & config (154 + 25 files)

- Vitest jsdom collects `tests/unit/**` (127 test files + `stateHooksDefectReport.md`, 128 total; updated 2026-12-10) **and** co-located `src/**/*.test.*` (~500 files across slices). Three harness seams built against jsdom+R3F vacuity: workerHarness, r3fHarness, r3fHostConfig (real reconciler).
- Playwright (20 specs, chromium, 1 worker): strict-unmocked-API default; journeys = drill→AAR→cert, pilot scoping→FMECA→export, FDIR inject→recover, MCC keyboard/deep-link, campaign, launch sequencer, render/perf (3D liveness floors, strip-motion with rAF-kill control, 20× remount soak <20MB).
- Real gates live in config (`vite.config.ts`: coverage L68/B58 measured 68.37/58.98; oxlint; `tsc -b && vite build`); all `gate*.txt` are stale captured logs (541–653 tests). The test tree's former non-test members have been cleaned up (2026-12-10): `__vacuityProbe.mjs` (hard-coded `D:/OrbitDeck`, frozen 30-file list) is deleted — the canonical vacuity probe is `tools/vacuityProbe.mjs`, dynamically scanning `tests/unit` (127 files), exiting 1 on findings (2 if the audited directory is missing) and enforced by `tests/unit/vacuityProbe.test.ts` plus the `test:vacuity` npm script; `__t2b1Capture` and `zz-scratch-dpr` are also gone; `stateHooksDefectReport.md` remains (open RED sketch).
- `covbase3d/coverage-summary.json` + `.tmp-cov-C-json/coverage-final.json` exist as directories (reader initially missed them; verified in reconciliation). `OD-CERT-700000-TN26.pdf` + `package-lock.json` in web root.

### 3.7 Entry

`main.tsx` top-level-awaits profile load before first render (boot race closed by design).
`App.tsx` (509): lazy views, telemetry poll started once, `twinStore.dispose()` on unload/teardown, sample drill refused while room/recording active.

---

## 4. Server — `src/server/` (132 files)

`server.ts` (4,667 lines) read fully in 7 chunks. Boot: dotenv → prod ALLOW_GUEST throw →
duplicated RS256 load/half-pair guard (also `auth.ts` — identical today, drift surface) →
helmet/CSP → CORS (prod wildcard fatal) → **webhook raw-body (64kb) before global JSON (16kb)** →
global limiter → journal constants → Redis-or-memory store → Socket.IO (typed maps, 2min recovery;
Redis adapter async, sticky sessions required) → zod schemas (telecommand 64-key/16KiB caps) →
deny-by-default `authorizeCommandAction` + vocabulary gate → stream pollers → routes →
checkpoint restore **before** listen → shutdown (checkpoint awaited, 8s watchdog).

Routes: health, streams/live|health|tles, `/api/tle/:noradId` (allowlist, demo ids never fetched, 2h cache, bundled fallback), spaceweather (single-flight+backoff), Saraswati canned SSE (no LLM), federated (weightUpdate/global public/roundContribution/closeRound/rounds), JWKS + rotation-status (instructor JWT), auth token/register/revoke, rooms+handover+journal (paged, chain verdict, head re-signed), AAR (owner-scoped, signed export 501 fail-closed without RS256), scenario packs (public list strips createdBy; instructor write; 50/op quota), telemetry datasets (**unauthenticated by design**, 30/min/IP throttle, path-free 503s), metrics (JWT-gated), commercial (plans public; accounts scrypt; billing HMAC-raw-body receipt-before-mutation).

Socket gateway: `join_room` (10/60s×2, capacity GC, detach-prev), `inject_anomaly` (instructor, 5/10s), `clear_faults`, `telecommand_uplink` (single parse, NO_HOST honesty), `host_state` (130/10s, HOST_TAKEN), `host_command` (20/10s, refund-on-parse-fail), `host_release` (charge-first), `disconnect` (resets 7 limiters; operatorJoin deliberately not reset).

Persistence: single serialized queue; AAR JSONL authoritative + `node:sqlite` index accelerator (null-driver = file fallback); retention 10k/32MiB; session store = Redis read-through (15s TTL, generation guard) + WAL RPUSH+LTRIM-256 + 1s-coalesced snapshots + PG write-through; journal hash-chain with append-time RS256 sealing; archives 30min/512; hourly sweep (2h unclaimed/24h hard, live-socket detach).

Findings: **BUG-4 pinned** — `parseKpLatest` `length<2→null` rejects legitimate single-sample Form-2 payloads (`spaceWeatherParser.ts:122`, tripwired). Contradictory webhook pins (401-suite vs 200-gateway-suite; production mount correct). `keys/README.md` stale vs rotate script (no grace) + gitignore. `hasApplied` O(n) full scan per webhook. `@types/node@20` vs `node:sqlite` ≥22.5 suites. 103 test files inventoried by Atlas-11 record + digest (not body re-read — stated limitation, §9).

---

## 5. ML + C++ twin + assets (73 files)

**Twin** (`src/models/twin`, 1,918 lines): FNV-1a over fixed 21-double/step vector (offset 14695981039346656037, prime 1099511628211). TS golden `d9fc6b24cd4adac0` vs C++ `00fff8b8c443fbd3` (MSVC post-TWIN-01) → **G6 fails by value in every enforcing build**; CI descopes (`-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`). Divergences pinned: spare-switch snap vs 10s τ=2.5s tail; TS-only ±0.04A noise. Gates G1–G7 (G2 map pinned 2.970350A/71.6065°C). Defects: `inc_deg` ctor param ignored (hardcoded 97.4°); stale `8834ee2a…` quoted as current in `parity_golden.txt` + `verify_twin.cpp`; committed `verify_twin.exe` + tracked `__pycache__/*.pyc`; junk file `shared` (27B); hardcoded `D:/OrbitDeck` paths in parity tools.

**ML** (`src/models/ml`, 3,114 lines): 26-slot featurize contract (18 real + 8 zero-pad, test-pinned); IsolationForest(100, contamination 0.03); ONNX opset 17/ml3 parity <1e-5; NaN-corpus refusal; ESA-ADB pickle refusal (C5). `export_onnx` bare `except→None` (silent joblib-only runs). ADCS point precision **0.0249** (398TP/15,579FP). Honesty layer `mlMetadataHonesty.ts` mostly test-only (only `distinctEvaluationDates` has a prod caller). All 4 ONNX pairs models↔public byte-identical (size+48-bit hash; full re-verification needs CI `--check`).

**Assets/scripts**: LOD1 validator (tri-ratio ≤0.5, 12-node W104) — validator-only despite "export" name; `optimize-satellite-glb.mjs` header advertises meshopt the asset must **not** have; PERF-01 plugin exact-matches `@pmndrs/xr` internals. Provenance gaps: 3/4 fonts + 5 Earth textures lack license files in `public/`; sitemap `example.com`; manifest icons empty; template remnants (hero.png, react/vite.svg, icons.svg, unused woff2).

---

## 6. Unity SRD viewer (226 tracked files, 119 C# read fully, ~20,600 C# lines)

Flow: `SrdViewerBootstrap.Awake` → mint trainee token → Engine.IO `40{token}` → `join_room` →
`mirror_state` frames → `MiniJson` envelope split → `JsonUtility.FromJson<RdwMirrorState>` →
visualizers read `CurrentDisplayedState` (override>live>simulated) → `SrdSatelliteRenderer.ApplyState`
(attitude x=pitch/y=yaw/z=roll, wheel spin, fault tints, FLIR, solar yaw π−θ). Offline simulator
(10Hz) yields iff live ≤2s old; replay recorder (6000-frame ring) tapped from both live and sim seams.

Top risks: **R1 double-fire toggles** — 9 visualizers read router-owned keys unguarded (registry exists, 9 don't consult it) + simulator `[1]–[4]` collision; **R2 fake telemetry** — torquer synthetic dipole, hardcoded guidance sun/velocity, fully synthetic constellation, hardcoded callout strings, none marked "no data"; **R3 fresh-clone build** — Sony plugin git-ignored but referenced, GLTFast unpinned git URL, empty EditorBuildSettings (build depends on hardcoded `SrdBuild.cs` path); **R4 URP transparency** — correct `MakeTransparent` utility unused, ~6 visualizers hand-roll `_Surface` only; **R5** `MiniJson` static parser state + `prev.Wait(2000)` main-thread block; **R6 shipped Main.unity is desktop-only** (no SRDManager).

Tests (26 EditMode): pure statics pinned exactly; wire-format independent-literal test; YAML-contains locks; but all 12 display visualizers have **defaults/toggle-only** tests — rendering logic effectively untested. Evidence: TestResults 140/140 latest (2026-11-04), suite grew 135→140. Editor tooling: GLB importer (sha256 guard → W104 verify, 7 VERIFY-AFTER-FIRST-OPEN markers), scene builder, smoke/play batch gates. ProjectSettings stock except pipeline/VSync contradictions noted.

---

## 7. Root, CI, deploy (71 files)

- **Docker**: two-target (server Node :4000 host-unpublished + nginx proxying API/socket/JWKS/metrics; TLS 443 + demo :80 plaintext); compose fail-fast on `TOKEN_REGISTRATION_SECRET`; `ORBITDECK_DATA_DIR=/repo/data` (S1-1 fix); optional Redis profile; JWT secrets intentionally empty fail-closed; dev keys never copied; self-signed cert baked.
- **CI** (`ci.yml` 799 lines): typecheck app+tests, lint, both suites (serial), coverage floors (server L80/B72/F73/S78), campaign parity, dist-parity greps, preload budget 850k/280k, bundle ≤700KB, GLB≤300KiB/ONNX≤800KiB, docker-smoke, health.json freshness + doc-fact checker with self-test, Playwright, ML dataset-absent skip, twin G1–G5 (G6 descoped), archival packs. `srd-protocol.yml` (325): mock-host gate; **stale Node-20 claim vs Node-22 ci.yml**; no Unity compile in CI (documented gap). `.w56_gates.ps1` has a known defect (`npx run` invalid — lint/build were no-ops when captured).
- **Ignore defense-in-depth**: `.gitignore`/`.dockerignore`/`.hfignore` motivated by real incidents (unanchored `data/` swallowing `src/web/src/data`; HF ignoring .gitignore; committed dev keys).

---

## 8. Docs / research / vault / tools / fleet (307 files)

- **docs/** (60): read-atlas (9 slices + SYNTHESIS + corrections — the repo's own complete-read record, Dec-02 tree superseded), 15 dated Oct folder audits, 6 detailing audits (STATUS queue 5–8 pending), current specs (G1 implemented, G2 spike, pricing, startup set), `continuous-build/health.json` (generated, schema 3).
- **research/** (49): Aug provenance; vault is canonical; duplicate shas verified; 0-byte stray, 2 malformed GIEC JSONs, `v2_result_4/5/6` missing unexplained.
- **OrbitDeckVault/** (83): internal KB only (removed from product, docker-excluded); Index drifted (72 vs 83); Sep analyses snapshot-stale.
- **tools/** (23): gates = catalog validator (`--facts` vs health.json), dataset provenance, vault links, ML corpus, SRD harness/self-test, vacuity probe; generators = health, processed datasets, fetch, ONNX sync, Blender satellite (709 lines), HF push (secret-refusing).
- **.claude/** (30): 18 agents (1+4+11+2), ≤10 live; wave-7 report unfilled template; no in-repo hooks; `settings.local.json` untracked.
- **_archive/** (18) frozen ledgers; **.adoption-drafts/** (40) migrated source ("four drills" stale); **datasets/** (2 tracked; LICENSE_NOTE: OPSSAT imagery CONFLICT, ESA-ADB **no licence**); **outputs/** (3 tracked incl. superseded validator orphan + fsck transcript).

---

## 9. Coverage reconciliation (1,495 = 1,495 accounted)

| Slice | Files | How read |
|---|---:|---|
| docs/research/vault/tools/.claude/_archive/.adoption-drafts/datasets/outputs | 307 | every md/text file full read; binaries inventoried |
| unity-srd-viewer | 226 | every `.cs` full (119); YAML/settings structural; prefab/scene grep-inventoried |
| web sim/state/services/utils/hooks/types/lib/scenarios/data+entry | 209 | engine/store/clock full-body; large services export-swept → gaps closed directly (`windowManager`, `campaignOrchestrator`, `loader` full) |
| web tests/e2e/helpers/setup | 154 | e2e+helpers+setup full; 130 unit by describe-title extraction + spot full reads |
| server | 132 | src 20/20 full incl. `server.ts` 4,667; tests 103 by Atlas-11 record + digest (not body re-read) |
| web rest components | 130 | 130/130 full reads |
| web MCC | 100 | 100/100 full reads (16,362 + 21,080 lines) |
| ML/twin/web-scripts/public/docs/assets | 73 | text full; 32 binaries hashed/inventoried |
| web 3D | 67 | 34 sources full; 31 tests by header/describe |
| root-misc (incl. `.w56_*`/`.t10_*` tracked markers, patches) | 45 | full reads; markers group-named |
| shared/scenarios/campaigns/deploy/.github | 26 | full reads |
| web root config | 25 | full reads (`package-lock.json` structural) |
| `src/vitest_web_out.txt` | 1 | captured log artifact |
| **Total** | **1,495** | |

Untracked overflow inventoried (not line-read): `Library/` cache (36k), datasets raw (1,648 binaries), outputs (~1,225 logs), `.claude/worktrees` (156k files), node_modules trees, `.sweep-extract/` (this sweep's own output, 2 files).

Stated limitations (not papered over): server test bodies relied on the prior Atlas-11 complete-read record; 3D test bodies by describe names; unit-test bodies (130) by title extraction; `package-lock.json` structural; PDF bodies inventoried (root reader: binary-only in harness); Unity prefab/scene structural. The mechanical digest covers every file's structure regardless.

---

## 10. Ranked cross-cutting risks

1. **Confidentiality/licence exposure** — strategy vault+pricing already public on GitHub (2026-10-03); ESA-ADB (36GB) claimed CC-BY 3.0 in `LICENSE:31` but no licence per `datasets/LICENSE_NOTE.md:15` + HF audit; real RSA key + `.env` on disk — naive upload leaks (`HF_PUSH_AUDIT_2026-11-05.md:43-50`). **Do not redistribute ESA-ADB.**
2. **Parity claim hazard** — G6 red-by-design descoped; four generations of hashes in docs (`369edbd…/d9fc6b24…/00fff8b8…/8834ee2a…`); operational files quote superseded C++ hash. TS twin is pilot authority.
3. **Orphaned-but-tested features** — 3D fleet view, spatialSeatModel, annotation overlay, ConsoleButton, Unity visualizer rendering logic (defaults-only tests), ML honesty gate (test-only), `disposeTextureCache` (no caller): green tests, absent features.
4. **Inert configuration** — 13/23 fault params do nothing; seeded-nominal ML inputs certify unmeasured channels; Unity fake-telemetry with no "no data" marking; CCSDS synthetic payload readable as decoder.
5. **Duplication drift** — scoring formula (twinStore vs scoring.ts), `lapCaption` ×2, benchmark const ×2, passLut geometry copy, RS256 load ×2, fault-param table (faultRouting vs intended shared home), duplicated diagnostics caps. Each fenced by tests or comments, none by construction.
6. **Mutable-state aliasing** — engine returns live state; ring frames are views; `getStateRef` mutable. Safety is convention, not type.
7. **Lens of small lies** — literal captions ("24 V redline", "seven fault models", rulebook literals, Simulink rows), trial-fallback indistinguishability, visibility window unenforced, sitemap/manifest placeholders, Node 20/22 doc drift.
8. **Single-box fragility** — no remote backup at catalog time; server monolith 4,667 lines; serial-test requirement on a 3.7GB-RAM machine; committed binaries (`verify_twin.exe`, `.pyc`, `.w56_*` markers tracked).

## 11. The house pattern (why the codebase reads the way it does)

Across all ten slices the same discipline repeats: **absent ≠ zero** (NaN/NO DATA/UNVERIFIED
never rendered as 0/NOMINAL/VALID), **unevaluable ≠ pass**, **skipped ≠ scheduled at T+0**,
fail-closed secrets/auth, path-free error bodies, NON-verbatim agreement proofs
(catalogs, event maps, hash chains), tests that pin ticket IDs as executable regressions
(including by-design oddities, so "repairs" go red), and honesty labels on every simulated
surface (canned SSE, privacy-noise ≠ DP, planning-estimate baselines, synthetic frames).
The residual risks above are almost all places where that discipline is fenced by tests/comments
rather than by construction — or where the honest label exists but the underlying feature is unwired.
