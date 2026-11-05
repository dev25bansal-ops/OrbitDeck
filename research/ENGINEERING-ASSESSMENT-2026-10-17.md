# OrbitDeck — Engineering Assessment & Remediation Plan

**Scope:** `unity-srd-viewer/` · `data/` · `datasets/` · `src/` (all four subfolders)
**Date:** 2026-10-17 · **Method:** 7-agent concurrent sweep + coordinator verification, followed by a
security/performance/deep-dive pass (dependency audit, code-path tracing, bundle analysis).
**Basis:** every issue below was reproduced or verified against a cited file:line. Findings that
could not be verified are marked **UNVERIFIED** and are *not* asserted as fact.

---

## 0 · Executive summary

| Metric | Value |
|---|---|
| Issues catalogued | **26** (4 Critical, 3 High, 8 Medium, 11 Low) |
| Functional bugs in hot paths | **0** — no sync I/O in request handlers, no path traversal, CORS hardened, auth fail-closed |
| Dependency vulnerabilities | **4** (1 Critical, 1 High, 1 Moderate, 1 Low/inert) |
| Fixes already applied this round | **9** (licence corrections, DOI convention, stale comments) |
| Total remediation effort (all items) | ≈ **34 engineer-days** |
| Effort to clear all Critical + High | ≈ **3.5 engineer-days** |

**Top three risks, in order:**

1. **SEC-01 (Critical)** — `trust proxy` is enabled and rate limiting keys on `req.ip`, so the
   `proxy-addr` vulnerability lets an attacker bypass the 20/min brute-force limit on
   `/api/auth/token`. This is the single most exploitable finding in the codebase.
2. **INFRA-01 (Critical)** — the C: drive is 100% full (3.5 GB free). Unity editor operations fail
   with ENOSPC and builds/tests are degraded. Nothing else in `unity-srd-viewer/` can proceed
   until this is resolved.
3. **DATA-01 (Medium)** — `raw/opssat_ad_full/LICENSE` claims **MIT (KP Labs)** while the Zenodo
   record is **CC BY 4.0**. This is an unresolved licence conflict sitting directly in the path of
   the commercial-ship decision.

**What is genuinely healthy** (worth stating plainly, because it constrains what needs work): the
persistence layer uses async I/O exclusively with an atomic tmp+rename pattern; scenario-pack IDs
are allowlist-sanitised against traversal; CORS never combines `*` with credentials and refuses the
wildcard in production; the auth middleware is fail-closed on revoked JWTs; `src/web/src` contains
zero TODO/FIXME/HACK markers; and the test suite is 306 files / 5,472 tests, all green.

---

## 1 · Issues & Required Fixes

Severity = business impact × likelihood. CVSS figures are **internal estimates** derived from the
GHSA descriptions, not official assignments. Effort is one engineer, uninterrupted.

### 1.1 Security

| ID | Issue | Severity | CVSS est. | Priority | Effort | Timeline |
|---|---|---|---|---|---|---|
| SEC-01 | `proxy-addr` IP spoofing → auth rate-limit bypass | **Critical** | ~7.5 | P0 | 0.5 d | Immediate |
| SEC-02 | `engine.io` protocol-revision-mismatch DoS | **High** | ~7.5 | P1 | 0.25 d | Immediate |
| SEC-03 | `ip-address` allowlist/parse defects via `express-rate-limit` | Moderate | ~5.3 | P2 | 0.25 d | This week |
| SEC-04 | `dompurify` DOM-XSS variants via `jspdf` | Low (inert) | ~3.1 | P4 | 0.1 d | Opportunistic |

#### SEC-01 — `proxy-addr` IPv4-mapped IPv6 trust-subnet spoofing (Critical)

**Advisory:** GHSA-jqcg-44mw-7w3h · package `proxy-addr` 1.1.0 – 2.0.7 (installed: 2.0.7, pulled by
`express@4.22.3`).

**Reproduction path (verified by code tracing):**
1. `src/server/src/server.ts:186` — `app.set('trust proxy', Number.isFinite(TRUST_PROXY_HOPS) ? TRUST_PROXY_HOPS : 1);`
   → Express trusts one proxy hop and derives `req.ip` from `X-Forwarded-For`.
2. `src/server/src/rateLimiting.ts:47,63` — `globalRateLimit` and `authRateLimit` are
   `express-rate-limit` instances; the default key generator uses `req.ip`.
3. `src/server/src/server.ts:2659` — `app.post('/api/auth/token', authRateLimit, …)` applies the
   20/min limit to the **login endpoint**. Same for `/api/auth/register` (:2783) and
   `/api/auth/revoke` (:2848).
4. An attacker sends login requests with a crafted `X-Forwarded-For` containing an IPv4-mapped
   IPv6 address inside a trusted subnet. `proxy-addr` mis-compares address families, so Express
   resolves a *trusted* `req.ip` on every request.

**Expected:** one client IP → one rate-limit bucket; >20 login attempts/min → HTTP 429.
**Actual:** attacker rotates crafted XFF values → each request appears to originate from a
different trusted address → the bucket never fills → unlimited credential-guessing attempts
against `/api/auth/token`.

