---

# Part II — Enhancements, Advanced Features, New Additions, and Verification Strategy

**Date**: 2026-10-20
**Companion to**: Part I (`ISSUES_AND_REQUIRED_FIXES.md`) — the catalog of what is
broken and what it costs to fix.

Part I answered *what is wrong*. Part II answers *what to do about it beyond
repairing it*: the concrete enhancements that make the product better, the
capabilities that would differentiate it, the modules and integrations that
would extend it, and the testing strategy that proves the whole thing works.

**Every item carries the same discipline as Part I**: a named file or function,
a measured or measured-derivable impact, an explicit trade-off, and an effort
estimate. Where a claim depends on a measurement nobody has taken yet, it is
labelled **[UNMEASUREED]** rather than given an invented number. The repo's
own lesson applies — a number nobody measured is a number that rots.

**Status legend**: `Proposed` (not started) · `In progress` (partially landed)
· `Landed` (done and verified).

---

## 3. Enhancements & Modifications

### ENH-01 — Complete the `server.ts` modularization (ISS-08)

**Status: In progress** | **Effort: 24h remaining** | **Impact: architectural**

`server.ts` was 4,593 lines at the start of this work; it is now **4,434**.
Four seams have been extracted, each with its own unit-test surface:

| Extracted to | Lines | Coupling | Test surface added |
|---|---|---|---|
| `src/logger.ts` | 21 | none | — |
| `src/util.ts` (`qStr`) | 20 | none | — |
| `src/paths.ts` (`SERVER_PKG_DIR`) | 36 | none | — |
| `src/observability.ts` (counters) | 48 | none | — |
| `src/routes/telemetry.ts` | 940 | `app`, `log`, `qStr` | 3 files |
| `src/routes/metrics.ts` | 238 | one snapshot parameter | 2 files |
| `src/rateLimiting.ts` | 195 | `app`, `log`, `RateLimiter` | 1 file |
| **`src/roomAdmission.ts`** | **141** | **injected room lookup** | **`tests/roomAdmission.test.ts` (17 tests)** |
| **`src/auth.ts`** | **~290** | **`logger`, `paths`, `shared/roomEvents`** | **`tests/auth.test.ts` (27 tests)** |

**Why the last two matter more than their size.** The first seven extractions
were mechanical — a handler moved into a file that receives its dependencies as
arguments. The last two took the *security-critical* rules out of the socket
handler entirely: who may take the instructor seat, and who may hold a valid
credential. Those were previously reachable only by booting the server and
driving a live request, which is why they had no direct unit coverage. They
now have 44 tests that assert each gate code, each rejection reason, and each
ordering rule.

**What remains** (the seams with real coupling):

| Seam | Lines (est.) | Blocker | Effort |
|---|---|---|---|
| `rooms/sessionStore.ts` | ~600 | The journal ↔ session-store cycle; needs an injected `persist` callback. **Must be done before `federated.ts`**, which depends on it. | 8h |
| `journal.ts` | ~450 | Depends on the `persist` seam above | 5h |
| `federated.ts` | ~380 | Depends on the journal | 4h |
| `routes/aar.ts` | ~180 | Reads the AAR store; low coupling | 3h |
| `routes/scenarioPacks.ts` | ~150 | Shares the scenario schema validator | 2h |
| `socket/register.ts` | ~300 | The socket handler block; depends on room admission (done) | 2h |

**Approach**: extract bottom-up, always by CONTENT anchor rather than by
remembered line number (line numbers shift as earlier extractions land), and
after every extraction run the FULL server suite — not just the tests for the
extracted module. Two real regressions were caught this way and neither was
visible in a filtered run: the `/metrics` auth gate was briefly lost during the
metrics extraction (caught by `w56MetricsAuth.test.ts`), and a metric endpoint
returned a cached body because `lines` had been hoisted to registrar scope
(invisible under `vitest -t <name>`; it only appears when a later test scrapes
again expecting new values).

**Benefit**: the socket handler becomes readable; the security rules become
auditable in one place; the file stops being the thing every change conflicts
with. **Trade-off**: 24h of work with a real chance of introducing a regression
in the middle, and every extraction is a merge-conflict magnet. The mitigation
is that each extraction is independently revertible and independently tested.

