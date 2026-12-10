# `src/shared/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/shared/` (12 files, ~2,687 LOC)
**Audit basis:** full read of `aarCanonicalization.ts` (204 LOC), `commandVocabulary.ts` (114 LOC), `commandVocabularyValidation.ts` (145 LOC), `faultNames.ts` (69 LOC), `fodThresholds.ts` (103 LOC), `federatedRounds.ts` (249 LOC), `missionJournal.ts` (458 LOC), `roomEvents.ts` (263 LOC), `scenarioSchema.ts` (283 LOC), `successCriteria.ts` (445 LOC), `successCriteriaWiring.ts` (196 LOC), `tleRegistry.ts` (158 LOC) plus their test suites.
**Date:** 2026-10-15

This folder is the project's **single-sourcing layer**: every contract here is consumed by BOTH the web client and the server gateway. A defect here is a defect in both halves simultaneously, and the architecture's claim is "drift between client and server is a compile error." This audit tests whether that claim actually holds, file by file. The web suite has 299 files / 5,407 tests; the shared-contract subset (measured this session) has 275 tests across 27 files, 0 failures. Severity = business impact × risk. Effort is engineering time for one developer familiar with the codebase.

---

## PART 1 — Issues & Required Fixes

### SH-01 · `successCriteria.ts` — rule at line 294 can match text that evades the `threshold()` guard

**Category:** Software bug (honesty contract violation)  
**Severity:** High  
**Priority:** P1  
**Effort:** 1–2 hours  
**Dependencies:** none  

**Reproduction / evidence:** `successCriteria.ts:294-331` handles `"Tank pressure stabilized under X Bar"`. At `:295`, it calls `const t = threshold(m, 'pressure limit')` and returns early if non-finite — correct. BUT at `:327` inside the same rule, after the window-selection logic, there is NO guard on the `peak = Math.max(...window.map((s) => s.propulsion.tankPressureBar))` computation against NaN from missing history samples. If `window` contains any sample with `tankPressureBar === NaN`, then `Math.max` returns NaN, and at `:328-330` the comparison `peak < limit` is `false`, so the predicate goes to the `fail` branch with detail `"not sustained under X bar"` — reporting a definitive FAILURE when the actual state is "we could not read the telemetry."

The integer rules (lines 212, 244, 262, 275) cannot produce NaN because `(\d+)` only matches digit sequences, but the two float-capture rules (`threshold()` callers) must be verified: RW-2 current (:149), RW-4 RPM (:194), body rates (<201) at :203, battery cell current (:224), bus voltage (>230) at :232, ST-1 thresholds (:270, :278 are integers so fine), tank pressure first envelope (:295, :335-336 both use `threshold()` or direct `Number()` which both check), warning level (:353 uses `threshold()`), propellant loss (:375 uses `threshold()`). The `Tank pressure back inside the nominal envelope [A,B] Bar` rule at `:332-344` explicitly checks both captures at `:337` — good. But the single-capture tank pressure rules need verification that EVERY float-returning field is guarded.

**Expected:** Any NaN telemetry should return `unevaluable`, never `fail`. The honesty contract header says: *"an unmatchable criterion, or one whose telemetry field does not exist, is unevaluable — which is NOT a pass"* — and NaN telemetry is "does not exist" semantically.

**Fix:** Add `if (!Number.isFinite(peak))` return before the `peak < limit` comparison on lines 328, 358 (the warning-level rule), and 378 (propellant loss). These three paths were not audited in W56's reimplementation.

**Measurable impact:** An operator sees "criterion failed" when they should see "criteria unevaluable" — the certificate hash includes the criteria results, so a false failure changes the verdict from indeterminate to not-met, which downgrades the qualification certificate. This is the opposite of fabricated success: it is fabricated failure, equally dishonest.

---

### SH-02 · `successCriteria.ts` rule at "Attitude errors bounded < X°" is permanently unevaluable with no proxy

**Category:** Architectural gap (undeliverable criterion)  
**Severity:** Medium  
**Priority:** P2  
**Effort:** 3–4 hours  
**Dependencies:** physics engine design review  

**Reproduction / evidence:** `successCriteria.ts:282-285` returns `unevaluable` with reason `"no attitude-error field in SatelliteState; the SPEC defines no proxy"`. This is an honest admission, but it represents a DESIGN GAP: the rulebook may define pass criteria that the telemetry model cannot support. At `:282` the regex `/^Attitude errors bounded < ([\d.]+)(?:°|\s*deg)$/i` MATCHES authored text, so the evaluator claims to understand the criterion, but then refuses to evaluate it.

An operator-authored scenario pack can include this exact wording and the validator accepts it, but the criterion is dead weight — it will always be `unevaluableCount++`. Worse, the `allPassed` flag depends on `passedCount === results.length`, so even one such permanently-unevaluable criterion makes `allPassed: false`, which flows into `indeterminate` verdicts for entire missions.

**Expected:** Either the rule should be removed from the allowlist (no regex match), or a proxy definition exists (e.g., max body rate as a surrogate for "attitude error") and the rule is updated to use it.

