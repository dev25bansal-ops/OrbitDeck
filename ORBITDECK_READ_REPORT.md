# OrbitDeck — Complete Line-by-Line Read Report

Generated 2026-09-25 · workspace `d:/OrbitDeck` · 11 parallel read-only agents + direct verification

---

## 0 · Scope: what "every file, line by line" actually means here

A naive count returns **636,709,062 lines**. That number is meaningless — it is the result of
reading 36 GB of binary telemetry CSVs, `node_modules`, and `.git` internals as if they were text.

Excluding VCS internals, dependencies, build output, generated reports, the raw 36 GB dataset tree,
and binaries, the real readable project content is:

| Region | Files | Lines |
|---|---:|---:|
| `src/server` (source + 35 test suites) | 57 | 22,670 |
| `src/web/src` (all UI, 3D, sim, state, services) | 206 | 65,000 |
| `src/web/tests` (73 unit + 15 e2e + setup) | 89 | 17,007 |
| `src/shared` + `src/models` + `src/scenarios` + `src/campaigns` | 24 | 3,430 |
| `OrbitDeckVault` (84 files, Obsidian knowledge base) | 84 | 8,878 |
| `research` / `docs` / `tools` / `deploy` / root config | 30 | 5,946 |
| `.github/workflows/ci.yml` | 1 | 475 |
| logs, `_archive`, agent scratch dirs | 327 | 72,619 |
| other generated/evidence files | 83 | 18,725 |
| **TOTAL READABLE** | **934** | **223,746** |

Binaries inspected structurally rather than line-by-line: 4 ONNX (0.6–0.73 MB each), 4 joblib,
1 GLB, 5 earth textures, 76 ESA-ADB channel CSVs, 328 Telemanom `.npy`, 14 parquet, 1 PDF.

---

## 1 · What the project is

**OrbitDeck** is a satellite mission-control **training** product. Not an ops tool.

- A browser **digital twin** of a spacecraft driven by a real 6-DOF-ish physics model
  (`sim/physicsEngine.ts`, 1,406 lines), run in a Web Worker with main-thread failover.
- A **MCC console** (65 files in `components/mcc/`) modelled on real flight-control consoles:
  GO/NO-GO poll, launch sequencer, ground-track wall, master alarm annunciator, voice loop,
  trend recorder, teletype, strip charts, 3 virtual desks of draggable windows.
- A **3D viewer** (R3F/three.js) with a procedurally textured Earth, procedural MLI/solar textures,
  a GLB satellite with per-node material re-skinning, WebXR AR/VR, and frame-budget instrumentation.
- A **Node gateway** (`src/server/src/server.ts`, 4,152 lines) — Express + Socket.IO: JWT/RS256
  auth, multi-seat rooms with instructor/trainee/observer RBAC, hash-chained mission journal,
  federated-learning round aggregation, AAR persistence, scenario-pack publishing, telemetry proxies.
- **4 ONNX anomaly detectors** (IsolationForest, opset 17) with a shared contract layer
  (`src/shared`) that both client and server import to prevent vocabulary drift.
- A **C++ twin** (`src/models/twin/`) for MATLAB Production Server — **no JS consumer**.

The 4 scenario packs (ADCS-RW-001, EPS-BAT-002, ADCS-ST-003, PROP-VALVE-004) are the actual
product: flight procedures with telemetry thresholds, FDIR checklists and scoring.

---

## 2 · The most important findings

### 2.1 A real, currently-open security gap (documented but confirmed in code)

`POST /api/scenarios/packs` has **no ownership check on overwrite**. 

```45:45:src/server/src/server.ts
```
`appendScenarioPack(safeId, ..., claims.operatorId)` writes the pack and its `.owner` sidecar
without verifying the caller owns the existing pack. `DELETE` *is* owner-guarded
(`deleteScenarioPackAsOwner`). So instructor B can overwrite then delete instructor A's pack.

Confirmed open per the vault's own Defect Register (D-49 was about a TOCTOU variant, now fixed),
and the pack-write hijack is a **separate, un-fixed** issue. Related: CORS `methods: ['GET','POST']`
(`server.ts:268`) blocks browser preflight for the `DELETE` route (`server.ts:2464`).

### 2.2 The journal-chain false-tamper bug — CRITICAL, still open

`missionJournal.ts` seeds the chain head `'GENESIS'`, appends events and mirrors to **one shared
per-room counter**, then verifies by **concatenating events-then-mirrors**. Because the two
arrays interleave by `seq` but are stored separately, every honest journal whose mirror samples
interleave with events fails verification as **"tampered"**.

The vault's Defect Register does not list this — it is recorded only in `.freebuff/audit-result.json`
and reproducible via `.freebuff/journal_chain_repro.cjs` / `journal-repro/repro.mts`. **This is the
highest-value un-fixed defect in the repo**, and it corrupts the operator's signed debrief artifact.

