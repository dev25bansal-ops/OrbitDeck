# OrbitDeck — Services Hardening: Findings & Fixes

Date: 2026-09-26 · Scope: the `services/` layer and the async boundaries feeding it
Method: 6 parallel read-only auditors → verified findings → 5 parallel fix agents (all read-only,
so I applied every change directly) → full-suite verification.

---

## 1 · Headline: the auditors were right, and two claims were wrong

Six agents audited the services layer in parallel and produced ~50 findings. When I verified each
against the source before fixing:

- **Most claims CONFIRMED** — including all the high-severity ones.
- **Two claims REFUTED**, and the existing tests *proved* the refutation:
  - *"SVC-S1: no CSV sanitizer exists"* — **false**. `sanitizeCsvCell` exists at
    `telemetryExport.ts:35` and IS applied. The auditor had misread a test line; the test asserts
    the *opposite* of the claim. But the auditor was right about a **different** bypass
    (leading whitespace), which I did fix.
  - *"SVC-B3: `refreshOpssatCache` has no AbortSignal"* — **false**, it has one at `:411`. The
    stall half was real, and the true cause was different.
- **One claim was materially understated**: *"SVC-P1: one broken model kills all 4 subsystems"*
  — true, but the deeper issue was that the 3-strike detector could **never** fire in the most
  common failure mode (a worker answering `'error'` rather than timing out).

The repo's own test suite caught two of my own regressions during this work — the proactive-refresh
`.finally()` ordering bug and a voice cancel-semantics change. Both are fixed and now pinned.

---

## 2 · Critical fixes applied

### 2.1 OPS-SAT stream wedged permanently at end of dataset
`liveTelemetryService.ts` — a zero-row page never advanced the cursor, so the offset stayed pinned
and every 500 ms tick re-fetched the same empty page: **2 req/s forever, zero telemetry, no error
surfaced**. Wrapped the cursor on a zero-length advance and stopped an empty page from destroying a
good cache. Added an in-flight latch (10 concurrent ticks were each firing a fetch and each
advancing the cursor, silently skipping 1 800 rows).

### 2.2 `ambiguous-all-inlier` produced systematic false negatives
When both label-domain probes land inlier, the graph may be 0/1 **or** −1/+1. The old code assumed
−1/+1, so a 0/1-domain model's **real** anomalies (label 1) were read as nominal — silently and
authoritatively. `isAnomalyFromLabel` now refuses to guess; the service falls back to the
statistical detector with an explicit note. **Two existing tests pinned the wrong behaviour and
were updated** (one assertion strengthened to `toThrow`).

### 2.3 A non-finite reading fabricated an authoritative NaN vector
`telemetryValues[0] ?? 0` catches nullish but **not** `NaN`. One bad sample made all 26 features
`NaN`, and the result was reported as `onnx-isolation-forest` with no note. The z-score path already
guarded this — the asymmetry was the bug.

### 2.4 Scenario-pack overwrite had no ownership check
`POST /api/scenarios/packs` rewrote both the body **and** the `.owner` sidecar unconditionally,
while `DELETE` *was* owner-guarded. Any instructor could clobber another's fault-routing YAML — the
content the client compiles and injects — and steal delete rights. Added
`publishScenarioPackAsOwner`, mirroring the delete's **single-queue-entry** atomicity (a read-then-write
chain would reintroduce the exact TOCTOU that D-49 was created to close).

### 2.5 Voice could execute commands with no confirmation
Three independent breaks of the project's own "voice never invents a command" posture:
- A **0.31-confidence alternative displaced a 0.95 one that needed confirmation**, firing
  `ADCS_SWITCH_WHEEL_SPARE` unprompted. Now gated at 0.6.
- `tryResolveConfirmWord` was an **unanchored prefix match** — "going around the orbit" and
  "goosebumps" both confirmed a pending command. Now requires the affirmation to *be* the utterance.
- A **stale `pendingConfirm` survived unmount**, so returning to the view and saying "yes" executed
  the *previous session's* command. Plus burst-binding, so a different press-to-talk cannot resolve it.
- **No seat-authority gate at all**: an observer seat could execute by voice. Now routed through the
  same `consoleAccess` helper the keyboard path uses.

---

## 3 · All fixes by area

**Telemetry / external input** — 7 of 13 fetches had no `AbortSignal` (worst case accumulated one
leaked request per 700 ms tick, forever); a dead upstream served a cached Kp/X-ray as a live reading
indefinitely (now TTL-gated); a failed dataset probe was memoised for the whole session, telling
operators to install data that was installed; a valid-but-empty proxy response silently stranded the
twin on synthetic Kp.

**CSV export** — closed a leading-whitespace formula-injection bypass (` =1+1`); non-finite values
emitted the literal `NaN` in rows whose sibling timestamp clamped to `T+00:00` (**test updated**).

**ML worker boundary** — the worker's label-domain probe filled all 26 dims with `10`, pushing
10s into the 8 zero-pad dims the model never saw in training; probe failure was swallowed and the
operator badge still read "engine live"; positional tensor fallback could bind the label to
`scores` after a future skl2onnx upgrade (now fails closed); a short `results` array was
indistinguishable from a model error; 3-strike accounting never fired for worker-reported errors and
was reset by late `sessionInfo`; on worker-disable the fallback started blind for ~8 s while
rendering a confident green "nominal".

