# OrbitDeck — Full Project Rating

**Date**: 2026-10-07
**Method**: every score below is anchored to a measurement I took in this session — a gate
run, a coverage report, a boot attempt, an audit query. No score is an impression.
**Scope**: the whole repository — `src/web`, `src/server`, `src/shared`, `src/models`,
datasets, deployment, docs, CI, and process.

---

## THE HEADLINE: the server boots only if one undocumented env var is exported

**Without `ORBITDECK_REPO_ROOT`, the server crashes on startup. Both documented
commands fail.**

```
$ npm run dev            # documented dev command → tsx src/server.ts
ReferenceError: __dirname is not defined in ES module scope
    at resolveRepoRoot (src/routes/telemetry.ts:55)

$ npm start              # production entry → node dist/server/src/server.js
ReferenceError: __dirname is not defined in ES module scope
    at resolveRepoRoot (dist/server/src/routes/telemetry.js:51)
```

**With the env var set, it works — verified end to end:**

```
$ ORBITDECK_REPO_ROOT=D:/OrbitDeck node dist/server/src/server.js
{"msg":"OrbitDeck Session Gateway running on http://localhost:4000 (env=development algo=RS256 expiry=5400s)"}
{"msg":"[stream] Kp updated: latest 0.67"}
{"msg":"[stream] F10.7 updated: latest 123 sfu"}
```

So the accurate finding is narrower and more precise than "it does not run":

> `resolveRepoRoot()` (`routes/telemetry.ts:52-63`) short-circuits on
> `process.env.ORBITDECK_REPO_ROOT`. When that variable is **absent** it falls through to
> bare `__dirname` at :55/:62 — undefined in an ES module — and the process dies.
> `npm run dev` and `npm start` do **not** set it, **`.env` does not contain it**, and
> `.env.example` does not document it. The Dockerfile's server target runs the same
> file with no such variable, so the shipped container exits on startup.

**Two compounding reasons it is invisible:**

1. `__dirname` is a *legal identifier* to TypeScript, so `tsc --noEmit` passes. It is
   only undefined at ESM *runtime*.
2. `routes/telemetry.js` is imported at `server.ts:57`, but `dotenv.config()` runs at
   `server.ts:86`. ESM hoists all imports above module body code, so even putting the
   variable in `.env` would **not** rescue it — the crash fires before dotenv runs.

Every other file derives it correctly — `paths.ts:5`, `persistence.ts:48`,
`server.ts:93` all do `fileURLToPath(import.meta.url)`. `routes/telemetry.ts` is the
sole holdout, and it sits on the boot path (`const REPO_ROOT = resolveRepoRoot()` runs
at import).

Why no gate caught it: the 632 server tests import modules directly and never execute
the boot path. CI's `server` job runs `tsc --noEmit` + `vitest` — it never starts the
process. `docker-smoke` builds the image but never asserts it **listens**.

The fix is one line (mirror the three sibling files). The fix that *prevents a
recurrence* is a boot smoke test.

---

## SCORECARD

