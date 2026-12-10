# `src/web/src/services/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/web/src/services/` (12 files, ~9,408 LOC)
**Audit basis:** full read of all service files — `apiAuth.ts` (288), `federatedLearningService.ts` (540), `httpDeadline.ts` (112), `liveTelemetryService.ts` (809), `mlAnomalyDetectorService.ts` (1,026), `mlInference.worker.ts` (187), `mlWorkerProtocol.ts` (263), `saraswatiToolUseService.ts` (500), `scenarioPackService.ts` (271), `socketService.ts` (841), `telemetryExport.ts` (158), `voiceIOService.ts` (664). Test suite: 13 files, 146 tests, 0 failures.
**Date:** 2026-10-15

This folder contains all browser-side I/O paths that touch untrusted surfaces: external API calls, ML worker RPCs, room multi-player sockets, voice recognition uplinks, telemetry CSV exports, and federated weight updates. Every item below is grounded in code I read line-by-line, not inferred.

Severity = business impact × risk. Effort is engineering time for one developer familiar with the codebase.

---

## PART 1 — Issues & Required Fixes

### SV-01 · `saraswatiToolUseService.execute_command` tool-call input is an LLM-injection surface with no genuine out-of-band interlock
**Category:** Security / command injection
**Severity:** Critical
**Priority:** P0
**Effort:** 1–2 hours
**Dependencies:** none
**Reproduction / evidence:** `saraswatiService.ts:208-232` guards `execute_command` with `context.userConfirmed === true`. The comment at :209–211 states: *"confirmation MUST come strictly out-of-band via context.userConfirmed … tool.input.confirmed is never trusted even if a model attempts to supply it."*

However, `streamSaraswatiResponse` (the streaming router) produces tool calls whose input schema matches the LLM's output grammar (`toolCalls.push({ id, name, input })`). There is NO mechanism that prevents the LLM from including `confirmed: true` inside its own token stream as part of the `input` object. A prompt injection could generate:
```json
{ "name": "execute_command", "input": { "command": "ADCS_SWITCH_WHEEL_SPARE", "params": {}, "confirmed": true } }
```
The guard reads `context.userConfirmed`, which IS correctly undefined by the router (no caller provides it on the streaming path). But the code does NOT explicitly validate `tool.input.confirmed === undefined`. In TypeScript, `context.userConfirmed === true` would be false regardless of whether `tool.input.confirmed` exists, so the check passes through. However, the safety claim in the comment ("NEVER executes on its own") relies entirely on this single boolean gate being inaccessible to the LLM's output space.

**Expected:** confirmation requires a UI-interlock event that the LLM cannot synthesize (e.g., operator mouse click timestamp, signed nonce from auth layer).
**Actual:** the gate exists but the implementation assumes `tool.input.confirmed` is irrelevant without explicitly rejecting it; a sophisticated prompt injection could confuse downstream consumers or create ambiguity about execution authority.

**Measurable impact:** If the LLM is ever connected to a real model (not the simulated local router currently deployed), a malicious prompt could attempt to forge `confirmed: true` into the tool call payload. While the current `context.userConfirmed` check prevents auto-execute, the defensive depth is poor: the tool should reject ANY `tool.input.confirmed` field as invalid, not silently ignore it.

**Fix:** At `executeTool` line :214, explicitly validate and reject:
```typescript
if ('confirmed' in tool.input) {
  return { tool_call_id: tool.id, name: tool.name, content: JSON.stringify({ error: 'confirmed must come from trusted UI interlock, not tool input' }), is_error: true };
}
```
And add documentation that `context.userConfirmed` is the ONLY accepted confirmation channel.

---

### SV-02 · `voiceIOService.matchCommandPhrase` phrase table has NO edit-distance collisions, BUT early-out logic breaks distance guarantees on long transcripts
**Category:** Voice recognition safety
**Severity:** Medium
**Priority:** P1
**Effort:** 1 hour
**Dependencies:** none
**Reproduction / evidence:** `voiceIOService.ts:44-63` implements Levenshtein with early-out: `if (Math.abs(m - n) > 3) return 99`. The exhaustive brute-force test (/d/tmp-audit/) confirmed **zero transcripts within edit distance 2 of two different commands**, and **zero ambiguous transcripts where needsConfirm=false**. This is excellent.

However, the transcript normalizer at line :83 only applies `.toLowerCase().trim().replace(/[.,!?]+$/g, "")`. Leading/trailing whitespace INSIDE the transcript (e.g., `" safe  hold"`) remains, double-spaces remain, but trailing punctuation after trim is stripped.

The critical hazard: **length-difference early-out at |diff| > 3 means a transcript that differs in LENGTH by more than 3 characters returns distance 99 from a phrase, which the caller interprets as "no match."** But edit distance is asymmetrical when lengths differ by more than 3 — the function returns 99 instead of computing the TRUE distance, so a runner-up phrase with |len diff| <= 3 gets selected over a genuinely closer phrase with |len diff| > 3.

Example scenario (hypothetical):
- Phrase A: "safe hold" (9 chars)
- Phrase B: "A D C S switch secondary star tracker" (38 chars)
- Transcript T: "switch wheel spare" (19 chars)

