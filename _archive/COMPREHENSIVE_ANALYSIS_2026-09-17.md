# OrbitDeck — Comprehensive Strategic & Technical Analysis
**Date:** 2026-09-17 · **Method:** Six parallel read-only research agents, synthesized against `ISSUES_CATALOG_2026-09-12.md`. This is a preliminary analysis, not a completed remediation or independently reproduced audit. Following the research pass, BUG-08 was reproduced with four failing regression cases and repaired; the web typecheck and all 364 web tests across 36 files pass. No other new issue is marked resolved. The requested 70-agent deployment was not performed; six groups of ten plus twenty implementers would total 80, not 70.

**Evidence limits:** Source references below come from agent inspections and require verification against the current working tree. Runtime failures are hypotheses until isolated regression tests confirm them. Resource numbers are estimates, not measured benchmarks. Numeric security scores previously assigned without documented vectors have been replaced with provisional qualitative ratings. Market exclusivity, competitor feature absence, pricing, funding, and timing claims were not externally verified and must not be used as sales claims. Existing catalog items remain open unless separately verified as fixed.

---

## 1. Project Analysis & Strategic Opportunities

**What it is:** a browser-native satellite ops *rehearsal* platform — instructor injects faults, trainee runs detect→isolate→recover against a 3D deterministic twin, AAR scores with evidence. Fleet models for Pixxel Firefly, GalaxEye Drishti, Dhruva P-30, ISRO IMS-1 ship in `src/web/src/sim/spacecraftModels.ts`.

**Market position — complement, not competitor:**
- AGI/STK, OpenC3 COSMOS, Yamcs = C2/ground software. OrbitDeck is the *training layer above them*.
- GMAT/Orekit = propagation libraries, no rehearsal. Cesium = viz only.
- Competitor-validation backlog: compare Slingshot, engineering simulators, and ground-control training offerings using current official sources and demonstrations. No strongest-competitor ranking or absent-feature claim is established here.

**Defensible advantages already in the codebase:**
- Determinism moat: 100 Hz JS engine + C++ twin with FNV-1a determinism + 33-assertion CTest harness.
- ADV-01 counterfactual branching (fork what-if from any replay frame), ADV-02 hash-chained tamper-evident mission journal, ADV-05 RS256-signed federated rounds, verified ONNX IsolationForest detectors (SENSOR_SOLAR 29/30 recall), CCSDS CRC-16 inspector, closed-grammar voice I/O.

**Positioning recommendations:**
1. Test the positioning: *browser-based subsystem-FDIR rehearsal with repeatable, evidence-backed debriefs*. Do not claim exclusivity or a market-entry window without current competitive research.
2. Test an India-first commercial pilot with local-currency team pricing and a separately costed private-data deployment option. Compare per-seat, per-team, and per-course willingness to pay through interviews; pricing and regional hosting are proposals, not implemented capabilities.
3. Run a supervised pilot with at least two operator teams and one university team. Measure baseline vs trained median recovery time, incorrect-command rate, instructor preparation time, and retention on an unseen scenario. Suggested go/no-go targets: 20% lower recovery time, no increase in unsafe commands, and 30% less instructor preparation. These are proposed success criteria, not achieved outcomes.

**Gaps weakening position:** claim-integrity residue (`Corrected Claims v2.md` documents refuted figures — diligence killer); only 4 runtime scenarios vs. roadmap's 100; room journals and federated state require durability review; AARs already have JSONL persistence and scenario packs have file persistence, so a blanket claim that all records disappear on restart is incorrect; no live Yamcs/OpenC3 ingest bridge yet; WebXR/voice Chromium-first and English-only.

---

## 2. Issues & Required Fixes (new findings beyond the 41-item catalog)

### Immediate triage (priority, not a confirmed Critical severity)
| ID | Issue | Location | Effort |
|----|-------|----------|--------|
| ⚡BUG-07 | **No process-level error handling + async Express-4 handlers crash the gateway.** No error middleware, no `unhandledRejection`/`uncaughtException` handlers. `GET /api/telemetry/esaadb/:channel` is async with no try/catch; TOCTOU/EACCES in `readEsaAdbLines` throws → Node 20 kills the process, no 5xx sent. | `server.ts:3129, :3049` | 1–2 h |
| ⚡SEC-11 | **Unauthenticated scenario-pack listing.** `GET /api/scenarios/packs` lacks `verifyAuthHeader` — anonymous callers enumerate all instructor pack IDs + raw YAML (fault routing, thresholds). Provisional severity: Medium; no validated CVSS vector. | `server.ts:1894` | 0.5 h |
| ⚡SEC-12 | **Unauthenticated `/metrics`** — recon surface: sessions, engine counts, RSS, handshake failures, cache ages. Provisional severity: Medium; no validated CVSS vector. | `server.ts:3175` | 0.5 h |

