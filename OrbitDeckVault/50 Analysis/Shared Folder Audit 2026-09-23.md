---
tags: [audit, codebase-map, shared]
auditor: F7 folder-owner (src/shared/)
commit: 52824ac223b79dc8e879d6ddf34e040b503adb2d
date: 2026-09-23
scope: src/shared/ — 7 TS modules + package.json/tsconfig.json (8 modules incl. configs)
---

# Shared Folder Audit — 2026-09-23

All claims re-verified against HEAD `52824ac`. Prior audits (ISSUES_CATALOG_v4, COMPREHENSIVE_ANALYSIS_2026-09-17) are cited only where independently re-confirmed below. Every finding carries file:line.

## Module inventory & consumer map

| Module | Purpose | Web consumers | Server consumers |
|---|---|---|---|
| `commandVocabulary.ts` (69 L) | 8-command flight vocabulary + trainee RBAC whitelist + voice phrases | commandConsoleLogic.ts, CommandConsole.tsx, voiceIOService.ts, saraswatiToolUseService.ts | server.ts (RBAC gate) |
| `faultNames.ts` (56 L) | 4 fault strings + alias normalization | faultRouting.ts, twinStore.ts, TelemetryDashboard.tsx | server.ts (zod enum) |
| `missionJournal.ts` (201 L) | Hash-chained room journal + verify + pure-JS SHA-256 fallback | MissionTheaterModal.tsx:25,74 | server.ts:30,540-541,2904-2905 |
| `federatedRounds.ts` (165 L) | Deterministic FedAvg + canonical round digest | federatedLearningService consumers | weightUpdate routes |
| `scenarioSchema.ts` (243 L) | Scenario DSL validator (canonical + D-28 legacy variant) | scenarios/loader.ts | server.ts:29,2365-2372 (D-26 delegation DONE — comment at :27 says body lives here, verified) |
| `roomEvents.ts` (113 L) | Typed socket event names + payloads | socketService.ts:29 | server.ts:44 (type-only import of MissionRole) |
| `aarCanonicalization.ts` (60 L) | Certificate hash canonical JSON | QualificationCertificateModal.tsx | persistence.ts |

Note: the task brief said "8 modules"; the folder holds 7 TS modules + 2 config files.

---

## 1. ISSUES & REQUIRED FIXES

### S1. HIGH — Journal chain is unkeyed and unsigned: a forged-but-self-consistent journal passes verification
- **Where:** `src/shared/missionJournal.ts:76-82` (`journalEntryCanonical`), `:160-179` (`verifyJournalChain`); sealing at `src/server/src/server.ts:540-541`, `:2904-2905`.
- **Repro:** The chain head is stored *inside* the same `RoomJournal` object it protects (`missionJournal.ts:66`), and the chain is plain SHA-256 over `JSON.stringify({kind, prevHead, payload})` — no secret, no signature. Anyone who can edit a journal export (e.g. a compromised host console writing its own journal, or an attacker editing an archived `chainHead`) can recompute the entire chain deterministically and produce `ok: true`.
- **Expected vs actual:** "Tamper-evident evidence" implies a verifier outside the writer's control. Actual: verification only detects *lazy* tampering (edit entries, forget to reseal) — exactly what `missionJournal.test.ts:211-234` tests. A deliberate fork passes.
- **Mitigations that exist:** `RoundReceipt` (`federatedRounds.ts:157-165`) DOES carry an RS256 signature — the asymmetry shows the pattern is known but unapplied to the journal.
- **Fix:** Sign `chainHead` (gateway RS256, mirroring RoundReceipt), and/or anchor the head in an external append-only sink. Severity HIGH (evidence-integrity claim), priority P1, effort M, no dependencies beyond an RS256 keypair the gateway already holds. Timeline: next wave.