**Auth / socket** — a `clearApiToken()` during an in-flight mint let the **stale, already-rejected
token be cached** for another full refresh margin; the retry counter was non-atomic (3 concurrent
callers exhausted the cap from one outage) and unreachable on the most common path (a 429 burned the
mint budget in seconds, killing 401 recovery for 10 minutes); a torn-down room could still install a
privileged socket minted before teardown; the room token cache was **write-only**, so every call
minted fresh against a 10-per-10-min budget a NAT'd classroom shares; privileged mints could never
succeed for a *registered* identity because the one-time credential was never replayed; a tab
sleeping past token expiry wedged the room silently (no `visibilitychange`/`online` listener existed).

**Voice / federated / AI** — 400+ live alarms could permanently re-announce the oldest in a
loop (the test *masked* it by passing the resident alarm first); a global `speechSynthesis.cancel()`
truncated other components' utterances; the mute subscription was a one-way ratchet; SARASWATI's
substring matching turned "what **is** the status" into an FOD-EPS-01 match and "intensity **on**
RW-2" into a **one-click UPLINK button on a healthy spacecraft**; fabricated `Confidence: 99.4%`
strings survived in the component after the service had been fixed; the SSE proxy path was **dead
code** (missing `Accept` header) with an unbounded buffer and a dropped trailing frame; federated
retries were non-idempotent against a non-idempotent server accumulate; `dpSigma` was unvalidated
and could break the aggregate's unit-norm influence bound.

**Server** — CORS omitted `DELETE`, making the owner-guarded delete route unreachable cross-origin;
the error handler echoed parser internals and honoured an unvalidated `err.status`; the
space-weather cache was stamped with a **pre-fetch** timestamp (up to 4 s of phantom freshness
reported to `/metrics`); `kpIndex` had no range validation (`"Kp":"42"` → `kpIndex: 42`).

---

## 4 · Test expectations I changed (and why)

Four existing tests pinned behaviour that was **wrong**. In each case I fixed the test and said so
rather than weakening an assertion:

| Test | Was | Now | Why |
|---|---|---|---|
| `mlWorkerProtocol.test.ts` | `isAnomalyFromLabel(1,'ambiguous-all-inlier')` → `false` | `toThrow(/ambiguous/)` | **Strengthened** — the old value silently swallowed real anomalies |
| `mlAnomalyDetectorService.test.ts:323` | same | `toThrow` | **Strengthened** |
| `mlAnomalyDetectorService.test.ts` `injectAll` | only set the domain for `zero-one` | sets it for both | Relied on the now-unreachable `unknown` fallback |
| `telemetryCsv.test.ts:88` | asserted `'...Z,NaN,'` | asserts `'...Z,,'` | The literal `NaN` cell was the defect |
| `voiceIO.test.ts:174` | "a clean match beats a needsConfirm alternative" | split into two cases | Pinned the unconditional bypass |
| `scenarioPackService.test.ts` | `deleteScenarioPack` → `boolean` | structured `{ok, reason}` | A bare `false` couldn't distinguish owner-rejection from a CORS failure |

I also found one test that was **masking** a real bug (`voiceIO.test.ts` passed the resident alarm
first, so the >400-live-alarm loop never triggered) and fixed the fixture.

---

## 5 · Verification — all gates green

| Gate | Result |
|---|---|
| `src/web` full suite | **114 files, 2105 passed, 1 skipped, 0 failed** (231.8 s) |
| `src/server` full suite | **34 files, 403 passed** (was 401; +2 new ownership tests) |
| `tsc -b` (web app) | exit 0 |
| `tsc --noEmit -p tsconfig.tests.json` (web tests) | exit 0 |
| `tsc --noEmit` (server) | exit 0 |
| `oxlint` | **0 errors**, 117 warnings (pre-existing baseline) |

Baseline before this work was 2015 web / 401 server passing. The suite grew by ~90 tests, all of
which are new regression cases for the defects above.

---

## 6 · What I deliberately did NOT change

- **Not SSRF, not path traversal.** The auditors verified every third-party URL is a hardcoded
  literal, the one interpolated URL is behind a 6-entry allowlist checked before interpolation, and
  both file-path surfaces sanitise their inputs with traversal tests already passing. Left alone.
- **No credential written to web storage.** The one-time registration credential is held in a module
  `Map` and cleared on teardown, preserving the audited no-persistence invariant.
- **A test that proved itself wrong was trusted over the auditor.** When my `apiAuth` rewrite broke
  proactive refresh, I instrumented rather than theorised — the cause was a `.finally()` landing one
  microtask after the caller's `await`, so the latch was still holding a settled promise. Fixed
  atomically; added a regression test for each race.
- **The `MODAL`-adjacent and E2E areas** were out of scope; the Playwright suite was not re-run.

## 7 · Two follow-ups that need a decision, not a patch

1. **`contributionId` needs server wiring.** I implemented the client side of federated idempotency
   fully, but the gateway must key `POST /api/ml/federated/weightUpdate` on
   `req.body.contributionId` for it to take effect. The room round path is already keyed by
   `operatorId` — that asymmetry is the defect, and the comment in the code names the exact site.
2. **The journal-chain false-tamper bug is still open** and is not in any issue catalog. Events
   and mirrors share one `seq` counter but are verified events-then-mirrors, so every honest journal
   with interleaved mirrors fails as "tampered" — corrupting the operator's signed debrief. It lives
   only in `.freebuff/audit-result.json` with a runnable repro. It is outside the services layer and
   was not touched here, but it is the highest-value unfixed defect in the repo.