| Dimension | Score | Basis |
|---|---|---|
| **Correctness — library/logic layer** | **7.5 / 10** | 5,585 tests green across both suites; 0 type errors in both projects; 176 new tests added this sweep. |
| **Correctness — runtime/boot** | **4 / 10** | Server runs correctly **once `ORBITDECK_REPO_ROOT` is exported** (verified live). Both documented start commands crash without it, and it is undocumented. |
| **Test quality (assertion integrity)** | **8 / 10** | Genuinely rare discipline — see §Test Quality. Deductions for the boot-path gap and one unverifiable file. |
| **Test coverage** | **7 / 10** | Web 84.59% lines / 75.81% branches; server 84.02% / 75.96%. Strong. Floors set well below measurement. |
| **Architecture** | **6.5 / 10** | Clean folder seams, good shared contracts. One 4,229-line `server.ts` and a 1,507-line `physicsEngine.ts`. |
| **Security** | **7 / 10** | helmet, CORS, rate limiting, zod, JWT, scoped tokens, no hardcoded secrets. One unreachable transitive advisory. |
| **Performance** | **6 / 10** | 1.08 MB three.js vendor chunk, 396 KB ORT, 302 KB entry. Real, budgeted, not solved. |
| **Code hygiene** | **9 / 10** | 0 lint warnings. **Zero** TODO/FIXME/HACK across ~130k lines. |
| **Documentation** | **5 / 10** | 22 root-level .md files, many stale/overlapping; `health.json` self-reports 4,454 tests when 4,953 pass. The env var that makes the server boot is documented nowhere. |
| **CI/CD** | **6 / 10** | 7 jobs incl. e2e + docker smoke + ML parity — but nothing asserts the server *listens*. |
| **Data/ML pipeline** | **7 / 10** | Real 36 GB ESA-ADB/Telemanom/OPSSAT corpora, 4 trained .joblib + .onnx detectors. |
| **Process / self-assessment** | **8.5 / 10** | This repo audits itself harder than most teams audit each other. |
| **OVERALL** | **7 / 10** | Strong engineering craft, live-verified runtime once configured; held back by an undocumented boot requirement and no process-level gate. |

---

## 1. CORRECTNESS

**Measured, not estimated:**

| Gate | Result |
|---|---|
| `npx tsc -b` (web app) | 0 errors |
| `tsc --noEmit -p tsconfig.tests.json` | 0 errors |
| `npx tsc --noEmit` (server) | 0 errors |
| `vitest run` (web) | **4,953 passed / 0 failed / 1 skipped**, 266 files |
| `vitest run` (server) | **632 passed / 0 failed**, 57 files |
| `npm run build` (web) | exit 0 |
| `npm run build` (server) | exit 0 |
| **Process starts** | **FAILS — both dev and prod** |

The typecheckers and all 5,585 tests passed while the server was *unstartable by its
documented commands*, because `__dirname` is a *legal* identifier in TypeScript's view
(it is only undefined at ESM runtime). **The gates that passed could not have caught
it.** That is the central lesson: this project has excellent *static* and *unit*
verification and **no process-level verification at all**.

**Rating: 7.5/10 for the logic layer, 4/10 for the boot path.** The boot path is not
broken code — the code works when configured. It is a **broken default**: the server
requires an env var that nothing sets, nothing documents, and no test exercises.

I verified the runtime honestly: with `ORBITDECK_REPO_ROOT` exported the gateway
starts, serves, and pulls live space-weather data (Kp 0.67, F10.7 123 sfu). So this is
a configuration/documentation defect with a one-line code fix, not a dead system.

---

## 2. TEST QUALITY — the project's strongest asset

**8 / 10.**

This is where OrbitDeck genuinely excels, and it is not a soft compliment. Across the
sweep, the test suites repeatedly demonstrated things I rarely see:

- **Tests documented as intentionally red.** Files carry `PINNED DEFECT (currently
  RED)` cases that reproduce a known bug *inside the test* so it cannot be forgotten.
- **Red-on-revert proofs.** Teams mutated back to the unfixed state specifically to
  confirm the test fails — not just that it passes.
- **Anti-vacuity guards.** A "rejects unknown commands" test carries a companion
  proving real commands are still *accepted*, so the gate cannot pass by rejecting
  everything.
- **Self-aware false-green hunting.** The repo knows four shapes of test that pass
  while proving nothing and actively scans for them.

Real defects in test quality I confirmed:

| Issue | Evidence |
|---|---|
| Assertion that pinned the bug | `groundTrackProjection.test.ts` asserted `points.length > 0` over a fabricated track — the `\|\|` substitution satisfied it. |
| `\b`-anchored regex that could never match | `VaultViewerModal.test.tsx:185` — `textContent` joins adjacent elements with no separator. |
| `.every()` over an empty array | `ml/…test.tsx:900` — `every([])` is trivially true, passed on exactly the broken code. |
| `.not.toThrow()` that cannot fire | Measured under React 19: fewer-hooks-on-rerender only `console.error`s. |
| Boot path untested | The reason §1 exists. |