---

### ENH-02 — Make every measured number in the docs generated, not written

**Status: In progress** | **Effort: 8h remaining** | **Impact: trust**

The repo already has the right mechanism — `tools/generate_health.cjs` produces
`docs/continuous-build/health.json` from real run artifacts, and
`tools/validate_issue_catalog.py --facts` enforces that live docs *link* to it
rather than restating it. The gap is coverage: several numbers are still
written by hand in prose.

**Enhancement**: extend the generator's coverage to the numbers that currently
rot, and extend `--facts` to catch them:

| Number | Where it is written by hand | Generated replacement |
|---|---|---|
| Test counts (web / server) | `README.md`, `docs/salient-features.md` | `health.json` → link |
| Coverage % | `README.md` | `health.json` → link |
| `server.ts` line count | `ISSUES_AND_REQUIRED_FIXES.md`, `ax.md` | `health.json.repo.serverTsLines` |
| Tracked file count | `README.md` | `health.json.repo.trackedFiles` |
| C++ parity hashes | `src/models/twin/README.md`, `parity_golden.txt` | the golden header itself |
| Unity test count | `unity-srd-viewer/Assets/Tests/README.md` | a Unity-side equivalent of the health generator |

**Benefit**: a doc can never disagree with the code it describes. **Trade-off**:
every doc becomes dependent on a generated file, and the generator must cover
every site or the remaining hand-written numbers drift silently — which is why
the `--facts` validator must be extended in the same change, not later.

**Dependency**: ISS-51 (regenerate `health.json` and commit it) must land
first, or the generator's own output is stale.

---

### ENH-03 — Replace the source-scanning tests with compiled contracts

**Status: Proposed** | **Effort: 12h** | **Impact: correctness of the test suite**

This repo has **four** source-scanning tests that broke because the code they
scanned *moved*, not because it broke:

| Test | Blind because | Symptom |
|---|---|---|
| `satelliteViewerFrameContract` | CRLF split broke the closer match | scanned 1,242 lines, phantom finding |
| `sec08LimiterPrune` | `^const` anchor vs `export const` | reported **zero** limiters |
| `sec08LimiterPrune` | read only the declaration file | socket-keyed set came back empty |
| `rs256HalfPairGuard` | the guard moved from `server.ts` to `auth.ts` | 4 assertions failed |

A source-scanning test has **no compiler checking its own logic**. It will
happily scan the wrong thing and report a confident, wrong answer — and "0
matches" is the most dangerous output it can produce, because it reads as a
fact about the system rather than a fact about the scanner.

**Enhancement, in three parts**:

1. **Make the scan self-checking.** Every source-scanning test must assert its
   own plausibility *before* reasoning about its subject: a sweep that finds
   zero declarations must fail loudly ("scan is broken"), not pass vacuously.
   `rs256HalfPairGuard` now does this — it scans the whole source tree rather
   than one filename, and it asserts the guard was actually found.
2. **Prefer a compiled contract where one exists.** `getJwtSignOptions()` /
   `getJwtVerifyOptions()` are now exported functions, so the "issuer and
   audience agree" rule is asserted by *calling* them — not by grepping.
   `tests/auth.test.ts` does exactly that.
3. **Where a scan is unavoidable, make it structural.** Parse the file with the
   TypeScript compiler API and assert on the AST, not on regex-matched text.
   A moved function still parses; a renamed import still resolves.

**Benefit**: the test suite stops reporting fiction. **Trade-off**: the AST
approach costs an extra parse per file and needs a TS dependency in the test
harness.

---

### ENH-04 — Extend the "a gate that cannot fail" audit to every gate

**Status: In progress** | **Effort: 6h remaining** | **Impact: release confidence**

The catalog's most valuable finding is a *shape*, not a bug: **a gate that
cannot fail is not a gate**. Instances found so far:

1. The CI ctest step (`-LE parity` excluded the only registered test) —
   **Fixed, but only after being falsely reported fixed.** ISS-35/ISS-52
   recorded this as closed by a `--determinism-only` ctest entry; that entry did
   not exist in `src/models/twin/CMakeLists.txt`, so the step ran
   "No tests were found" and exited 0 — the exact failure mode the entry was
   supposed to remove. The flag exists now, and the CMakeLists registers three
   tests. Measured on this tree (GCC 15.2.0, 32-bit winlibs, Release):
   `ctest -LE parity` → 2 of 2 pass (both execute assertions), `ctest` → 3 tests
   with `verify_twin_parity` failing, and `ctest -R verify_twin_determinism`
   → the G1–G5+G7 run, **55 assertions passed, 0 failed**. Every earlier "49
   assertions" figure in these documents was stale by six.
2. The CI parity step's `::notice::` branch, which has always been taken and
   whose text instructed maintainers to remove `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`
   — i.e. a notice that told them to make every future run red. **Fixed**: the
   step is now a five-branch gate (golden holds exactly one value line, the TS
   vector file matches it, the harness reports MISMATCH with the golden it read,
   the two parsers agree, exit non-zero) and each branch was proven to fail on a
   staged attack rather than assumed to.
3. Line-number citations into `verify_twin.cpp` from README, CI comments and the
   golden files — a class of gate this audit had not considered. A `file.cpp:634`
   pointer has no marker the reader can check, so it silently lands on the wrong
   code as the file grows (one was stale by 61 lines). **Fixed** by an anchored
   convention (`file.cpp:638-680#fgets`) plus `twinCitationDrift.test.ts`, which
   resolves every citation against the source and fails on the drift.
4. The README's `CHECK`-count paragraph, wrong in three consecutive rewrites
   because a count of invocation sites was presented as a count of executed
   assertions. **Fixed**: `tsCppParity.test.ts` now scans the harness per gate and
   re-derives the arithmetic rows in that table, so the paragraph cannot outlive
   the code it describes.
5. The `health.json --check` freshness gate, which compared a
   `e2e.lastLocalRun` field that can never match on a clean checkout —
   **Fixed** (prefix-ignored).
6. `mlMetadataHonesty` — the suite was green while the file it polices had
   silently lost the ADCS `evaluation` block — **Fixed** (K7-28, this wave).
7. The `train_on_real_data.py --no-eval` path, which destroyed published
   evaluation evidence on every CI parity run — **Fixed** (K7-28, this wave).

**Enhancement**: a standing audit that asks of every automated check — "if the
thing this is supposed to catch actually broke, would this exit non-zero?" —
and a **gate self-test** that proves each registered gate can fail. The
mechanism already exists in this repo: `tools/vacuityProbe.mjs` reports spies
that are never call-asserted and `it()` blocks with no `expect()`.

**Benefit**: the green build means something. **Trade-off**: each self-test is
itself a test that can be wrong; it must be reviewed like any other.

---

### ENH-05 — Give the C++ twin a first-class parity workflow

**Status: Landed (partially)** | **Effort: 6h remaining** | **Impact: correctness**

The parity gate G6 is RED by value mismatch — honestly, and by design. The
agent that worked on this folder traced the drift to three fields
(`rw_current[1]`, `rw_speed[1]`, `battery_soc_pct`) and proved the fault
physics is bit-identical (`rw_friction[1]` differs zero times): the cause is
the SIM-04 determinism fix, which replaced a wall-clock-derived noise seed with
per-channel salted noise. That is a **deliberate determinism improvement**, and
the parity vector moved because of it.

**What remains** is a decision plus the tooling to make the decision cheap:

- A documented, one-command way to re-measure both vectors and open the diff.
- The diff itself, as a first-class artefact: which fields moved, by how much,
  and whether each movement is within the documented noise band.
- A rule that distinguishes "the engine changed and the golden must follow"
  (record the new value, with attribution) from "the engine changed and the
  golden must NOT follow" (a genuine regression).

**Benefit**: G6 stops being a permanent red light nobody reads, and becomes a
decision point with a process. **Trade-off**: a permanent-red gate is easier to
reason about than a green one that can turn red for a legitimate reason — the
process is the cost.

---

## 4. Advanced Features