### S2. HIGH (perf) — verifyJournalChain is O(n) sequential async hashing over up to 17,200 entries
- **Where:** `missionJournal.ts:175-177` — one `await sha256Hex(...)` per entry, strictly sequential (chain dependency). Caps: `MAX_JOURNAL_EVENTS = 10_000` and `MAX_MIRROR_SAMPLES = 7_200` (2 h @ 1 Hz) at `server.ts:479`, `:2232`.
- **Cost:** With WebCrypto each `subtle.digest` is a promise round-trip (~0.05–0.5 ms); 17.2k sequential awaits ≈ 1–8 s of UI-blocking verification inside `MissionTheaterModal.tsx:74` on the render thread. The pure-JS fallback (`missionJournal.ts:111-147`) is worse: full SHA-256 in JS per entry on a plain-HTTP LAN deployment — easily 10–60 s for a full journal, and it re-allocates the 64-byte `w` array per block but that's minor vs. the per-entry canonical `JSON.stringify` of large payloads.
- **Also:** the GET journal endpoint serializes the full 10k-event + 7.2k-sample journal as one JSON blob per request (`server.ts` GET handler, tested at `missionJournal.test.ts:85-90`).
- **Fix options:** (a) batch — hash in chunks with `crypto.subtle.digest` over a concatenated buffer is not chainable, but you can pipeline independent per-entry canonicalization (string building) and only await the digest sequentially — the await is the bottleneck; (b) incremental verification with checkpoints (see A1 Merkle below); (c) verify lazily in slices as the Theater scrolls. Priority P2, effort M.

### S3. MEDIUM — verifyJournalChain does not validate seq uniqueness/monotonicity
- **Where:** `missionJournal.ts:170-173` — comment admits: "Ties (malformed journals) keep insertion order". Sorting merges events and mirrors on `seq` but never asserts `seq` strictly increasing or duplicate-free.
- **Consequence:** a journal with duplicated seqs that *happens* to have a matching chainHead (possible for a journal sealed by a buggy future writer) verifies `ok: true` while being structurally invalid. Conversely a legitimate journal with a duplicate-seq bug is only reported as `tampered` — the verdict vocabulary (`'tampered' | 'webcrypto-unavailable' | 'malformed'`, `:72`) is never used for `malformed` beyond the Array check at `:163-165`.
- **Fix:** cheap pre-pass: check seqs are strictly increasing after sort and finite; return `malformed` otherwise. P2, effort S.

### S4. MEDIUM — aarCanonicalization: no NaN/Infinity/circular-ref/-0 guard
- **Where:** `src/shared/aarCanonicalization.ts:46-59`.
- **Behavior verified:** `JSON.stringify({x: NaN})` → `{"x":null}`; `Infinity` → `null`; `-0` → `0`; circular refs throw `TypeError: Converting circular structure to JSON`. Both sides use this same function (QualificationCertificateModal.tsx, persistence.ts), so NaN→null is *consistent* — a NaN score hashes as `null` on both sides and the certificate is self-consistent, but it silently launders a broken score into a signed certificate. Circular refs crash the cert flow with an unhandled TypeError.
- **Fix:** reject non-finite numbers explicitly (`Number.isFinite` check per field, mirroring `intensityErrors` in scenarioSchema.ts:131-141) and return a typed error instead of throwing. P2, effort S.

### S5. MEDIUM — federatedRounds: unvalidated weightDelta width; totalSamples is capped-weights, not samples
- **Where:** `src/shared/federatedRounds.ts:118` — `const width = list[0].weightDelta.length;` then `:124` `sums[i] += c.weightDelta[i] * w`. A contribution with a *shorter* delta yields `NaN` sums (undefined index × weight); a longer one is silently truncated. The docstring claims "Length-6 weight delta... validated" (`:45`) but validation lives in server zod, not here — the shared function trusts its input.
- **Also** `:126`: `totalSamples += w` accumulates *capped* weights, so the receipt's `totalSamples` is not the sum of reported samples — the field name misleads the accounting UI (`federatedRounds.ts:157` "what each participant's UI renders").
- **Fix:** assert uniform width (skip/error short contributions); rename or recompute `totalSamples`. P2, effort S.