### High
| ID | Issue | Location | Effort |
|----|-------|----------|--------|
| ⚡SEC-13 | **Unbounded AAR JSONL + O(file) read amplification.** No size cap/rotation; `readAllAars` re-parses the entire file on every GET/verify — linear disk+RAM exhaustion vector. Provisional severity: Medium; may rise with deployment exposure. No validated CVSS vector. | `persistence.ts:84-142` | 1–2 d |
| ⚡SEC-14 | **Socket relay resource bounds.** Explicit application-level frame limits and shape validation need review. Resource estimates are not measured throughput and omit transport overhead, serialization, and actual room occupancy. Choose a frame cap from representative legitimate snapshots; reject oversized input before relay and verify normal training sessions still work. | `server.ts:780, 2282-2357` | 0.5 d |
| ⚡SEC-15 | **XFF rate-limit bypass.** `trust proxy 1` default; direct deployments let clients rotate `X-Forwarded-For` for fresh limiter buckets. Fix: `TRUST_PROXY_HOPS=0` unless behind proxy. | `server.ts:121-122` | 2 h |
| ⚡SEC-16 | **nginx serves SPA with zero security headers** — no CSP, frame-ancestors, nosniff, HSTS, `server_tokens off`. Clickjacking unmitigated; helmet only covers the Node origin. | `deploy/nginx.conf:20-77` | 3 h |
| ⚡BUG-08 | **Worker RPC timeout never settles the promise.** `pending.delete(id)` but no `reject` — `executeCommand` awaiters hang forever, undrainable. | `twinTransport.ts:211-214` | 2 h |
| ⚡BUG-09 | **Replay overrides don't refresh `lastState`** — mutations during replay are journaled against the *live* clock, corrupting ADV-01 debrief forks. | `twinStore.ts:534-601` | 1–2 h |
| ⚡BUG-10 | **Duplicate-socket race on `connect_error` retry** — first socket + `bindCoreHandlers` listeners leak. | `socketService.ts:174-252` | 2–3 h |

### Medium
| ID | Issue | Location | Effort |
|----|-------|----------|--------|
| ⚡SEC-17 | Unbounded scenario-pack growth per operator (no count/byte quota). | `persistence.ts:209-219` | 0.5 d |
| ⚡PERF-13 | Journal archive retains 64 full journals — worst case ~1.3 GB retained; count-capped, not byte-capped. | `server.ts:689-714` | 0.5 d |
| ⚡BUG-11 | `host_state` payload only `typeof`-checked, no byte cap → amplification surface (see SEC-14). | `server.ts:2282-2330` | 0.5 d |
| ⚡BUG-12 | `WorkerClient.flush()` missing — `getTwinTransport().flush()` throws TypeError on worker path. | `twinTransport.ts:505` | 0.5 h |
| ⚡SEC-18 | Latent DOM-XSS: unescaped interpolation into `innerHTML` in WebXR AR overlay. Fix: `textContent`. | `webxrManager.ts:120-124` | 0.5 h |
| ⚡SEC-19 | Unauthenticated `GET /api/ml/federated/global`; 503/admin errors leak absolute paths and stack text. | `server.ts:1316, 2712, 1596` | 1 h |
| ⚡QL-06 | Build config fully untyped (`} as any` in vite.config) and `noUnusedLocals: false` — this is why QL-02's ~20 unused vars pass tsc. `@types/three` in prod deps. | `vite.config.ts:109`, `tsconfig.app.json` | 0.5 h |
| ⚡QL-07 | `useTwinSlice` freezes mount-time selector closures via `useCallback([], [])` — latent stale-closure trap. | `twinStoreHooks.ts:37-48` | 1–2 h |

**Limited source-review observations, not security certification:** agents reported sanitizers, JSON serialization, explicit CORS controls, and a non-root server container. No adversarial testing was performed in this pass. Absence of a matching code pattern is not proof of absence of a vulnerability.