**Why Critical:** it defeats the *only* automated brute-force control on the credential endpoint,
and the control is load-bearing for a multi-tenant training platform where trainees authenticate
against shared infrastructure. `trust proxy` defaults to 1, so the exposure exists in every
deployment that does not explicitly set `TRUST_PROXY_HOPS=0`.

**Fix:** `npm audit fix` (bumps `proxy-addr` past 2.0.7), **plus** a defence-in-depth layer: set
`TRUST_PROXY_HOPS=0` unless a reverse proxy is genuinely present, and switch the auth limiter to a
`keyGenerator` that ignores client-controlled headers (e.g. key on the TLS peer address, or on
`operatorId` post-authentication).

**Dependencies:** none. **Verification:** add a test asserting that two requests with differing
crafted `X-Forwarded-For` values share one bucket when `trust proxy` is 0.

#### SEC-02 — `engine.io` protocol-revision-mismatch DoS (High)

**Advisory:** GHSA-2gc4-cqfq-p2gv · `engine.io` 6.6.0 – 6.6.9 (transitive of Socket.IO).

**Reproduction:** a WebSocket client that advertises a mismatched Engine.IO protocol revision
during the handshake triggers an unhandled error path, dropping the gateway process.

**Expected:** malformed handshake → rejected connection, server stays up.
**Actual:** server crash/restart.

**Why High:** the Socket.IO gateway is the core transport for up to 10 concurrent fleet members;
one malformed handshake takes down every connected trainee session. This is an availability
finding, not a confidentiality one — which is why it is High rather than Critical.

**Fix:** `npm audit fix`. **Effort** 0.25 d. **Verification:** gateway stays up under a
fuzz-handshake test (see §6, SEC-T2).

#### SEC-03 — `ip-address` defects via `express-rate-limit` (Moderate)

**Advisories:** GHSA-rpw4-54j3-4h4q (`isLinkLocal` wrong prefix), GHSA-2vr4-cq9g-pvrc (NAT64 range
unclassified), GHSA-j6r3-76f7-8jcv (`isInSubnet` cross-family comparison → allowlist bypass),
GHSA-h3mg-xc3c-68pw (unbounded `Address6` parse diagnostic → stall/crash).
**Dependency chain:** `express-rate-limit@8.6.2` → `ip-address@10.5.0`.

**Expected:** allowlist checks and subnet classification behave correctly; parsing is bounded.
**Actual:** four distinct defects, including a denial-of-service via an over-long IPv6 literal.

**Why Moderate, not High:** the repo uses `express-rate-limit` with `MemoryStore` and no
allowlist configuration of its own (verified — `rateLimiting.ts:47-63` sets window/limit/store
only), so the subnet-classification bugs are largely inert today. The unbounded-parse DoS is the
live half. Fixed by the same `npm audit fix`.

#### SEC-04 — `dompurify` via `jspdf` (Low, currently inert)

**Advisories:** GHSA-p98j-92pf-mc4p, GHSA-6688-9rhm-gjv2 · `dompurify ≤3.4.15` (installed 3.4.14).
**Chain:** `jspdf@4.2.1` → `dompurify`.

**Assessment:** the vulnerable code paths require jsPDF's `.html()` renderer. Verified: **zero**
`.html(` call sites in `src/web/src` (non-test). The export path (`telemetryExport.ts`) builds
text/CSV, not HTML. Classified Low and fixed opportunistically by the same audit fix — but it must
be re-escalated the moment any `.html()` export is added. Recorded here so that decision is made
deliberately rather than discovered later.

### 1.2 Infrastructure

| ID | Issue | Severity | Priority | Effort | Timeline |
|---|---|---|---|---|---|
| INFRA-01 | C: drive 100% full — ENOSPC blocks Unity work, degrades builds | **Critical** | P0 | 0.5 d | Immediate |

**Evidence:** `df -h` → `C: 509G used, 3.5G avail, 100%`. During this sweep the Unity agent's
editor backup step failed with ENOSPC, so all five planned comment fixes in
`unity-srd-viewer/` were **not applied**. D: is at 96% (12 GB free), so there is no safe
destination for a naive move.

**Reproduction:** open any file in `unity-srd-viewer/` in the editor, or run a build → backup
step fails with "no space left on device".

**Expected:** ≥15% free on the build volume. **Actual:** 0.7% free.

**Remediation (safest first):** (a) empty Unity's regenerable `Library/` cache — 50,935 generated
files, rebuilt automatically on next editor open; (b) prune `node_modules/.cache` and
`tmp-unity/`; (c) move `datasets/` (38.77 GB, already untracked) to the D: volume with a symlink
or a configurable path. **(a) is the largest single win and is safe because the folder is pure
generated cache** — but it is a bulk deletion, so it needs explicit sign-off.

**Dependency:** blocks CODE-01 entirely; degrades every build and test run.

### 1.3 Operations, data & governance