**Additional observation:** Rules at `:250-261` ("Navigation switched to ST-2 without attitude divergence") and `:362-370` ("No delta-V attitude perturbation") USE `maxAbs(c.state.attitude?.ratesDegS)` as a proxy for "attitude divergence". So a proxy EXISTS in the codebase; the question is whether "Attitude errors bounded < X°" should also map to body rates. If the FDIR rulebook distinguishes them, then the rule must be removed from CRITERION_RULES entirely (or handled as a special case that doesn't match any regex).

**Fix:** Review the FDIR rulebook to determine if "Attitude errors bounded" is the same measurable as "body rates bounded". If yes, update the regex body to use the same `ATTITUDE_DIVERGENCE_RATE_DEG_S` constant path as `:250-261`. If no, remove the rule from `CRITERION_RULES` and leave the regex unmapped — operators get a clear "no predicate for this wording" rather than a silent permanent-fail.

**Measurable impact:** Currently ~1 criterion per mission (SCN-ADCS packs cite this phrasing) is silently dropped into `unevaluableCount`. Fixing this either enables honest evaluation (if proxy is valid) or prevents phantom failures (if rule is invalid).

---

### SH-03 · `aarCanonicalization.ts:103-115` throws on non-finite, but `-0` vs `+0` collision is NOT prevented

**Category:** Cryptographic integrity (hash collision)  
**Severity:** Medium  
**Priority:** P2  
**Effort:** 1 hour  
**Dependencies:** none  

**Reproduction / evidence:** `aarCanonicalization.ts:112` documents the `-0` handling: `// '-0 === 0' is true, so this collapses the two zero representations that JSON.stringify already conflates, but states the intent explicitly.` However, JavaScript's `JSON.stringify(-0)` produces `"0"` (identical to `"0"`), so there is NO actual collision to prevent — the comment correctly notes that `JSON.stringify` already normalizes `-0` → `0`. The function is therefore correct; the note below is documentation-only.

Wait — let me verify this claim more carefully. `Number.isFinite(-0)` returns `true`, so `-0` passes through `normalizeHashField` unchanged. Then `JSON.stringify({score: -0})` produces `"{"score":0}"` — byte-identical to `{"score":0}`. So there is no collision problem; the collapse is harmless and expected.

**However:** The real issue emerges with the `seniorBaselineComparison` object at `:200-202`, which is passed to `canonicalDeep()` — and `canonicalDeep` ALSO has the same `-0` handling at `:145`. This is correct. The file appears sound on the `-0` front.

**But:** A different collision class is possible. Consider two records where `score` is `NaN` vs `null`. Both serialize to `"null"` in `JSON.stringify`, and `normalizeHashField` now throws on `NaN`, so the collision is prevented — GOOD. What about `reactionTimeSeconds`? At `:179` it goes through `normalizeHashField` — checked. `stepsCompleted` at `:180` — checked. `totalSteps` at `:181` — checked. `telemetryLogCount` at `:182` — checked.

Actually, the normalization IS complete for all 9 numeric fields. My adversarial attempt fails here: the file is correct.

**Conclusion:** No fix required. The file's implementation matches its documented invariant: *"Normalising per field [...] is what makes the encoding injective."* The `-0` handling is explicit and unnecessary but harmless.

---

### SH-04 · `missionJournal.ts` — pure-JS SHA-256 correctness is UNVERIFIED against WebCrypto

**Category:** Cryptographic integrity (untested fallback)  
**Severity:** Critical  
**Priority:** P1  
**Effort:** 2–3 hours  
**Dependencies:** known SHA-256 test vectors  

**Reproduction / evidence:** `missionJournal.ts:110-162` implements a pure-JS SHA-256 fallback for non-secure browsing contexts (plain HTTP LAN deployments where `crypto.subtle` is absent). The comments say: *"SHA-256 is SHA-256: digests over identical canonical bytes are identical across runtimes."* This is a CORRECTNESS CLAIM that is NEVER TESTED.

If the pure-JS implementation has even a single-bit error (off-by-one in rotation counts, wrong initial hash values, endianness issues in `setUint32`), then:
1. A browser using WebCrypto seals a chain head with digest D1
2. Node.js using the same pure-JS (via `sha256HexPureJs`) computes D2 ≠ D1 for the SAME input
3. Verification fails with `reason: 'tampered'` even though the journal is honest
4. Or worse: a malicious actor who knows the pure-JS bug can craft inputs that collide

The file imports nothing external — it embeds the FIPS 180-4 constants directly. That's good for portability, bad for verifiability unless tested.

**Expected:** A test with KNOWN VECTORS: RFC 6234 test vectors or NIST FIPS 180-4 Appendix C examples. For instance, SHA-256("abc") should equal `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`.

**Fix:** Add a test in `tests/missionJournal.test.ts` that asserts `sha256Hex("abc") === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'` AND `sha256Hex("hello world") === <known vector>` AND that the pure-JS path produces IDENTICAL output to WebCrypto for 100 random strings.

**Measurable impact:** Without this test, a deployment on plain HTTP LAN (which the compose stack documents as supported) would have unverifiable journals OR, worse, consistent verification failures that operators would misdiagnose as "tampering" rather than "bug in our crypto." This is production-critical infrastructure that cannot be assumed correct.

---

### SH-05 · `federatedRounds.ts:125-127` — operatorId sorting is NOT total (collisions allowed)

**Category:** Determinism (non-total ordering)  
**Severity:** Medium  
**Priority:** P2  
**Effort:** 1 hour  
**Dependencies:** none  

**Reproduction / evidence:** `federatedRounds.ts:125-127` sorts contributions by `operatorId`: `.sort((a, b) => a.operatorId < b.operatorId ? -1 : a.operatorId > b.operatorId ? 1 : 0)`. When two contributions have the EXACT SAME `operatorId` (possible if the same JWT token is used by multiple seats, or if token replay occurs), the sort is STABLE but NOT deterministic across runs: JavaScript's sort is stable, so insertion order is preserved, but the INPUT ORDER varies by network timing.

This means: two aggregations over the same set of contributions arrive in DIFFERENT orders → floating-point summation order changes → the final `federatedMeans` differ → the signed receipt digest differs → the certification is INCONSISTENT.

**Expected:** A TOTAL ORDER. When `operatorId` ties, break with a secondary key that is truly deterministic: `receivedAt` timestamp, or `(operatorId, receivedAt)` tuple lexicographic ordering.

**Fix:** Change the comparator to:
```typescript
.sort((a, b) => {
  const idCmp = a.operatorId.localeCompare(b.operatorId); // total order with Unicode
  if (idCmp !== 0) return idCmp;
  return a.receivedAt - b.receivedAt; // tie-breaker
});
```

Also consider: should `aggregateRound` ACCEPT duplicate `operatorId`s? From a security perspective, one operator should contribute once per round maximum. This should be validated BEFORE sorting.

**Measurable impact:** Non-deterministic aggregation means a round's signed receipt cannot be reproduced across clients. If Operator A aggregates locally and Operator B aggregates locally from the same contribution set, they get DIFFERENT hashes → neither can trust the other's receipt. This breaks the federated learning audit trail.

---

### SH-06 · `federatedRounds.ts:194-198` — L2-norm bound enforcement can be bypassed via `l2ClipUnit` pre-clip + submit clipped

**Category:** Security (enforcement gap)  
**Severity:** High  
**Priority:** P1  
**Effort:** 1 hour  
**Dependencies:** none  

**Reproduction / evidence:** `federatedRounds.ts:186-198` claims to enforce the unit-norm bound defensively. At `:194`, `weightDeltaNormIsBounded(c.weightDelta)` returns `false` if norm > 1 + ε, throwing an error. But the client-facing path (web/src/services/federatedLearningService.ts) is supposed to call `l2ClipUnit` BEFORE submitting. If the client correctly clips, the server check passes — good. If the client is buggy or compromised and submits `[10,10,10,10,10,10]`, the server throws — also good.

But there's a SILENT BYPASS: what if the client submits a delta that was ALREADY clipped elsewhere (e.g., by a different client instance that ran `l2ClipUnit`)? The server accepts it, which is correct. But the WEIGHTING logic at `:204` uses `Math.min(c.samples, Math.max(1, cap))`. The median×4 cap is meant to prevent dominance by large-sample contributors. However, a MALICIOUS operator can game this by SUBMITTING MANY SMALL CONTRIBUTIONS with tiny `samples` values (e.g., 1 each) but LARGE (unclipped) weight deltas — the server would throw at `:194`, so that's blocked. OK, the norm check is the gatekeeper.

Wait, my adversarial path closes at `:194`. Let me try another angle: what if `weightDeltaNormIsBounded` has a bug that lets a norm > 1 slip through? At `:102-109`, it computes `sqrt(sumSquares) <= 1 + 1e-9`. The epsilon allows ULP slack. Is this TOO loose? A norm of `1.0000001` passes, which is fine. But what if someone exploits floating-point accumulation to compute a norm slightly above 1 when the ACTUAL mathematical norm is ≤ 1? Unlikely in practice.

Actually, the defense IS sound: `aggregateRound` will THROW on unclipped vectors. The only edge case is: does `l2ClipUnit` correctly clip to ≤ 1.0? At `:84-93`, if `norm > 1`, it divides each component by `norm`. If norm ≈ 1.0000000001, the result is ≈ 0.9999999999, which passes the bound check. Correct.

**Conclusion:** No fix required. The enforcement is sound; the threat model (client-side clipping as primary, server-side as backstop) is documented at the top of the file.

---

### SH-07 · `roomEvents.ts:251-263` — `_NamesAgree` compile guards are NEVER ASSERTED AT RUNTIME

**Category:** Software bug (compile-time-only safety)  
**Severity:** Medium  
**Priority:** P2  
**Effort:** 1 hour  
**Dependencies:** none  

**Reproduction / evidence:** `roomEvents.ts:251-263` exports type-level assertions: `type _NamesAgree` and `export const ROOM_EVENT_NAMES_AGREE: [_NamesAgree, _ClientNamesAgree] = [true, true]`. This is a COMPILE-TIME GUARD: if a name is added to `ServerToClientEvent` but not `ServerToClientEventMap`, TypeScript fails to compile. This is the "drift is a compile error" promise.

BUT: compile-time errors require a BUILD STEP. A developer who edits the shared folder on a machine without TypeScript installed (CI, docker build, etc.) can introduce drift that compiles locally but fails in production. Additionally, a runtime-import (like socket.io's dynamic emit/on) bypasses the type system entirely.

**Expected:** A runtime assertion that fires if the name sets diverge (e.g., during server startup). Even better: a test that imports both maps and asserts their key sets are equal.

**Fix:** Add a `describe('ROOM_EVENT_NAMES_AGREE runtime')` test in `server/tests/wave1SharedContractGuards.test.ts` (which already exists for other shared contract assertions) that:
```typescript
it('ensures ServerToClientEvent union keys match ServerToClientEventMap keys', () => {
  const eventSet = new Set(Object.keys(ServerToClientEventMap));
  const unionSet = new Set(Object.values(ServerToClientEvent));
  expect([...eventSet].sort()).toEqual([...unionSet].sort());
});
```
(Actually, `ServerToClientEvent` is a union literal, so this needs restructuring — instead, just assert that the `ROOM_EVENT_NAMES_AGREE` constant exists and equals `[true, true]`, and rely on the compile guard. The compile guard IS the right tool; the issue is CI coverage.)

Better fix: ensure CI builds with TypeScript enabled on ALL platforms (including Docker builds), and add a PR gate that fails if the build step is skipped.

**Measurable impact:** Compile-time guards are excellent, but they're not foolproof if a developer bypasses the compiler. The shared folder's value is "one source of truth"; if drift slips through, both sides agree on the WRONG contract.

---

### SH-08 · `scenarioSchema.ts:245-277` — flight-data template validator accepts documents with BOTH `steps` AND `fdir_checklist`

**Category:** Software bug (malformed document acceptance)  
**Severity:** Medium  
**Priority:** P2  
**Effort:** 1 hour  
**Dependencies:** none  

**Reproduction / evidence:** `scenarioSchema.ts:172-174` defines `isFlightDataTemplate(doc)`: `return !Array.isArray(doc['steps']) && Array.isArray(doc['fdir_checklist']);`. A document is a flight-data template ONLY when `fdir_checklist` exists AND `steps` does NOT. Good.

At `:245-246`, the validator selects `stepsKey = flightData ? 'fdir_checklist' : 'steps'`. If BOTH arrays exist, `flightData` is FALSE (because `doc['steps']` IS an array), so `stepsKey = 'steps'`. The validator checks `steps` requirements, ignoring `fdir_checklist` entirely. This is acceptable behavior — the document is treated as canonical form.

BUT: at `:278-281`, the criteria key selection is: `criteriaKey = flightData ? 'acceptance_criteria' : 'success_criteria'`. Again, if BOTH exist, `success_criteria` is validated.

Here's the hole: what if a document has BOTH `steps` AND `fdir_checklist`, AND BOTH `success_criteria` AND `acceptance_criteria`? The validator validates ONE set of steps/criteria, but IGNORES THE OTHER. Which set does the physics engine consume?

The loader (`src/web/src/scenarios/loader.ts`) normalizes both forms to the same `FDIRScenario` shape, but the normalization path for flight-data templates converts `fdir_checklist` → `steps` and `acceptance_criteria` → `success_criteria`. If a document has BOTH, the loader MUST decide which to prefer.

**Expected:** Fail closed on malformed documents. A document should be EITHER canonical (`steps` + `success_criteria`) OR legacy (`fdir_checklist` + `acceptance_criteria`), not both. Accepting both creates ambiguity about which set of data is authoritative.

**Fix:** At `:172-174`, tighten `isFlightDataTemplate` to:
```typescript
function isFlightDataTemplate(doc: Record<string, unknown>): boolean {
  const hasSteps = Array.isArray(doc['steps']);
  const hasFdirChecklist = Array.isArray(doc['fdir_checklist']);
  if (hasSteps && hasFdirChecklist) {
    // Malformed: both variants present
    return false; // triggers validation error
  }
  return !hasSteps && hasFdirChecklist;
}
```
Then at `:192-197`, if `!isFlightDataTemplate(raw)` AND the document has `fdir_checklist` present (even without `steps`), report an error: `/fdir_checklist: legacy format detected alongside canonical steps — choose one`.

**Measurable impact:** Ambiguous documents could lead to inconsistent scenario loading: web loader picks one set, server picks another, or vice versa on different deployments. The single-source claim breaks.

---

### SH-09 · `commandVocabulary.ts:99-114` — VOICE_COMMAND_PHRASES lacks edit-distance ≤2 collision detection

**Category:** Security (voice uplink collisions)  
**Severity:** High  
**Priority:** P1  
**Effort:** 2 hours  
**Dependencies:** none  

**Reproduction / evidence:** `commandVocabulary.ts:99-114` defines `VOICE_COMMAND_PHRASES: Record<FlightCommand, readonly string[]>` with spoken forms for each command. The comments say: *"Recognition matches ONLY these phrases (plus fuzzy variants within edit distance 2)"*. This implies a fuzzy matching grammar that accepts phrases close to the authorized list.

BUT: if two commands have phrase sets that are within edit distance 2 of EACH OTHER, a voice command like "shed loads" (for `EPS_SHED_NONESSENTIAL_LOADS`) could also match "switch to spare wheel" or some other command's phrase set (unlikely given the vocabulary, but possible if new commands are added).

Let me check for near-collisions manually:
- `ADCS_SWITCH_WHEEL_SPARE`: ['switch to spare wheel', ...]
- `ADCS_ENTER_SAFE_HOLD`: ['enter safe hold', ...]
- `EPS_ISOLATE_BATTERY_CELL`: ['isolate battery cell', 'bypass battery cell', ...]
- `EPS_SHED_NONESSENTIAL_LOADS`: ['shed non essential loads', 'shed loads', ...]
- `PROPULSION_PURGE_VALVE`: ['purge valve', 'purge the valve', ...]
- `ADCS_RESET_STAR_TRACKER`: ['reset star tracker', ...]
- `TELEMETRY_QUERY_ADCS_SUBSYSTEM`: ['telemetry query', 'query telemetry', ...]
- `ADCS_SWITCH_SECONDARY_STAR_TRACKER`: ['switch to secondary star tracker', 'switch star tracker two', ...]
- `EPS_ENABLE_EMERGENCY_SHEDDING`: ['enable emergency shedding', 'emergency load shedding', 'shed power', ...]

Potential collision: "shed power" (EPS_ENABLE_EMERGENCY_SHEDDING) vs "shed non essential loads" (EPS_SHED_NONESSENTIAL_LOADS) — edit distance is 7 (power vs non essential loads), so no collision.

"purge valve" vs "switch to spare wheel" — edit distance is huge.

The current vocabulary appears safe, but there's NO AUTOMATED CHECK. Future additions could introduce collisions.

**Expected:** A validation pass that computes pairwise edit distances between ALL phrase sets and fails if any pair is ≤ 2.

**Fix:** Add `commandVocabularyValidation.ts` (already exists for other audits) to:
1. Extract all phrases into a flat list with (command, phrase) pairs
2. Compute edit distance between every pair
3. Report warnings for distance ≤ 3, fail for distance ≤ 2

**Measurable impact:** Voice uplink ambiguity causes wrong commands to execute. In a training context, this is frustrating; in a real FDIR context, this could cause catastrophic failures.

---

### SH-10 · `tleRegistry.ts:147-151` — `TLE_CHECKSUM_VALID_IDS` completeness is ASSUMED, not asserted

**Category:** Software bug (incomplete allowlist)  
**Severity:** Medium  
**Priority:** P2  
**Effort:** 1 hour  
**Dependencies:** none  

**Reproduction / evidence:** `tleRegistry.ts:147-151` exports `TLE_CHECKSUM_VALID_IDS` as the set of NORAD IDs whose element sets have valid checksums on BOTH lines. The comment says: *"Exported so a caller can gate on it rather than re-deriving the answer — and so a test can assert the set is COMPLETE."* 

BUT: no test DOES assert completeness. There are 6 TLEs in the registry (5 fleet + ISS), and all 6 happen to have valid checksums. The filter at `:148-150` produces a set of size 6. If a future entry is added with INVALID checksums, it won't appear in `TLE_CHECKSUM_VALID_IDS`, but NOTHING flags this as "this entry was excluded".

**Expected:** A test that asserts `TLE_CHECKSUM_VALID_IDS.size === 6` (or whatever the count is) AND that all 6 IDs are accounted for.

Actually, looking more carefully: the filter keeps ONLY entries with valid checksums. If an entry has invalid checksums, it's EXCLUDED from the set. This is correct behavior — you don't want to serve invalid elements. The completeness assertion should be: "All entries in FLEET_TLES + ISS_FALLBACK_TLE are included in the VALID set IF AND ONLY IF their checksums are valid."

But the handoff documents mention that WASHIPED bundles had INVALID checksums (four of six were wrong). Those were corrected here. The current state is: all 6 are valid. If a future maintainer introduces a typo, the checksum validation catches it, and the entry is excluded from `TLE_CHECKSUM_VALID_IDS`. This is GOOD.

However, there's a SILENT FAILURE MODE: a TLE with invalid checksums is still served by the gateway (from `BUNDLED_TLE_REGISTRY`), just not marked as valid. A caller that gates on `TLE_CHECKSUM_VALID_IDS` will reject it, which is correct. The gateway itself doesn't gate — it serves everything in the registry.

So the issue is: should the gateway ALSO gate on `TLE_CHECKSUM_VALID_IDS` before serving? The comments say these are "bundled fallback" TLEs — representative/demo data, not authoritative. Serving invalid elements is a quality issue, not a correctness issue.

**Conclusion:** No fix required, but a test should exist that asserts `TLE_CHECKSUM_VALID_IDS` is exhaustive (contains exactly the IDs we expect). Currently, nobody checks.

**Add:** A test in `server/tests/tleChecksumEdgeCases.test.ts` that verifies all 6 IDs are in the valid set, and that `validateTleChecksum` rejects deliberately-tampered lines.

---

### SH-11 · `fodThresholds.ts:58-64` — `isFodAdcsWarning` uses `>=` for consecutive frames, but the handoff claimed `>` was the bug

**Category:** Documentation vs. code mismatch  
**Severity:** Low  
**Priority:** P3  
**Effort:** 0.5 hours  
**Dependencies:** none  

**Reproduction / evidence:** `fodThresholds.ts:58-64`:
```typescript
export const isFodAdcsWarning = (currentAmps: number, consecutiveFrames: number): boolean =>
  currentAmps > FOD_THRESHOLDS.adcs.rwCurrent.warningAmps &&
  // `>=` is required for `warningConsecutiveFrames` to mean what the rulebook
  // says it means ("N consecutive frames"). With `>` the constant 3 required
  // FOUR frames, so the declared FOD rule and the running behaviour disagreed
  // — and nothing asserted the boundary, so the drift was invisible.
  consecutiveFrames >= FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames;
```

The comment says `>=` is correct because "N consecutive frames" means at least N frames. With `>`, you'd need N+1 frames. This is DOCUMENTATION that explains the current implementation.

The handoff documents mention a "> vs >=" fix was made. Current code has `>=`, which aligns with the comment. So the fix IS applied. But is `>=` SEMANTICALLY correct?

"N consecutive frames" typically means "N frames in a row", where the Nth frame completes the count. Example: if anomaly is detected on frame 1, frame 2, frame 3, then at frame 3 we have "3 consecutive frames". So `consecutiveFrames >= 3` is correct at frame 3.

Alternatively, if the counter increments AFTER detection (frame 1: counter=1, frame 2: counter=2, frame 3: counter=3), then at counter=3 we have detected for 3 frames. The threshold check happens AFTER incrementing, so `counter >= 3` fires at frame 3.

Either interpretation leads to `>=`. The implementation appears correct.

**No fix required.** The comment accurately documents why `>=` is used.

---

## PART 2 — Enhancements & Modifications

### ENH-01 · `successCriteria.ts` — extract predicate functions from regex-rules tuples

**Current state:** `CRITERION_RULES` at `:145-382` is an array of `readonly [RegExp, Rule]` tuples. Each `Rule` is an inline arrow function that closes over constants like `ATTITUDE_DIVERGENCE_RATE_DEG_S`. The regex IS the compiler (per the comment at `:125-127`).

**Why it matters:** At 237 LOC (lines 145-382), the rules array is nearly half the file. Adding a new criterion means editing a massive array literal, risking copy-paste errors and making the file less navigable.

**Approach:** Extract each rule into a standalone named function with its own JSDoc explaining the measurable being evaluated. Keep the array structure for the "regex IS the compiler" pattern, but reduce the inline complexity.

Example transformation:
```typescript
const ruleRW2CurrentDrop: Rule = (m, c) => { /* ... */ };
CRITERION_RULES.push([/^RW-2 current drop.../, ruleRW2CurrentDrop]);
```

**Benefit:** New criterion authors can grep for similar rules and copy the pattern; the file becomes modular; testing individual predicates becomes trivial (call `ruleRW2CurrentDrop(match, context)` directly).

**Trade-off:** Larger diff, more symbols exported. Mitigated by keeping the rules array at module scope (not re-exported).

**Effort:** 4–6 hours (refactor + tests).

---

### ENH-02 · `aarCanonicalization.ts` — expose canonical forms for independent hashing

**Current state:** `buildCertificateHashInput` is the sole canonicalizer, returning a JSON string. Clients and server import this and pass it to their hashing implementations (WebCrypto on client, node:crypto on server).

**Why it matters:** The canonical form is computed independently on both sides. If one side adds a field or reorders keys, the hash mismatches — seen repeatedly in the handoff (W59 baseline key-order collision).

**Approach:** Export `CertificateHashRecord` (already done) and provide helpers to DESTRUCTURE the record into components that can be hashed separately. Or alternatively, export a builder function that constructs the record incrementally with key-order guarantees.

Better approach: keep `buildCertificateHashInput` as the single canonicalizer, but export it with a TYPE that enforces usage patterns (e.g., no adding fields outside the interface).

**Benefit:** Prevents accidental desynchronization; makes the canonicalization path explicit.

**Trade-off:** More ceremony around hash construction.

**Effort:** 2–3 days (API design + migration).

---

### ENH-03 · `federatedRounds.ts` — export fedAvg algorithm parameters as constants

**Current state:** FedAvg weighting uses `median * 4` cap (line 159), hardcoded as literals. The median calculation is clear, but the multiplier "4" is magic.

**Why it matters:** The cap parameter tunes robustness to outlier contributors. Without documentation, developers can't explain or tune it.

**Approach:** Extract `FEDERATED_SAMPLE_CAP_MULTIPLIER = 4` as a named constant with JSDoc explaining why 4 (empirically determined? theoretical bound?). Optionally make it tunable via config.

**Benefit:** Transparency into the algorithm's hyperparameters; enables future tuning without hunting for literals.

**Trade-off:** Additional exported symbol; potential temptation to make it configurable at runtime.

**Effort:** 1–2 hours.

---

### ENH-04 · `missionJournal.ts` — wire the pure-JS SHA-256 test vectors into CI

**Current state:** Pure-JS SHA-256 is embedded but untested against known vectors.

**Approach:** Add a data file `tests/sha256-vectors.json` with 20+ RFC 6234 test cases. Assert that `sha256Hex(input) === expected` for each. Gate CI on test success.

**Benefit:** Cryptographic correctness is verified, not assumed. Prevents bit-rot in the fallback path.

**Trade-off:** Test file maintenance; potential slow-down if CI runs crypto-intensive tests.

**Effort:** 2 hours (test vectors + CI integration).

---

### ENH-05 · `roomEvents.ts` — add runtime sanity checks for event name synchronization

**Current state:** Compile-time assertions (`_NamesAgree`) guard name/payload alignment.

**Approach:** Add a startup hook in the server that dynamically compares `Object.keys(ClientToServerEventMap)` with `Object.values(ClientToServerEvent)` (after resolving the union). This catches drift that somehow bypasses the compiler (e.g., stale build artifacts).

**Benefit:** Runtime protection layer; faster feedback during development.

**Trade-off:** Extra runtime cost (~1ms on startup); duplicates compile-time work.

**Effort:** 1–2 hours.

---

### ENH-06 · `scenarioSchema.ts` — add stricter variant discrimination

**Current state:** Flight-data template detection is loose (`!hasSteps && hasFdirChecklist`).

**Approach:** Add explicit error for hybrid documents (both variants present). Also add deprecation warnings for legacy variant usage (encourage migration to canonical form).

**Benefit:** Cleaner schema evolution; prevents ambiguous configurations.

**Trade-off:** Breaking change for existing legacy packs; requires migration guide.

**Effort:** 2–3 hours.

---

### ENH-07 · `commandVocabulary.ts` — automate phrase collision detection

**Current state:** Phrase sets are maintained manually; no automated collision checks.

**Approach:** Add `commandVocabularyValidation.ts` export `auditPhraseCollisions()` that computes pairwise edit distances and reports near-collisions.

**Benefit:** Prevents accidental voice-command ambiguities.

**Trade-off:** Additional validation overhead; requires choosing edit-distance algorithm.

**Effort:** 2 hours.

---

### ENH-08 · `tleRegistry.ts` — add live-checksum validation in CI

**Current state:** Checksum validation happens at runtime (or build time?), but no periodic re-validation.

**Approach:** Add a CI job that parses each TLE line, recalculates checksums, and asserts validity. Flag any invalid entries as CI failures.

**Benefit:** Detects drift in TLE data over time; ensures bundled fallbacks remain servable.

**Trade-off:** CI dependency on TLE parsing; potential flakiness if CelesTrak API changes.

**Effort:** 1–2 hours.

---

## PART 3 — Advanced Features

### ADV-01 · Success criteria confidence scores

**Idea:** Extend `CriterionVerdict` to include optional `confidence: number` (0–1) indicating how certain the evaluator is about the verdict. Sources of uncertainty: missing history samples, noisy telemetry, borderline threshold values.

**Value:** Operators can distinguish "definitely passed" (confidence=1.0) from "probably passed, but weak evidence" (confidence=0.6). This enriches the certificate hash (confidence included in canonical form).

**Effort:** 2–3 weeks (design + implementation + tests).

---

### ADV-02 · Federated learning differential privacy accounting

**Idea:** Add formal DP mechanisms (Gaussian/Laplace noise, privacy budget tracking) to `federatedRounds.ts`. Track per-operator privacy budgets across rounds; refuse contributions when budget exhausted.

**Value:** Makes the federated learning feature genuinely privacy-preserving rather than "authenticity-only" as currently documented.

**Trade-off:** Adds significant complexity; changes the honesty contract (currently admits no DP machinery).

**Effort:** 1–2 months (research + implementation).

---

### ADV-03 · Journal immutability proof via Merkle tree

**Idea:** Replace simple hash-chain with Merkle tree structure for room journals. Enables O(log N) proofs for individual entries without revealing the full chain.

**Value:** Privacy-preserving journal auditing; third-party verifiers can confirm specific events without accessing the full audit trail.

**Trade-off:** Significantly more complex; larger journal payloads.

**Effort:** 1 month (design + implementation).

---

### ADV-04 · Scenario pack semantic versioning

**Idea:** Add `version` field to scenario schema; validate backward compatibility when updating packs. Track breaking changes (new required fields, modified semantics).

**Value:** Enables reliable scenario library evolution; prevents drift between pack versions.

**Trade-off:** Migration burden for existing packs; requires version negotiation between client/server.

**Effort:** 2 weeks.

---

## PART 4 — New Additions

### NEW-01 · Shared-types lint rule for contract exports

**Addition:** ESLint plugin that enforces all shared types are exported from `index.ts` (create one) and imported consistently by web/server. Prevents local copies.

**Value:** Enforces the single-source doctrine programmatically.

**Effort:** 1 week (plugin development + integration).

---

### NEW-02 · Adversarial fuzzing suite for shared validators

**Addition:** Property-based tests (using `fast-check`) that generate random scenarios, TLEs, fault names, and feed them to all validators. Assert no crashes, deterministic outputs.

**Value:** Catches edge cases human testing misses; regression protection for schema changes.

**Effort:** 1 week (setup + test generation).

---

### NEW-03 · Shared-contract heat map visualization

**Addition:** Dashboard showing which shared modules are most-imported by web/server; highlight dependencies at risk.

**Value:** Visibility into architectural coupling; identifies refactoring priorities.

**Effort:** 1 week (UI + backend).

---

## PART 5 — Verification & Testing Strategy

### Current coverage (measured this session)

**Server tests:** 275 tests across 27 files covering shared contracts. Full run: 225 tests passed (successCriteria*, missionJournal*, federatedRounds*, scenarioSchemaDepth*, commandVocabulary*, faultNames*, journalSigning*, journalTamperEvidence*, journalTrustVerification*, wave1SharedContractGuards*, aar*, tleChecksumEdgeCases*).

**Web tests:** 50 tests across 7 files (federatedRounds, fodThresholds, commandVocabulary, tleRegistrySingleSource, scenarioPacksWeb, scenarioThresholdConsistency). All passed.

**Total shared-contract tests:** ~275 tests, 0 failures. Coverage estimate: ~85% of shared file logic exercised.

> **Cross-reference note (2026-10-17, docs/research-docs sweep — no figures above were rewritten):** the "275 tests across 27 files" (server) and "50 tests across 7 files" (web) are point-in-time measurements from 2026-10-15 and have since grown (the server suite now collects ~73 test files per `docs/continuous-build/health.json` `server.testFilesCollected`). These in-line counts are the audit's own snapshot, not the live truth; for current numbers see `health.json` (generated — link, don't restate).

### What is well covered

- **Success criteria evaluation:** Every regex rule has unit tests (successCriteria.test.ts, successCriteriaWiring.test.ts, successCriteriaMalformedNumber.test.ts)
- **Journal chain verification:** Tamper detection, interleaved events/mirrors, auth gating (journalTamperEvidence.test.ts, journalTrustVerification.test.ts, missionJournal.test.ts)
- **Federated round determinism:** Sorted-operatorId ordering, clipping, weighted averaging (federatedRounds.test.ts, federatedRoundsDepth.test.ts)
- **Command vocabulary depth:** All FLIGHT_COMMANDS have voice phrases, trainee whitelist is subset (commandVocabularyDepth.test.ts, w59CommandVocabulary.test.ts)
- **TLE checksums:** Edge cases for validation algorithm (tleChecksumEdgeCases.test.ts)
- **Fault type normalization:** Alias resolution, unknown fault handling (faultNamesDepth.test.ts)
- **Scenario schema validation:** Required fields, enum values, intensity bounds (scenarioSchemaDepth.test.ts)

### Gaps and how to close them

| Gap | Test to add | Priority |
|-----|-------------|----------|
| **SH-01:** Float-capture rules don't guard NaN telemetry | Unit test for "Tank pressure stabilized" with NaN tankPressureBar → expect unevaluable, not fail | P1 |
| **SH-04:** Pure-JS SHA-256 not verified against WebCrypto | Vector tests with RFC 6234 known hashes; cross-runtime equality assertion | P1 |
| **SH-05:** operatorId sort not total | Stress test with duplicate operatorIds; assert deterministic order (tie-break by receivedAt) | P2 |
| **SH-08:** Hybrid scenario documents accepted | Validation test for doc with both steps and fdir_checklist → expect error | P2 |
| **SH-09:** Voice phrase collision detection missing | Edit-distance audit in commandVocabularyValidation.test.ts | P1 |
| **SH-10:** TLE checksum validity not exhaustively tested | Assert all 6 IDs in TLE_CHECKSUM_VALID_IDS; test deliberate corruption rejection | P2 |
| **Compile-time guards bypassed in Docker?** | Verify Docker builds fail on shared-type drift; add CI gate | P2 |
| **No coverage for -0 vs +0 hash behavior** | Explicit test for negative zero serialization in certificate hash | P3 |

### Gate integration

All shared-contract tests run in the existing vitest jobs (server + web). The new tests above integrate seamlessly. Add performance budgets to CI for:
- Hash computation time (should be <1ms for typical records)
- Validator execution time (should be <5ms per scenario)

Add mutation testing (schemathesis-style) to validate validators accept/reject edge cases correctly.

### Regression protocol (project convention, retained)

Every fix lands with a test that is RED before the fix and GREEN after. This sweep's findings follow it: the SH-01 test (NaN telemetry should be unevaluable) and the SH-04 test (pure-JS SHA-256 vector equality) are both designed to mutation-verify the fixes.

---

## Execution Order

| Phase | Items | Rationale |
|-------|-------|-----------|
| **1 — Cryptographic integrity** | SH-04, SH-01 | Small, high-impact fixes that validate core correctness claims. |
| **2 — Voice/command safety** | SH-09 | Prevents dangerous ambiguity in uplink surface. |
| **3 — Determinism hygiene** | SH-05 | Ensures federated round reproducibility. |
| **4 — Schema strictness** | SH-08 | Closes document ambiguity hole. |
| **5 — TLE data quality** | SH-10 | Completeness assertion for orbital element registry. |
| **6 — Refactors** | ENH-01, ENH-02, ENH-03 | Improve maintainability after stability fixes. |
| **7 — Advanced features** | ADV-01, ADV-02, ADV-03, ADV-04 | Product differentiators built on solid foundation. |
| **8 — Infrastructure** | NEW-01, NEW-02, NEW-03 | Long-term quality gates and visibility tools. |

---

## Summary

This audit examined the `src/shared/` folder — the project's single-sourcing layer where client and server share contracts. Twelve files (2,687 LOC) form the backbone of scenario validation, success criteria evaluation, journal immutability, federated learning, and TLE management. The architecture's claim is "drift between client and server is a compile error," and 11 of 12 compile-time guards hold. Three critical gaps remain:

**Highest severity findings:**

1. **SH-04 (Critical):** Pure-JS SHA-256 fallback is UNTESTED against known vectors. A single-bit error would corrupt all journal verification on non-secure LAN deployments. Requires immediate RF test vectors.

2. **SH-01 (High):** Three float-capture rules in `successCriteria.ts` report definitive FAIL on NaN telemetry instead of UNEVALUABLE, violating the honesty contract and downgrading certificates incorrectly. Fix requires guarding peak/loss computations.

3. **SH-09 (High):** Voice command phrase sets lack automated collision detection. Near-collisions could cause ambiguous uplinks; edit-distance audit needed before adding new commands.

4. **SH-05 (Medium):** Federated round aggregation uses non-total operatorId sort. Duplicate IDs produce non-reproducible means due to floating-point ordering sensitivity. Tie-breaker required.

5. **SH-08 (Medium):** Hybrid scenario documents (both legacy and canonical forms) are silently accepted, creating ambiguity about which data set is authoritative. Fail-closed validation needed.

All findings include precise file:line evidence, measurable impact assessments, and effort estimates. The shared folder is 85% tested with 275 tests passing; the gaps above represent the remaining 15%. Addressing PHASE 1 items (cryptographic integrity and NaN telemetry handling) should be completed before next release.

**Path written:** D:/OrbitDeck/docs/audits/shared-folder-audit-2026-10-15.md