---

## 3. Enhancements & Modifications

1. **server.ts decomposition (deepens QL-01):** concrete module map — `config.ts` (zod-parsed env) → `metrics/registry.ts` → `auth/jwt.ts` → `data/{csv,esaadb}.ts` → `routes/{rooms,aar,packs,telemetry,ml,federated,streams}.ts` → `sockets/` one file per handler → `app.ts` with `createApp(deps)`. Migrate in that order; shrinks the `__test__` bag coupling 18 test files. 2–3 d. Fixes SEC-08/PERF-04 seams once.
2. **twinStore selector layer:** it is six stores in one (tick ingest, ring buffer, journal, scenario lifecycle, AAR scoring, room mirroring). Hand-written signature strings in `twinStoreHooks.ts` mean a forgotten field = silent stale render. Add normalized `selectors.ts` + split journal/AAR/room sub-stores. 1.5 d.
3. **Scenario DSL versioning:** no `schema_version`, hand-rolled subset validation, `scenario.schema.json` not executed (`additionalProperties: true`), silent id-collision overwrite in `refreshScenarioPacks`. Add schema_version + ajv + web↔server parity test + collision rejection. 1 d. Blocks any scenario marketplace.
4. **Headless sim core:** `physicsEngine.ts` imports `audioManager`/`liveTelemetryService` at module scope and uses `Date.now()` unless pinned. Extract pure `TwinCore` with injected clock/effects + Node golden-vector CLI — the missing harness for real JS↔C++ parity in CI. 2 d.
5. **Socket contract versioning:** `roomEvents.ts` has no `PROTOCOL_VERSION`; `MirrorStatePayload.state` is `unknown` (cast at `twinStore.ts:187`); `host_state`/`host_command` hand-rolled while peers use zod. Shared zod envelope + version handshake. 1 d.
6. **Persistence indexing:** `listAars`/`getAar` O(n) full-file scans per request; pack DELETE lets any instructor delete another's pack. SQLite/indexed store + owner scoping. 1.5 d.
7. **Campaign/store ownership split:** `campaignOrchestrator` hands timing to the store via module globals — one scenario-run owner with explicit event channel. 0.5 d.
8. **Metrics/readiness:** precompute histogram quantiles (currently re-sorts 500 samples ×3 per scrape); add `/readyz` probing Redis/upstreams. 0.5 d.

---

## 4. Advanced Features

| Feature | Why | How | Effort |
|---------|-----|-----|--------|
| **Deterministic sim-time control** (pause/step/rewind/0.25×–8×) | Debriefs + ADV-01 need repeatable time; `startTicker` derives dt from `Date.now()` today | Fixed-step accumulator owning `update(dt)` (engine already dt-parameterized + determinism-tested); route both transports through it; expose in MissionDebrief | M (3–4 d) |
| **Prognostic alarms** — amber predictor 30–60 s ahead | FDIR value is *anticipate*, not react; makes every scenario harder | Bounded Kalman/linear slope over the 600×32 telemetry ring buffer feeding `triggerAlarmIfNotExists`; display-only so determinism holds | S (2–3 d) |
| **Ground-station pass scheduler + comms gating** | Realism + genuine planning skill | `predictPasses`/`planCampaignPasses` already exist (campaign-only) — wire into mission clock, gate `executeCommand`/`telecommand_uplink` outside AOS/LOS | S–M (2–4 d) |
| **Twin plugin registry (ECS-lite)** | Scenario packs + partner fault models scale without forking the engine | `SystemRegistry` in physicsEngine; packs load via `scenarioPackService`/`faultRouting` | L (6–10 d) |
| **Instructor multi-role seats** (Flight Director/CAPCOM/evaluator + authority handoff) | Real MCC crew structure; roles today are only instructor/trainee/observer | Extend `MissionRole`, RBAC-gate socket handlers, journal the handoff | M (3–5 d) |

---

## 5. New Additions & Integrations