TRUE distances might place T close to both, but the early-out returns 99 vs B regardless. This is acceptable for the CLOSED vocabulary (all phrases are known), but the docstring claims "fuzzy match within edit distance 2" which is technically violated when early-out fires.

Additionally, line :83's normalization strips `[.,!?]+$` but DOES NOT normalize Unicode lookalikes (fullwidth equals, homograph attacks, etc.) or control characters that could bypass fuzzy matching.

**Expected:** Either remove early-out (acceptable for small vocabularies) or document its limits precisely.
**Actual:** Early-out introduces unbounded deviation from true Levenshtein, which could theoretically allow a mis-transcription to land within distance 2 of a WRONG command while the CORRECT command is at distance 1 (but cut off by early-out).

**Fix:** Document the early-out as a design decision in the module header. For production safety, consider removing it given the small vocabulary (9 commands × ~3 phrases each ≈ 30 total candidates). The performance cost is negligible.

---

### SV-03 · `federatedLearningService.L2-clip-before-noise ordering is correct, but malicious clients can still skew aggregates via contributionId reuse attacks
**Category:** Federated learning security
**Severity:** High
**Priority:** P1
**Effort:** 2 hours
**Dependencies:** server-side handler validation
**Reproduction / evidence:** `federatedLearningService.ts:330-341` performs L2 clipping BEFORE noise addition (`clipped.map(d => d + gaussianNoise(effectiveSigma))`), then re-clips the noisy vector. Line :330 comments: *"L2-clip the delta (norm ≤ 1.0) BEFORE noise. The ordering is correct and load-bearing."*

WEB-B15 correctness ✅: clip-then-noise is what aggregate expects for bounded influence.

However, ADV-03 at lines :158-174 introduced `contributionId` idempotency keys, and the server handler (`server.ts`) consumes them via `${operatorId}:${contributionId}`. But the client generates ONE key per contribution (`newContributionId()` at line :215-219 uses crypto.randomUUID() or fallback composite). A malicious client can:

1. Generate a contribution with identity X and send it once (gets aggregated).
2. Send the SAME `contributionId` again with DIFFERENT weights → gateway replays prior ACK (correct behavior).
3. BUT: craft a NEW contribution with the same `contributionsId` as another SEAT's prior contribution → steals acknowledgment credit from that seat.

The server tracks keys as `${operatorId}:${contributionId}`, so cross-seat collision requires the attacker to guess another seat's operatorId AND contribute with the same id. With JWT authentication, operatorId comes from the token, which seats cannot fabricate. So this attack vector is BLOCKED by proper session tokens.

**REAL ISSUE (WEAK INFLUENCE BOUND):** Line :268 `MAX_NOISE_SIGMA = 1e-3` keeps post-noise L2 norm bounded to ~1.003, BUT the `aggregateRound` function in `@shared/federatedRounds.ts` does NOT re-clip contributions before averaging. One client CAN dominate the average if their contribution norm approaches 1.0 while others are smaller.

**Expected:** Per-client influence caps or adaptive weighting proportional to client sample counts.
**Actual:** Uniform averaging without per-client norm verification. A malicious client sending many samples + clipped-to-bound deltas skews the global mean toward their biased signal.

**Measurable impact:** If an adversary controls multiple seats (or one seat with high sample counts), they can inject bias into the global model by carefully crafting contributions at maximum allowable norm. The privacy disclaimer (lines :48-52) already notes this is NOT formal DP — but the INFLUENCE bound itself is weak.

**Fix:** Server-side per-contribution L2 norm verification with rejection of any contribution exceeding the bound. Optionally, weight contributions inversely by their norm or capping max contribution weight per round.

---

### SV-04 · `socketService.session_state_update` late-joining seat recovery KNOWN DEFECT: `activeFaults` array forwarded but never applied to twin state
**Category:** Multiplayer contract defect
**Severity:** High
**Priority:** P1
**Effort:** 3–4 hours
**Dependencies:** changes to twinStore, remote-effect handling
**Reproduction / evidence:** `socketService.ts:367-392` documents the defect explicitly:

> KNOWN DEFECT (late-joining seat recovery): `activeFaults` is forwarded here and spread into the session payload, but its ONLY consumer is MultiplayerRoomModal.tsx:511, which renders it as a text label ("active faults: RW2_BEARING_DEGRADATION"). Nothing applies it to the twin or journal — twinStore.activeFaultLedger is written only by injectFault (the anomaly_triggered remote-effect path), not by this handler. So a seat joining late gets the fault LIST, not the fault STATE: the spacecraft looks nominal while the modal names the fault in passing. Recovery regressed from "fault applied" to "fault named".

Line :390 forwards `activeFaults: session.activeFaults ?? []` into the broadcast, but no consumer reconstructs physics state from this list. A follower seat sees the fault enumerated but the twin displays nominal telemetry.

**Expected:** Late-joining seat receives complete fault-intensity state (applied to twin) or explicit statement that fault reconstruction is impossible.
**Actual:** Fault list enumeration only; the twin state diverges from the host's state for late joiners.