### 2.3 Zero-variance ML channels produce order-10⁸ z-scores (partially fixed)

`ADCS/A-1` has `mean 0.999, std 1.1102e-16` — a constant training channel. The guard
`std > 0` passes for a denormal-small std, then `(v − 0.999)/(1.1102e-16 + 1e-9)` yields
z-scores of order 10⁸, so those detector cards read maximally anomalous regardless of physics.

Wave 32 narrowed this: a shared `isUsableChannelStd` + `MIN_CHANNEL_STD = 1e-9` now routes
unnormalisable channels to the window-fallback path. The *training-side* leak remains — 15 of 82
trained channels are constant (15.4 % of training rows), and only 2 slipped the original guard.

### 2.4 TTY hardcopy PDFs carry a 1970 timestamp — FIXED in Wave 32

`TeletypeWindow.tsx` passed mission-elapsed seconds as milliseconds into `new Date(...).toISOString()`,
so MET 12:34 printed `1970-01-01T00:12:34Z` on the operator's signed-off flight artifact. Fixed via
`hardcopyStampMs` with a post-2000 plausibility floor.

### 2.5 The "deterministic" simulation is not deterministic across transports

`physicsEngine.ts` seeds Mulberry32 from `Math.round(missionTimeSeconds*1000)`, *not* a cursor.
The seed shifts if `dt` changes, so the "pure function of mission time" claim holds only for a
fixed `dt` sequence. `Date.now()` also writes `state.timestamp`, which feeds alarm stamps and
`packFlightTest.fingerprint` — two replays at different wall times produce different IDs.

The default main-thread transport constructs `new SatelliteDigitalTwin()` with no options, so
live-feed polling is active by default, making it worse.

### 2.6 A C++/JS physics twin that agrees structurally but not numerically

Both use `I = 0.38 + (μ−0.011)·35` and the same friction/temperature coefficients, but:
- C++ current is noiseless; TS adds seeded noise ±0.04
- TS gates the update on `rw2.isActive` and decays speed above μ 0.03; C++ does not
- C++ ignores `inc_deg` and hardcodes 97.4°; TS models control laws
- TS `rw2` temp baseline 24.1 °C vs C++ 23.5 °C

No cross-implementation parity gate exists. `verify_twin.cpp`'s 33 `CHECK(` invocations are
**never built by CI** — there is no CMake job.

### 2.7 Documentation is systematically, provably wrong — and a machine now catches it

The vault's Doc Accuracy Register measured the root docs against the tree and found 25+ contradicted
claims, then built a two-part fix (Wave 40): `tools/generate_health.cjs` **generates**
`docs/continuous-build/health.json` from real run artifacts, and `outputs/validate_issue_catalog.py
--facts` **fails** when a live doc restates a number that disagrees with it. The self-test runs 24
assertions proving the checker can see a planted stale number — because "a gate blind to its own
target class" is this repo's own founding failure mode.

