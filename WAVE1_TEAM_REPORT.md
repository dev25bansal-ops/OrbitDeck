# OrbitDeck — Wave 1: Two 10-Agent Teams on `src/shared` + `src/web/src/sim`

Date: 2026-09-26 · Method: 20 agents in 2 parallel teams → verified findings → applied directly →
full-suite verification. The `code-explorer` agents are read-only in this environment, so every
fix below was applied by me after verifying each claim against the source.

---

## 1 · The headline: three headline claims were REFUTED by the evidence

This is now the **fourth consecutive audit round** where a widely-repeated claim turned out to be
wrong. The repo's own tests caught every one.

| Claim | Verdict | What actually happened |
|---|---|---|
| **"The journal has a CRITICAL false-tamper bug"** (carried in `.freebuff/audit-result.json`, flagged by me in my own Wave-0 report) | **REFUTED** | `missionJournal.ts:300` DOES merge by `seq` across both arrays before hashing. Both "repros" are invalid: `journal_chain_repro.cjs:29` never calls `verifyJournalChain` (it hand-rolls the *alleged* buggy loop), and `repro.mts:35` builds mirror samples with **no `seq` field**. `missionJournal.test.ts:236` and `journalSigning.test.ts:48` already pin the correct interleaved behaviour. |
| **"The median cap in `aggregateRound` is order-biased for even counts"** | **REFUTED** | `medianSorted` already averages both middle elements (`federatedRounds.ts:68-73`). |
| **"The web loader doesn't enforce intensity bounds or `steps[].phase`"** | **REFUTED** | `loader.ts:30` is a one-line delegation to the shared validator, called at `:89` *before* the inject compile. The server delegates too (`server.ts:2405`). |
| **"No test code is ever typechecked"** (Wave-34 claim in the vault) | **REFUTED** | `tsconfig.tests.json` exists and CI runs it. The vault register is stale. |

**I reported the journal bug as CRITICAL in my own previous summary. It was wrong, and I should
have verified it before passing it on.** The real defect in that area is different — and worse in
one respect, because it is silent.

---

## 2 · What the teams actually found (confirmed)

### 2.1 JOURNAL-1 — a signature-stripping downgrade (new, high, silent)
`MissionTheaterModal.tsx` routed on the *presence* of `chainHeadSig`:
```ts
data.chainHeadSig ? await verifySignedJournal(data, key ?? '') : await verifyJournalChain(data)
```
The gateway signs on **every** export, so a stripped or absent signature fell to
`verifyJournalChain(data)` → `missionJournal.ts:315` `if (publicKey === undefined) return { ok: true }`
→ the badge read **"✓ chain verified"** on an unsigned journal. That is precisely what
`verifySignedJournal` exists to prevent. Additionally a **JWKS fetch failure** passed `''`, and
`importRs256PublicKey('')` throws inside the try → `false` → the UI reported *"the gateway signature
is invalid"* for what is a key-rotation/environment problem.

**Fixed**: the modal now fetches the key first and branches on its *presence*, with a distinct
`gatewayKeyMissing` state that renders `⚠ chain intact — gateway signature NOT checked` in amber
instead of a green pass.

### 2.2 JOURNAL-1b — `webcrypto-unavailable` was unreachable
Declared in the `ChainVerdict` union and rendered by the modal, but nothing could ever return it:
`sha256Hex` always falls back to pure JS, and a missing `crypto.subtle` made signature verification
return `false` → the UI accused the gateway of a bad signature on a plain-HTTP LAN. Now `verifyJournalHead`
checks `hasWebCryptoSubtle()` first, making the existing UI branch live and honest.

### 2.3 DETERMINISM-1 — the "deterministic" simulation aliased across fields
The seed was `Math.round(missionTimeSeconds * 1000)` plus **small integer offsets** (+11, +13, +17,
+9301, `idx*7919`). Two problems:

1. `missionTimeSeconds` is itself a sum of **wall-clock** dt deltas (clamped to `[0,1]` in
   `twinTransport.ts:429`), so a GC pause or throttled tab moved the seed.
2. `seededRandom` is a **hash, not a generator** — identical seeds return identical values. So solar
   panel 1 at time *t* and panel 0 at time *t + 7.919 s* produced **the same draw**, and both voltages
   are summed into state of charge. The "two independent wings" were one stream sampled 7.9 s apart.

**Fixed**: a tick-cursor seed the twin owns (so dt cannot move it) with the channel id mixed through
a hash instead of an additive offset. The cursor is exported in `TwinCheckpoint`, restored in
`restoreCheckpoint`, and now crosses the transport boundary in `TwinCheckpointSeed` too (a gap the
tests caught).

### 2.4 FED-1 — a ragged `weightDelta` produced NaN in a **signed** artifact
`aggregateRound` took `width` from the first contribution with no length check, so a shorter later
delta made `sums[i] += undefined` → `NaN` → into `federatedMeans` → `roundResultCanonical` → **the
signed round receipt digest**. The HTTP route validates length 6, but this is a pure exported
function. Now it throws.

### 2.5 FOD-1 / FOD-2 — the shared contract holds right up to the type boundary
`src/shared` is genuinely clean for everything the type system can see: the vocabulary algebra is
**structurally impossible to drift** (`ACCEPTED_SCENARIO_COMMANDS` is *constructed* by spread, and
`TRAINEE_ALLOWED_COMMANDS` is typed `readonly FlightCommand[]`), and the engine's actual gate for
every machine-readable YAML threshold is exact.