### ADV-01 — A WebGPU/Compute-based twin in the browser

**Status: Proposed** | **Effort: 40h** | **Impact: differentiation**

The web client renders a satellite from a real glTF model with three.js. The
physics runs in TypeScript on the CPU at 10 Hz. The C++ twin exists precisely
because the browser cannot afford the full physics at render rate.

**Proposal**: run the *same* twin kernel in a WebGPU compute shader, with the
TypeScript engine as the reference implementation and a **numerical-parity
gate** between them — the same FNV-1a hash discipline already used for the
C++↔TS comparison.

**Why this is differentiated**: nobody else in the training-simulation market
publishes a bit-exact browser twin. The competitor matrix shows everyone
approximating; the differentiator is provable fidelity.

**Business value**: an instructor can run the browser twin and the certified C++
twin side by side and see the same hash — that is a procurement argument, not a
feature bullet.

**Trade-offs**: WebGPU is not universal (the repo already has a software-
rasteriser path — ISS-43 — and this would need the same discipline); the
compute-shader port must match the CPU kernel to the last bit, which is a hard
constraint on float behaviour; and the hash discipline has to be portable
across the two implementations, which it currently is not (the C++ side uses
FNV-1a over `double` snapshots).

**Why advanced rather than merely useful**: it requires a deterministic
compute-shader float pipeline, which is a research-grade constraint.

---

### ADV-02 — A signed, verifiable mission-evidence bundle

**Status: Partially landed** | **Effort: 30h** | **Impact: regulatory**

The repo already has: a mission journal with a signed chain head
(`shared/missionJournal.ts`), per-credential revocation, an evidence bundle
concept, and an AAR (after-action review) store. What is missing is the
**bundle as a portable, independently verifiable artefact**.

**Proposal**: `POST /api/evidence/bundle` emits a single signed, content-
addressed artefact containing the journal chain, the seat/role timeline, every
injected fault with its justification, the telemetry windows referenced, and
the ML model digests in force at the time. A verifier (`tools/verify_bundle.py`
plus a browser-side equivalent) can then check it **without the server** —
which is the point: an instructor can hand a regulator a file, and the
regulator can check it in isolation.

**Why this is advanced**: it requires a *canonical serialisation* that is
byte-identical across the TypeScript producer and a Python verifier, plus a
detached signature whose verification does not require trusting the system that
produced it.

**Business value**: this is the difference between "we have logs" and "we have
evidence". A training-simulation sale to a defence or civil-aviation customer
turns on the second.

**Trade-offs**: canonical serialisation across two languages is a
recurring bug source (the repo already has `journalEntryCanonical` and
`roundResultCanonical` for exactly this reason, so the pattern exists); and a
verifier that cannot be re-run in isolation is worthless, so the independence
requirement is the hard part.

---

### ADV-03 — Deterministic replay with provable provenance

**Status: Proposed** | **Effort: 25h** | **Impact: product + credibility**

The Unity viewer already records telemetry frames and plays them back
(`SrdTelemetryReplayRecorder`). What it does not have is **provable
provenance**: today a replay is a sequence of frames, and nothing binds it to
the run that produced it.

**Proposal**: a replay is a *signed* artefact — the seed, the input schedule,
the model digest and the fault-injection ledger are all part of the signed
payload, so a replay is either verifiably "this run" or it is not a replay at
all. Two clients that receive the same replay bundle compute the same hash.

**Why advanced**: it needs a content-addressed timeline format that survives
a round-trip through the browser's state layer, a JSONL emitter, and Unity's
`RdwState` — three representations that can each lose precision.

**Business value**: a training session can be *handed over* between two
instructors, or reviewed by a third party, months later, and still be provably
the session that happened.

**Trade-offs**: the format is a permanent public contract; a byte-level
precision loss in the Unity JSON path (which `MiniJson` already had to be
audited for) would break the hash chain, so the emitter needs a canonical
numeric encoding.

---

### ADV-04 — Physics-aware fault injection (causal, not scripted)

**Status: Proposed** | **Effort: 35h** | **Impact: training realism**