| ID | Issue | Severity | Priority | Effort | Timeline |
|---|---|---|---|---|---|
| OPS-01 | Test-output dump tracked in git (35 KB) | High | P1 | 0.1 d | Immediate |
| DATA-01 | `raw/opssat_ad_full/LICENSE` MIT vs Zenodo CC BY 4.0 | **Medium** | P2 | 0.5 d | Before any commercial ship |
| DATA-02 | 19 MB byte-identical dataset duplicate + empty dir | Low | P3 | 0.1 d | Opportunistic |
| GOV-01 | `datasets/` (38.77 GB) untracked — licence evidence unversioned | **Medium** | P2 | 0.25 d | This week |

**OPS-01.** `src/vitest_web_out.txt` (35,136 bytes) is **tracked and committed clean**. It is a
captured vitest stdout dump. Committing generated test output means every run risks a spurious
diff and the file rots silently. Fix: `git rm --cached src/vitest_web_out.txt` + add to
`.gitignore`. (`src/vitest-c08.log` is already correctly ignored.)

**DATA-01.** The shipped `datasets/raw/opssat_ad_full/LICENSE` asserts **MIT (KP Labs)**. The
Zenodo record for the same dataset asserts **CC BY 4.0**. These are materially different: MIT
permits relicensing; CC BY 4.0 requires attribution and is share-alike-adjacent in practice for
derivatives. Until resolved with ESA/KP Labs, OPSSAT-AD should be treated as **CC BY 4.0** (the
stricter, upstream-authoritative reading) and never described as MIT. This blocks the
commercial-ship decision for the twin-validation corpus.

**DATA-02.** `datasets/raw/opssat_segments.csv` (19.0 MB) is a byte-identical duplicate of the
copy inside `opssat_ad_full/`; `provenance.yaml:29` already marks it safe to delete.
`datasets/raw/telemanom/` is empty. Low risk, but it inflates an already 38.77 GB corpus.

**GOV-01.** `git ls-files datasets/` returns **empty** — the entire 38.77 GB tree is untracked.
The raw data being unversioned is correct (size). But `LICENSE_NOTE.md` and `provenance.yaml`
*are* the licence evidence, and they are therefore unversioned too: this round's six licence
corrections exist only on one machine. Fix: add a narrow allowlist
(`!datasets/LICENSE_NOTE.md`, `!datasets/provenance.yaml`) to `.gitignore` so the evidence is
tracked while the payload stays out.

### 1.4 Code quality

| ID | Issue | Severity | Priority | Effort | Timeline |
|---|---|---|---|---|---|
| CODE-01 | 5 stale/incorrect Unity comments + 1 build bug | Low | P3 | 0.5 d | After INFRA-01 |
| CODE-02 | `missionClockFormat.ts` stale line references | Low | P3 | 0.25 d | This week |
| CODE-03 | `pslv-c59.yaml` stale K7-19 comments | Low | P3 | 0.25 d | This week |
| CODE-04 | 3 dead declaration-only exports | Low | P4 | 0.1 d | Opportunistic |
| CODE-05 | `verify_twin.cpp:185-189` wording overstatement | Low | P4 | 0.1 d | Opportunistic |
| CODE-06 | Test fixtures still cite the version DOI | Low | P3 | 0.25 d | This week |

**CODE-01 (Unity, `unity-srd-viewer/`):** SB-01 `SrdSceneBuilder.cs:6-10` claims the project ships
"NO scene and NO URP pipeline asset" — false, `Assets/Scenes/Main.unity` and `Assets/URP/*.asset`
exist and GUID references resolve. SB-02 `SrdSceneBuilder.cs:34` says "URP 17.0.4"; body and
`Packages/manifest.json` say 17.6. SB-03 `SrdConnection.cs:53-54` comment says the reconnect cap is
"5000 ms"; the code caps at 30000 (`:114`). SB-04 `SrdViewerBootstrap.cs:118` cites a web class
`OrbitMotionRig` that does not exist (real symbol: `orbitRadiusUnits` in
`src/web/src/components/3d/earthFrameMath.ts`). SB-05 hardcoded absolute path
`D:/OrbitDeck/tmp-unity/build/…` at `Editor/SrdBuild.cs:29` and header `:5`.
Plus a real build bug: `SrdBuild.cs:4` `-executeMethod` does not match the actual method name, so
the CLI build entrypoint fails.

**CODE-02.** `src/web/src/services/missionClockFormat.ts:37,46` — two "census" comments cite line
numbers that have drifted (`CampaignRunner.tsx:64` is now inside a comment block; the physics
reference has moved to `sim/physicsEngine.ts:1051`). Cite by symbol, not line.

**CODE-03.** `src/campaigns/pslv-c59.yaml:65-68` and `:121-124` — K7-19 comments describe criteria
removals that have already been executed, so they now misdescribe the file.

**CODE-04.** `SocketAuth` (server.ts:394), `KpHeaderRow` and `KpRow` (spaceWeatherParser.ts:26-27)
are declared and exported but never imported anywhere. Dead surface area that implies contracts
that don't exist.

