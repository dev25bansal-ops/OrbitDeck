# OrbitDeck - Waves 2, 3 & 4: Completion Report

Date: 2026-09-26 - 5 parallel audit agents -> verified findings -> applied directly by me
(the code-explorer agents are read-only in this environment) -> full verification.

## 1 - Headline

Five auditors returned ~40 findings. Verification before applying found:

- CONFIRMED: the CI gitignored-validator defect, the unsatisfiable health gate, the NAT
  mint-budget outage, the credential-rotation un-revoke, the federated hydration data loss,
  the allSettled backoff defeat, the worker coverage gap, the display-only success_criteria.
- REFUTED by the repo's own tests (twice more):
  - "The ONNX CI gate runs on an unprepared interpreter" - ordering is real, but
    sync_onnx_to_public.py is PURE STDLIB, so it works. Downgraded to LOW, still fixed.
  - "The FedAvg median is order-biased for even counts" - medianSorted already averages both
    middle elements. Pinned as a regression test instead.
  - "Credential rotation silently un-revokes" - CONFIRMED, and worse than described.

### My own mistakes, caught by the tests

1. I RE-INTRODUCED the identity-rotation bypass. The audit proposed keying the mint limiter
   on ip|operatorId to fix the NAT outage. That hands one IP a fresh budget per identity -
   exactly what D-04 exists to prevent. jwt.test.ts failed. THE TEST WAS RIGHT; I reverted
   to per-IP and fixed the real defect: the cap was mis-tuned (10 -> 120), not the key.
2. My first success_criteria rule used a field that does not exist ('isolated' is not a
   ComponentStatus). Caught by tsc.
3. Two test-mechanics errors of mine - the legacy 20/min backstop fires before the mint
   budget, and the global 120/min store had no reset hook (now a real improvement: the
   global limiter is resettable, exactly like the auth one).

## 2 - WAVE 2: src/server

### Rate limiting: the classroom outage

tokenMintRateLimiter was 10 per 10 min keyed on req.ip. With trust proxy = 1, 30 students
behind one NAT share a single key - request 11 returned 429 to students 11-30 for ten
minutes. That is a product outage, not a throttle.

- Cap re-sized to 120/10 min, derived from the real deployment arithmetic in a comment.
- A 429 now carries Retry-After (previously a well-behaved client had no backoff signal).
- A body failing schema validation is REFUNDED - the budget was charged BEFORE validation,
  so junk could burn a NAT-shared window and return 400/403, never telling the client it was
  throttled. New RateLimiter.refund().
- /api/ai/saraswati had NO dedicated limiter - only the global 120/min, and each SSE call
  holds a connection ~150 ms, so one client could saturate 100% of the global budget and
  deny /api/health, journal reads and TLEs to everyone else. Now 6/min per verified
  operatorId.

### Credentials (three real defects)

- ROTATION SILENTLY UN-REVOKED AN IDENTITY. revokedAt: undefined on every rotate - a
  revoked instructor could re-enable themselves with one call. Revocation is now preserved
  and reported as `revoked: true`, so a rotate never reads as a re-activation.
- A FAILED WRITE RETURNED 201 ANYWAY. saveOperatorCredentials swallowed its error; a
  disk-full gateway handed out a credential that was never persisted, and the identity was
  then permanently locked out. Now awaited, 0600, with an in-memory rollback and a 503.
- Credentials were written WORLD-READABLE (default 0644). `mode` only applies on create,
  so an explicit chmod now runs every write.

### Silent data loss

federatedGlobalStore hydration was fire-and-forget. A weightUpdate in the first I/O tick was
accumulated against the SEEDED PRIORS, persisted as version 2, and then hydration saw
saved.version <= federatedGlobalVersion and returned early - every accepted update silently
discarded, with disk and memory now disagreeing. Gated on a federatedHydration promise that
resolves in finally, so a corrupt store cannot wedge the route.

### Backoff defeat

/api/spaceweather used Promise.allSettled, which NEVER REJECTS. A leg that failed or
returned an unparseable body fell through to the success path: kpIndex: null cached for the
full 60 s TTL and swFailureCount reset to 0, defeating the exponential backoff that exists
precisely for an upstream outage. Now at least one usable reading is required for success.