Every fault in the system today is *scripted*: the `[1]` hotkey sets a friction
flag, and the simulator drives the number up at a fixed rate. That is the
weakest part of the simulation, and a competitor with a fault-injection
framework would beat it here.

**Proposal**: faults become *boundary conditions on the physics* rather than
overrides of the outputs. A bearing-friction fault is a change to the
lubrication model (a viscosity term with a temperature dependence), and the
wheel temperature, current draw, and vibration all *emerge*. The ML anomaly
detector then has a real signal to detect, because the fault propagates
through the model the same way it would in orbit.

**Why advanced**: the fault model and the physics model become one model.
The current structure (physics + a fault layer that writes to the state after
the fact) makes every fault a special case, and the count of special cases is
the count of scenarios the product can never simulate correctly.

**Business value**: this is what separates a *training* simulator from a
*visualisation*. An instructor can inject "wheel bearing degradation" and let
the operator discover it — the entire learning objective of the product.

**Trade-offs**: this is a rewrite of the fault layer, not an addition; it
invalidates the current golden vectors (which is exactly why the parity
workflow in ENH-05 needs to exist first); and it needs a much larger scenario
library to be worth the effort.

---

### ADV-05 — Cross-engine differential testing as a product feature

**Status: Proposed** | **Effort: 20h** | **Impact: credibility**

**Proposal**: the parity harness becomes a *service*. Given a scenario pack, the
gateway runs the TypeScript engine, the C++ twin, and (once it exists) the
WebGPU kernel, and publishes a **public parity dashboard**: which fields
agree to the last bit, which are within tolerance, and which diverge — with
the divergence explained rather than hidden.

**Why advanced**: it requires a multi-engine harness, a canonical field-parity
schema across three languages, and a tolerance model per physical quantity.

**Business value**: the competitor matrix shows rivals claiming "high
fidelity". A published, continuously-verified parity dashboard is a claim a
competitor cannot match without doing the same work. It converts an internal
engineering practice into visible differentiation.

**Trade-offs**: it publishes the twin's internals, which a competitor can
study; and it makes every parity regression a *public* embarrassment rather
than an internal bug.

---

## 5. New Additions

### ADD-01 — A documentation-facts gate that covers every live doc

**Status: Landed (partially)** | **Effort: 6h remaining** | **Impact: trust**

`tools/validate_issue_catalog.py --facts` exists and `tools/check_vault_links.py`
was added this wave (72 notes, 517 internal links, exit 1 on a broken link —
verified by injecting a fake link).

**What remains**: the fact-checker covers the issue catalog and the vault. It
does not cover `README.md`, `docs/`, `ax.md`, `COLLABORATION.md`, or
`PRIORITY_IMPLEMENTATION_PLAN.md` — and those are the documents a customer
reads first.

**Proposal**: extend `--facts` to every tracked markdown file that contains a
number, classifying each number as (a) generated → must link, (b) measured →
must match a measured source, or (c) authored → must be inside a marked
prose block that is explicitly not a measurement.

---

### ADD-02 — A dataset-provenance validator (already landed)

**Status: Landed** | **Verified: exit 0, 6 datasets declared, 7 paths referenced, 0 errors**

`tools/check_dataset_provenance.py` cross-checks `datasets/provenance.yaml`
against the filesystem in both directions — every declared dataset exists, and
every file under `datasets/` is either declared or explicitly marked as derived
from another corpus.

**Why it matters**: a dataset with no provenance line is a dataset nobody can
re-license, reproduce, or defend. The ESA ADB status file and the OPS-SAT
derived files are explicitly marked as derived, not separate corpora — which is
the kind of distinction a provenance record exists to make.

---

### ADD-03 — A first-class offline/degraded-mode contract

**Status: Proposed** | **Effort: 12h** | **Impact: resilience**

OrbitDeck has three working modes: live gateway, local simulator, and replay.
What it does not have is a **contract** for the third — what exactly does the
product promise when the gateway is unreachable?

**Proposal**: a single `DegradedMode` contract shared by the web client and the
Unity viewer, stating precisely: which data is live vs stale vs simulated, how
staleness is displayed, what actions are disabled, and what the operator is
told. Today each surface decides for itself, and the Unity viewer's
`SrdTelemetrySimulator` had a real bug precisely because the "return to
automatic live/offline selection" path silently disabled the fallback
(ISS-47).