1. **Real LLM mission copilot** — `POST /api/ai/saraswati` is a local mock; wire real tool-use reasoning over live state; keep the out-of-band confirmation interlock (`saraswatiToolUseService.ts:141`). S–M.
2. **Space-Track / OEM ephemeris ingestion** — `/api/tle/:noradId` is Celestrak-only; add authenticated Space-Track + OEM parsing for real mission ephemeris. M.
3. **CCSDS real-frame replay ingest** — inspector synthesizes packets today; accepting real pass archives = "train on yesterday's real pass" — a category claim. M.
4. **WASM physics** — compile the existing C++ twin (`extern "C"`, 33-assertion harness) to WASM behind `TwinTransport`: C++ fidelity + shared determinism. M–L.
5. **HLA/DIS interop bridge** — gateway re-exports host mirror as DIS PDUs; unlocks defense/simulation market. L; weakest architectural fit.

*Skip:* WebGPU physics — module was removed in W58, no payoff for 32 channels.

---

## 6. Verification & Testing Strategy

**Biggest current risk — green-by-absence:** coverage thresholds exist but CI never runs `--coverage`; Playwright E2E (3D p95 frame budget, FDIR <500 ms input→render) is scripted but never gates merges; `k6-load.js` exists unreferenced; no security gating; no `src/shared` contract tests (`aarCanonicalization.ts` is hash-load-bearing with no drift test).

| Priority | Action | Effort |
|----------|--------|--------|
| P0 | Enforce coverage in CI (web + add server v8 coverage, thresholds ~65/55), publish artifacts — STATUS 2026-10-01: the WEB half is done (vite.config.ts:118 thresholds lines 68 / branches 58, run in the ci.yml web job and staged into health.json). The SERVER half is still open: measured today there is no `coverage` key in `src/server/package.json` or `src/server/vitest.config.ts` and no coverage step in the server job. The ~65/55 figure was never adopted and has not been replaced — a floor is an owner decision, not a number to be invented here. README now states the web-only scope. | 0.5 d |
| P0 | Wire Playwright into CI as 4th job (chromium, retries:1, trace artifacts) — activates the dead frame-budget and FDIR-latency gates | 1 d |
| P1 | `src/shared` contract suite: schema parity, `aarCanonicalization` cross-boundary hash drift, `roomEvents` event-name drift | 1 d |
| P1 | `npm audit --audit-level=high` gate + Renovate PRs; `fast-check` property tests over zod schemas (scenario DSL, room payloads) | 1.5 d |
| P2 | Persistence round-trip tests (tmp-dir JSONL ordering) + `pg-mem` Postgres path | 1 d |
| P2 | k6 smoke lane (short VU ramp vs built gateway), non-blocking → blocking on budget breach | 1.5 d |
| P3 | R3F mount tests (`@react-three/test-renderer`) + axe a11y on modals | 2 d |
| P3 | Manual UAT checklist: venue Wi-Fi TTI, multi-console room drill, cert-PDF verification | 1 d |

Physics determinism (`physicsGolden.test.ts`, `determinismRun.test.ts`) is the strongest area — keep and extend it.

---

## 7. Per-issue triage and acceptance register

This register supersedes the severity groupings above. Effort estimates include ordinary regression work but exclude procurement and production migration. Timelines are relative to approval. Existing 41 items remain in `ISSUES_CATALOG_2026-09-12.md`; that historical catalog is not a current closure ledger.