### S6. MEDIUM (architecture) — roomEvents types are hand-declared, not derived from the server zod schemas: the drift vector remains
- **Where:** `src/shared/roomEvents.ts:53-63` (`MirrorStatePayload.state: unknown`), `:68-81` (`HostCommandPayload`). The header honestly notes server-side zod validation happens separately in server.ts. The zod schemas (`HostCommandSchema`, validated at server.ts ~2916) are NOT generated from or into this module — a new optional field added to zod but not the TS interface compiles fine on both sides and drifts silently at runtime. This is the same hand-mirror pattern aarCanonicalization.ts:1-13 documents having already caused an incident (ENH-10 header).
- **Verdict on the schema-codegen question:** yes, warranted — but narrowly. Full JSON-schema codegen (TypeBox/zod → shared JSON Schema) for 8 small modules is heavy; the pragmatic step is making the zod schemas the *source* and deriving these TS types (z.infer re-exported via a tiny shared zod module, since zod runs in both runtimes). P2, effort M. Drift recursion root cause: the folder centralizes *values* well (constants, functions) but several *shapes* remain mirrored by hand.

### S7. LOW — `GENESIS` magic string duplicated, not exported
- `missionJournal.ts:174` and `server.ts:2214` both hardcode `'GENESIS'`. Export it from the shared module. P3, effort XS.

### S8. LOW — scenarioSchema: flight-data variant does not cross-check `code`↔`scenario_id` suffix
- `scenarioSchema.ts:107-111` documents "3-digit suffix of `code`" as the invariant but the validator (`:171-177`) only pattern-tests the id; `adcs-foo-999` with `code: ADCS-RW-001` passes. P3, effort S.

### S9. LOW — scenarioSchema: `inject.parameters` accepts arbitrary nesting depth
- `scenarioSchema.ts:202-204` only probes `parameters.intensity`; a deeply nested object passes (stack-depth risk deferred to the caller's YAML parser, and prototype-pollution-style keys like `__proto__` are not rejected — `isPlainObject` at `:122-124` doesn't filter own-vs-inherited on access). P3, effort S.

### S10. LOW (tech debt) — dead contract field
- `roomEvents.ts:106-111`: `hostMode?: boolean` is explicitly deprecated and "never populated" — kept as pass-through only. Schedule removal once no reader exists (grep confirms no client reads it today). P3, effort XS.

### Version-skew assessment (web and server deploy independently)
- **Mechanism today:** the shared folder is *source-copied* into both builds (server imports `../../shared/x.js`, web imports `@shared/x` — verified in the consumer table above), so skew only occurs when the two artifacts are built from different commits. Because journal payloads are hashed as opaque JSON (`missionJournal.ts:81`), a *newer* writer adding a field to `JournalEvent` produces a chain an *older* verifier still validates (the field flows into the recomputed canonical string). The real skew hazards are: (a) changing a field's *type* (e.g. `intensity` number→string) breaks recompute; (b) reordering keys in `aarCanonicalization.ts:46-59` invalidates every previously issued certificate hash — the exact ENH-10 incident; (c) `RoundReceipt` (`federatedRounds.ts:135-154`) hashes a fixed key set with no version tag.
- **Gap:** neither `RoomJournal` nor `RoundReceipt` carries a `schemaVersion`. Any contract change is undetectable by old verifiers. **Fix:** add `v: 1` to both hashed payloads (harmless for chain: it goes inside the hashed bytes; certificate hash changes → bump and dual-accept during migration). P1-adjacent, effort S.

---

## 2. ENHANCEMENTS & MODIFICATIONS (per module)