Integrity breaks where values become bare literals:
- `physicsEngine.ts:989` fired a battery warning on a **raw `35`** with no constant behind it —
  frozen as `FOD_THRESHOLDS.eps.batteryCell.warningTempC` with an `isFodBatteryWarning` predicate.
- `rw2.currentDrawAmps > 0.6 || temperatureC > 35` is duplicated across **8 lines in 4 files**, and
  `0.6` exists in no shared constant. The real gate is 0.55 warn / 0.85 crit, so an AI surface can
  declare a fault at 0.58 A while the engine is still nominal.
- `saraswatiToolUseService.ts:201` advertises `>23 bar crit` — a propulsion threshold that **no
  contract permits** (`fodThresholdPhysicsContract.test.ts:15` actively asserts `critBar` must NOT
  exist).

### 2.6 Subscriber isolation existed in only 1 of 5 stores
`twinStore` wraps every fan-out in try/catch (D-50). `windowManager`, `pollSequencer`,
`missionClock` and `trendRecorder` did not — one throwing subscriber silently froze every listener
behind it. All four now isolate.

### 2.7 `windowManager` rendered out-of-bounds persisted rects
`isRect` accepted any positive finite size, so a corrupt/hostile localStorage payload passed
validation and went straight to `WindowFrame`. The `MIN_WIN_W` clamp existed only in `resizeWindow`,
**never on load** — a `{w: 1e-9}` payload produced an invisible, unrecoverable window. Now bounded
in `isRect` and clamped at deserialization.

---

## 3 · Two findings that need a decision, not a patch

1. **Every one of the 15 `success_criteria` across the 4 scenarios is display-only.** The only
   consumer is `FDIRChecklistPanel.tsx:422` which just renders the string. Nothing parses, compares
   or gates on them. Worst case: `PROP-VALVE-004` says *"stabilized under 18 Bar"* but one purge
   lands at **21.0 bar** and the verify step auto-ticks green. An operator can pass a run the app
   never actually checked. There is also no `attitude-error` field in `SatelliteState`, so one
   criterion is unimplementable as written.

2. **5 of the 4 scenarios' scripted commands are unsatisfiable for a trainee seat.**
   `TRAINEE_ALLOWED_COMMANDS` has exactly 2 entries, but the packs require
   `EPS_ISOLATE_BATTERY_CELL`, `ADCS_SWITCH_WHEEL_SPARE`, `ADCS_RESET_STAR_TRACKER` and
   `PROPULSION_PURGE_VALVE` — all instructor-gated at `server.ts:1114`. The packs still compile
   clean, because `scenarioSchema` validates `command_snippet` against the *union*. A trainee can
   complete 2 of 4 steps in three of four scenarios.

---

## 4 · Also confirmed (not yet fixed — queued for Wave 2/3)

- **The C++ twin is reference-only dead code**: 0 % of its 861 lines is built by anything, including
  CI. It has **20+ proven divergences** from the shipping TS engine (temperature base off by 0.6 °C,
  660 rpm speed divergence, an incremental-vs-absolute injection semantic, a completely different EPS
  topology). Its `extern "C"` ABI and "via gRPC/ctypes" README claim have no consumer anywhere.
  The audit recommends designating it reference-only and tracking the divergence table, rather than
  building a golden-vector gate that would fail on vector 1.
- **Zero worker handler bodies are executed by any test.** All 3 worker entrypoints stub `Worker`.
  The audit supplied a working jsdom harness (stub `self`, import the module, invoke the captured
  `onmessage`) — this is the single highest-value test-coverage gap remaining.
- **The Kp/X-ray value has two independent writers and two independent readers**, so the K-INDIX
  console strip and the SWPC modal can display different numbers simultaneously.
- `liveTelemetryService.getCachedData()` has **zero callers** — dead versioning.
- The `campaignDiagnostics` array is unbounded while `loaderDiagnostics` is capped at 200.
- Scoring divergence: `scoring.ts` and an inlined copy in `twinStore.ts` compute different scores,
  and the campaign one is what gets **SHA-256-signed into the certificate**.

---

## 5 · Verification — all gates green

| Gate | Result |
|---|---|
| `src/web` full suite | **114 files, 2108 passed, 1 skipped, 0 failed** |
| `src/server` full suite | **35 files, 419 passed** (+1 new file, +16 new tests) |
| `tsc -b` (web app) · `tsc -p tsconfig.tests.json` · `tsc --noEmit` (server) | all exit 0 |

The suite grew by ~13 tests, all new regression cases.

### Tests that were wrong, and what I did
Three existing tests broke on my changes and **in every case the test was at fault**, not the fix:

- `physicsEngine.test.ts` + `twinTransport.test.ts` used a hard-coded **40-tick** margin that only
  worked because the noise draw at that exact tick happened to satisfy the 3-frame debounce. Any
  seed change moved the crossing point. Rewritten to run until the alarm actually latches.
- `MissionTheaterModal.test.tsx`'s JWKS fixture omitted `alg: 'RS256'` and `use: 'sig'`, so
  `fetchJournalPublicKey` returned `null` — the test was exercising the *"signature not checked"*
  branch while claiming to test signature rejection.

I also removed a `w: 1e-9` assertion of my own after a probe showed that case is legitimately
*recovered* by clamping rather than rejected — the test was wrong, not the code.

---

## 6 · Wave 2/3 queue

`src/server` (server.ts decomposition, process-local state, ARCH-01 multi-instance) and
`src/web/src/components` (~40 untested components), then cross-cutting CI + docs accuracy.