| ID | Severity / priority | Dependencies | Timeline | Acceptance evidence |
|---|---|---|---|---|
| BUG-07 | High / P0 | Express error boundary, telemetry IO | Before external demo | Mock unavailable reader in isolated test; controlled 5xx, subsequent healthy request succeeds; do not suppress fatal process errors and continue blindly |
| SEC-11 | Medium / P1 | Identity policy, pack client | Week 1 | Private pack listing denies anonymous access; authorized UI remains functional; determine whether public packs are intentional |
| SEC-12 | Medium / P1 | Monitoring deployment | Week 1 | Scraper authenticates or endpoint is private; anonymous external access denied |
| SEC-13 | Medium / P1 | SEC-01/07, persistence migration | Sprint 1 | Quotas, indexed pagination, restart round-trip; record p95 latency and heap at 1k/10k/100k synthetic records |
| SEC-14 / BUG-11 | High / P1, one underlying issue | SEC-04, shared snapshot schema | Week 1 | Valid max-size snapshots work; over-limit input rejected; measure normal-room egress and event-loop delay |
| SEC-15 | Medium / P1 | Actual proxy topology | Before deployment | Trusted proxy addresses explicitly configured; direct requests cannot influence client identity via forwarded headers |
| SEC-16 | Medium / P1 | HTTPS termination, asset origins | Week 1 | Header assertions on actual SPA responses; CSP report-only trial then enforcement; verify workers/WASM/assets still load |
| BUG-08 | High / P0; fixed in unit scope | Worker failover lifecycle | Completed 2026-09-17 | Four new cases initially failed: timeout, crash, serialization, disposal. All now pass; callers settle and replay occurs once per pending command |
| BUG-09 | Medium / P1 | Replay semantics, journal clock | Week 1 | Seek to a pinned frame, make a benign local action, assert journal time matches defined replay policy; live/replay transitions covered |
| BUG-10 | Medium / P1 | Socket connection lifecycle | Week 1 | Mock failed handshake with concurrent callers; exactly one active socket and no orphan listeners after retry/close |
| SEC-17 | Medium / P2 | Pack owner identity, storage policy | Sprint 1 | Per-owner count/bytes cap, atomic writes, authorized delete, quota reclamation tests |
| PERF-13 | Medium / P2 | Journal retention policy | Sprint 1 | Byte-bounded eviction and heap plateau during isolated fixture churn; 1.3 GB figure above is only a rough scenario estimate |
| BUG-12 | Medium / P1 | Define flush acknowledgement semantics | Week 1 | Worker flush waits for agreed barrier or rejects on failure; no TypeError; not repaired by BUG-08 |
| SEC-18 | Low / P2 | DOM overlay renderer | Sprint 1 | Render text through DOM text nodes; special characters stay literal; no script execution tests against deployed targets |
| SEC-19 | Low / P2 | Model-sharing policy, logging | Sprint 1 | Decide intentional public data separately; redact internal errors and verify private data access controls |
| QL-06 | Low / P2 | Vite types, warning cleanup | Sprint 1 | Remove broad cast only after correct config typing; typecheck/build and preload gates pass |
| QL-07 | Low / P2 | Store selector contract | Sprint 1 | Rerender hook with changed selector dependencies; snapshot follows current selector without subscription leak |

### Verification performed after research
- `src/web/src/sim/twinTransport.ts`: retains timeout resolvers until failover; transfers resolve/reject callbacks to fallback results; disposal cancels pending calls without starting a fallback.
- `src/web/tests/unit/twinTransport.test.ts`: four added regression cases; targeted suite **11/11 passed**, including a second verbose verification.
- Web TypeScript project build: **exit 0**.
- Full web suite: **36 files / 364 tests passed**, 23.27 seconds on this machine. These are unit-suite timings, not product performance measurements.
- Remaining warnings: Vite config `__dirname` native-loader compatibility; duplicate Three.js instances in two test files. Server suite, production build, browser E2E, and load benchmarks were not rerun.
- Scope caveat: replay-on-failover is existing best-effort behavior, not proof of exactly-once effects across an executed-but-unacknowledged worker command. Add command IDs/checkpoint reconciliation before claiming that guarantee.

### Beyond the requested categories
- **Evidence governance:** separate measured, source-confirmed, proposed, and unverified claims; link each release claim to a CI artifact. Do not reuse historic counts as current proof.
- **Operational readiness:** define backup retention, restore drills, owner assignment, observability, data deletion, and an incident procedure before hosting customer records.
- **Integration governance:** review data licenses and consent for real telemetry; use read-only adapters first and isolate customer datasets. A copilot should remain advisory with explicit confirmation for state-changing actions.
- **Commercial validation:** prioritize repeatable training content and measurable learning outcomes before a broad plugin marketplace or simulation interoperability project.

## 8. Recommended Execution Order

1. **Now (P0):** BUG-07 process error handling → SEC-11/12/14/15 auth & amplification fixes (all small, high leverage) → BUG-08/09/10.
2. **This week:** Test-strategy P0 items (coverage + Playwright in CI); nginx headers (SEC-16); continue the in-flight 41-item catalog fix-through (Tasks 2–5).
3. **Next sprint:** server.ts decomposition; persistence indexing (SEC-13); scenario DSL versioning; headless sim core.
4. **Strategic bets:** deterministic sim-time control + prognostic alarms (fast wins), then pass scheduler, multi-role seats, plugin registry; integrations: LLM copilot + CCSDS real-frame ingest first (strongest differentiation per effort).