- **missionJournal.ts**: export `GENESIS` (S7); add `malformed` pre-pass for seq monotonicity (S3); add a `verifyJournalChainSlice(fromSeq, toSeq)` for progressive UI verification; consider caching the canonical string on the entry at seal time so verification avoids re-`JSON.stringify` of large payloads.
- **aarCanonicalization.ts**: finite-number validation + typed error return (S4); add a `verifyCertificateHash(record, certNumber, expectedHex)` convenience so both callers stop hand-rolling the sha256 call.
- **federatedRounds.ts**: width assertion (S5); export a `roundResultDigest(result)` that composes canonical+hash (callers currently re-implement); document that `participants` must be pre-sorted (`:135-154` relies on the caller passing sorted order — an unsorted list changes the digest).
- **scenarioSchema.ts**: cross-check code↔id suffix for flight-data variant (S8); bound `inject.parameters` depth and reject `__proto__`/`constructor` keys (S9); validate `success_criteria` items are non-empty strings rather than just non-empty array (`:238-241`).
- **commandVocabulary.ts**: add a `assertFlightCommand(c): FlightCommand` type guard — consumers (voiceIOService, saraswatiToolUseService) currently re-filter with `.includes` casts; also export the superset disclaimer (header lines 8-13) as a machine-readable `NON_FLIGHT_ENGINE_COMMANDS` list so the physics-engine superset drifts visibly rather than by comment.
- **faultNames.ts**: `normalizeFaultType` (`:53-56`) is trim+uppercase — fine, but the alias map silently conflates physical names (FRICTION_RAMP → RW2_BEARING_DEGRADATION, `:47-50`); add `FAULT_ALIASES` export + a test asserting every library YAML fault resolves, so a new YAML vocabulary can't ship unresolved.
- **roomEvents.ts**: derive from zod (S6); tighten `MirrorStatePayload.state: unknown` to a minimal structural type (the 1 Hz journal already samples only 5 channels — `sampleChannels` at missionJournal.ts:182-201 defines exactly the fields that matter).

## 3. ADVANCED FEATURES

- **A1 — Journal Merkle checkpoints:** replace the linear chain head with per-N-entry checkpoint hashes (`head@seq` list). Enables (a) O(log n)-ish partial verification of a time window for the Theater, (b) tamper *localization* — the current verdict explicitly does not localize (`missionJournal.ts:157-159`), (c) anchoring checkpoints externally for S1. Trade-off: changes the sealed format; needs the version tag above.
- **A2 — Signed journal export + third-party verification:** compose `verifyJournalChain` with a gateway RS256 signature over the final head (reusing the RoundReceipt pattern, `federatedRounds.ts:157-165`) and ship a standalone "evidence verifier" (pure shared-module bundle) so archived journals can be validated outside the app. Closes S1 properly.
- **A3 — Vocabulary snapshot tests:** freeze FLIGHT_COMMANDS / VOICE_COMMAND_PHRASES / SUPPORTED_FAULT_TYPES / FEDERATED_SUBSYSTEMS as checked-in JSON snapshots asserted by both sides' test suites — makes any vocabulary change a deliberate, reviewable diff (currently only internal invariants like "subset of FLIGHT_COMMANDS" are tested).
- **A4 — Scenario schema versioning:** `SCHEMA_VERSION: 2` constant + per-version migration functions for the D-28 legacy variant, so authored YAML can declare intent instead of the validator sniffing shape (`:144-146`).

## 4. NEW ADDITIONS (new shared contracts)

- **Telemetry bridge schema (Yamcs):** a `TelemetryFrame` contract (channel id, engineering value, quality flag, mission time, wall time) shared between a Yamcs ingest adapter and the journal mirror — `sampleChannels` already fixes a 5-channel debrief set (`missionJournal.ts:194-200`); a general contract would let the gateway journal arbitrary channels without schema drift.
- **XR session contracts:** `XrSeatPresence` (headset seat, handedness, session state) extending `MissionRole` in roomEvents.ts — the room layer's type-only design (roomEvents.ts:24-25) makes this a cheap additive union member.
- **Command result contract:** `CommandExecutionResult { commandName, accepted, reasonCode, appliedAtSeq }` — today the journal records the command (`JournalEvent.kind: 'command'`) but there is no shared shape for the *outcome*; the debrief cannot distinguish rejected-by-RBAC from applied-without-effect.
- **Fault catalog metadata:** extend faultNames.ts with per-fault severity/phase metadata (FOD-ADCS-02 already cross-references commands; the mapping lives in prose).