**Trade-offs**: a shared contract across web and Unity means a change in one
requires a change in the other, and the two ship on different schedules. The
mitigation is to define the contract as data (a shared JSON/YAML file both
read), not as parallel code.

---

### ADD-04 — A scenario-pack authoring pipeline with a preview

**Status: Proposed** | **Effort: 18h** | **Impact: content throughput**

Scenario packs are YAML validated against `shared/scenarioSchema.ts`, and the
web client has a scenario-pack service and a validation modal. What is missing
is the **authoring** side: a non-engineer cannot currently write a pack.

**Proposal**: an in-app pack editor with live validation, a *preview* that runs
the scenario against the real engine and shows the resulting telemetry and
fault timeline, and a publish step that runs the same validator CI runs.

**Why it matters**: scenario content is the product's main cost centre after
engineering. Every pack that requires a programmer to write is a pack that
does not get written.

---

### ADD-05 — A spatial-reality-specific comfort and safety layer

**Status: Proposed** | **Effort: 14h** | **Impact: the Sony viewer**

The Sony Spatial Reality Display has real constraints the desktop viewer does
not: the comfortable viewing cone is small, convergence-accommodation
conflict is a genuine discomfort source, and content that leaves the tracked
volume can cause the display to lose tracking.

**Proposal**: a `ComfortProfile` that (a) clamps content to the comfortable
volume, (b) drives the panel's convergence from the *authored* depth rather
than the geometric depth, and (c) warns before content leaves the volume.

**Why it matters**: the Unity viewer is the product's showcase hardware and its
most differentiating deployment. Discomfort is the failure mode that kills a
demo.

---

### ADD-06 — An integration-harness module (third-party integrators)

**Status: Proposed** | **Effort: 15h** | **Impact: ecosystem**

The gateway exposes a documented socket contract, a JWT credential model and a
journal. What it does not expose is a **client library** or a conformance
suite, so every integrator writes their own client and every integrator
discovers the edge cases independently.

**Proposal**: publish `orbitdeck-client` (TypeScript + Python) and a
`orbitdeck-conformance` suite that an integrator can run against their own
implementation — the same way `tsCppParity` runs against the twin. Certification
("passes the OrbitDeck conformance suite") becomes a sales asset.

---

## 6. Verification & Testing Strategy

The strategy below is organised by layer, and every layer names the **gate**
that proves it — a command that exits non-zero when the layer is broken. A
layer with no failing-capable gate is not a layer; it is a hope.

### 6.1 Unit testing — per-module purity

**Principle**: a rule that can be reached without a network, a filesystem or a
clock is a rule that can be tested in milliseconds and exhaustively. This wave
extracted two such modules precisely so they could be:

| Module | Test file | Tests | What it pins |
|---|---|---|---|
| `src/auth.ts` | `tests/auth.test.ts` | 27 | algorithm selection, issuer/audience agreement, expiry, revocation precedence, claims shape, header parsing |
| `src/roomAdmission.ts` | `tests/roomAdmission.test.ts` | 17 | every seat gate code, the three-tier handover ordering, the trainee cap |
| `src/models/ml` | `test_train_evaluation_preservation.py` | 7 | a `--no-eval` retrain cannot destroy published evaluation evidence |

**Standard going forward**: any rule extracted from a socket handler or an
Express route must arrive with a unit test that calls it directly. The
extraction and the test are the same change.

### 6.2 Integration testing — the contract boundaries

