# OrbitDeck — complete-read synthesis

Date 2026-12-03. Branch `spike/g2-fault-contribution`, HEAD `99d59f76` **plus a
substantial uncommitted working tree** (156 modified files, ~7,350 insertions
of uncommitted redesign/startup work, ~40 untracked files). Evidence base: the
nine slice atlases in this directory, 1,282 per-file entries over the whole
repository (vintage 2026-12-03; not every on-disk file is entered — see README note), cross-checked where noted in `corrections.md`.

---

## 1. What the system is

OrbitDeck is a **browser-based satellite fault-rehearsal platform** for
small-satellite teams: inject a declared subsystem fault into a deterministic
spacecraft twin, work the recovery procedure in a mission-control console, and
end with a scored, server-stored, cryptographically verifiable after-action
record (AAR). It is explicitly *not* a mission-control system and not connected
to real vehicles — every public surface says so.

Three runtimes, one authority chain:

| Runtime | Role | Location |
|---|---|---|
| TypeScript twin | **Authority.** 7 fault models, orbital/thermal/ADCS/power physics, deterministic ticks | `src/web/src/sim/physicsEngine.ts` (2,265 lines), `src/web/src/sim/` |
| C++ twin | Fallback/parity counterpart (G6 gate, FNV hash compare) | `src/models/twin/` |
| Unity SRD viewer | Sony Spatial Reality Display volumetric viewer (satellite model, ground track, gauges) | `unity-srd-viewer/Assets/` (C#) |

Around them: an Express + Socket.IO server (`src/server/src/server.ts`,
4,667 lines, modularized into rooms/, routes/, streams/, commercial/), a React
19 + Vite 8 SPA with a zustand-style store layer, an ONNX/joblib ML anomaly
detector set (`src/models/ml`, mirrored into `src/web/public/models/onnx`), and
an adoption/pricing/limits documentation programme under `docs/` and
`.adoption-drafts/`.

## 2. Architecture map (one page)

```
 physicsEngine (deterministic twin, tick loop)
        │  getStateRef / checkpoint
        ▼
 twinStore ──► scenarios (10 library ids SCN-*-NN, 4 archival packs)
        │        └─ faultRouting, successCriteria, scoring
        ▼
 components/ ── mcc (console, 96 files), 3d (R3F viewer, 74), layout (16),
        │        aar (8), console (12), fdir (4)          [slice 21]
        │   landing / adoption / pilot / fleet …          [slice 22]
        ▼
 services/ ── socketService (gateway relay), aarPersist (POST /api/aar),
        │      aarHistory, liveTelemetryService, scenarioPackService
        ▼
 server.ts ── rooms (admission, journal chain, host relay, WAL)
        │      persistence.ts (AAR JSONL + aarIndex + node:sqlite)
        │      routes/ (telemetry, commercial, metrics, auth)
        │      streams/ (NOAA Kp/X-ray, TLE proxy)
        │      commercial/ (entitlements, billing, audit)
        ▼
 data/ (aar.jsonl, rooms/, billing-events.jsonl)   outputs/health/*.json
```

Census note (2026-12-11 remeasure): slice 21 heads 217 files (206 tracked + 11 untracked) and slice 22 heads 92 (85 tracked + 7 untracked) — all 309 `components/` files on disk (187 `.tsx` + 119 `.ts` + 2 `.css` + 1 `.md`), with no unheaded files and no headings for deleted files. The diagram above corrects the original-snapshot (2026-12-03) figures mcc 100, 3d 67, layout 15 to the remeasured mcc 96, 3d 74, layout 16 (console 12, aar 8, fdir 4 unchanged).

State flow invariants worth knowing before editing anything:

- **Checkpoint version 2** (`CHECKPOINT_VERSION = 2`, additive fields only,
  never bumped for additive changes) spans `physicsEngine.ts`,
  `twinTransport.ts`, server `sessionStore` WAL, and the C++ twin hashes.
- **Parity is a tripwire, not a promise**: G6 is red by design until the C++
  and TS hashes reconcile; the TS golden is reproduced by
  `tsCppParity.test.ts` on every run.
- **The room journal is a hash chain** (signing, tamper evidence, pagination,
  byte ceiling, WAL) with a large server test surface pinning it.
- **AAR identity**: canonicalization + RS256 signing when a key pair is
  configured (HS256-only deployments cannot issue publicly verifiable
  signatures — the UI says so honestly).

## 3. Contract registry (the invariants that go red if broken)

| Area | Contract | Pinned by |
|---|---|---|
| Faults | 7 `SUPPORTED_FAULT_TYPES` + aliases; unknown faults no-op by design (instructor may inject unmodelled strings) | `src/shared/faultNames.ts`, `src/server/tests/wave1SharedContractGuards.test.ts` |
| Scenarios | 10 runtime library ids `SCN-<SUB>-<NN>` = server room allowlist; counts computed, never hardcoded in copy | `faultNames.ts:52-63`, landing/ColdEntry suites |
| Commands | `FLIGHT_COMMANDS.length === 12`; `ACCEPTED_SCENARIO_COMMANDS` 15; only `COMMS_REACQUIRE_SIGNAL` trainee-allowed among G2 commands | `commandVocabularyDepth.test.ts:34`, `wave1SharedContractGuards.test.ts:199` |
| Rate limiters | 15 declared, 15 swept, 7 socket-keyed — exact counts pinned | `sec08LimiterPrune.test.ts:161-204` |
| Parity | TS golden `d9fc6b24cd4adac0`; every 16-hex token in docs fenced by `parityHashTruth.test.ts` (docs still disagree — see §6) | `tsCppParity.test.ts`, `parityHashTruth.test.ts` |
| Landing | Verbatim NASA disclaimer + credits; no `$`/`%` in body; act-1 no src/autoplay until press; act-2 lazy IntersectionObserver + reduced-motion; computed counts | `LandingView.test.tsx`, `LandingViewActTwoLazy.src.test.tsx` |
| AAR | Canonicalization digests agree between export-signed and verify routes | `src/shared/aarCanonicalization.ts:163-166` + server suites |
| Journal | Chain, page order `stored_at DESC, rowid DESC`, trim tie order, byte caps | `journal*.test.ts` (14 suites) |
| Server boot | RS256 half-pair fails closed (exit 1); JWT secret fail-closed; CSP media-src parity with nginx | `rs256HalfPairGuard`, `jwtSecretFailClosed`, `cspMediaSrc`, `nginxCspParity` |
| Unity | W104 node contract (4 copies must agree); scene smoke gate (lights/bloom) | `SrdSatelliteWiringTests`, `SrdSceneSmokeGate.cs` |
| CI | Node 22 everywhere in ci.yml; dist-parity greps (`safeSecretEqual`, privileged-issuance disabled) | `.github/workflows/ci.yml` |

## 4. Ranked cross-slice issues (deduplicated, verified)

Severity ranking by concrete failure scenario. Citations in the slice atlases;
representative ones here. All items below were confirmed against the working
tree unless marked.

### P0 — capability or safety gap live in the product

1. **Commercial plan limits are never enforced.** `checkRoomLimit` /
   `checkTraineeLimit` (`src/server/src/commercial/entitlements.ts:439,486`)
   have **zero call sites**; room creation uses hardcoded
   `MAX_ROOMS_PER_OPERATOR = 8` (`server.ts:912`). A paying enterprise account
   gets exactly what a free seat gets; a downgrade never binds. The module
   header describes the checks as wired.
2. **Follower-seat recovery commands bypass gateway routing.**
   `WorkspaceGrid.tsx:223` hands the FDIR checklist the **raw**
   `onExecuteCommand` while the dashboard (:247) gets `routedExecuteCommand`
   (`routeDashboardUplink`, :202-204). A follower's checklist command executes
   against its local twin instead of the host gateway — the one uplink path in
   the shell that skips the shared routing decision.
3. **WebXR voice-confirm tail bypass.** `webxrManager.ts:228` uses
   `/^confirm|confirmed|execute|yes|yeah|yep$/i`; alternation binds left, so
   "confirm no" matches `^confirm` and **executes** the pending command — the
   exact negation bypass `voiceIOService.isAffirmation` was hardened against.
4. **The billing webhook's shipped behaviour is pinned two contradictory ways.**
   `commercialRoutes.test.ts:576-607` asserts 401; `g4NamedTraineeSeats.test.ts:219-244`
   asserts 200 on the real gateway. One suite documents wiring that no longer
   exists; a mount-order regression is invisible to the other (minimal-harness)
   suites.
5. **Two Unity gates cannot fail.** `SrdBuild.cs:40-55` logs build failure but
   never `EditorApplication.Exit(1)` — CI keyed on exit code accepts a broken
   player build. And `SrdSceneSmokeGate` demands FillLight/intensity≥3.0/Bloom≥0.7
   while the committed `Main.unity` has one directional light at 1.2 and Bloom 0
   — the gate is red at HEAD or the scene drifted after the last pass.

### P1 — correctness/honesty defects with real consequences

6. **Two scenario packs can never mint a verified certificate.**
   `ADCS-ST-003.yaml:85` and `EPS-BAT-002.yaml:78` hit `unevaluable` criteria
   (`successCriteria.ts:240-243,282-285`), forcing `indeterminate` under
   `assessMissionSuccess`. Documented in the scenarios README, not surfaced in
   the campaign that uses them.
7. **Billing replay detection is O(file) per webhook and the trail is
   uncapped.** `billing.ts:408-413` lists the whole `billing-events.jsonl` on
   every event; the AAR log was capped, this one wasn't.
8. **`/api/spaceweather` restamps cache freshness from stale feeds**
   (`server.ts:1794`), so `/metrics` `cache_age_seconds` reports fresh for
   hours-old data — defeating the staleness observability it exists for.
9. **A failed AAR index backfill is never retried in-process**
    (`persistence.ts:466-482`): one transient disk error permanently degrades
    every AAR read to a full-file scan for the process lifetime.
10. **Commercial signup is two non-atomic writes**
    (`routes/commercial.ts:380-387`): seat-provision failure leaves an orphan
    account; retrying creates a second one.
11. **A deprecated, ownership-free `deleteScenarioPack` remains exported**
    (`persistence.ts:833-845`) — one new importer re-opens arbitrary pack
    deletion with no compile-time warning.
12. **The RS256 half-pair boot guard is duplicated verbatim**
    (`server.ts:154-197` vs `auth.ts:72-131`) — two fail-closed copies that can
    drift silently.
13. **C++ twin header contradicts its implementation on J2 precession**
    (`orbitdeck_twin_model.h:190-199` says unimplemented; `.cpp:116-129` and
    README implement it). An editor following the header's own "delete
    unbacked claims" rule would delete live physics and shift the G6 hash.
14. **The compiled twin silently ignores inclination** (`inc_deg` accepted,
    unused; latitude hard-codes 97.4° at `.cpp:136`) — a 53° GalleyEye caller
    gets an SSO ground track with no warning.
15. **Parity documentation exists in four mutually contradictory generations**
    (see §6) — plus `verify_twin.exe` (tracked, built 2026-10-20) predates the
    TWIN-01 model change it is used to verify.

### P2 — test-integrity and maintenance hazards

16. `__t2b1Capture.test.ts` — zero-assertion "TEMPORARY" capture script ships
    in every vitest run (verified).
17. `fdir.spec.ts:9` prose promises "<500 ms"; the assertion is
    `toBeLessThan(5000)` — a 9× regression passes.
18. Test type-checking is unwired locally: `tsconfig.json` solution omits
    `tsconfig.tests.json` and no npm script runs it — but CI does
    (`.github/workflows/ci.yml:148-149`, the "Typecheck tests" step), so the
    gate exists in CI while a local build/test never type-checks tests.
    *(Corrected 2026-12-11 — see corrections.md, addendum batch 6.)*
19. Vacuous pins: `missionJournal.test.ts:292-293` (`expect(200).toBe(200)`),
    `SimulinkModelViewerModal.download.test.tsx:52-55` (`const text = ''`),
    `GroundStationCones.test.tsx:480-501` ("no accumulation" never checks
    accumulation), `s2Hygiene.test.ts:327-357` ("pool reuse" = "doesn't throw"),
    `aarIndexBootGuard`/`prodTestSurface` pass silently without `dist/`.
20. `srd-protocol.yml:190` runs Node 20 while its comment insists it matches
    ci.yml "EXACTLY" (ci.yml is Node 22 everywhere) — verified.
21. Source-text guards with line/comment anchors (`rs256HalfPairGuard.test.ts:58`
    700-char window, `f5MintSignerDelegation.test.ts:172` comment anchor,
    `w56MetricsAuth.test.ts:131` line citation) rot on ordinary refactors.
22. `tsCppParity.test.ts:313-316` writes into `src/models/twin/` on first
    capture — a repo-mutating test.
23. Dead code: `stackedStripPanelLogic.ts` (zero importers, divergent local
    copy in StackedStripPanel), unused server imports (`csvParse`,
    `MemoryStore`, `inspectToken`…), `trimOwner` implemented but unshipped,
    `per-run` metrics fields never rendered.
24. Stale citations: ~20 headers across web/server cite line numbers that moved
    (faultModels vs faultRouting is the worst pair — one is contract-checked,
    the other isn't). `commandVocabulary.ts:33-36` says 9 commands; there are 12
    (assertion updated, comment/title not).
25. `useSeatOccupancy` async-attach subscription leak: the report
    (`stateHooksDefectReport.md`, HIGH) has been since hardened with
    generation guards (`useSeatOccupancy.ts:140-185` now checks
    `generation !== connectionGeneration` in the `.then`), but **no RED test
    pins the fix** — regression is unguarded.
26. `getEarthClouds` still uses `Math.random()` (`proceduralTextures.earth.ts:639`)
    — the lone non-deterministic generator after the seeded-determinism sweep.
27. Untracked load-bearing files would vanish on a clean checkout:
    `src/web/src/styles/flight-brief.css` (imported by index.css),
    `PilotSection.tsx`, `SpacecraftFilm.tsx`, four redesign e2e specs, the
    Instrument Sans font, `attitudeModes.test.ts`.
28. `src/models/twin/shared` — stray 27-byte ASCII file containing
    `[1/3] compile model - lib` (a shell-redirect artifact, not a directory).
    Delete it; nothing references it.

## 5. Security posture (summary of audited surfaces)

Rate limiting is serious and falsifiably pinned (15 limiters, sweep coverage
cross-referenced against declarations, per-operator vs per-socket split). JWT
boot guards fail closed. Journal is chain-signed with tamper suites. The gaps
that matter: the entitlement checks in §4.1, the raw-command path in §4.2, the
AR confirm bypass in §4.3, undocumented security env vars
(`BILLING_WEBHOOK_SECRET`, `ORBITDECK_BEHIND_PROXY`, `JWT_ISSUER`,
`JWT_AUDIENCE`, `N2YO_API_KEY` missing from `.env.example`), and the
ownership-free pack delete in §4.11. No secrets were found in the tree; key
material lives in gitignored `src/server/keys/`.

## 6. Doc-truth conflicts (full list in slice 50's `## Doc conflicts`)

1. **Parity hashes: four generations.** `369edbd…` (Oct audit), `d9fc6b24…`
   (senior review + parity-worker), `00fff8b8…` (twin README), `8834ee2a…`
   (parity_golden.txt "current", MinGW). Assertion counts disagree too
   (49/50 vs 61/62). The senior review says `369edbd…` "exists nowhere", but
   the audit trail shows it was a real committed value in October. The oldest
   record was never marked superseded.
2. **Licences.** `LICENSE:31` + `README:395` claim ESA-ADB CC BY 3.0 IGO;
   `datasets/LICENSE_NOTE.md` says **no licence declared** ("never 'open
   data'"). OPSSAT-AD: local MIT vs Zenodo CC BY 4.0. Moirai: research-only.
   And `datasets/` evidence is gitignored, so the conflict isn't even in
   version control.
3. **Server coverage gate.** Plan says DONE with 80/72/73/78 floors; README
   says no coverage gate at all; health.json has no server.coverage field.
4. **J2/FNV naming.** The hash is called FNV-1a everywhere; the 2026-09-30
   audit shows it isn't (offset basis missing a digit), and the CTest gate it
   was compared through was self-comparing.
5. Smaller: OpenC3 pricing has three values ($33k / $35k / inferred $100–165k);
   GMV orbitSIM live-vs-dormant flip-flop; `.adoption-drafts/sections/why-adopt.md:14`
   still says "Four drill scenarios"; the Doc Accuracy Register itself inverted
   two Bruno et al. authors.

## 7. Working-tree state (what is uncommitted right now)

HEAD `99d59f76` is green-era history; the working tree carries a **complete
landing/startup redesign that was never committed**:

- New design system: `src/web/src/styles/flight-brief.css`, `index.css` rewrite
  (Instrument Sans replaces Space Grotesk + Plus Jakarta Sans; new `brief-*`
  paper palette; recalibrated mcc tokens), `design-system.md`,
  `design-coverage.md`.
- New landing components: `PilotSection.tsx`, `SpacecraftFilm.tsx` (untracked),
  `viewer.css`, `evidence-report.css`, `public/brief/`, Instrument Sans font.
- New e2e specs: `web-redesign.spec.ts`, `startup-pilot.spec.ts`,
  `startup-drill.spec.ts`, `spacecraft-film.spec.ts` (untracked).
- New docs: `startup-discovery/launch/operations/demo.md`,
  `web-release-review.md`, `docs/audits/` (15 files).
- Server/deploy: `VITE_PILOT_CONTACT_EMAIL` build arg, `*.mp4 binary`
  attribute, docker-compose tweak.
- ~156 modified files across the web app (mostly the redesign).

Plus process debris: 8 dangling `worktree-agent-*` branches pinned to old
`055b1fbe`, 25 local branches, 3 stashes, and ~40 scratch/log files at the root
(`.tmp_*`, `b06_*.log`, `tmp-*` dirs).

## 8. What is genuinely strong

- **Test discipline**: 6,014 web + 973 server assertions, contract suites that
  cross-reference independent sources (SEC-08 limiter scan, parity hash fence,
  landing invariants), and an honest red-first culture that pins known defects
  as tripwires instead of hiding them.
- **Production honesty**: the UI discloses conditional RS256, the sample AAR,
  the limits register ("what it cannot do"), and never claims flight data.
- **Server modularization** landed cleanly (rooms/, routes/, commercial/
  extracted from a 4.6k-line server.ts) with suites following the moves.
- **CI** is Node-22 consistent, runs dist-parity greps, health JSON freshness,
  and has no known-silent gates in ci.yml itself (the silent ones are in the
  Unity project and the SRD workflow).

## 9. Suggested order of work (if the goal is health, not features)

1. Commit or shelve the redesign working tree — it is the largest body of
   uncommitted work and the risk of loss is real (see the physicsEngine data-loss
   incident, slice 50 finding 2). Delete `src/models/twin/shared` and
   `__t2b1Capture.test.ts` in the same sweep.
2. Wire `checkRoomLimit`/`checkTraineeLimit` and make signup atomic.
3. Route the FDIR checklist through `routeDashboardUplink` (one-line fix +
   test).
4. Fix the WebXR confirm regex (`/^(confirm(ed)?|execute|yes|yeah|yep)$/i`).
5. Make `SrdBuild` exit non-zero; reconcile or retire the smoke gate.
6. Single-source the parity hash: one `PARITY.md` authority, supersede the old
   audit rows, delete `verify_twin.exe` from the index.
7. Reconcile the billing webhook suites to the shipped mount order.
8. Wire `tsconfig.tests.json` into a local script (CI already runs it —
    `ci.yml:148-149`); tighten `fdir.spec.ts` to
   500 ms once flake is understood.