## 5. VERIFICATION & TESTING — coverage matrix

| Module | Server tests | Web tests | Gaps |
|---|---|---|---|
| missionJournal.ts | `src/server/tests/missionJournal.test.ts` (354 L; incl. interleave regression :236, tamper :211, teardown :290, param cap :317) | none (consumer only) | pure-JS SHA-256 fallback (`:111-147`) untested — plain-HTTP path never exercised; malformed/duplicate-seq journals untested; no web-side unit test |
| federatedRounds.ts | `federatedRounds.test.ts` (283 L) + `federatedRoundsDepth.test.ts` (178 L; determinism, median×4 cap, canonical digest) | `web/tests/unit/federatedRounds.test.ts` (140 L) | width-mismatch contributions untested (S5); RS256 receipt verification untested in shared scope |
| commandVocabulary.ts | `commandVocabularyDepth.test.ts` (103 L) | `commandVocabulary.test.ts` (70 L) + `voiceIO.test.ts` (272 L) + `commandConsoleLogic.test.ts` (574 L) | well covered; no snapshot freezing (A3) |
| scenarioSchema.ts | `scenarioSchemaDepth.test.ts` (131 L) | `scenarioPacksWeb.test.ts` (248 L) | D-28 legacy-variant validation appears untested in the depth suite (constants only); S8/S9 edge cases untested |
| faultNames.ts | `faultNamesDepth.test.ts` (102 L) | (consumer-side via faultRouting) | library-YAML alias resolution end-to-end untested |
| roomEvents.ts | type-only import (server.ts:44) | type-only (socketService.ts:29) | no tests possible/needed beyond compile-time; the *zod mirrors* are the testable surface |
| aarCanonicalization.ts | **none** | **none** | **zero dedicated tests on either side** — only exercised transitively through persistence/certificate tests. The module whose key order once caused an incident (header lines 4-12) is the least tested. |

Top testing gaps: (1) aarCanonicalization has no dedicated test on either side — highest-leverage fix, effort S; (2) pure-JS SHA-256 fallback never tested (fake `crypto.subtle=undefined` in a unit test); (3) malformed-journal (duplicate seq, non-finite seq, missing chainHead) cases untested; (4) D-28 legacy validator path untested in depth suite.

---

## Direct answers to the four assessment questions

1. **Can a malformed journal fork chain pass verification?** Yes — S1. An attacker who can edit both entries *and* `chainHead` can forge a fully self-consistent fork (unkeyed hash). A *lazy* fork (edited entries, stale head) is caught (`missionJournal.test.ts:211-234`). Additionally duplicate-seq journals skip structural validation (S3).
2. **Does aarCanonicalization handle NaN/Infinity/circular refs?** No — S4. NaN/Infinity silently hash as `null` (consistent across sides, so hashes still match, but broken data gets certified); circular refs throw uncaught.
3. **Does scenarioSchema validate deeply or only top-level?** Two-plus levels: required keys, id pattern, inject (+one level into `inject.parameters.intensity`, `:202-204`), every step (required fields, id uniqueness, phase enum, time-limit), criteria array. It does NOT validate criteria item shapes, code↔id suffix coupling (S8), or parameters depth (S9).
4. **Version-skew handling?** None explicit — no `schemaVersion` on journal or receipts; safety today is incidental (opaque-JSON hashing tolerates additive field changes; key-order/type changes break old verifiers, as ENH-10 proved). Fix is the version tag in §1.