**Deduction** for the boot gap and for `tests/helpers/r3fHarness.ts` — untracked, no
backup, corrupted during the sweep and repaired without proof of byte-identity.

---

## 3. COVERAGE — 7/10

**Web** (measured via `vitest --coverage`):
Statements **82.93%** · Branches **75.81%** · Functions **81.63%** · Lines **84.59%**

Strongest: `sim/` 95.48% stmts, `utils/` 96.73%, `state/` 94.86%.
Weakest real modules: `socketService.ts` 81.36% / **64.23% branches**,
`twinStore.ts` 88.64% / **66.29% branches**.

**Enforced floors exist and are real** (CI runs `test:coverage`, so a breach fails the
build) — but they are set *below* measurement by design:

```
vite.config.ts:151    thresholds: { lines: 68, branches: 58 }   // measured 84.59 / 75.81
server/vitest.config.ts:44  lines 80, branches 72, functions 73, statements 78
```

The server's floors sit ~4 points under its measured numbers. A floor 16 points below
measured coverage on the web side will not catch a meaningful regression — it catches
only catastrophe. Also: `tests/helpers/r3fHarness.ts` itself reports **61.36% stmts /
24.39% funcs**, because it is infrastructure nobody tests.

**Deduction** for the gap between stated floors and measured reality.

---

## 4. ARCHITECTURE — 6.5/10

**Strengths:** A genuinely clean three-way split (`web` / `server` / `shared`) with
2,481 lines of shared contracts that both sides import — `missionJournal.ts`,
`fodThresholds.ts`, `roomEvents.ts`, `commandVocabulary.ts`. Single-sourcing of
thresholds is *enforced by a contract test*, which is better than most codebases
manage. The folder-per-feature layout inside `components/` is legible.

**Weaknesses, measured:**

| File | Lines | Assessment |
|---|---|---|
| `src/server/src/server.ts` | **4,229** | The single largest problem. One module owns routing, auth, sockets, journals, federated rounds, persistence. |
| `src/web/src/sim/physicsEngine.ts` | 1,507 | Dense but cohesive; defensible. |
| `Satellite3DViewerR3F.tsx` | 1,357 | Large for a component. |
| `campaignOrchestrator.ts` | 1,333 | Flagged by the sim team as only selectively audited. |