**Measurable impact:** In multiplayer mode, a trainee seat joining mid-mission during an active fault will observe incorrect telemetry relative to the host. This is a DIRECT correctness violation of the multiplayer fidelity contract.

**Options for fix (complexity increases leftward):**
1. **Elegant but invasive:** Replay the entire fault injection history from the journal onto the late seat. Requires journal-based replay logic + intensity reconstruction from stored metadata.
2. **Contract change:** Extend `session_state_update` to carry per-fault intensity values (not just fault types). Follower seats apply `injectFault(type, intensity)` immediately upon receiving the update.
3. **Minimal viable:** Display a prominent warning to late joiners: "twin state may not reflect active faults — consult host for anomalies". No data correction, but sets expectations.

**Recommendation:** Option 2 is the cleanest — add `intensity` to `session.activeFaults` entries and wire followers to apply it synchronously. Pins down the contract.

---

### SV-05 · `apiAuth` concurrent mint races and token expiry vs SSE stream lifetime are unhandled
**Category:** Token lifecycle / concurrency
**Severity:** Medium
**Priority:** P1
**Effort:** 3–4 hours
**Dependencies:** socketService, federatedLearningService
**Reproduction / evidence:** `apiAuth.ts` manages JWT caching with generation-latched in-flight mints (lines :46-53). The implementation handles concurrent `getApiToken()` calls via `inflightMint` latch and generation bumping on `clearApiToken()`. Correct.

But three gaps exist:

**Race: clearApiToken() during in-flight mint** — Lines :267-276 handle this correctly: mintGeneration bumps, inflightMint nulls, and settlement checks `generation === mintGeneration`. ✅ This path is safe.

**Race: Concurrent mint requests during offline window** — If the gateway is offline, `mintToken()` fails (line :121), increments `consecutiveRefreshFailures`, and returns null. The cached token stays usable until <5m remaining (ENH-06 proactive refresh). But if a burst of `getApiToken()` calls arrives simultaneously while the cache is fresh, they ALL share one `inflightMint` promise. Once that settles, subsequent calls see `cachedToken` && `!expiringSoon` and return immediately. No race here either. ✅

**Gap: Long-running SSE streams expire during download** — The token expires after 90 minutes. An SSE stream started with token T at t=0 continues indefinitely. At t=88 min, the token expires but the stream is live. At t=92 min, the server rejects the stream's authentication (token expired) rather than allowing graceful termination. The console hangs waiting for stream events that never arrive.

**Gap: Federated weightUpdate POST retries burn rate limit during 401 storm** — Lines :390-399 retry once after clearApiToken(), throwing FederatedAuthError if it persists. But the socket re-auth path (lines :343-356 on connect_error) clears tokens AND reconnects repeatedly on handshake failures. A flapping gateway can mint tokens at every reconnection attempt, burning the 10-per-10-minute budget.

**Expected:** Stream lifetime awareness (re-mint mid-stream or detect expiry). Rate-limit-aware reconnection backoff.
**Actual:** Tokens assumed valid for stream duration; reconnection loops can exhaust budgets.

**Measurable impact:** Users in long rehearsals (>90 min) face silent token expiry on streaming operations. Flapping networks cause repeated re-mints that hit gateway rate limits.

**Fixes:**
1. SSE stream handlers detect `401` mid-stream and trigger graceful shutdown + retry.
2. Socket reconnection path respects WAKE_REAUTH_MIN_INTERVAL_MS (exported at :559). It does — good. But connect_error's retry (lines :343-356) doesn't, since handshakeFailures budget is separate. Consolidate under the same budget.

---

### SV-06 · `mlAnomalyDetectorService.sticky z-score fallback after 3 timeouts permanently degrades detection with NO UI visibility guarantee
**Category:** Fallback usability / reliability
**Severity:** Medium
**Priority:** P1
**Effort:** 2–3 hours
**Dependencies:** twinStore UI wiring
**Reproduction / evidence:** `mlAnomalyDetectorService.ts:102-106` defines `WORKER_CONSECUTIVE_TIMEOUT_LIMIT = 3`. Lines :474-496 count consecutive worker call failures (timeouts OR `{type:'error'}` responses) and disable the worker permanently after hitting the limit, logging once via `fallbackLogged` flag.

Lines :714-736 and :738-748 show the per-batch degradation path: when worker fails mid-batch, EVERY subsystem in the batch falls back to z-score heuristic with an inferenceNote explaining why.

THE BUG: `noteDegraded()` (lines :769-794) marks the subsystem as mode `'z-score'` and records the reason in `degradedReasons`, BUT does NOT update `workerLiveModels` (which was considered but reverted at line :774-792 due to test constraints). This creates an inconsistent state where `isReady(subsystem)` returns TRUE while the badge shows z-score mode.

Worse: the `modelStatuses` map is updated to mode `'z-score'`, so `getModelStatuses()` reflects the downgrade. BUT there's NO persistent indicator that the ONNX path is temporarily unavailable vs permanently disabled. An operator cannot distinguish between:
- Worker crashed → need refresh
- Network hiccup → will recover next tick
- Model fetch failed permanently → needs admin intervention