Also fixed: activeSessions.get(roomId)! - a non-null assertion on a store documented to
return undefined on a hard miss, inside a socket handler where a throw is not caught.

The full process-local state inventory and an 18-module decomposition plan are in the audit
output. The recommended first move is extracting the ~820-line telemetry/ESA-ADB region:
self-contained, no auth or room-state imports, and its __test__ seams already exist.

## 3 - WAVE 3: src/web/src/components

### The worker handlers had never been executed

Every suite stubbed the global Worker, so physics.worker.ts and mlInference.worker.ts were
NEVER IMPORTED. The untested surface was the PRIMARY simulation path, not a side path.

I built tests/helpers/workerHarness.ts (installs a fake `self` before import, captures the
handler, drains the microtask queue because the ML worker dispatches via
void handleRequest().then(...)) and added 17 tests that now execute real handler bodies:

- physics.worker - 10 Hz cadence; a repeated `start` does not create a second ticker; `stop`
  actually clears it; `request` pushes a snapshot WITHOUT integrating a step; an unknown
  method returns ok:false without throwing; responses correlate by id; the checkpoint
  carries the DETERMINISM-1 noise cursor.
- mlInference.worker - the Wave 0 trust gate is now REACHABLE AND PINNED: a URL outside
  /models/onnx/ and a traversal URL are both refused AND InferenceSession.create is never
  called; a 3-element vector is refused; the probe leaves the 8 zero-pad dims at zero; a
  failing probe surfaces as an error rather than a sessionInfo with a guessed domain;
  sessions are cached; one bad batch item does not sink the others.

### Two component defects fixed

- MLAnomalyMonitorModal - initialize().then() had NO .catch and NO unmount guard: a rejected
  init was an unhandled rejection and the badge stayed pinned to "Loading ONNX engines..."
  for the session, with no way to distinguish slow from permanently failed.
- StripAnnotationLayer - key={i} over a FILTERED list, so when an annotation left the
  window every later index shifted and React reused the wrong <text> node: a stale label
  against a moved leader line. Now keyed on annotation identity.

### Coverage census

The full ranked list of ~40 untested components is in the audit output. Highest risk:
AICoPilotModal (mints a JWT, one-click uplink), FDIRChecklistPanel (executes telecommands),
CommandConsole (the whole gateway-ACK correlation protocol), TelemetryDashboard, and
VoiceIOButton (now partly covered by Wave 0). All 3D components are untestable in jsdom
without a WebGL mock - a tooling gap, not a discipline gap.

## 4 - WAVE 4: cross-cutting

### Two CI gates were unconditionally RED on a clean checkout

1. ci.yml invoked `python outputs/validate_issue_catalog.py` - and /outputs/ is GITIGNORED.
   Python exits 2 on a clean clone, so 3 of 4 steps in health-report always failed: the job
   the README calls the mechanism that prevents doc rot NEVER PASSED. The validator now
   lives in tools/ and is version-controlled.
2. The health freshness gate was UNSATISFIABLE. e2e.lastLocalRun is read from
   test-results/.last-run.json, which is also gitignored, so on a clean runner the field was
   always null and --check always reported a diff. Now excluded as a provenance-only field.

Neither gate has been executed by a CI runner. As of 2026-09-30 this
repository has no git remote, so no push event has ever fired
`.github/workflows/ci.yml`, and the tree is uncommitted work rather than a
pushed branch. "Pass locally" is the only evidence that exists for either
gate, and a local run does not prove a clean-checkout result. Treat both as
UNVERIFIED until a remote exists and a runner reports on a fresh clone.

sync_onnx_to_public.py also had setup-python AFTER it; the script is pure
stdlib so it worked, but Python is now provisioned first.

### success_criteria were display-only - now machine-enforced

Every criterion across the 4 packs was rendered as text. scoring.ts had no criteria field,
and aarCanonicalization.ts - THE CERTIFICATE HASH - contained none either. A "Qualification
Certificate of FDIR Operational Competency" was issued with ZERO verification that any stated
pass condition was met.