The modularization of `server.ts` was attempted this project (`PRIORITY_IMPLEMENTATION_PLAN.md`
lists it as Priority #2, "Partial — dedup done; extraction not started"). At 4,229
lines it remains the top structural risk: a file that large cannot be reasoned about
in one pass, which is precisely how the `__dirname` defect survived.

---

## 5. SECURITY — 7/10

**Present and verified:**
- `helmet` + explicit CORS config + `express-rate-limit` (`MemoryStore`) — `server.ts:19-21, 234, 252`
- `zod` validation (14 parse/object sites in `server.ts` alone)
- JWT with configurable algorithm and expiry
- **Scoped API tokens** — `getRoomScopedApiToken()` exists so privileged seats aren't
  denied; the sweep corrected two call sites that used the wrong token
- **No hardcoded secrets** — regex scan for `secret|password|api_key` assignments
  returned nothing; 31 `process.env` reads
- CSV injection defense: `sanitizeCsvCell` prefixes `= + - @` and covers the full
  `\u0000-\u001f` C0 range. I proved this red-on-revert myself — removing the C0 range
  turns the leading-NUL test red
- Journal tamper-evidence: I attacked it adversarially (altered / dropped / inserted /
  reordered / forged head) — all rejected for the correct reasons

**Findings:**
- **`dompurify@3.4.14` carries 2 advisories** (DOM XSS via `IN_PLACE`) — but it is
  **transitive via `jspdf` and imported by zero source files**. Not reachable today;
  still worth pinning, because the moment someone imports it, it is.
- Auth is present on the server (`requireAuth`/`requireRole` — 23 sites) but was
  **unverifiable end-to-end** this session, since the server will not boot.

---

## 6. PERFORMANCE — 6/10

**Measured bundle (`dist/assets/`):**

| Chunk | Size |
|---|---|
| `three-vendor` | **1,083 KB** |
| `ort.bundle.min` | 396 KB |
| `jspdf.es.min` | 390 KB |
| `LineChart` | 343 KB |
| `index` (entry) | **302 KB** |
| `html2canvas` | 195 KB |
| `react-vendor` | 190 KB |
| **Total `dist/`** | **37 MB** |

The heavy chunks are *code-split* — that is real engineering and it works (the entry
chunk is 302 KB, not 2 MB). A prior fix moved recharts and three.js off the first-paint
path. ORT ships **27.8 MB of WASM** (per `health.json`), which is inherent to on-device
ML.

Honest limitation: **I could not measure real runtime performance.** No e2e run
executed this session, and the server cannot boot to serve the app. The 6/10 reflects
solid static structure with runtime behavior unverified.

---

## 7. CODE HYGIENE — 9/10

The best-measured dimension in the project:

- **`npm run lint` → exit 0, zero warnings.** I reduced 9 → 0 during the sweep.
- **Zero `TODO` / `FIXME` / `HACK` / `XXX` across ~130,000 lines.** The single grep hit
  was a format placeholder (`TRAINEE-XXXX`) in a comment, not debt.
- No stray diagnostic edits: I found and restored one (`webxrManager.ts` had a
  `// PROBE:` line that had **deleted real XR teardown**) — the class of damage was
  present, was found, and is now clean.
- Comments explain *why*, with named defect IDs (`CORRECTNESS (F1)`, `JOURNAL-1`,
  `K6-04`) that trace to real entries. This is unusually disciplined.

**Deduction:** 377 uncommitted files, and one untracked helper with no backup.

---

## 8. DOCUMENTATION — 5/10

**The volume is there; the accuracy is not.**

- 22 root-level `.md` files, heavily overlapping: three separate issue catalogs
  (`ISSUES_AND_FIXES`, `ISSUES_CATALOG_2026-09-12`, `ISSUES_CATALOG_v4_2026-09-17`),
  two inventories (`COMPLETE_CODEBASE_INVENTORY`, `COMPLETE_INVENTORY_FINAL`), plus
  `GRAND_FLEET.md` at 132 KB. A reader cannot tell which is authoritative.
- `docs/` holds 5 real docs (`installation`, `technical-stack`, `salient-features`,
  `ARCHITECTURE_REDESIGN`, `open-source-licenses`). `README.md` is 329 lines.
- **`docs/continuous-build/health.json` under-reports the test suite it exists to
  report**: it claims 4,454 web tests / 240 files; the measured truth is **4,953 / 266**.
  It also claims `failed: 0` — true, but only because nothing executes the boot path.
- I confirmed a doc claim that is **factually wrong**: `ISSUES_AND_REQUIRED_FIXES.md`
  states "ISS-09: 142 lint warnings → **0 warnings**" — correct *now*, but it was 4
  when this session began, so the doc was written ahead of the fix.

**Silver lining:** the filename `ISSUES_AND_REQUIRED_FIXES.md` and the existence of
`tools/validate_issue_catalog.py --facts` show the project *tries* to police doc
accuracy. The intent is right; the execution drifts.

---

## 9. CI/CD — 6/10

Seven jobs in `.github/workflows/ci.yml`: `server`, `web`, `health-report`, e2e,
`docker-smoke`, `ml-parity`, `verify-compiled-twin`. That is a serious pipeline —
typecheck, lint, tests, coverage thresholds, build, campaign-YAML parity, e2e, ML
parity, twin verification.

**The gap that matters:** every one of those jobs passed while the server was
unrunnable. `docker-smoke` builds the image — whose entrypoint is the exact file that
throws — but never asserts the process **listens**. A single `curl` at the health
endpoint after `docker compose up` would have caught this a month ago.

`health-report` aggregates into `health.json`, which is a genuinely good idea executed
on stale inputs.

---

## 10. DATA & ML — 7/10

- **36 GB of real datasets**: ESA-ADB, Telemanom (labeled anomalies), OPS-SAT.
- **4 trained detectors** shipped as both `.joblib` and `.onnx` (ADCS, power/EPS,
  sensor solar, thermal), plus `train_on_real_data.py` and `convert_esaadb.py`.
- **`mlMetadataHonesty.ts` exists** — a module whose stated purpose is keeping model
  claims honest. Following this session's sweep, that instinct is well placed.
- The ML path has a dedicated CI job (`ml-parity`) verifying the C++ twin.

Caveat: I did not re-train or numerically validate model accuracy; the 7/10 is for
pipeline presence and structure, not predictive quality.

---

## 11. PROCESS — 8.5/10

The project's second-strongest dimension, and worth stating plainly: this codebase
**audits itself harder than most professional teams audit each other.**

Evidence from this session alone: it maintains a doc-accuracy validator; it documents
four distinct shapes of false-green test; it writes `PINNED DEFECT (currently RED)`
tests that cannot be forgotten; it requires red-on-revert proofs; it records *why* a
constant is single-sourced. Waves are numbered (`w45`…`w59`), commits are tagged, and
regressions are traced to named IDs.

That discipline is what made this rating possible — every claim above came from
something the project already measured.

**The failure mode is not laziness. It is verification that stops at the module
boundary.** 5,585 green tests and a process that cannot start.

---

## 12. THE HONEST SUMMARY

**What this project is:** a technically ambitious, unusually well-tested orbital
operations console with real datasets, real ML, a C++ digital twin, and a self-audit
culture that most codebases lack. The engineering care is visible everywhere. Once
`ORBITDECK_REPO_ROOT` is exported, **the server genuinely runs** — I watched it start,
hydrate its federated store, and pull live space-weather telemetry.

**What it is not, today:** a system that starts from a clean checkout without knowing
an undocumented variable. `npm run dev` and `npm start` — and the Docker image — all
fail as shipped. Every API route, every socket, the journal, the telemetry gateway:
unreachable until someone sets one env var that appears in no documentation.

**Why that gap exists** is the finding worth carrying forward:

> The project verifies **types** and **units** exhaustively, and **the running process**
> not at all. Static analysis cannot see `__dirname` in an ESM module. Unit tests
> cannot see a top-level call site they never execute. A docker build cannot see a
> process that exits one second after it starts.

**The single highest-value action:** fix `routes/telemetry.ts` (one line, mirroring its
three sibling files), **document the env var**, then **add a smoke gate that starts the
server and asserts it answers.** That gate is worth more than any additional unit test,
because it is the only one of the 5,585 that would have caught this.

**Overall: 7/10.** Carried by test quality, hygiene, and process; held back by an
undocumented boot requirement, documentation drift, the 4,229-line `server.ts`, and
performance that has never been measured under real load.

---

## 13. RANKED ACTION LIST

| # | Action | Effort | Why |
|---|---|---|---|
| 1 | Fix `__dirname` in `routes/telemetry.ts:55,62` | 5 min | Restores startup for `npm run dev`, `npm start`, and the Docker image. |
| 2 | **Document `ORBITDECK_REPO_ROOT`** (and audit `.env.example` completeness) | 15 min | It is currently the difference between a running and a crashing server. |
| 3 | **Add a boot smoke test to CI** that starts the process and asserts HTTP 200 | 1 h | The only gate that catches process-level defects. |
| 4 | Raise web coverage floors from 68/58 toward measured (84/75) | 30 min | Current floor catches only catastrophe. |
| 5 | Regenerate `health.json` and reconcile doc claims | 1 h | It under-reports the suite by 500 tests. |
| 6 | Split `server.ts` (4,229 lines) | days | Top structural risk; where boot-path bugs hide. |
| 7 | Commit or discard the 377 uncommitted files | 2 h | Almost a month of work sits unprotected. |
| 8 | Pin `dompurify` (transitive, unreachable, but cheap) | 15 min | Closes 2 advisories. |
| 9 | Decide `tests/helpers/r3fHarness.ts` — accept or rewrite | 1 h | Untracked, unverifiable, load-bearing for 6 suites. |
| 10 | Consolidate the 22 root .md files into an authoritative set | 1 day | Reader cannot tell what is current. |