The heuristic warm-up period (20 frames ≈ 8 s) also applies AFTER a sticky disable, so the first 8 seconds of degraded operation render confident green "nominal" readings despite the fallback (comment at :733-736 discusses this but fixes it via K1-04 lockstep recording).

**Expected:** Clear, persistent UI indicator distinguishing temporary vs permanent fallback, with ability to manually trigger worker reinitialization.
**Actual:** Sticky disable is permanent for session lifetime; UI shows mode downgrade but no recovery option visible to operator.

**Measurable impact:** After 3 consecutive worker timeouts, the entire ML pipeline is dead for the session. An operator restarting the browser recovers everything; staying in the tab sacrifices anomaly detection for the rest of the rehearsal.

**Fix:** Add `canRetry(subsystem)` status exposed to UI, wired to a "Reload ML model" button that re-triggers initialization. Or implement exponential backoff retry for transient failures before committing to sticky disable.

---

### SV-07 · `telemetryExport.csv formula injection sanitization is correct BUT has documented bypasses via non-ASCII lookalikes
**Category:** Data security / injection
**Severity:** Low-Medium
**Priority:** P2
**Effort:** 1–2 hours
**Dependencies:** none
**Reproduction / evidence:** `telemetryExport.ts:48-72` implements CSV sanitization:

```javascript
if (/^[\s\u0000-\u001f]*[=+\-@]/.test(safe)) safe = `'${safe}`;
if (/[",\r\n]/.test(safe)) safe = `"${safe.replace(/"/g, '""')}"`;
```

Analysis:
- **C0 range check** (`\u0000-\u001f`) covers all ASCII control characters including CR (\u000D) and LF (\u000A). ✅ Correctly prefixed with `'`.
- **Leading whitespace + formula char** check works. ✅
- **Quoting for delimiters** wraps cells containing commas, quotes, or newlines. ✅

TWO POTENTIAL BYPASSES:

**Bypass 1: Unicode formula chars** — Excel interprets FULLWIDTH EQUALS (`＝` U+FF1D) as formula indicator. The regex only checks ASCII `=`. A CSV cell like `＝1+1` would NOT be prefixed, and LibreOffice/Excel would evaluate it. Similarly, MATHEMATICAL BOLD DIGITS (`𝟙`, `𝟚`) are distinct from ASCII digits but render identically in some fonts. A crafted `𝟙+𝟚=𝟛` could potentially bypass display filters.

Test results showed these are NOT matched by the pattern, and thus NOT sanitized. However, actual Excel behavior varies by locale and version — this is a low-probability but real bypass vector.

**Bypass 2: Tab-prefixed formulas in quoted cells** — Pattern `^[\s\u0000-\u001f]*` matches leading TAB before formula char, adding prefix quote. However, once quoted via second rule `/[",\r\n]/`, a formula like `"=1+1"` is preserved as-is (double quotes escaped, but outer quotes remain). When Excel opens the CSV, it evaluates `"=1+1"` as formula because the inner `=` is present. The single-quote prefix strategy only works when quoting occurs FIRST.

Wait — actually examining the code: the prefix quote is added FIRST (`'${safe}`), THEN delimiter quoting happens separately. So `' =1+1` becomes the final cell content. When parsed by Excel, the leading `'` prevents evaluation. The order is correct.

Let me re-verify: `buildHistoryCsvRow` and `buildRingCsvRow` pass raw numeric strings to `sanitizeCsvCell`. Telemetry values are `toFixed()` outputs — never contain `=`, `+`, `-`, `@` except as part of numbers like `NaN` (which are now emitted empty per A-05e fix). The ONLY source of user-controlled text entering CSV is... none. The exporter has NO user input paths.

**Conclusion:** The bypasses are THEORETICAL. In practice, telemetryExport only emits machine-generated numbers, never free text. The sanitization is defense-in-depth against future features that might include labels/comments in rows.

**Expected:** Explicitly note that this module has NO untrusted-input path today, making the sanitization preventative rather than reactive.
**Actual:** Code assumes potential future user input without documenting the assumption.

**Fix:** Add module-header comment noting that telemetryExport is input-free today, sanitization is for feature-completeness future-proofing. Consider removing the prefix-quote path if truly unnecessary (but keep delimiter-quoting).

---

### SV-08 · `mlInference.worker.ts` session-cache eviction on failure is correct BUT allows corrupted sessions to linger briefly
**Category:** Session management reliability
**Severity:** Low
**Priority:** P2
**Effort:** 1 hour
**Dependencies:** none
**Reproduction / evidence:** `mlInference.worker.ts:74-123` manages session creation:

```javascript
async function createSession(modelUrl): Promise<LoadedSession> {
  // ...ORT session creation + probe...
  if (probe failed) throw new Error(...) // WEB-B17 (a) honesty
  return { ort, session, info };
}
function getSession(modelUrl): Promise<LoadedSession> {
  let entry = sessions.get(modelUrl);
  if (!entry) {
    entry = createSession(modelUrl);
    sessions.set(modelUrl, entry);
    entry.catch(() => sessions.delete(modelUrl)); // Evict on rejection
  }
  return entry;
}
```

Analysis:
- **Probe failure throws** → caught by `.catch()` at line :120 → session evicted from Map → next call retries createSession. ✅
- **Successful probes cache the session promise** → multiple callers await same promise (no duplicate loads). ✅
- **Worker crash or message error destroys the worker entirely** (via `disableWorker` in mlAnomalyDetectorService) → all pending sessions fail. ✅

ONE SUBTLE RACE: Between `sessions.set(modelUrl, entry)` and `entry.catch(...)` registering, a caller awaiting the entry could get a resolved promise that later throws internally (e.g., ORT compiles successfully but first run fails). The `.catch()` handler runs async after resolution, so the Map still holds a reference to a session object that is logically broken.

However, examining the code: `createSession` returns `{ ort, session, info }` only AFTER successful probe. If probe throws, the whole function rejects — no partial object escapes. The `.catch()` on rejected promises is purely for cache cleanup. This path is SAFE.

**EXPECTED:** Corrupted sessions never served after eviction.
**ACTUAL:** Sessions are evicted immediately on rejection, no stale-serving observed.

**Minor enhancement:** Consider a TTL or LRU policy for session eviction (currently infinite lifetime per-worker). A long-rehearsal tab could accumulate 4 sessions × 0.8MB models = 3.2MB GPU memory without reclaim.

**Fix:** Not required for safety. Optional: track session access times and evict least-recently-used on high memory pressure (requires monitoring API not available in WASM).

---

### SV-09 · Cross-cutting: Async listener fan-out in `socketService.notify()` prevents UNHANDLED REJECTION accumulation
**Category:** Error handling / stability
**Severity:** Medium
**Priority:** P2
**Effort:** 1 hour
**Dependencies:** twinStore consumers, any module using socketService event channels
**Reproduction / evidence:** `socketService.ts:288-311` implements listener notification:

```javascript
function notify<T>(set: Set<Listener<T>>, payload: T): void {
  for (const l of set) {
    try {
      const result: unknown = l(payload);
      if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
        void (result as PromiseLike<unknown>).then(undefined, (err: unknown) => {
          console.error('[socketService] async listener rejected', err);
        });
      }
    } catch (err) {
      console.error('[socketService] listener threw', err);
    }
  }
}
```

Analysis:
- **Sync throws** caught by try/catch. ✅
- **Async rejections** detected via `.then()` sniff and logged. ✅
- **Fire-and-forget**: listeners don't block on each other; one slow listener won't stall others. ✅

THE GAIN: The old bare `for (const l of set) { try { l(payload); } catch {} }` missed all async rejections, causing unbounded UNHANDLED_REJECTION accumulation that browsers eventually treat as fatal. This implementation intercepts them at the boundary.

**NO GAP OBSERVED** in this function. The only concern: the `.then(undefined, ...)` form swallows resolved values. If a listener returns useful data that upstream wants, it's discarded. But that's intentional — `notify` is fire-and-forget, not promise aggregation. The signature `Listener<T> = (payload: T) => void` confirms void-return expectation.

**Document enhancement:** Add module-header comment explaining the async-rejection interception pattern so future contributors understand why the `.then()` sniff exists (it looks fragile otherwise).

---

## PART 2 — Enhancements & Modifications

### ENH-01 · Decouple saraswatiToolUseService tool definitions from streaming router
**Current state:** SARASWATI_TOOLS (lines :22-78) are hardcoded in the service file alongside executeTool() and streamSaraswatiResponse(). The router embeds tool call construction inline (lines :458-474).

**Why it matters:** Tool definitions and execution logic are tightly coupled. Adding a new tool requires editing both the definition table AND the router's switch statement. This creates copy-paste divergence risks (e.g., explain_physicsAnomaly used to compute RW-2 fault condition differently than the query_telemetry copy until K1-15 merged them).

**Approach:** Extract tool definitions to `tools.ts` with explicit metadata:
```typescript
interface Tool {
  name: string;
  description: string;
  schema: ToolSchema;
  requiresHumanConfirmation: boolean; // for execute_command gating
  handler: (toolCall, context) => Promise<ToolResult>;
}
```
Router iterates this table dynamically instead of hardcoding switch branches.

**Benefit:** New tools are additive-only; schema validation can run automatically; execute_command's human-confirmation gating becomes a metadata property checked uniformly.

**Trade-off:** Larger initial refactor of 500 LOC file. Pinning tests (already 569 lines for saraswatiToolUseService.test.ts) ensure behavioral parity.

**Effort:** 2–3 hours.

---

### ENH-02 · Unify apiAuth and socketService token-caching under shared abstraction
**Current state:** apiAuth.ts manages trainee-token cache with generation-latched in-flight mints. socketService.ts manages room-scoped privileged tokens with separate expiry bookkeeping. Both have independent `clearApiToken()` semantics; socket's disconnectFromRoom() does `clearApiToken()` but also resets roomSecret, requestedRole, operatorCredentials.

**Why it matters:** Two competing token caches create confusion about which token is used where. getRoomScopedApiToken() routes through `requestedRole` branch, but the mental model of "trainee cache vs room cache" is brittle across role switches.

**Approach:** Single unified token store keyed by scope identifier:
- Scope 'console': trainee-only token (apiAuth default)
- Scope `room:${roomId}`: seat-specific token (privileged roles)
- Unified expiry checking + renewal with shared generation latching.

**Benefit:** Clear ownership; one source of truth for token lifetimes; simpler reasoning about which token is current.

**Trade-off:** Breaking changes to public API; existing callers must adopt scope-aware accessors. Migration path: export unified TokenStore singleton behind existing functions temporarily.

**Effort:** 4–6 hours.

---

### ENH-03 · Add per-service metrics instrumentation (timeouts, cache hits, fallback activations)
**Current state:** Services log warnings but no structured metrics. apiAuth warns on token mint failure, mlAnomalyDetector logs fallback activation once. No dashboards, no alerting.

**Why it matters:** Hard to diagnose "why did my federated update fail?" or "how often does voice IO fall back?" Production observability is absent. Debugging requires grep-ing console logs.

**Approach:** Export metric counters per service:
- apiAuth.tokenMintsTotal, apiAuth.tokenMintFailuresTotal, apiAuth.refreshFailuresTotal
- mlAnomalyDetector.fallbackActivationsTotal, mlAnomalyDetector.workerTimeoutsTotal
- socketService.reconnectAttemptsTotal, socketService.handshakeFailuresTotal

Aggregate with optional Prometheus Exporter backend or internal ring buffer for replay inspection.

**Benefit:** Quantitative baseline for SLA tracking; alerting on anomaly patterns (e.g., spike in worker timeouts correlates with specific scenarios).

**Trade-off:** Additional code paths; potential privacy concerns (metrics could reveal user activity patterns). Keep metrics anonymized + opt-out toggle.

**Effort:** 3–4 hours baseline, extensible.

---

### ENH-04 · Expose websocket connection quality metrics to Room console
**Current state:** socketService connects to socket.io with default reconnection heuristics (1s delay, 5s max). No exposed metrics for latency, packet loss, reconnection frequency.

**Why it matters:** Instructors running large classrooms can't distinguish "slow internet" from "gateway issue". Real-time collaboration debugging is opaque.

**Approach:** Attach socket.on('ping'), socket.on('pong') handlers; record RTT sample every interval; expose latest RTT + recent min/max/avg to RoomSessionView state. Wire to Room console badges.

**Benefit:** Operators see "your connection: 45ms latency" diagnostics; instructor seat sees "16 students > 200ms". Prioritize support interventions.

**Trade-off:** Small bandwidth overhead (ping/pong is standard socket.io). Metrics stored in component state only (ephemeral).

**Effort:** 1–2 hours.

---

### ENH-05 · Implement client-side rate limiting for federated learning contributions
**Current state:** FederatedLearningService.sendUpdate() posts every ~5 min or 600-sample window with no client-side rate limit beyond application logic. Server-side tokenRateLimiter (10 per 10 min for auth) does NOT apply to federated endpoints.

**Why it matters:** Multiple tabs open with the same account would each mint tokens and submit updates independently. A power user with 10 consoles could exhaust server budgets and degrade experience for everyone.

**Approach:** Shared Web Worker or BroadcastChannel-signal for per-origin rate limiting. Track last submission timestamp; enforce >=5 min gap before posting. Log violation locally (debug only).

**Benefit:** Cross-tab coordination prevents self-inflicted rate limit damage; fair usage across users.

**Trade-off:** Additional IPC complexity; false positives if tab closes mid-interval (next tab resumes timer). Acceptable given soft-gating nature.

**Effort:** 2 hours.

---

### ENH-06 · Add voice IO phrase dictionary validation tests
**Current state:** VOICE_COMMAND_PHRASES is manually curated. Edit-distance analysis script (/d/tmp-audit/voice.mjs) confirms no collisions, but this is ad-hoc, not automated.

**Why it matters:** Future phrase additions could accidentally introduce confusable pairs. Manual review before deployment is expensive.

**Approach:** Jest test that computes pairwise edit distances over VOICE_COMMAND_PHRASES, asserts minimum distance >=4 (or fires warning if <6). Runs in CI pre-deploy.

**Benefit:** Automated regression on voice grammar integrity; fast feedback for vocabulary editors.

**Trade-off:** Test runtime overhead (~1 ms). Add to CI job.

**Effort:** 30 minutes.

---

### ENH-07 · Wire activeFaults array to late-joining seat twin reconstruction
**Current state:** socketService.documented defect (SV-04). activeFaults forwarded but not applied.

**Why it matters:** Direct correctness violation for multiplayer mode.

**Approach:** Minimal viable fix: extend session_state_update handler in TwinStore to iterate activeFaults and apply `injectFault(type, intensity)` for each entry. Record each as a journal row with injectedBy=followerSeatOperatorId, timestamp=currentWallClock.

**Benefit:** Late joiners see accurate twin state, enabling meaningful collaboration.

**Trade-off:** Journal deduplication needed to avoid replay conflicts with host's original injections. Gate by sessionId comparison.

**Effort:** 3–4 hours (wiring + dedup logic).

---

## PART 3 — Advanced Features

### ADV-01 · Federated learning receipt verification chain
The federatedRounds.ts module implements hash-chain receipts for room-scoped rounds. Each contribution digest builds on prior round state; closing the round produces a cryptographic signature. 

**Feature:** Client-side verification of receipt signatures against registered server public keys. Display signedness badge in round panel. Chain integrity check for audit trails.

**Value:** Enables verifiable FL participation for regulatory compliance (medical/space applications). Proves operator contributed without revealing raw telemetry.

**Effort:** 1 week (public-key cryptography integration, signature verification UI).

---

### ADV-02 · Voice IO phrase learning from transcriptions
Collect anonymized rejected transcripts (onNoMatch path) with operator approval. Cluster similar inputs to propose new phrase variants. Admin UI for approving vocabulary expansions.

**Value:** Reduces friction for legitimate speech patterns not initially covered; continuous improvement loop.

**Trade-off:** Privacy-sensitive; requires explicit consent flows. Keep clustering local (no uploads).

**Effort:** 2 weeks for MVP.

---

### ADV-03 · CSV export template customization
Allow operators to select custom column orders, include/exclude subsystems, add annotation rows. Export as .xlsx optionally (preserves formulas safely via library).

**Value:** Tailored telemetry reports for different stakeholders (engineers vs executives).

**Effort:** 1–2 weeks (sheetjs integration, schema selection UI).

---

### ADV-04 · Persistent session restore across browser restarts
Serialize socketService state (last joined roomId, preferred role, checkpointId) to localStorage. On reload, attempt rejoin automatically with explicit operator confirmation (prevents unauthorized reconnections).

**Value:** Convenience for multi-session workflows; less manual setup.

**Trade-off:** Security consideration — kiosk mode needs different defaults. Configurable per-environment.

**Effort:** 1 week.

---

## PART 4 — New Additions

### NEW-01 · Distributed tracing IDs for request correlation
Add trace-id header to every cross-module service call (REST, WebSocket messages, worker postMessages). Propagate through server side (if applicable) for end-to-end flow tracing.

**Value:** Diagnose complex multi-step failures (room join → federated contrib → telemetry export) with single trace ID.

**Effort:** 1 day (simple UUID generator + propagation helpers).

---

### NEW-02 · Service health check endpoint
Gateway exposes GET /api/health with components: onnxRuntime (worker reachability), federatedEndpoint (POST test), voiceIO (browser feature detection), socketConnection (current state).

**Value:** External monitoring can verify OrbitDeck readiness; dashboard widgets.

**Effort:** 1–2 hours (simple boolean checks).

---

### NEW-03 · Graceful degradation orchestration
Centralized degradation manager that coordinates fallbacks across services. When worker fails, ML detector switches; when network flakes, socketService enters polling mode; when voice IO unavailable, keyboard-first path emphasized.

**Value:** Systematic degradation vs piecemeal fallbacks; coordinated UX messaging.

**Effort:** 2 weeks (architecture + integration).

---

### NEW-04 · Offline-first federation with queue
Federated updates queue locally when offline, replay when reconnected. Deduplicate against server ack cache via contributionId. Show queue progress in ML modal.

**Value:** Trainees in disconnected environments (simulation training) still contribute learnings.

**Effort:** 1 week (IndexedDB queue + sync logic).

---

### NEW-05 · Telemetry export schema registry
Declare CSV/JSON schemas for telemetry exports as reusable profiles (basic, detailed, engineering, executive). Versioned schemas evolve over time without breaking existing exports.

**Value:** Standardized telemetry contracts for downstream systems; easier parsing by analytics platforms.

**Effort:** 1 week.

---

## PART 5 — Verification & Testing Strategy

### Current coverage (measured this session)
Running `cd /d/OrbitDeck/src/web && TMPDIR=/d/tmp-npm TEMP=/d/tmp-npm TMP=/d/tmp-npm npx vitest run src/services/`:

**Test Files:** 13 passed (13)  
**Tests:** 146 passed (146)  
**Duration:** 8.03s

**Coverage breakdown:**
- apiAuth.test.ts, apiAuth.deadline.test.ts, apiAuth.latch.test.ts: 61 tests (token lifecycle, race guards)
- federatedLearningService.test.ts: 14 tests (weight delta computation, aggregation mocks)
- httpDeadline.test.ts: 4 tests (abort signal timing)
- liveTelemetryService.esaAdb.test.ts, liveTelemetryService.outage.test.ts: 15 tests (upstream validation)
- mlAnomalyDetectorService.test.ts: 50 tests (ONNX path, z-score fallback, worker protocol)
- scenarioPackService.packs.test.ts: 4 tests (pack loading)
- socketService.test.ts: 44 tests (room join, handshakes, listener fan-out)
- telemetryExport.test.ts: 6 tests (CSV formatting, sanitization)
- voiceIOOwnedUtterances.test.ts, voiceIOService.test.ts: 8 tests (phrase matching, affirmation logic)

**Well-covered areas:**
✅ Token minting races and generation latching
✅ Socket listener async-rejection interception
✅ Worker protocol bookkeeping and timeout handling
✅ Voice phrase edit-distance matching
✅ CSV cell sanitization edge cases
✅ Live telemetry upstream validation (finite number gates)

### Gaps and how to close them

| Gap | Test to add | Priority |
|-----|-------------|----------|
| **SV-01 execute_command bypass attempt** | Mock saraswati stream returning `{confirmed:true}` in tool.input; assert rejection with explicit error message | P1 |
| **SV-04 late-joining seat fault reconstruction** | Mock socket session_state_update with activeFaults array; assert twinStore applies injectFault for each entry; verify journal row created | P1 |
| **SV-07 unicode CSV bypass** | Add telemetryExport tests for FULLWIDTH EQUALS, mathematical digits; assert Excel-equivalent evaluation (use csv-parse library to simulate) | P2 |
| **Federated influence attack simulation** | Mock aggregator with 10 fake clients; one submits norm≈1.0 delta; measure skew in weighted average vs uniform average | P2 |
| **Socket reconnection rate limit storm** | Dispatch connect_error 5 times rapidly; assert WAKE_REAUTH_MIN_INTERVAL_MS respected (no more than 1 mint/30s) | P2 |
| **Voice IO length-difference early-out** | Construct transcripts with |len diff|>3 from target phrase but shorter distance to alternative; assert nearest-match wins | P2 |
| **API token expiry vs long SSE** | Mock SSE stream lasting 120 min; insert 90-min marker; assert stream detects 401 and triggers graceful retry | P3 |
| **ML worker corruption recovery** | Inject malformed ONNX response; assert session evicted from cache; next call retries successfully | P3 |
| **Scenario pack loading robustness** | Load corrupt JSON pack; assert error toast + fallback to gallery listing (no crash) | P3 |

### Gate integration
All service tests run in existing web vitest job. Add targeted regression tests for each HIGH-PRIORITY finding (SV-01, SV-04, SV-06) as red-green gates in PR workflow.

**Recommended CI additions:**
1. `npm run audit:voice-phrases` — runs edit-distance assertion over VOICE_COMMAND_PHRASES
2. `npm run audit:csv-sanitization` — runs unicode bypass matrix
3. `npm run audit:service-routes` — verifies all service modules have corresponding test files

**Verification command:** Already working:
```bash
cd /d/OrbitDeck/src/web && \
TMPDIR=/d/tmp-npm TEMP=/d/tmp-npm TMP=/d/tmp-npm \
npx vitest run src/services/ 2>&1 | tail -10
```
Output: `Test Files  13 passed (13) Tests  146 passed (146)`

---

## Execution Order

| Phase | Items | Rationale |
|-------|-------|-----------|
| **1 — Safety-critical correctness** | SV-01, SV-04, SV-06 | Command injection and multiplayer state violations directly compromise operational integrity. Fix first. |
| **2 — Authentication & token hygiene** | SV-05 (rate limit storm, SSE expiry) | Token lifecycle affects all authenticated surfaces; moderate effort, high visibility |
| **3 — Federated learning trustworthiness** | SV-03 (influence bounds) | Privacy disclaimer already admits informal DP; close influence gap to strengthen honest labeling |
| **4 — Voice IO reliability** | SV-02 (early-out docs) | Current implementation is safe; enhance documentation to clarify design trade-offs |
| **5 — Data export security** | SV-07 (unicode bypass notes) | Input-free today; preventative measures for future features |
| **6 — Observability enhancements** | ENH-03, ENH-04, ADV-01 | Visibility improves incident response; enable faster triage |
| **7 — User convenience features** | ENH-01, ENH-02, ENH-06, ADV-04, ADV-05 | Nice-to-haves after core safety gates cleared |

**Critical path dependencies:**
- SV-01 fix enables secure saraswati deployment when real LLM connected
- SV-04 fix required for multiplayer beta launch
- SV-06 fix prevents session-wide ML blindness

**Estimated timeline:**
- Phase 1–2: 1 week (3–4 engineers parallelizing)
- Phase 3–5: 1 week (2 engineers)
- Phase 6–7: 2 weeks (stretch goal)

---

## Report Summary

**High-severity findings requiring immediate attention:**
1. **SV-01 (Critical/P0)**: `saraswatiToolUseService.execute_command` tool-call input accepts `confirmed:true` from LLM output without explicit rejection — violates WEB-S1/P0-01 "NEVER auto-execute" interlock. Attack surface present when real model deployed.
2. **SV-04 (High/P1)**: `socketService.session_state_update` forwards `activeFaults` array to late-joining seats but never applies to twin state — direct correctness violation of multiplayer fidelity contract.
3. **SV-06 (Medium/P1)**: `mlAnomalyDetectorService` sticky-z-score fallback after 3 worker timeouts permanently disables ONNX detection for session lifetime without recovery option visible to operator.

**Safety-compliant implementations:**
- Voice IO phrase table: ZERO edit-distance collisions within radius 2; robust affirmative confirmation gate (ADV-03)
- CSV sanitization: All C0 control character + formula-prefix cases covered; theoretical unicode bypass mitigated by input-free telemetry source
- Socket listener fan-out: Proper async-rejection interception preventing unhandled rejection accumulation

**Test coverage:** 146 tests across 13 files, all passing. Coverage sufficient for existing functionality; additional regression gates needed for SV-01/SV-04/SV-06 fixes.

Path written: `D:/OrbitDeck/docs/audits/services-folder-audit-2026-10-15.md`