src/shared/successCriteria.ts compiles the plain-language text to a predicate (no DSL for
authors), is PURE, and degrades HONESTLY: an unmatched wording, or a criterion whose
telemetry field does not exist, is `unevaluable` - which is NOT a pass. Two shipped criteria
are honestly unevaluable (no payload-power field, no attitude-error field) and are
allowlisted with reasons; the contract test fails if the allowlist goes stale or a new
unmatchable criterion appears.

Notable: "Tank pressure stabilized under 18 Bar" is UNREACHABLE IN ONE PURGE - the FOD
handler clears the fault at 21.0 bar and resets the relief accumulator. Now that criteria are
enforced, that is a real product bug rather than decoration.

### Trainee gating - the gate defects are BLOCKERs

TRAINEE_ALLOWED_COMMANDS has 2 entries; the packs require 4 instructor-gated commands.
FDIRChecklistPanel renders the uplink button UNCONDITIONALLY - no role prop, no disabled
state. A trainee clicks, gets FORBIDDEN, loses 10 points per rejection, and a certificate is
still minted. It reads as a broken product, not a permission.

I did NOT widen the whitelist: EPS_ISOLATE_BATTERY_CELL and PROPULSION_PURGE_VALVE are
irreversible, and the exclusion is deliberate and test-locked. The three options (widen /
mark steps instructor-only in YAML / gate the scenario) are laid out in the audit output with
their exact change sets. THIS NEEDS YOUR PRODUCT DECISION.

Also found: EPS_ENABLE_EMERGENCY_SHEDDING is in ENGINE_ONLY_COMMANDS, so it is offered on NO
uplink surface for ANY role - it compiles only because the schema validates against the union.

## 5 - Documentation

14 spot-checks: 13 confirmed. The rotten document is `Codebase Map - Testing And Gates.md`,
which asserts six now-real gates are fake - and DIRECTLY CONTRADICTS its own sibling Defect
Register, which lists them as FIXED. Also corrected: installation.md claimed the server
publishes port 4000, which docker-compose.yml explicitly does not.

NO hardcoded credentials, NO committed .env, NO private keys, NO permissive CORS. Production
aborts on ALLOWED_ORIGINS=* and on a missing ALLOW_GUEST policy.

## 6 - Verification: all gates green

| Gate | Result |
|---|---|
| src/web suite | 116 files, 2127 passed, 1 skipped, 0 failed |
| src/server suite | 36 files, 433 passed (was 35/422) |
| tsc - web app, web tests, server, shared | all exit 0 |
| oxlint | 0 errors, 117 warnings (pre-existing baseline) |
| node tools/generate_health.cjs --check | OK (was permanently red) |
| python tools/validate_issue_catalog.py --facts | OK (was permanently red) |
| python tools/validate_issue_catalog.py | OK |

### Tests that pinned wrong behaviour

- jwt.test.ts + operatorCredentials.test.ts pinned the mint cap at 10. That number WAS the
  outage. Updated to TOKEN_MINT_MAX with the reasoning inline - and the distinct-operatorId
  sequence in those tests is now the REGRESSION TEST against the compound-key bypass I nearly
  shipped.
- successCriteria.test.ts caught my own "drops to 0.0A" rule using `<`; "drops to" is
  equality-style, so a deselected wheel reading exactly 0.000 A must pass.

## 7 - Carried forward

1. TRAINEE COMMAND GATING - needs a product decision (three options costed in section 4). The two
   gate defects (no role affordance on the button; EPS_ENABLE_EMERGENCY_SHEDDING unreachable on
   any surface) are safe to fix independently of that decision and are queued.
2. The `server.ts` decomposition plan (18 modules) - the telemetry/ESA-ADB extraction is
   zero-risk and can be done any time.
3. ~40 untested components remain; the worker handlers (the highest-value gap) are now closed.
4. `MULTI_INSTANCE` / ARCH-01: the process-local state inventory is complete. The security-relevant
   items are `revokedTokenIds` (a revoke on instance 1 is not seen by instance 2) and round state
   (contributions accepted on 1 are invisible to closeRound on 2). Both need a shared store, which
   is a deployment decision rather than a patch.