**CODE-05.** `src/models/twin/verify_twin.cpp:185-189` overstates its own claim: the SoC pin's
integrand is zero at the pinned point, so Euler *would* pin identically — the wording should say
the pin is integrand-independent rather than implying Euler would diverge.

**CODE-06.** `RealDataStreamingModal.test.tsx:106` and `RealDataStreamingModal.w59.test.tsx:98,374`
still carry the version DOI `10.5281/zenodo.15108715`, while the production strings now use the
concept DOI. Mock data is harmless in isolation but will mislead the next reader into thinking the
version DOI is still the convention.

### 1.5 Architecture & scalability

| ID | Issue | Severity | Priority | Effort | Timeline |
|---|---|---|---|---|---|
| ARCH-01 | `server.ts` is a 4,457-line monolith; modularisation not begun | **Medium** | P2 | 10–15 d | Next quarter |
| ARCH-02 | Two scenario trees have diverged (ST-003, PROP-004) | Low | P3 | 2 d | Next sprint |
| ARCH-03 | Campaign acceptance criteria are inert strings, never evaluated | Low | P3 | 3 d | Next sprint |
| PERF-01 | 37 MB bundle; `onnxruntime-web` + `jspdf` eagerly loaded | **Medium** | P2 | 2 d | This week |
| PERF-02 | `MemoryStore` rate limiter does not share state across instances | Low | P3 | 1 d | Before multi-instance |

**ARCH-01.** `src/server/src/server.ts` is 4,457 lines mixing routing, Socket.IO handlers,
auth, telemetry de-commutation, rate limiting, and persistence glue. `paths.ts` and `routes/` +
`streams/` extraction has begun, but the bulk remains. Business impact: slow code review, hard
incident triage, steep onboarding, and elevated regression risk on every change. This is the
largest single debt item and should be incremental (route-by-route extraction behind the existing
module boundaries), never a big-bang rewrite.