| Boundary | Gate | Command |
|---|---|---|
| TypeScript ↔ C++ twin | G6 parity (red by value mismatch, honestly) | `ctest -LE parity` (green) / `ctest` (red on G6) |
| C++ determinism | G1–G5, G7 | `ctest -R verify_twin_determinism` → 55 assertions passed, 0 failed (measured 2026-11-06; the "49" here was stale by six — `tsCppParity.test.ts` re-derives the count from a scan of `verify_twin.cpp`) |
| Web ↔ gateway field parity | `dataModelFieldParity.test.ts` | `npx vitest run tests/unit/dataModelFieldParity.test.ts` |
| W104 node contract | `w104ContractParity.test.ts` | `npx vitest run tests/unit/w104ContractParity.test.ts` |
| Mission-token → seat rights | `roomAdmission.test.ts` + `gateCodes.test.ts` | `npx vitest run tests/roomAdmission.test.ts tests/gateCodes.test.ts` |
| Journal chain integrity | `journalTrustVerification.test.ts`, `journalTamperEvidence.test.ts` | `npx vitest run tests/journal*.test.ts` |
| Host relay backpressure | `hostRelay.test.ts` (frame cap + amplification proof) | `npx vitest run tests/hostRelay.test.ts` |
| Vault internal links | `check_vault_links.py` | `python tools/check_vault_links.py` |
| Dataset provenance | `check_dataset_provenance.py` | `python tools/check_dataset_provenance.py` |

**Standard**: a cross-boundary contract needs a test that fails when the two
sides drift, and the test must live on BOTH sides' terms (the W104 contract
test is the reference implementation).

### 6.3 Performance testing — measurement before assertion

**This is the weakest layer today**, and the honest way to say it is: there is
no measured performance baseline, so there is nothing to regress against.

| Target | Metric | Current state | Proposed gate |
|---|---|---|---|
| Telemetry fan-out | frame rate at N seats | **[UNMEASURED]** | `mirror_state` frame cap already exists (ISS-37); add a latency assertion at 16 seats |
| Mirror backpressure | `writeBuffer` depth | bounded by the frame cap (ISS-37) | assert the bound under a stalled client |
| Event-loop lag | `eventLoopDelay` histogram | exposed at `/metrics` | assert p99 < threshold under a 16-seat load |
| Web first paint | entry chunk bytes | measured in `health.json` | **Landed** — `health.json.artifacts.entryChunkBytes` |
| Bundle growth | `three-vendor` bytes | measured in `health.json` | **Landed** |
| Room teardown | sweep latency | `sweepStaleSessions` on a 1 h timer | assert a stale room is reclaimed within a bound |
| C++ twin | steps/second | 571,200 steps in the harness | assert no step-time regression |
| ML inference | ONNX latency | worker-based (`mlInference.worker.ts`) | assert p95 under a budget |

**Standard**: every performance claim needs a measured number with the
measurement command recorded. An unmeasured number in a doc is a liability.

### 6.4 Security testing — the gate that must fail closed

| Property | Gate | Status |
|---|---|---|
| No unauthenticated telemetry endpoint | `w56MetricsAuth.test.ts` | **Landed** — this test earned its keep by catching a lost gate during extraction |
| Only one instructor seat per room | `roomAdmission.test.ts` | **Landed** |
| Revoked token fails closed (HTTP + socket) | `auth.test.ts` + `w56MetricsAuth.test.ts` | **Landed** |
| Half-configured RS256 pair aborts in production | `rs256HalfPairGuard.test.ts` | **Landed** — and now scans the whole source tree so a move cannot blind it |
| Constant-time secret comparison | `safeSecretEqual` in `server.ts` | **Landed** (SEC-04) |
| Dependency advisories | `npm audit --audit-level=high` in CI | **Landed this wave** (server + web jobs) |
| Server coverage regression | `vitest --coverage` thresholds | **Landed this wave** — the server half had NO coverage gate |
| Token in URL | socket handshake rejects the query-string fallback | **Landed** (SRV-M5) |
| Payload amplification | `host_state` key-count + byte budgets | **Landed** (ISS-38) |
| Rate-limit bypass via spoofed `X-Forwarded-For` | `TRUST_PROXY_HOPS` + `ORBITDECK_BEHIND_PROXY` guard | **Landed** (SEC-05) |

**Standard**: a security property is not shipped until a test asserts it, and
that test must fail when the property is broken — proven by breaking it
deliberately, which is how the `/metrics` gate was verified this session.

### 6.5 User acceptance testing — the human checks

UAT is the one layer a machine cannot close. The following are the checks that
must be run and signed off by a human before a release:

| # | Scenario | Pass criteria | Automation status |
|---|---|---|---|
| UAT-1 | Open the SRD viewer with **no display connected** | Scene renders, camera orbits, HUD legible | **Landed** — `SrdDesktopPlayGate.cs` (0.05 m tolerance + a `dot(forward, toTarget) > 0.99` aim assertion) |
| UAT-2 | Open the SRD viewer **with** the display connected | Stereo rendering, no convergence discomfort | Manual — needs the hardware |
| UAT-3 | Run a full mission as instructor | Every console control works, alarms land, journal records | Manual + `sweep24hDetach` coverage |
| UAT-4 | Run a mission as trainee | RBAC blocks instructor-only actions with a clear message | **Landed** — `roomAdmission.test.ts` |
| UAT-5 | Inject each of the 5 hotkey faults | The visual indicator changes AND the telemetry changes | **Landed** — `SrdSatelliteRendererWriteColorTests.cs` |
| UAT-6 | Kill the gateway mid-session | The viewer falls back to the simulator within 2 s | **Landed** — `IsLiveStateFresh` + `ShouldYieldToLive` |
| UAT-7 | Disconnect the instructor | The room survives, the seat is reclaimable | **Landed** — `roomAdmission.test.ts` |
| UAT-8 | A slow/stalled client subscribes | No unbounded memory growth; the other seats are unaffected | **Landed** — `hostRelay.test.ts` amplification proof |
| UAT-9 | The web client on a GPU-less machine | Falls back to tier 0, still renders | **Landed** — `qualityTiers.ts` (ISS-43) |
| UAT-10 | A user reads the README's numbers | Every number matches reality | **Proposed** — ADD-01 / ENH-02 |

### 6.6 The meta-strategy — auditing the gates themselves

The single most valuable practice in this repo, learned the hard way, is:

> **A gate that cannot fail is not a gate, and a write that cannot throw is not
> a write.**

Concretely, that means:

1. **Every gate gets a negative control.** Inject a deliberate fault, confirm the
   gate goes red, remove it, confirm the gate goes green. This session did
   exactly that for the vault link checker (a fake `[[wiki link]]` → exit 1) —
   a gate that has never been seen to fail is a gate of unknown value.
2. **Every scan asserts its own plausibility.** A scan that finds zero matches
   must fail loudly, not pass vacuously. This is the mitigation the repo
   already recorded for the three prior scan failures, now applied to the
   fourth.
3. **Every source-scanning test must be able to fail.** If the code it scans
   moves, the test must fail loudly rather than quietly stop checking.

The tool for this is `tools/vacuityProbe.mjs`: it reports `vi.spyOn` mocks that
are never call-asserted and `it()` blocks containing no `expect()`. A spy that
records zero calls proves nothing — the test passes whether or not the
production code invoked it.

---

## Beyond the six categories

The categories above are a frame, not a fence. Three things this wave learned
that do not fit into any of them, and that matter more than most of what does:

1. **The most valuable findings came from asking a question nobody had asked,
   not from reading more code.** "Can this gate actually fail?" found the CI
   ctest no-op. "Does this property block actually reach the shader?" found
   the glTFast property-name mismatch. "What happens to the published
   evaluation block when the pipeline retrains without evaluating?" found
   K7-28. Each is a question about the *interaction* between two things that
   were each individually correct.

2. **Extraction is a correctness tool, not a tidiness tool.** The `roomAdmission`
   and `auth` extractions were worth doing because they turned rules that had
   *no* direct unit coverage into rules with 44 tests. The refactor was the
   deliverable; the tests were the point.

3. **The agent methodology has a failure mode of its own.** Point several
   agents at one repository at once and they will collide on the same files.
   The first 20-agent wave died on API 400s; the re-dispatch in 4-agent
   batches completed cleanly. More importantly, an agent that re-runs a
   pipeline can *destroy* the evidence the pipeline produces — which is
   exactly what happened with the ML metadata in this wave, and exactly what the
   K7-28 fix now prevents. An agent's output needs the same adversarial review
   as a human's, and the review has to check the *evidence*, not just the code.