Still contradicted in the current tree: server test count (29 files/347 actual vs "173 passed
(19 files)" in 4 places), Playwright "5/5" (actually 15 across 10 specs), entry chunk "628 KB"
(actually 308,863 B).

### 2.8 Git history was destroyed and partially recovered

2026-09-17: `fsck` exit 42, **268 missing blobs**, **1,434 failed pack entries**. Status and log
both fail with `fatal: bad object HEAD`. Git has since been restored to 24 readable commits, but
the original history is not recoverable. `.workbuddy-ai/memory/2026-09-17.md` carries the explicit
instruction: *"Do not reset, clean, garbage-collect or reinitialize to disguise this loss."*

---

## 3 · Architecture map (verified)

```
browser → src/web (React 19 + three.js/R3F + Vite/rolldown + vitest + Playwright)
    │  App.tsx — no router; ?view=3d|groundtrack|mcc|wall + ?console=<pos>
    │  state/ — module singletons via useSyncExternalStore
    │  sim/   — physicsEngine.ts in a Web Worker, main-thread failover
    │  services/ — socket, telemetry, ONNX ML, voice, export
        ├── REST /api/* ─────┐
        └── Socket.IO rooms ─┤
                              ▼
        src/server — Express + Socket.IO, server.ts (4,152 lines)
            JWT RS256/HS256 · room seats · RBAC relay · telemetry proxies
            AAR + scenario-pack persistence · federated rounds · /metrics
                              │
        src/shared — 10 anti-drift contract modules (FOD thresholds, command
            vocabulary, fault names, journal, fed rounds, scenario schema)
```

Boot: `main.tsx` → `StrictMode` → `ErrorBoundary` → `App`. `App.tsx:67` calls
`useSatelliteState()` in **every** view mode (present since the first commit), which starts the
10 Hz ref-counted twin ticker. No provider tree exists.

Data path: `physics.worker.ts:78` 10 Hz → `twinTransport` → `twinStore.ingestSnapshot` →
`frameCoalescedSubscribe` folds to **one rAF per subscriber** (later notifications in a frame are
discarded, not queued — dropped frames *are* the backpressure).

---

## 4 · The CI story — real, and stronger than the docs claim

`.github/workflows/ci.yml` (475 lines) runs 5 jobs. DATED NOTE 2026-10-01: measured today the
file is 485 newline-terminated lines (486 if you also count the empty final segment) and SIX
jobs — server, web, health-report, web-e2e, docker-smoke, ml-parity. The job count was overtaken
by the e2e and parity additions, and the audit row that asked to 'correct' this to 486 lines was
itself one line off by that measure. This is a point-in-time read record, so the original
figures are left standing rather than rewritten. Note: this file was invisible to my first
census pass and to the vault's own `Codebase Map — System Overview` directory table, which omits
`.github/` entirely.

| Job | What it actually enforces |
|---|---|
| `server` | `npm ci` → `tsc --noEmit` → `test:json` → `tsc` build → **dist-parity** (two executable fragments in `dist`, not a grep of a comment) |
| `web` | `tsc -b` → **tests typecheck** (`tsconfig.tests.json`) → **oxlint** → `test:json` → **coverage thresholds** → campaign parity → full `npm run build` → **vault digest gate** → **preload-set gate** → 700 KB bundle budget → GLB ≤300 KiB / ONNX ≤800 KiB |
| `health-report` | `generate_health.cjs --check` (freshness) + catalog inventory + `--self-test` + `--facts` |
| `web-e2e` | Playwright chromium, auto-started vite, 1 worker, 1 CI retry |
| `docker-smoke` | Builds both targets, boots the real CMD, polls `/api/health` |
| `ml-parity` | `sync_onnx_to_public.py --check` (deployed ONNX byte-match) + dataset-absent skip parity |

**Gates the Defect Register correctly identified as fake were all made real in Wave 34** —
D-12 (test typecheck), D-13 (campaign parity now compiles YAML), D-14 (coverage), D-15 (E2E),
D-16 (lint), D-17 (dist-parity), D-18 (vault digest). This is unusually disciplined engineering.

**A live bug in the ML job:** line 450 runs `python tools/sync_onnx_to_public.py --check` but
`actions/setup-python` is at line **452** and `pip install` at line **457** — *after* the check.
On a fresh `ubuntu-latest` runner the script's only non-stdlib import is reached before Python
deps exist, so the ONNX digest gate is running on an unprepared interpreter. Verify with
`--check` locally before trusting that green step.

---

## 5 · Test suite reality

~1,250+ test cases. **93 web vitest files**, **29–32 server suites**, **15 Playwright tests across
10 specs**.

Genuinely strong invariant gates (these are the project's best work):
- `physicsGolden.test.ts` — 4 invariants with **negative controls** proving the detector isn't blind
- `determinismRun.test.ts` — FNV-1a hashes, 3 runs byte-identical
- `proceduralTexturesParity.test.ts` — sync vs worker bit-identical + non-vacuity control
- `campaignYamlParity.test.ts` — compiles YAML, 3-way deep compare
- `scenarioThresholdConsistency.test.ts` — 8 YAMLs vs `@shared/fodThresholds`
- `onnxDeployedDigests.test.ts` — real supply-chain gate

Coverage holes (verified by import graph): **all three worker entrypoints** are never loaded by
any test (every test stubs `Worker`); `App.tsx`, `main.tsx`, all 5 hooks, `modalStore`,
`groundStationSeed`, and ~40 components including `TelemetryDashboard` (27 KB),
`MLAnomalyMonitorModal` (44 KB), `RealDataStreamingModal` (25 KB), all of `components/layout/*`.

Zero e2e for: multiplayer room join/host handoff, telecommand uplink routing, alarm
acknowledge + FLASH⇄STEADY, telemetry replay scrubbing, the ML monitor, and deployment —
`playwright.config.ts` starts only Vite, never the :4000 gateway, so **the RBAC and seat path is
structurally untestable as configured**.

Tautological assertions confirmed: `expect(true).toBe(true)` in `twinStoreRoom.test.ts:216-224`;
`alarms.length >= 0` in `twinStore.test.ts:258`; `expect(seat.status).toBe(200)` in
`missionJournal.test.ts:283-284`.

---

## 6 · Environment & deployment

`Dockerfile` is genuinely honest — its header states the server does **not** serve static files, so
it produces two targets that compose wires together. `docker-compose.yml` refuses to start without
`TOKEN_REGISTRATION_SECRET` (`:?`) but passes `JWT_SECRET` through empty (`:-`), relying on the
server's own fail-closed boot check. Server is **not** published to the host; only nginx `:8080`.

`deploy/nginx.conf` proxies `/api/`, `/socket.io/`, `/.well-known/`, and gates `/metrics` to
loopback/private subnets.

---

## 7 · Defect register status (from the vault, cross-checked)

**Wave 32–48 closed everything in the vault's Defect Register.** Open after Wave 46: *nothing on
that register.* 47 rows, 9 fixed per wave, D-36 closed by measurement (not argument) after a
deliberate revert-and-measure. D-46 was reclassified as *not a defect* by the member who found it
rather than force-fitting a change — correct engineering judgment.

**But the register is not the whole truth.** Three critical/high findings live **only** in
`.freebuff/*.json` and were never promoted to the register:
- the journal-chain false-tamper bug (§2.2)
- `missionStartMs = Date.parse('HH:MM:SS')` → `NaN`
- spoken "confirm" can never complete; `spokenAlarmIds` never reset across restarts

And the three web/service/sim readers each independently found the non-deterministic RNG seed
(§2.5), which is **not** in any catalog.

---

## 8 · Provenance & licensing

`datasets/provenance.yaml` claims 4 datasets with DOIs and licenses, and says verification was
"manual checksum against Zenodo-published SHA256 at download time (2026-08)". **There is no
checksum manifest, no `.sha256` file, and no download log in the repo.** Every license claim is
textually asserted but cryptographically unverifiable from present artifacts.

Telemanom's license is stated only as "public research data" with no explicit grant — weaker than
the Apache-2.0 (code) claim beside it. The OPS-SAT CC BY-NC-SA imagery conflict is correctly
quarantined and excluded from `provenance.yaml`.

---

## 9 · Junk assessment — decisive

**~85 % of the 327 scratch files (≈60,000 lines) is duplicated terminal output safe to delete:**
`_archive/.tmp_galaxia{1,2,3}.html` (5,000 lines of Wayback scrapes of ESA's ESEC-Galaxia — zero
relation to the code), `_archive/orbitdeck_extracted.txt` (byte-duplicate of the Concept Note PDF),
Chromium crashpad `debug.log`s, the `b06_*` logs (superseded), 36 two-line `.remember` save logs,
and ~25k lines of `.freebuff/*.log` ECONNREFUSED/NOAA-poll noise.

**~15 % is institutional knowledge that exists nowhere else — KEEP:**
- `.freebuff/audit-result.json` + `adv03-*.json` + `adv05-*.json` (~1,300 lines) — the only record
  of the critical journal-chain and voice-command defects, each with a runnable repro
- `.freebuff/journal_chain_repro.cjs` + `journal-repro/repro.mts` — delete and the critical finding
  becomes an unverifiable claim
- `_archive/.verify_verdicts.md` + `.code_reread_digest.md` — evidence-graded confirmation of 57 claims
- `_archive/.read_digest.md` — the 2026-09-04 handoff state and stale-path map
- `.workbuddy-ai/memory/*.md` (65 lines) — the only record of the Sep 12–17 sessions, the credit
  exhaustion, and the Git-loss handling rule
- `.claude/audit_findings.json` — 43 findings, explicitly "orphaned ledger, preserved for provenance"
- `outputs/ISSUES_CATALOG_v4_2026-09-17.md`, `git-integrity-check.txt`,
  `w31-i-stripchart-REVERTED.patch`, `validate_issue_catalog.py` — the live catalog, the forensic
  Git evidence, the reverted work, and the numeric-claim gate

⚠️ `outputs/validate_issue_catalog.py` is **gitignored** yet is referenced by the CI workflow
(`ci.yml:349`). If `outputs/` is ever cleaned, **CI breaks** — the `health-report` job has a hard
dependency on a file the repo does not track.

---

## 10 · Bottom line

This is a **serious, unusually well-tested engineering artifact** with a genuine product thesis
(spacecraft FDIR training), a real physics twin, four contract-shared ONNX detectors, and a
discipline in its test design — negative controls, parity gates, revert-and-measure decisions,
a machine that fact-checks its own docs — that I rarely see outside much larger teams.

Its problems are not incompetence. They are:
1. **One unpromoted critical defect** (journal false-tamper) that corrupts a signed artifact
2. **A non-deterministic "deterministic" simulation** that undermines the core product claim
3. **Process-local state** (revocation lists, archives, fed-global store) in a product that
   advertises multi-instance Redis sessions
4. **A CI dependency on a gitignored file**
5. **Doc numbers that were systematically wrong** until Wave 40 built the machine to catch them

The vault's Defect Register claiming "open after Wave 46: nothing" is true *of that register* and
misleading about the repo. The three `.freebuff` JSONs and the readers' independent findings are
where the real remaining risk lives.