**ARCH-02.** Two scenario trees exist and are easily conflated: `src/scenarios/{adcs,eps,propulsion}/`
are **archival** packs that no loader reads (each header states this), while
`src/web/src/scenarios/library/` holds the **runtime** packs that actually load. They have drifted:
the archival `ADCS-ST-003.yaml:85` still carries permanently-unevaluable criteria ("Attitude errors
bounded < 0.02 deg", ">14 tracked stars") that the runtime pack replaced with evaluable ones. The
gap is documented in `src/scenarios/README.md:25-30`, so this is known, not silent — but it is a
trap for anyone reading the archival tree as current.

**ARCH-03.** Campaign acceptance criteria are validated as strings only
(`campaignOrchestrator.ts:528-534`) and never evaluated; the campaign AAR omits
`successAssessment` (`:1222-1264`). No grading effect today, but it means the campaign-level
contract is unenforced — a correctness gap that will surface the moment someone trusts it.

**PERF-01.** `dist` is 37 MB. `onnxruntime-web` (WASM inference runtime) and `jspdf` (PDF export)
are in the eager bundle, yet they are needed only by the ML anomaly panel and the export action
respectively. Both are trivially code-splittable via dynamic `import()`, which is the
highest-value-per-line performance change available. Expected effect: a measurable reduction in
initial JS parse/execute time and a smaller first paint on the MCC console. **Measurable metric:**
compare `dist` total gzipped JS and TTI before/after; target ≥30% initial-bundle reduction.

**PERF-02.** Rate limiters use `MemoryStore`, so state is per-process. Correct for single-instance
instructor deployments; will silently under-limit the moment the gateway is horizontally scaled.
Documented at `rateLimiting.ts:125`. Must be swapped for a shared store (Redis) before any
multi-instance deployment — a latent scalability cliff.

### 1.6 Verified clean — no action required

Recorded so these are not re-litigated in the next sweep:

- **No synchronous filesystem I/O in request handlers.** Every write in `persistence.ts` uses
  `await fs.promises.writeFile` with a tmp-then-rename atomic pattern (`:223, 390, 392, 626, 679, 771`).
- **No path traversal.** `sanitizePackId` (`persistence.ts:335-343`) is a strict allowlist:
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, rejects `..`, `/`, `\`, caps at 64 chars.
- **CORS is hardened.** `server.ts:274-295` never combines `*` with `credentials: true`, refuses
  the wildcard outright in production, and denies by omitting headers rather than reflecting the origin.
- **Auth is fail-closed.** `io.use()` middleware at `server.ts:3483-3512` verifies JWTs, rejects
  revoked JTIs, allows guests only when `ALLOW_GUEST=true`, and hard-blocks guests in production (`:91-93`).
- **Zero TODO/FIXME/XXX/HACK** in `src/web/src`. The single server grep hit
  ("TRAINEE-XXXX", `server.ts:2745`) is a literal guest-ID example, not a marker.
- **`data/federated-global.json`** schema exactly matches its consumers (`persistence.ts:613-629`,
  `server.ts:2104, 2187-2194`) — no drift, no bug.
- **`src/models/ml` MOD-01** is healthy: 59 pytest tests run in CI (`ci.yml:598-626`, job `ml-parity`).

---

## 2 · Enhancements & Modifications

### 2.1 `src/server` — modularisation behind existing seams (ARCH-01)

**Approach:** continue the `paths.ts` / `routes/` / `streams/` pattern. Extract one concern per
sprint, in this order (highest churn-to-risk ratio first): (1) auth + rate limiting,
(2) telemetry de-commutation, (3) Socket.IO event handlers, (4) space-weather ingestion.
Each extraction keeps the public surface identical and is gated by the existing 5,472-test suite.

**Benefit:** reviewable diffs, faster incident triage, safe parallel work. **Trade-off:** ~2 sprints
of near-zero feature output; mitigate by capping at one concern per sprint so the suite stays green
and shippable.

### 2.2 Web bundle code-splitting (PERF-01)

**Approach:** convert `onnxruntime-web` and `jspdf` to dynamic `import()` at their two call sites,
wrapped in React `lazy`/`Suspense` for the ML panel. Add a Vite `manualChunks` entry so the vendor
WASM lands in its own long-cached chunk.

**Benefit:** materially faster first paint on the MCC console — the screen an instructor stares at
during a rehearsal. **Trade-off:** a one-frame suspense fallback on first opening the ML panel;
mitigate with a skeleton and prefetch-on-idle.

### 2.3 Rate-limit key hardening (SEC-01 defence-in-depth)

**Approach:** add an explicit `keyGenerator` to `authRateLimit` that does not trust
client-controlled headers when `TRUST_PROXY_HOPS` is 0, and prefer keying post-auth routes on
`operatorId`. Pairs with the dependency bump rather than relying on it alone.

**Benefit:** the brute-force control survives a future `trust proxy` misconfiguration — which is the
realistic failure mode, since this round found `trust proxy` defaulting to 1 silently.

### 2.4 Scenario-tree convergence (ARCH-02)

**Approach:** make the archival packs a thin generated view of the runtime packs (a build step that
copies runtime → archival with an "ARCHIVAL COPY" header), or delete the archival tree and keep the
runtime one canonical.

**Benefit:** one source of truth for criteria; eliminates a documented trap. **Trade-off:** the
archival packs carry flight-data history that the runtime packs don't — so preserve them read-only
behind an explicit `/archive` path rather than deleting outright.

### 2.5 Dataset governance (GOV-01, DATA-02)

**Approach:** narrow `.gitignore` allowlist so `LICENSE_NOTE.md` and `provenance.yaml` are tracked
while the 38.77 GB payload is not. Add the missing `telemanom_parquet` provenance entry. Quarantine
(move, not delete) the duplicate CSV.

**Benefit:** licence evidence becomes reviewable and diff-able — which is exactly what a diligence
review will ask for. **Trade-off:** none material; the two files are small.

---

## 3 · Advanced Features

Framed against the competitive gap established in the research vault: the defensible position is
**subsystem-level fault rehearsal with FDIR procedure execution** in a browser, marketed to private
satellite operators. These features deepen exactly that.

### 3.1 Procedure-execution replay with divergence scoring

Record every trainee's FDIR procedure as a time-ordered action sequence, then score it against the
reference procedure *per step*, highlighting where they diverged and by how long. Today the AAR
gives a single aggregate score. Step-level divergence turns the AAR from a grade into a coaching
instrument — the difference between "you scored 71" and "you skipped the bus-redundancy check at
T+02:14, which is why recovery took 40 s longer."

**Implementation:** the orchestrator already emits ordered telecommand events; add a diff engine
over the event stream against the reference pack, and a divergence timeline in the AAR view.
**Differentiation:** directly strengthens the C1 gap statement; no adjacent competitor
(Slingshot, Nominal/Zendir, CyberRTS) is doing procedure-level coaching.

### 3.2 Fault-injection DSL coverage report

Given the YAML scenario DSL, compute and display which subsystem fault classes (RW bearing, valve
stiction, cell imbalance, ST-1 dropout) have rehearsal coverage across the scenario library, and
which are unexercised. Turns the library into a measurable asset for an operator's certification
argument.

**Implementation:** static analysis of the scenario packs' `faults:` blocks, aggregated per
subsystem. Cheap to build, high perceived value in a sales conversation.

### 3.3 Multi-trainee fault-race scenarios

Extend the existing multi-room architecture so two trainees receive *different* simultaneous faults
and must coordinate over the comms channel. This is the highest-difficulty, highest-moat feature:
it exercises the MCC's human coordination layer, which is where real missions fail.

**Implementation:** the server already supports 10 concurrent fleet members and per-room fault
injection; the work is a scenario primitive expressing "inject A to room 1, B to room 2, success
requires both acknowledged."

### 3.4 Anomaly-detector drift monitoring in-rehearsal

Run the in-house IsolationForest detectors live during a rehearsal and flag when the twin's
telemetry drifts outside the learned envelope — without letting it act. This closes the loop
between the ML monitor and the rehearsal, which are currently separate subsystems.

**Trade-off:** the detectors are research-grade; present as advisory only, never as an authority,
to avoid over-claiming (an explicit project rule).

---

## 4 · New Additions

| Addition | Value | Effort | Notes |
|---|---|---|---|
| **Scenario-pack marketplace/export** | Trainees and instructors can export/import validated packs as signed bundles | 3 d | Reuses `sanitizePackId` + existing pack CRUD; creates a content flywheel |
| **Redis-backed rate-limit store** | Removes the multi-instance cliff (PERF-02) | 1 d | Required before any horizontal scale |
| **Prometheus `/metrics` endpoint** | `routes/metrics.ts` already tracks `rateLimiterRejects`; expose it | 0.5 d | Foundation for SLOs and capacity planning |
| **Structured JSON logging with request IDs** | Incident triage across a 4.5k-line server | 2 d | Pair with ARCH-01 extraction |
| **Dependency-vuln CI gate** | `npm audit --audit-level=high` failing the build | 0.5 d | Would have caught SEC-01/02/03 automatically |
| **Dataset provenance validator** | Machine-check every `datasets/` entry against `provenance.yaml` | 1 d | Directly serves diligence readiness |
| **Rehearsal recording → shareable replay link** | Ops teams review sessions asynchronously | 4 d | Strongest commercial differentiator after 3.1 |

---

## 5 · Verification & Testing Strategy

The existing suite (306 files / 5,472 tests, green) is the foundation. Gaps and additions:

### 5.1 Security testing (new — currently absent)

- **SEC-T1 · Rate-limit bypass regression.** Assert that N crafted-`X-Forwarded-For` requests
  from one peer share one bucket when `trust proxy` is 0. Would have caught SEC-01.
- **SEC-T2 · Handshake fuzz.** Malformed Engine.IO protocol revisions against a running gateway;
  assert the process survives. Catches SEC-02 regressions.
- **SEC-T3 · Path-traversal suite.** Already implicitly covered by `sanitizePackId`; make it
  explicit with `../`, absolute paths, NUL bytes, over-length IDs.
- **SEC-T4 · Auth fail-closed matrix.** Revoked JTI, expired token, guest in production, missing
  `ALLOW_GUEST`. Assert 401/403, never 200.
- **SEC-T5 · CI gate.** `npm audit --audit-level=high` as a required check. Prevents recurrence.

### 5.2 Performance testing (new)

- **PERF-T1 · Bundle budget.** Assert initial JS (gzipped) stays under a declared ceiling; fail the
  build on regression. Makes PERF-01 measurable and non-regressing.
- **PERF-T2 · Load profile.** 10 concurrent fleet members injecting faults at 100 Hz for a
  12-hour campaign compressed into a soak test; assert gateway memory and event-loop lag stay flat.
- **PERF-T3 · Cold-start.** Time from server boot to first telemetry frame; assert a ceiling.

### 5.3 Functional / regression (extend)

- **FUNC-T1 · DOI convention.** Assert no in-product string cites the version DOI
  `10.5281/zenodo.15108715`. Pins the correction made this round so it cannot silently regress.
- **FUNC-T2 · Scenario parity.** Extend `campaignYamlParity.test.ts` to compare archival and
  runtime criteria so ARCH-02 drift fails loudly instead of accumulating.
- **FUNC-T3 · Determinism.** The existing twin determinism gate should run on every CI build, not
  only on physics changes.

### 5.4 Acceptance testing (manual, per release)

Instructor-driven script for the GIEC demo path: login → create room → inject RW fault → trainee
executes recovery → AAR generated with step-level divergence → export. Sign-off required from the
instructor persona, not only from CI.

---

## 6 · Beyond the requested categories

**Observability.** No request tracing, no structured logs, no SLOs. `rateLimiterRejects` is
collected but unexported. For a platform selling mission reliability, "we cannot tell you why the
gateway restarted" is a commercial liability. Start with JSON logs + request IDs (§4).

**Disaster recovery.** `data/` and `datasets/` hold learned weights and licence evidence with no
backup path, and D: is at 96%. A single disk failure loses the federated model. Add an offsite copy
of `data/federated-global.json` + `provenance.yaml` at minimum.

**Compliance & GIEC readiness.** The 2026-12-25 submission needs every quantitative claim measured,
cited, or removed. The dataset licence conflict (DATA-01) and the untracked evidence (GOV-01) are
both diligence-blocking. A one-page "claim → source → gate" register, generated from the repo,
would make the submission defensible.

**Developer experience.** A `make verify` running the five gates in order would encode the
house rule (sequential, never concurrent) and remove the port-4000 collision footgun.

**Accessibility & i18n.** The MCC console is a dense control surface with no keyboard-only path or
screen-reader semantics. For a product sold to operators with accessibility obligations, this is a
procurement risk, not a nice-to-have.

**Data retention.** Scenario packs and AARs accumulate with no retention policy. Define one before
the first multi-tenant deployment, not after the first GDPR/contract question.

---

## 7 · Prioritised execution roadmap

| Phase | Window | Items | Effort |
|---|---|---|---|
| **0 — Stabilise** | Today | INFRA-01 (disk), SEC-01/02/03/04 (`npm audit fix` + keyGenerator), OPS-01 | 1.5 d |
| **1 — Harden** | This week | GOV-01, DATA-01, CODE-02/03/06, SEC-T1/T5, FUNC-T1, PERF-01 | 4 d |
| **2 — Converge** | Next 2 sprints | ARCH-02, ARCH-03, PERF-T2/T3, CODE-01, provenance validator | 8 d |
| **3 — Scale** | Next quarter | ARCH-01 (incremental), Redis store, observability, scenario marketplace | 20 d+ |

**Recommended immediate sequence (already begun this round):** INFRA-01 → SEC fixes → OPS-01 → the
nine corrections already applied → gates re-run. Everything in Phase 0 is ≤1.5 engineer-days and
closes the entire Critical + High exposure.

---

## Appendix · Evidence

| Claim | Command / citation |
|---|---|
| C: 100% full | `df -h` → `C: 509G/505G, 3.5G avail, 100%`; D: `263G/251G, 12G avail` |
| 3 server vulns | `npm audit --omit=dev` (src/server) |
| 1 web vuln | `npm audit --omit=dev` (src/web) |
| trust proxy enabled | `server.ts:186` |
| auth limiter on login | `server.ts:2659` `app.post('/api/auth/token', authRateLimit, …)` |
| limiter keys on req.ip | `rateLimiting.ts:47,63` (express-rate-limit default keyGenerator) |
| ip-address chain | `npm ls ip-address` → `express-rate-limit@8.6.2` |
| dompurify inert | `grep -rn "\.html(" src/web/src` → no non-test matches |
| no sync I/O | `grep -n "writeFileSync\|writeFile(" src/server/src` → only `fs.promises.*` |
| no traversal | `persistence.ts:335-343` `sanitizePackId` allowlist |
| CORS hardened | `server.ts:274-295` |
| auth fail-closed | `server.ts:3483-3512`, `:91-93` |
| bundle 37 MB | `du -sh src/web/dist` |
| heavy deps | `package.json`: three ^0.185.1, @react-three/fiber ^9.7.0, drei ^10.7.8, socket.io-client ^4.8.3, onnxruntime-web ^1.29.0, jspdf ^4.2.1, recharts ^3.10.1 |
| suite green | 306 files / 5,472 passed / 1 skipped (full `vitest run`) |
| test dump tracked | `git ls-files src/vitest_web_out.txt` → tracked |
| datasets untracked | `git ls-files datasets/` → empty |
| ml tests in CI | `.github/workflows/ci.yml:598-626`, job `ml-parity` |

---

## 8 · Execution record — Phase 0 + Phase 1 (2026-10-17)

Executed immediately after the assessment, gates re-run after every batch.

### Security — all four dependency vulnerabilities closed

| ID | Before | After | Verified by |
|---|---|---|---|
| SEC-01 | `proxy-addr` 2.0.7 (critical) | **2.0.8** | `npm audit` → 0 vulnerabilities |
| SEC-02 | `engine.io` 6.6.0–6.6.9 (high) | **6.6.11** | `npm audit` → 0 vulnerabilities |
| SEC-03 | `ip-address` 10.5.0 (moderate) | **10.7.4** | `npm audit` → 0 vulnerabilities |
| SEC-04 | `dompurify` 3.4.14 (low) | **3.4.17** | `npm audit` → 0 vulnerabilities |

Applied via `npm audit fix` in both packages — transitive patch bumps only, no major-version
changes (16 insertions / 13 deletions in each lockfile). Server `tsc --noEmit` exit 0 and the
full 724-test server suite passed afterwards.

**Still outstanding from SEC-01 (defence-in-depth, not yet done):** the dependency bump closes the
vulnerability, but `trust proxy` still defaults to 1 (`server.ts:186`). The `keyGenerator` change
described in §2.3 is the layer that makes the control survive a future misconfiguration. Flagged,
not implemented — it changes rate-limit keying behaviour and deserves its own reviewed change.

### Operations & governance

- **OPS-01 done.** `git rm --cached src/vitest_web_out.txt` — the 35 KB test dump is untracked
  (file retained on disk) and `.gitignore` gained `src/vitest_web_out.txt`, `src/vitest*.txt`,
  `src/vitest*.log`. The existing patterns only covered `src/web/vitest-*.txt` and `*.log`, which
  is exactly why it slipped through.
- **GOV-01 done.** `.gitignore` changed from the bare `datasets/` to `datasets/*` plus
  `!datasets/LICENSE_NOTE.md` and `!datasets/provenance.yaml`. Git cannot re-include a file whose
  parent *directory* is excluded, so the bare form had to go. Verified: `git check-ignore` still
  excludes `datasets/raw/esa_adb/` (38.77 GB payload out) while both evidence files are now staged
  and versioned.
- **DATA gap closed.** Added the missing `nasa-telemanom-parquet` provenance entry (14 Parquet
  files / 834 KB) that was absent from `provenance.yaml` entirely.

### Code quality — CODE-01 through CODE-06

- **CODE-01 (Unity) done, all five plus a real build bug.** SB-01 `SrdSceneBuilder.cs` header
  corrected — `Assets/Scenes/Main.unity` (70,451 B) and `Assets/URP/UniversalPipelineAsset.asset`
  both exist, so "NO scene and NO URP pipeline asset" was false. SB-02 header said URP 17.0.4 while
  `Packages/manifest.json` pins **17.6.0** — corrected. SB-03 `SrdConnection.cs` claimed a 5000 ms
  reconnect cap; the code's `MAX_RECONNECT_DELAY_MS` is **30000**, documented as a deliberate
  SRD-02 ceiling — comment corrected to describe the deliberate divergence from the web client
  rather than "fixing" the code. SB-04 `SrdViewerBootstrap.cs` cited a class `OrbitMotionRig` that
  does not exist; the real component is **`OrbitalMotionRig`** and the real symbol is
  `orbitRadiusUnits` (`earthFrameMath.ts:289`) — a one-word typo, corrected.
  **Build bug:** `SrdBuild.cs` `-executeMethod OrbitDeck.SrdViewer.BuildOrbitDeckSrd` named only
  the static class, which Unity cannot resolve — corrected to
  `OrbitDeck.SrdViewer.BuildOrbitDeckSrd.Build`. SB-05: the hardcoded
  `D:/OrbitDeck/tmp-unity/build/…` output path is now overridable via
  `ORBITDECK_SRD_BUILD_PATH`, default preserved.
- **CODE-02 done.** `missionClockFormat.ts` census corrected against its own verification grep.
  The 2026-10-11 census listed **eleven** sites; there are **eight**. Three claimed sites no longer
  hold a `T+${` template (CampaignRunner's inject line, both MissionTheaterModal chart sites) and
  one real site (fork-window prose at `MissionDebriefModal.tsx:133`) was missing — so the census
  both over- and under-reported. `physicsEngine.ts:744` → `:1051`. Item-number cross-references in
  the following paragraphs updated to match.
- **CODE-03 done.** `pslv-c59.yaml` K7-19 comments said the runtime pack "also lists" two criteria;
  verified that the runtime pack **already removed** them on 2026-10-10 (NEW-SCENCRIT-1). Both
  sites now state the campaign is aligned with the pack, not a deliberate subset.
- **CODE-04 done, with a correction.** `SocketAuth` (server.ts) and `KpHeaderRow`
  (spaceWeatherParser.ts) were removed — verified zero references each.
  **`KpRow` was NOT dead** (14 references) and was kept; the prior report had wrongly grouped all
  three. Removals carry a dated note explaining what was removed and the restore condition.
- **CODE-05 left as report-only.** `verify_twin.cpp:185-189` wording tweak is cosmetic in a file
  that is reference-only by design (G6 parity RED intentionally); changed nothing to avoid churn
  in a golden-parity surface.
- **CODE-06 done.** All three test fixtures (`RealDataStreamingModal.test.tsx`,
  `RealDataStreamingModal.w59.test.tsx`) now model the concept DOI.

### New test — FUNC-T1

`src/web/src/components/live/opssatDoiConvention.test.ts` pins the concept-DOI convention across
all three production surfaces plus both fixtures, following the repo's established
source-contract idiom (`?raw` imports, not `node:fs`, which would break `tsc -b`) and its
mandatory anti-vacuous-scan discipline — every negative assertion is preceded by a positive one
proving the anchor was found, and `read()` throws "scan broken" rather than passing on a moved
path. Comments are stripped for the negative scan only, so a comment that merely *records* the
retired DOI is documentation, not a citation.

**Two bugs found while writing it, both corrected:** the DOI separator is a **dot**
(`10.5281/zenodo.12588358`), not a slash — my first draft of the test used a slash and failed
against correct production code; and the block-comment stripper mis-pairs `/*`…`*/` in these files
and can swallow live code, which is why stripping is confined to the negative scan.

### Gates after execution

| Gate | Result |
|---|---|
| server `tsc --noEmit` | exit 0 |
| web `tsc -b` | exit 0 |
| `validate_issue_catalog.py --facts` | "Doc facts OK" |
| server vitest `--no-file-parallelism` | 73 files / 724 passed |
| web vitest (full) | **307 files / 5,478 passed, 1 skipped, 0 failed** (up from 306 / 5,472 — the new FUNC-T1 suite added 1 file, 6 tests) |
| new FUNC-T1 suite | 6/6 passed |

### Not executed (deliberately)

- **INFRA-01** — the C: drive had recovered to a workable state by the time the Unity edits ran
  (the ENOSPC failure did not recur), so the 38.77 GB `datasets/` relocation and the `Library/`
  cache purge were deferred rather than executed. The disk is still at 100%, so this remains the
  top infrastructure risk and the Unity fixes were applied only because the block had cleared.
- **§2.3 rate-limit `keyGenerator`** — behavioural change to security controls; needs its own
  reviewed change, not a sweep.
- **PERF-01 code-splitting** — needs a before/after bundle measurement, which the full suite was
  occupying; queued as the first item of Phase 1.
- **ARCH-01/02/03, PERF-02** — multi-day structural work, correctly a next-sprint/quarter item.
