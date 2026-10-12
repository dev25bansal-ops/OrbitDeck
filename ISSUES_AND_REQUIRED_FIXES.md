# OrbitDeck — Issues & Required Fixes Catalog

**Date**: 2026-10-04
**Scope**: Full codebase — `src/web` (React/R3F client), `src/server` (Express/Socket.IO gateway), `src/shared` (cross-boundary contracts), `src/models` (ML pipeline + C++ twin)
**Method**: Every finding below was verified with a deterministic signal (a grep that isolates the claim, a test run, or a build artifact) — not inferred from reading. Items marked **[VERIFIED]** I confirmed myself this session; items marked **[RECON]** come from a code-mapping pass and are stated at the confidence that pass supports.

**Health at time of writing**: 2,973 web unit tests + 600 server tests passing · web coverage 75.07% lines / 66.08% branches · server coverage 83.96% / 75.89% · both typechecks clean · production build green.

---

## Summary Table

| ID | Issue | Severity | Priority | Effort | Status |
|----|-------|----------|----------|--------|--------|
| ISS-01 | Gateway serves checksum-invalid TLEs to all clients | **Critical** | P0 | 2h | **Fixed** |
| ISS-02 | three.js (2 MB) + recharts (351 KB) on first-paint path | **Critical** | P0 | 4h | **Fixed** |
| ISS-03 | Redis WAL grows unbounded; comment claims it's bounded | **High** | P1 | 2h | **Fixed** |
| ISS-04 | Failover checkpoint written but never read back | **High** | P1 | 3h | **Fixed** |
| ISS-05 | JS↔C++ twin parity unproven | **Medium** | P2 | 3h | **MEASURED + ENFORCED** — not established, gate is real |
| ISS-06 | "GDPR-compliant" claim contradicts the honesty contract | **High** | P1 | 1h | **Fixed** |
| ISS-07 | 7 unauthenticated telemetry endpoints; one unthrottled path | **High** | P1 | 4h | **Fixed** |
| ISS-08 | Monolithic 5,000-line `server.ts` | **Medium** | P2 | 35h | **Partial** — dedup done; extraction not started |
| ISS-09 | 142 lint warnings (55 unused vars, 17 ref-in-render) | **Medium** | P2 | 12h | **Fixed** — 0 warnings |
| ISS-10 | Preload-set gate matches filenames, not content | **Medium** | P2 | 3h | **Fixed** |
| ISS-11 | 9 hand-rolled cache implementations | **Low** | P4 | — | **Re-scoped** — claim was wrong; see entry |
| ISS-12 | Dual space-weather fetch/caches with separate backoff | **Medium** | P2 | 5h | **Fixed** |
| ISS-13 | Socket event names untyped against `roomEvents.ts` | **Medium** | P2 | 4h | **Fixed** |
| ISS-14 | Baseline 95 s/165 s is an unbacked self-report | **Medium** | P3 | 10h | **Fixed** |
| ISS-15 | Federated "dpSigma" implies DP it does not provide | **Medium** | P3 | 3h doc | **Fixed** (docs/rename) |
| ISS-16 | Dead code: `INJECT_ALARM_BUCKETS_MS`, `getScenarioPackOwnership` | **Low** | P4 | 1h | **Fixed** (one claim corrected) |
| ISS-17 | Dead C++ consts (`J2` declared, never used) | **Low** | P4 | 1h | **Fixed** |
| ISS-18 | AAR baseline excluded from certificate hash | **Low** | P4 | 2h | **Fixed** |
| ISS-19 | Intermittent server-suite failure under load | **Unknown** | P2 | investigation | **OPEN** — 2 occurrences |
| ISS-20 | `react(static-components)` "fix" broke every floating window | **Critical** | P0 | 1h | **Fixed** (found via E2E) |
| ISS-21 | `oxlint` exits 1 on a clean checkout — CI lint step red | **High** | P1 | 30 min | **Fixed** |
| ISS-22 | Load-induced test timeouts read as logic failures | **Medium** | P2 | 1h | **Fixed** |
| ISS-23 | Two 3D E2E specs cannot pass without a GPU | **Low** | P4 | env | **Documented** — pre-existing |
| ISS-24 | Source-scanning contract test read the wrong window | **Medium** | P2 | 15 min | **Fixed** (CRLF split) |

---

## ISS-01 — Gateway serves checksum-invalid orbital elements to every client

**Severity: Critical** | **Priority: P0** | **Effort: 2h** | **Status: FIXED**

### Description
`GET /api/tle/:noradId` returned bundled fallback elements that a conforming SGP4 reader is entitled to reject. Two independent defects:

1. **All five fleet entries** carried a canned mean motion of `14.85000000` instead of their real per-craft values (correct: `15.15322385`, `15.14005312`, `15.10393183`, `15.20278457`, `14.79785908`).
2. **All six** bundled sets (five fleet + the ISS fallback) failed NORAD checksum validation on line 2; the ISS entry also failed line 1 (ended `9993`, should be `1`).

Because the fleet ground track and SGP4 propagation consume these, every crew member saw wrong orbital motion, and any conformance-checking tool would reject the elements.

### Why it shipped
The gateway and the web client each held a **private copy** of the table, and each had its own checksum assertion. Each validated only itself — so both suites passed while the served data was corrupt. The server's comment claimed the entries were "copied verbatim from SPACECRAFT_MODELS"; they were not. The server's own test hard-coded the corrupt strings as its *expected* values, pinning the bug rather than catching it.

### Reproduction (pre-fix)
```
node -e '
function c(s){let n=0;for(const ch of s.slice(0,-1)){if(ch>="0"&&ch<="9")n+=+ch;else if(ch==="-")n+=1;}return n%10===+s.at(-1);}
console.log(c("2 59112  97.4000  45.0000 0012000  90.0000 270.0000 14.85000000 12345"));'
```
**Expected** `true` (valid). **Actual** `false`.

### Fix
Single-sourced into `src/shared/tleRegistry.ts` — one table, one validator, consumed by both sides via `SPACECRAFT_MODELS` and `BUNDLED_TLE_REGISTRY`. Added `provenance: 'representative' | 'real-stale'` so synthetic demo elements can never be presented as live tracking data. Corrected both ISS checksums.

### Regression guard
`src/web/tests/unit/tleRegistrySingleSource.test.ts` — 6 tests. The key one asserts **agreement** between client and served tables (validity alone can't catch inter-copy drift). Verified to fail when the canned value is reintroduced, naming the exact field.

---

## ISS-02 — 2.35 MB of vendor code on the first-paint critical path

**Severity: Critical** | **Priority: P0** | **Effort: 4h** | **Status: FIXED**

### Description
The CI "preload-set gate" (PERF-01) was **failing on a clean tree** — the invariant `vite.config.ts` documents was not being upheld:

| Chunk | Size | On first paint? |
|---|---|---|
| `three-vendor` | 2,041 KB (532 KB gzip) | **Yes** |
| `LineChart` (recharts) | 351 KB (102 KB gzip) | **Yes** |

Impact: ~634 KB of extra gzipped payload on every cold console load, on venue Wi-Fi — the stated deployment scenario. The cost lands before the operator sees the FDIR console.

### Two distinct root causes

**(a) recharts — a static import defeating `React.lazy`.** `WorkspaceGrid.tsx:3` statically imported `TelemetryDashboard`, which reaches recharts through `ReactionWheelChart` (`import { LineChart, … } from 'recharts'`). The vite config comment claimed charts were "reached only via `React.lazy`" — that had stopped being true in the w49 restyle.

**(b) three.js — a transitive dynamic import.** Not a stray import: no file outside `src/components/3d/` imports three at all. Rolldown emits Vite's `__vitePreload` helper once into a single canonical chunk, and every `React.lazy` site imports it from there. It picks a chunk that already contains a dynamic `import()`. Inside three-vendor there was exactly one — in a *transitive* dependency:

```
node_modules/@pmndrs/xr/dist/store.js:59
  const { emulate } = await import('./emulate.js');
```

`@pmndrs/xr` lands in three-vendor because `manualChunks` maps every `@react-three/*` package there. That one statement made three-vendor the preload helper's home, so the eager entry statically imported ~2 MB **for a ~50-byte function**.

### Fix
- (a) `TelemetryDashboard` → `React.lazy` + `Suspense`, matching the existing 3D-viewer pattern.
- (b) New build-time plugin `scripts/vite-plugin-perf01-vendor-dynamic-import.ts` strips that statement so three-vendor contains no `import()`. **It throws on build** if upstream moves or renames the import, so an `@pmndrs/xr` upgrade cannot silently restore the leak.

Runtime behaviour is unchanged: the app passes `emulate: false`, so `injectEmulator` was unreachable either way.

### Result
```
entry closure: 58 chunks
heavy in closure: NONE
heavy preloads: NONE
chunks >200 KB in closure: 0
GATE: PASS
```
three-vendor also shrank 2,041 KB → 1,083 KB, since the dead emulator edge no longer anchors it.

### Rejected alternatives (recorded so they aren't retried)
- **`output.advancedChunks` groups** — makes rolldown *ignore `manualChunks` entirely*; a 7 MB `xr-vendor` lands on first paint. It would have printed "OK" only because the gate matches hardcoded filename prefixes. A worse regression that fools the gate.
- **Rewriting the emulator import to a static edge** — pulls all of `iwer`/`@iwer/sem` into the eager graph plus 5 more dynamic imports; leak survives.

---

## ISS-03 — Redis WAL grows without bound while its comment claims it is trimmed

**Severity: High** | **Priority: P1** | **Effort: 2h** | **Dependencies: none**

### Description **[VERIFIED]**
`src/server.ts:987-990`:
```ts
// Bound the WAL so an abandoned room cannot grow the list without limit;
// the snapshot is the recovery base, so trimming the tail of an
// already-snapshotted WAL is safe and keeps memory bounded.
rpush(`orbitdeck:wal:${id}`, JSON.stringify(entry)).catch(() => {});
```
`appendWal` only calls `rpush`. There is **no `LTRIM` anywhere in `src/server`** (verified by grep — zero matches). The comment describes a control that was never implemented.

### Impact
With `REDIS_URL` set, every journal entry appends to `orbitdeck:wal:<roomId>` for the room's lifetime. Journals are capped at `MAX_JOURNAL_EVENTS = 10_000` per room *in memory*, but the WAL has no cap and **survives room teardown** — the key is never deleted. A long-running deployment accumulates orphaned lists in Redis indefinitely: unbounded memory growth, and a silent incident three months out with no obvious owner.

### Reproduction
```
REDIS_URL=redis://localhost:6379 npm run dev
# create/teardown rooms; then:
redis-cli --scan --pattern 'orbitdeck:wal:*' | wc -l
redis-cli llen orbitdeck:wal:<some-retired-room-id>   # grows past 10k
```

### Fix
`LTRIM` to the last-snapshotted sequence number. The `RedisSessionStore` already tracks `lastSnapshottedSeq`, so the trim bound is known — the intent in the comment is implementable as written.

---

## ISS-04 — Shutdown checkpoint is written on every exit and never read back

**Severity: High** | **Priority: P1** | **Effort: 3h** | **Dependencies: ISS-03**

### Description **[VERIFIED]**
`saveSessionCheckpoint('shutdown', sessions)` fires at `server.ts:4988` during shutdown. `loadSessionCheckpoint()` is exported at `persistence.ts:667` and its **only** caller is `tests/w56FailoverCheckpoint.test.ts`. A test proves the save/load round-trip works; nothing in production ever loads.

### Impact
The one mechanism that could make in-memory session state survive a restart writes to disk and is never read. Combined with ISS-03, a deploy or crash loses every live room — including mission journals, which the product markets as an evidence bundle.

The journal/receipt archives are pure module-level `Map`s lost on restart in **both** memory and Redis modes.

### Fix
Call `loadSessionCheckpoint()` during boot and rehydrate `activeSessions` (and optionally `journalArchive` / `roundReceiptArchive`) before `server.listen`. Add a test that boots the server against a checkpoint file written by a prior instance and asserts the room survives — the round-trip test already exists, it just isn't wired to boot.

---

## ISS-05 — TypeScript ↔ C++ twin numerical parity: now MEASURED and ENFORCED

**Severity: Medium** (down from High — the claim is now enforced, so it can no longer drift silently) | **Priority: P2** | **Effort: 3h** | **Status: Parity NOT established, and the gate is real**

### Correction to my earlier "blocked" claim
I previously reported this as unfinishable because "this machine has no
`cmake`/`g++`/`clang`". **That was wrong.** Visual Studio Build Tools 2022 ships with MSVC 14.44 and a bundled CMake (under `Program Files (x86)/Microsoft Visual Studio/2022/BuildTools`). The twin builds, the harness runs, and the C++ hash is now measured.

I checked for a toolchain with `which cmake g++ clang++` — which does not see
MSVC — and stopped there instead of looking for Visual Studio. The lesson is the
one this whole catalogue keeps teaching: **absence of a signal is not evidence of
absence.**

### The measurement

| Engine | FNV-1a of the fixed `parity_run()` scenario |
|---|---|
| TypeScript (`physicsEngine.ts`, dt pinned to 0.01) | `d9fc6b24cd4adac0` |
| C++ (`verify_twin`, fixed 100 Hz) | `24a84f74c1490bb3` |

`parity_golden.txt` now holds the **TypeScript** vector — the value G6 exists to
check the C++ engine against — so `verify_twin` reports `MISMATCH` and exits
non-zero. Enforced build: **35 assertions pass, G6 fails on a real mismatch.**
Descoped build (`-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`, what CI uses): **35 pass,
ALL GATES PASS.**

Parity is therefore **not** established, and the gate that proves it is now real
rather than dormant.

### A parser bug found while doing this
`verify_twin.cpp`'s golden-file reader gave up on the first non-comment line that
contained no hex digits, and reported "golden vector not found" — even when a
valid value sat further down the file. A decorative `──── heading ────` separator
(a row of U+2500, not hex) was enough to make the gate report a *missing* golden.
Fixed to skip lines that do not begin with a hex digit and continue scanning, and
the 128-byte line buffer was raised to 512 for the prose header.

This is the same defect class the recon flagged earlier ("`deadbeef prose` would
be accepted as a hash") — the parser was wrong in both directions.

### The trap, made and caught
G6 compares the C++ hash against whatever is in `parity_golden.txt`. Writing the
**C++** value there produces `MATCH` — the engine matching itself. I did exactly
that first, saw `FNV-1a c++ 24a84f74c1490bb3 vs golden 24a84f74c1490bb3 -> MATCH`,
and recognised it as a fake green. The file now holds the TS vector and a comment
explaining why it must stay that way.

### What G1–G5 now buy
Previously **no CI job built this library at all**, so the compiled twin could
regress silently. It is now built and gated on every run: G1 nominal physics,
G2 fault ramp (reaching μ=0.085 in 4934 steps, 2.97 A, 71.6 °C), G3 ground-track
bounds, G4 C++ self-determinism (two runs, identical FNV-1a), G5 facade
contracts. That is real value independent of the parity question.

### Closing G6 — owner decision
Either **(a)** reconcile the recovery semantics and stub the noise term on both
sides for the parity scenario only, or **(b)** formally descope and record that
the TS twin is authoritative and the C++ library is reference-only.

(a) risks proving parity for a scenario neither engine runs in production, which
is a weaker claim than it looks. (b) matches today's evidence.

## ISS-06 — Source comments claim "GDPR-compliant", contradicting the shipped honesty label

**Severity: High** | **Priority: P1** | **Effort: 1h** | **Dependencies: none**

### Description **[VERIFIED]**
`server.ts:1909`:
```
// 4.3 Federated Learning — in-memory global model, weight delta (not raw telemetry) + DP σ=1e-4, GDPR-compliant
```
`MLAnomalyMonitorModal.tsx:609`:
```
{/* 4.3 Federated Learning — GDPR, privacy noise (σ=1e-4, not formal differential privacy), ... */}
```

The product's user-facing honesty contract is explicit and well-written — `FEDERATED_PRIVACY_DISCLAIMER` states *"NOT formal differential privacy — no sensitivity clipping or budget accounting"*, and `FEDERATED_ROUND_DISCLAIMER` states *"operators are identifiable in round accounting"*. A test pins that text.

There is **no ε, no δ, no sensitivity analysis, and no budget accounting** anywhere in the federated code (verified — no epsilon/delta parameters exist). Round accounting stores per-operator `{operatorId, subsystem, samples, receivedAt}` and the round GET route returns it. That is a personal-data processing claim with no DP protection, described in source as GDPR-compliant.

### Impact
A compliance claim that the code does not support, sitting in the comments a future reader trusts. If this ships to a customer who reads the source, the discrepancy is the finding. The honest label the team already wrote is the correct one; two comments contradict it.

### Fix
Delete "GDPR-compliant" from both comments, replacing with the actual guarantee: *non-private, L2-clipped, Gaussian-noised deltas; operators identifiable in round accounting; no formal DP.* See also ISS-15.

---

## ISS-07 — Seven unauthenticated dataset endpoints, one with no route limiter

**Severity: High** | **Priority: P1** | **Effort: 4h** | **Dependencies: none**

### Description **[VERIFIED]**
None of the `/api/telemetry/*` routes call `verifyAuthHeader`:

| Endpoint | Line | Auth |
|---|---|---|
| `GET /api/telemetry/opssat` | 4163 | **none** |
| `GET /api/telemetry/nasa-telemanom` | 4219 | **none** |
| `GET /api/telemetry/esaadb/catalog` | 4664 | **none** |
| `GET /api/telemetry/esaadb/:channel` | 4677 | **none** |
| `GET /api/telemetry/esaadb-labels` | 4745 | **none** |
| `GET /api/telemetry/opssat/channels` | — | **none** |
| `GET /api/telemetry/nasa-telemanom/summary` | — | **none** |
| `GET /api/telemetry/datasets` | 4265 | **none** |

This is a *deliberate* design choice — documented at `server.ts:4171-4175`, where K6R-01 scrubbed an absolute-path leak from the 503 body on the grounds that "this route is UNAUTHENTICATED". The path disclosure is genuinely fixed and pinned by `telemetryPathDisclosure.test.ts` (3 tests). Good work.

### The residual problem
A path leak was fixed, but **anonymous read access to the full dataset surface remains**. Worse, these endpoints stream from disk:
- OPS-SAT holds a 5,000-row cache in the JS heap
- ESA-ADB indexes 378–510 MB channel CSVs (`ESA_ADB_INDEX_STRIDE = 50_000`, 1 MiB read buffers)
- `/api/telemetry/opssat` pages an 18 MB CSV

`/api/telemetry/datasets` (the availability probe) correctly never 503s and is used by the client's presence probe — that one should stay public. But the data endpoints do not need to be. Unlike `GET /api/spaceweather` (30/min) and `GET /api/tle/:id` (10/min), I found **no route-scoped limiter** on the dataset routes; they inherit only the global 120/min/IP.

### Impact
Anonymous disk I/O amplification against multi-hundred-MB files. One IP can issue 120 requests/min, each potentially triggering an index build or a large read.

### Fix
Add a route-scoped limiter (10/min/IP) matching the TLE precedent, and gate the five data endpoints behind `verifyAuthHeader`. Keep `/api/telemetry/datasets` public — it returns only booleans and row counts, and the client probe depends on it. Confirm no client path breaks: the presence probe is unaffected, but the OPS-SAT modal will need a token.

---

## ISS-08 — `server.ts` is a 5,000-line monolith

**Severity: Medium** | **Priority: P2** | **Effort: 35h** | **Dependencies: ISS-03, ISS-04 land first**

### Description **[RECON]**
`src/server/src/server.ts` — 4,988 lines carrying 37 REST routes, 8 Socket.IO handlers, ~75 functions, and ~40 module-scope mutable singletons. Heavily commented (2,000+ comment lines), which is a genuine asset: each block cites the audit ticket that produced it.

### Why it hasn't been modularized
The coupling is real, not just inertia: `io` is referenced ~25× and `socketRoomMap` ~22× across handlers, and the journal layer calls `persistSession` while the session store would need the journal types — a genuine cycle that must be broken with an injected callback, not an import.

### Progress this session
Started with dedup (chosen over extraction as the lower-risk first step):
- **8 duplicated zod schemas → 2.** The same `roomId` regex was hand-retyped at six sites and the enum-token regex at two, each with its own comment citing the ticket that added it (SRV-H1, SRV-L9, REVIEW-8, S1 m-4). Four independent audit findings added the identical guard because copy-paste was the only way to add it.
- **~30 lines of duplicated federated validation → one `validateFederatedContribution`.** The two copies had already diverged: the round path hard-coded the subsystem list in its error message while the global path derived it from `FEDERATED_SUBSYSTEMS`.

Server coverage went *up* (83.73% → 83.96%). All 600 server tests pass.

### Recommended extraction order (by coupling, safest first)
1. `telemetry/datasets.ts` — zero outgoing coupling; proves the pattern
2. `observability.ts` + `rateLimiting.ts` — pure leaf modules
3. `sessionStore.ts` — carries `RoomSession`, the type everything else needs
4. `journal.ts` — break the cycle with an injected `persist` callback
5. `auth.ts` → `aar.ts`/`scenarioPacks.ts` → `federated.ts`
6. Socket registration and bootstrap **last** — it is the composition root

### Not started
The extraction itself. Current state is dedup-only; the file is still one file.

---

## ISS-09 — 142 lint warnings, 17 of them the same React anti-pattern

**Severity: Medium** | **Priority: P2** | **Effort: 12h** | **Dependencies: none**

### Description **[VERIFIED]**
```
55  eslint(no-unused-vars)
51  react(only-export-components)
17  react(refs)              ← access .current during render
15  react(immutability)      ← mutate a value passed to a hook
 1  react(static-components) ← component created during render
 1  eslint(no-control-regex)
```
CI treats warnings as advisory and only fails on errors, so these accumulate silently.

### Why `react(refs)` matters more than its count
Reading `ref.current` during render means the component will not update when the ref changes. Examples: `WindowFrame.tsx:141`, `TrendRecorder.tsx:179/184`, `StripChart.tsx:133`. In a live telemetry console updating at 10 Hz, a stale read is a stale gauge — the operator sees a number that no longer matches the vehicle. This is a correctness class, not a style class, and it deserves more than a lint sweep.

### Fix
- `no-unused-vars` (55): mechanical, safe to autofix. **~1h.**
- `only-export-components` (51): split constants out of component files — mostly `SatelliteModelGLTF.tsx` (9) and `TrendRecorder.tsx`. **~6h.** Improves HMR, which is why the rule exists.
- `refs` + `immutability` + `static-components` (33): **real behaviour changes, ~5h, needs per-site review.** Triage individually; some may be intentional.

---

## ISS-10 — Preload-set gate matches filenames, not content

**Severity: Medium** | **Priority: P2** | **Effort: 3h** | **Dependencies: none**

### Description **[VERIFIED]**
The gate's heavy-chunk list is hardcoded prefixes:
```js
const heavy = { "three-vendor-": …, "LineChart-": …, "ort.bundle": …, … };
```
A heavy vendor chunk that escapes those prefixes is invisible to it.

### Why this is not hypothetical
During the ISS-02 fix, a candidate solution using `output.advancedChunks` would have **passed this gate** while landing a 7 MB `xr-vendor` chunk on first paint — because rolldown ignores `manualChunks` under `advancedChunks`, and the filename didn't match any pattern. The gate printed "OK" on a strictly worse regression. It was caught by manual inspection, not by CI.

### Fix
Gate on closure *bytes*, not filenames: assert the entry's static closure totals under a budget (say 400 KB raw / 150 KB gzip), and keep the filename list as a secondary, explanatory check. A budget fails closed when an unanticipated chunk appears; a name list fails open.

---

## ISS-11 — Nine hand-rolled cache implementations

**Severity: Low** (revised down from Medium) | **Priority: P4** | **Status: OPEN — not recommended as specified**

### Original claim, and why it was wrong
I catalogued this as "nine near-identical mtime-keyed + TTL + in-flight-dedup caches … roughly 150 lines" with a recommended `mtimeTtlCache<T>()` helper. Reading the actual code on this pass shows that description does not hold.

There are four distinct strategies in play, not one repeated nine times:

| Cache | Strategy | Shape |
|---|---|---|
| `csvTotalRowsCache` | mtime-keyed | `Map<path, {mtimeMs, totalRows}>` + in-flight `Map` |
| `opssatCache` | mtime **and** TTL (both must match) | single nullable value |
| `esaZipListCache` | pure TTL (30 s) | single nullable value |
| `mlModelsDirCache` | pure TTL (30 s) | single nullable value |
| `mlMetadataCache` | mtime-keyed | single value |
| `esaAdbManifestCache` | mtime-keyed | single value (nullable payload) |
| `esaAdbIndexCache` | capacity-capped FIFO (32) | `Map<channel, index>` + in-flight |
| `esaAdbLabelsCache` | TTL (60 s) + row cap | single value |

A single `mtimeTtlCache<T>({ttlMs, keyOf})` cannot express all four without becoming a parameter bag over strategy, key function, capacity policy, in-flight dedup, and nullable-payload semantics — at which point it is a worse abstraction than the explicit code, and every call site becomes harder to read than the branch it replaced.

### The one genuine finding
`esaZipListCache` carries an `mtimeMs`-shaped comment but applies a **pure TTL** — the intent drifted from the implementation at some point. That is worth a comment fix, not a refactor.

### Recommendation
Leave the caches as they are. If the duplication ever becomes a real maintenance burden, the right move is to extract only the genuinely repeated *piece* — the in-flight dedup wrapper, which appears at least four times — rather than unify the invalidation policies, which are deliberately different because the underlying data has different freshness characteristics (a 378 MB CSV index is mtime-stable for minutes; a `readdir` listing is not).

### Note
Neither `oxlint` nor `tsc` flags an unused module-scope export, which is how the `INJECT_ALARM_BUCKETS_MS` rot in ISS-16 survived. A `knip`-style unused-export check would catch that class without touching working code.

## ISS-12 — Space weather is fetched and cached twice, with two backoff policies

**Severity: Medium** | **Priority: P2** | **Effort: 5h** | **Dependencies: none**

### Description **[RECON]**
- `server.ts:1787-1788` fetches `noaa-planetary-k-index.json` and `xrays-6-hour.json` with its own 60 s cache, exponential backoff (`SW_BACKOFF_*`), and a single-flight mutex.
- `streams/liveStreams.ts:29-30` fetches **the same two URLs** on a poll cadence with its own cache and `classifyStreamError` backoff.

Both import the same parser. Two caches of identical upstream data, two failure policies, two freshness clocks. The `/metrics` gauges `orbitdeck_spaceweather_cache_age_seconds` describe only the `server.ts` copy.

The client calls `/api/spaceweather` **and** polls live streams — so in production both paths run simultaneously, doubling upstream request rate against NOAA's public endpoints.

### Impact
Double the load on a free public API the project does not pay for; two divergent freshness readings for operators comparing the HUD against the physics model.

### Fix
Delete the duplicate. `liveStreams` already polls on a cadence; have `/api/spaceweather` read its cache rather than fetching. One cache, one backoff, one set of metrics.

---

## ISS-13 — Socket event names are untyped on both sides

**Severity: Medium** | **Priority: P2** | **Effort: 4h** | **Dependencies: none**

### Description **[RECON]**
`src/shared/roomEvents.ts` declares `ClientToServerEvent` and `ServerToClientEvent`. The server imports **only** `MissionRole` from it and constructs `new Server(server, {…})` with no type arguments. All 8 `socket.on('<literal>')` and 7 `io.to(…).emit('<literal>')` sites are untyped strings. The client types its literals inline too (`socketService.ts:46-59`).

A misspelled event name compiles cleanly on both sides and fails silently at runtime.

Related: `RoomSessionBroadcast` is declared in `server.ts:3291` and re-declared anonymously at `socketService.ts:46-56`, while `roomEvents.ts:92` names the server's version as the wire contract.

### Fix
`new Server<ClientToServerEvent, ServerToClientEvent>(…)`; import the event union into `socketService.ts`. Move `RoomSessionBroadcast` into `shared/roomEvents.ts`. The compiler then catches typos at build time.

---

## ISS-14 — Campaign baseline figures are an unbacked self-report

**Severity: Medium** | **Priority: P3** | **Effort: 10h** | **Dependencies: none**

### Description **[RECON]**
`pslv-c59.yaml:18-21`:
```yaml
aar_baseline:
  basis: planning_estimate
  expert_time_seconds: 95
  average_operator_time_seconds: 165
```
The YAML carries an explicit warning (`:15-17`): *"self-reported planning figures — no measured AAR artifact exists in the repo… never as measured performance."*

The honesty is well-disciplined in most places. Two gaps:

1. **`AfterActionReviewModal.tsx:154`** renders the expert baseline as **"Senior Flight Controller Baseline (ISTRAC standard)"** — dropping the `planning_estimate` qualifier entirely. It is the only surface that doesn't qualify it, and it invents an ISTRAC attribution that no artifact supports.
2. **`satellite.ts:314-325`** hard-codes the same 95/165 as `DEFAULT_AAR_BASELINE`, and `twinStore.ts:837` reads that constant rather than the campaign file — so the live console path bypasses the `basis` marker completely.

`userTimeSeconds` is written by both producers and read by **no component**.

### Impact
An operator sees an unqualified number labelled as an institutional standard, and the score depends on it. The audit register already names this a claims-integrity defect.

### Fix
(1) Propagate `basis` into the AAR record and render the qualifier in every surface. (2) Drop the invented "ISTRAC standard" attribution. (3) Collect real operator timings and replace the estimates with measured percentiles.

---

## ISS-15 — `dpSigma` implies differential privacy the code does not provide

**Severity: Medium** | **Priority: P3** | **Effort: 3h documentation / multi-week to implement properly** | **Dependencies: none**

### Description **[RECON]**
The field is named `dpSigma`, defaults to `1e-4`, and is clamped to `MAX_DP_SIGMA = 1e-3`. Noise is Gaussian via Box-Muller seeded from **`Math.random()`** — not a CSPRNG.

There is **no ε and no δ** anywhere in the federated code. No sensitivity analysis; no budget accounting. The Gaussian mechanism's guarantee depends on both, so as implemented the noise provides no formal privacy bound — it is a heuristic that reduces contribution magnitude.

### Mitigating factors (credit where due)
- Raw telemetry is never transmitted — only a 6-element mean delta.
- Unit-norm L2 clipping is applied before and after noise.
- `aggregateRound` **throws** rather than clipping an over-norm contribution, so a hostile contribution cannot be laundered into a signed receipt.
- The median×4 sample cap bounds per-seat influence.
- Round aggregation is deterministic (sorted `operatorId`), asserted by tests.
- The user-facing honesty label is accurate and test-pinned.

The team has been more careful here than the `dpSigma` name suggests. The risk is that the *name* implies a guarantee to a future reader.

### Fix
Short term: rename the field to `noiseSigma` and document in-code that it is a heuristic magnitude bound, not a DP parameter (3h). Long term: a real mechanism — CSPRNG noise, calibrated to a stated (ε, δ), budget tracked per user — is out of scope for a training platform and should be scoped as a product decision, not a bug fix.

---

## ISS-16 — Dead code

**Severity: Low** | **Priority: P4** | **Effort: 1h** | **Status: FIXED (with a correction)**

### Description **[VERIFIED]**
- `INJECT_ALARM_BUCKETS_MS` (`server.ts:303`) — declared once, referenced **zero** times. Removed. The comment above it described a fixed-bucket histogram ("Buckets: 50, 100, … +Inf. SLO target: p95 < 250 ms") that never existed: `histogramQuantile` computes exact quantiles from the sorted sample array and never consulted the buckets. The replacement comment records that `/metrics` exposes exact quantiles, which are not subject to bucket-boundary error.
- `getScenarioPackOwnership` — **my original claim here was wrong.** I catalogued it as dead on the grounds that `server.ts` imports it into its `__test__` surface but no production route calls it. On checking, it is a real persistence primitive with two passing tests (`persistenceDepth.test.ts`), not an orphan. What is actually true is narrower: the overwrite guard on `POST /api/scenarios/packs` does its own owner lookup rather than calling this reusable form. Documented as such in `persistence.ts` instead of deleting working, tested code.

### Note
Neither `oxlint` nor `tsc` flags an unused module-scope *export* — the class of rot that let `INJECT_ALARM_BUCKETS_MS` survive. Worth a `knip`/`ts-prune`-style check if the export surface keeps growing.

---

## ISS-17 — Dead constants in the C++ twin

**Severity: Low** | **Priority: P4** | **Effort: 1h**

### Description **[RECON]**
`J2 = 1.08263e-3` is declared in `orbitdeck_twin_model.h` and never used in the `.cpp`. The README is honest about this ("declared but **unused — not implemented (roadmap)**"), which is the right handling — but the declaration invites a reader to assume J2 is modelled.

Similarly `MU_EARTH` and `R_EARTH` are used, while wheel inertia and motor constants are absent entirely (documented as roadmap).

---

## ISS-18 — AAR baseline comparison is excluded from the certificate hash

**Severity: Low** | **Priority: P4** | **Effort: 2h**

### Description **[RECON]**
`aarCanonicalization.ts:97-116` computes the certificate hash over `durationSeconds` and `score`, but **not** `seniorBaselineComparison`. The server's `AarRecordSchema` is a `z.looseObject` that doesn't validate the field either — it flows through as an unvalidated loose extra.

So the signed artifact certifies the duration and score but not the baseline they were judged against. Changing the baseline in a campaign file would change every score without changing any certificate hash.

---

## Cross-Cutting Observations

### What is genuinely strong
- **Determinism discipline.** The physics engine's Mulberry32 seeding, `exportCheckpoint`/`restoreCheckpoint`, and the determinism suite are real engineering, not aspirations.
- **Honesty labelling.** `FEDERATED_PRIVACY_DISCLAIMER`, `basis: planning_estimate`, the C++ PARITY note, and the K6R-01 path scrub are all accurate and test-pinned. Where the team knows a limit, it says so in the artefact itself.
- **Doc-accuracy machinery.** `health.json` generated from real runs plus `validate_issue_catalog.py --facts` (with a self-test proving the checker can see a planted stale number) is a stronger anti-rot setup than most production repos.
- **Test depth.** 3,573 passing tests, including 15 security-focused server suites and a C++ determinism gate.

### The systemic pattern behind ISS-01, ISS-02, ISS-07 and ISS-12
All four are **duplication or missing single-sourcing**, and in three of the four the duplication defeated the checks that should have caught it:

| Issue | Duplication | How it evaded detection |
|---|---|---|
| ISS-01 | TLE table copied to server | Each side validated only itself |
| ISS-02 | Recharts reached via static import | ManualChunks comments described intent, not reality |
| ISS-12 | NOAA fetcher duplicated | Two caches, one set of metrics |
| ISS-09 | Schemas copied 6× | Four audit tickets each re-added the same guard |

The pattern is not carelessness — the comments are unusually good. It is that **verification was per-copy rather than cross-copy**. The single highest-leverage change to this codebase is more cross-boundary agreement tests, not more unit tests.

---

## Recommended Sequence

**Week 1 — P1 (≈16h)**
1. ISS-06 (1h) — delete the GDPR claims. Cheapest high-severity fix on the board.
2. ISS-03 (2h) — LTRIM the WAL.
3. ISS-04 (3h) — wire the checkpoint read-back.
4. ISS-07 (4h) — rate-limit and gate the dataset endpoints.
5. ISS-16 (1h) — delete dead code while in the file.
6. ISS-05 (6h) — *requires installing cmake + a C++ compiler first.*

**Week 2–3 — P2 (≈30h)**
ISS-10 (gate on bytes, 3h) → ISS-09 (lint, 12h) → ISS-11 (cache helper, 6h) → ISS-12 (dedupe NOAA, 5h) → ISS-13 (typed socket events, 4h).

**Week 4+ — P2/P3**
ISS-08 modularization (35h, incremental, PR-sized) → ISS-14 → ISS-15 → ISS-17 → ISS-18.

### Suggested process change
Given that four of the eighteen findings were duplication that defeated its own guards, add a standing check: **when two halves of the product hold the same data, assert they agree** — not that each is internally valid. ISS-01's regression test is the template, and it should become the default shape for any new shared contract.

---

## ISS-19 — Journal appends resurrected GC'd rooms (ROOT-CAUSED, FIXED)

**Severity: High** (raised from "Unknown") | **Priority: P1** | **Effort: 2h** | **Status: FIXED**

### How it was root-caused
The flake was reproduced deliberately by running the server suite while the web suite loaded the machine: **4 failures in 6 runs**, always the same test. With the default reporter's output captured (the JSON reporter redacts messages to `STACK_TRACE_ERROR`), the failing assertion was:

```
FAIL tests/socketHandlers.test.ts > SRV-M1: ghost trainees on room re-join
AssertionError: expected true to be false
  at tests/socketHandlers.test.ts:590
  expect(srvMod.__test__.activeSessions.has('ROOM-M1-A')).toBe(false)
```

An instrumented run then captured the smoking gun — the room reappeared as an **empty husk carrying stale state**:

```
ROOM-M1-A reappeared {"trainees":[],"startedAt":1791111102907,"journalEvents":4}
```

`trainees: []`, no instructor, but the **original** `createdAt` and **4 journal events**. That is a room that was garbage-collected and then *undone*.

### Root cause
`journalRoomEvent(session, …)` takes a **captured session object reference**, not a store lookup, and it ends in:

```
persistSession(session)  →  activeSessions.set(session.roomId, session)
```

Nothing verified that the captured session was still the live one. So any journal append arriving **after** `deleteSession(roomId)` wrote the room straight back into the store.

Three async paths hold a session reference across the GC — the **1 Hz host-mirror sample** (`server.ts` ~line 3845), **disconnect journaling** (~line 4038), and the **join/detach broadcast** (~line 3556) — so this was reachable in production, not only under test.

The intermittent signature was an accident of timing: the sweep runs hourly, so the sweep was never the trigger; it was whichever straggler append happened to interleave. Under load, that window widens.

### Fix
A liveness gate at the top of `journalRoomEvent`:

```ts
if (activeSessions.get(session.roomId) !== session) return;
```

An **identity** check, not equality — it rejects both a deleted room and a room id that was deleted and **re-created** by a new session object, where appending to the stale object would fork the journal and corrupt the new room's hash chain.

### Why the test is deterministic rather than a flake-repro
The original symptom reproduced 4-in-6, which makes a poor regression test: it passes most of the time and would not gate a reintroduction. `tests/w59JournalResurrection.test.ts` calls the path **directly** and asserts the invariant in three cases (resurrection, live-append-still-works, stale-object-does-not-fork), so it is **red the moment the gate is removed** — verified: 2 of 3 fail without it.

### Correction to the earlier entry
This entry previously said *"the failing test's name was never captured"* and recommended looping the suite under load. That was wrong in its conclusion: the name was recoverable, the JSON reporter was simply the wrong place to look. Running the repro with the default reporter named the test on the first attempt. The earlier caution against closing on a green run was still right — three green runs is why this survived — but the investigation was one step away from done.

## ISS-20 — A lint "fix" broke every floating window at runtime

**Severity: Critical** | **Priority: P0** | **Effort: 1h** | **Status: FIXED**

### Description
An automated pass silenced oxlint's `react(static-components)` warning in `src/components/mcc/WindowFrame.tsx` by renaming the bound component from `Panel` to `panelComponent` and rendering it as an element factory:

```tsx
// BEFORE (correct)
const Panel = getPanelComponent(win.panel);
…
<Panel className="h-full w-full" />

// AFTER (broken)
const panelComponent = getPanelComponent(win.panel);
…
{panelComponent({ className: 'h-full w-full' })}
```

`getPanelComponent()` returns a `React.LazyExoticComponent` (from `panelRegistry`'s `lazyCache`). A lazy exotic component is **not callable** — invoking it produced a lazy element *descriptor*, which React cannot render. Every floating window in window-manager mode threw at runtime:

```
TypeError: panelComponent is not a function
```

The change's own justifying comment claimed *"React.lazy() works identically when referenced through an element factory."* It does not.

### How it was caught
`npm run e2e:ci` — 23/23 tests failed. Neither the type checker nor any of the 161 unit test files caught it, because the broken path is only exercised when a window panel actually mounts. **This is the strongest argument in this catalogue for keeping the E2E suite blocking**: a green unit suite and a green typecheck both missed a total feature failure.

### The lesson
Silencing a lint rule is only safe when the rewrite is *provably* semantics-preserving. Here it changed a component reference into a function call — different semantics, same visual intent. The correct response to `react/static-components` is the documented JSX-capital form plus a narrow `// oxlint-disable-next-line` with a reason, never a change to how the value is invoked.

Related: the same interrupted pass left four other partial extractions behind — duplicate definitions in `OrbitGroundTrackMap.tsx`, a dropped `twinStore` import, an unexported `ECHO_COLOR`, and a renamed `setTick` with an unmigrated call site. All four were type errors and were repaired; 2,995 unit tests pass, confirming those four were behaviour-preserving once wired. Only the `panelComponent` one was a genuine behaviour change, and only E2E found it.

---

## ISS-21 — The CI lint step was red on a clean checkout

**Severity: High** | **Priority: P1** | **Effort: 30 min** | **Status: FIXED**

### Description
`npm run lint` (`oxlint`) exited **1** on the committed tree. CI's `web` job runs `npm run lint`, so the lint step had been failing before any of the W59 work — and because the exit code is what the gate reads, the 96-142 *warnings* were irrelevant to it.

The single error:

```
tests/e2e/_fixtures.ts:69:11: error react-hooks(rules-of-hooks):
  React Hook "use" is called in function "Anonymous" that is neither a React
  function component nor a custom React Hook function.
```

`use(page)` is **Playwright's** `use` helper, awaited inside a fixture to tear down page-scoped state. Its name collides with React 19's `use()` API. The rule cannot distinguish them, and `tests/e2e/_fixtures.ts` is not a React module at all.

### Fix
A narrow `// oxlint-disable-next-line react-hooks/rules-of-hooks` on that line with the reason recorded inline — deliberately **not** renaming the call to dodge the pattern, which would hide the fact that this is Playwright's API and would break if it ever became React's.

`oxlint` now exits **0** with no output.

### Note
This was surfaced as a side observation by the lint-cleanup pass and then confirmed independently: the line is present in `git show HEAD:src/web/tests/e2e/_fixtures.ts`, and `npx oxlint >/dev/null 2>&1; echo $?` printed `1` before the fix.

The general lesson is worth keeping: **a lint gate that fails for a construct the rule cannot understand gets disabled wholesale**, which is how a repo ends up with "96 pre-existing warnings" nobody reads. Checking that the gate actually goes green — rather than that it goes quiet — is the part that gets skipped.

---

## ISS-22 — Load-induced test timeouts masquerading as logic failures

**Severity: Medium** | **Priority: P2** | **Effort: 1h** | **Status: FIXED**

### Description
Running the web suite alongside the server suite — how a developer runs both, and how a loaded CI runner behaves — stretched a ~34 s run to ~85 s. Several tests then failed with `Test timed out in 5000ms`, on vitest's **default** per-test budget:

```
FAIL src/state/twinStore.boot.test.ts  > K1-12: boot pack refresh …
Error: Test timed out in 5000ms.
FAIL src/components/ai/AICoPilotModal.test.tsx  > SARASWATI RW-2 gate
FAIL tests/unit/branchSimulator.test.ts  > ADV-01 … real eclipse cycle
FAIL tests/unit/tsCppParity.test.ts  > the TS parity run is deterministic
```

Every one of these is **load, not logic**. None asserts anything wall-clock dependent — they check hashes, finiteness, log output and physics values. Measured baselines: `AICoPilotModal` 1.6 s, `branchSimulator` 2.3 s, `tsCppParity` 1.5 s. All comfortably under 5 s when the machine is idle.

A telling detail: `twinStore.boot.test.ts` carried a comment claiming it had *"no wall-clock dependency to flake under a loaded gate"* — while being the single most load-sensitive file in the suite. The comment was the problem: it stopped anyone looking.

### Two distinct causes
1. **`twinStore.boot.test.ts`** — its `settle()` helper was a single `setTimeout(resolve, 0)`, one macrotask turn, which is only enough when nothing else competes for the event loop. The boot chain is a dynamic `import()` plus several promise hops. Replaced with `vi.waitFor` on the condition the caller actually asserts on, so the test waits exactly as long as the chain needs.
2. **Everything else** — the 5 s default itself. Fixed globally with `testTimeout: 20_000` in `vite.config.ts`, ~10× the slowest measured baseline while still turning a genuine hang red well inside the 15-minute CI job limit.

The global fix is deliberately preferred over per-file overrides: patching each file as it fails is how a suite accumulates arbitrary numbers nobody can justify. The per-file overrides that were tried first were removed once the global budget landed.

### Verification
Under sustained concurrent load (web suite running against the server suite), five consecutive full runs: **2,995 passing, 1 skipped, zero failures** — up from one-in-four failing before.

### The lesson
A timeout failure is not a flaky assertion; it is a **budget** failure, and the budget is a real piece of configuration that someone chose — by leaving it at the default. The tell is that the same test passes in isolation every time.

---

## ISS-23 — Two E2E specs cannot pass on a GPU-less machine

**Severity: Low (environmental, not a defect)** | **Status: OPEN — documented, not fixable in code**

### Description
Two Playwright specs fail on this machine:

```
tests/e2e/perf.spec.ts:100          3D frame budget: probe publishes, tier resolves, p95 under budget
tests/e2e/visual-regression.spec.ts:68  tier-2 3D render liveness: Earth limb + luminance spread
```

### Verified pre-existing
Confirmed by stashing **all** W59 work (`git stash push -u`) and re-running both specs on the clean tree: **the same two fail, identically**. So this is not a regression from any of the fixes in this catalogue.

### Cause
The machine has no hardware GPU, so Chromium falls back to SwiftShader (software rasterisation). The spec reports it plainly:

```
[frame budget] SKIPPED: renderer never held >5 fps within the warmup window
(fps=2.0 p50=505.8ms) — in this regime a p95 read measures the environment,
not the app.
```

At ~2 fps with a 505 ms median frame, a "tier-2 3D render liveness" assertion cannot be evaluated: the app is fine, the renderer is emulating a GPU on the CPU.

Note the test's own honesty here is good — it *skips* the p95 read with an explicit "this measures the environment, not the app" message rather than asserting a meaningless number, and still checks the hard 1000 ms ceiling. That is the correct design; the failure is in the tier-2 pixel envelope assertion, which genuinely needs pixels that a software rasteriser cannot deliver in time.

### What this means for CI
Both specs passed in earlier runs today (23/23 in 1.9m), so they are **machine-dependent, not unconditionally green**. The CI job runs on `ubuntu-latest` GitHub-hosted runners, which have no GPU either — so this pair may be intermittently red there as well.

### Recommendation
Either (a) accept these two as environment-gated and document them in the README's test table so a fresh checkout on GPU-less hardware does not look broken, or (b) give them a CPU-rendering-aware envelope (raise the warmup window and the frame-time ceiling when the probe reports SwiftShader). (b) is a small, honest change — the probe already detects the regime; the assertions just do not yet branch on it.

Not fixed here: it needs a decision about what "3D render liveness" should mean without a GPU, which is a product judgement rather than a bug.

---

## ISS-24 — A source-scanning contract test scanned 1,242 lines and reported a phantom allocation

**Severity: Medium** | **Priority: P2** | **Effort: 15 min** | **Status: FIXED (one line)**

### Description
`tests/unit/satelliteViewerFrameContract.test.ts` asserts that `FrameClampRig`'s `useFrame` body allocates nothing per frame — a real performance contract for a 3D render loop. It failed:

```
FAIL the useFrame body contains no Vector3 construction
AssertionError: expected 'function FrameClampRig({ control…' not to match /new THREE\./
+ Received: "function FrameClampRig({ … }
```

But `FrameClampRig` allocates nothing. It uses a module-scope scratch:

```ts
const CLAMP_SCRATCH = new THREE.Vector3();      // module scope, once
…
const dir = CLAMP_SCRATCH.copy(cam.position).sub(controls.target);   // in useFrame
```

The test was right about the rule and wrong about the evidence.

### Root cause — a one-line CRLF bug
The helper splits the source with `src.split('\n')` and then looks for a closer with `LINES[i] === '}'`. This file is checked out with **CRLF**, so every element carries a trailing `\r` and **every equality comparison is false**. The slice never found its intended closer and ran **1,242 lines** past `FrameClampRig`, swallowing most of the file. The `new THREE.Vector3()` it found was `FLARE_SCRATCH` — a different module-scope scratch about 40 lines later, correctly allocated once and never touched per frame.

Fix:

```ts
const LINES = src.split(/\r?\n/);   // was src.split('\n')
```

All 11 assertions pass. No other change was needed.

### Why this one matters more than its size
This is the **third** source-scanning contract test to fail on a scanning bug rather than a subject bug (the others: ISS-13's `dpSigma` rename and the ISS-19 socket flake both involved machinery that looked at source rather than running it). The pattern is worth naming:

> A test that reads source text instead of executing it has no compiler checking its own logic. It will happily scan the wrong window and report a confident, wrong answer — and the confidence is the problem, because the failure looks authoritative.

Mitigation for the next one: assert the slice is the expected SIZE, not just that it contains what you expect. A 1,242-line slice for a 35-line function is self-evident once measured.

---

## ISS-08 progress log — modularization

`server.ts` was **5,296 lines** at the start of this work. Target: split along the
ten seams the structural map identified, without changing behaviour.

### Completed

| Step | Extracted to | Lines | Coupling |
|---|---|---|---|
| — | `src/logger.ts` | 21 | none (leaf) |
| — | `src/util.ts` (`qStr`) | 20 | none (leaf) |
| — | `src/paths.ts` (`SERVER_PKG_DIR`) | 36 | none (leaf) |
| — | `src/observability.ts` (counters) | 48 | none (leaf) |
| 1 | `src/routes/telemetry.ts` | 940 | `app`, `log`, `qStr` only |
| 2 | `src/routes/metrics.ts` | 238 | one snapshot parameter |
| 3 | `src/rateLimiting.ts` | 195 | `app`, `log`, `RateLimiter` |

`server.ts` is now **4,197 lines** — 1,099 lines out, ~21% of the monolith.

### A third bug the extraction surfaced — and a recurring class

Extracting the rate limiters broke `tests/sec08LimiterPrune.test.ts` in a way
worth recording, because it is the **third** time a source-scanning test has
failed on the scan rather than on the subject:

```
AssertionError: expected [ 'joinRateLimiter', …(12) ] to have a length of +0 but got 13
```

"Expected 0, got 13" reads like *no limiters exist*. What actually happened:
the limiters moved to a module, so each declaration became `export const …`, and
the scan's anchored `^\s*const\s+(\w+)\s*=\s*new RateLimiter\(` matched
**none** of them. The suite was silently blind in the same direction twice — once
by reading CRLF lines it could not match (ISS-24), once by reading a file the
declarations had left.

Three instances of one pattern:

| Test | Blind because | Symptom |
|---|---|---|
| `satelliteViewerFrameContract` | CRLF split broke the closer match | scanned 1,242 lines, phantom finding |
| `sec08LimiterPrune` | `^const` anchor vs `export const` | reported **zero** limiters |
| `sec08LimiterPrune` | read only the declaration file | socket-keyed set came back empty |

A source-scanning test has **no compiler checking its own logic**. It will
happily scan the wrong thing and report a confident, wrong answer — and "0
matches" is the most dangerous output it can produce, because it reads as a fact
about the system rather than a fact about the scanner.

**Mitigation for the next one:** assert the scan's own plausibility before
trusting it — a limiter sweep that finds *zero* declarations should fail loudly
("scan is broken") rather than pass vacuously ("no limiters to sweep").

### Two real bugs the extraction surfaced

**1. A security regression I introduced, caught by an existing test.** Moving
`/metrics` dropped the `verifyAuthHeader` gate at the head of the handler —
silently re-opening an endpoint that W56 had deliberately closed ("operational
map of the deployment: live session counts, socket fan-out, HTTP status-class
mix, rate-limiter rejections, event-loop lag and resident memory… reconnaissance
for anyone who can reach the port"). `tests/w56MetricsAuth.test.ts` failed on the
first run. The gate is restored, and `routes/metrics.ts` now carries a comment
recording that the gate was briefly lost and why that test earns its keep.

**2. A metric endpoint returning a cached body.** During extraction `const lines:
string[] = []` was hoisted to registrar scope. `lines` is therefore created ONCE,
so every scrape after the first re-sent the first response verbatim — stale
numbers presented as fresh. Invisible under `vitest -t <name>` (which passes);
it only appears when a later test scrapes again expecting new values. Fixed by
moving `lines`/`now` inside the handler.

A third, smaller one: the `rateLimiterRejects` snapshot originally summed
`PRUNED_RATE_LIMITERS`, but the metric is named `_total` and the original read
the static `RateLimiter.rejectedTotal` — which counts rejects across ALL
instances, including ones created after the array was built. Summing the array
would have under-reported silently.

### Method note
Line-number surgery on a 5,000-line file is fragile: an early attempt
truncated `routes/telemetry.ts` to 0 bytes and lost the extracted block (recovered
from `git show HEAD:` and rebuilt with brace-balanced splitting). Line numbers
also shift as earlier extractions land, so every subsequent boundary was located
by CONTENT anchor, not by a remembered line number.

### Remaining seams (not started)
`auth.ts`, `rateLimiting.ts`, `rooms/sessionStore.ts`, `journal.ts`,
`routes/aar.ts`, `routes/scenarioPacks.ts`, `federated.ts`, `socket/register.ts`,
and finally the bootstrap. The journal↔session-store cycle needs an injected
`persist` callback and should be done before `federated.ts`, which depends on it.

---

## ISS-27 — Leaked speech-ownership counter permanently disarmed a voice-isolation guard

**Severity: Medium** | **Priority: P2** | **Status: FIXED** (6 regression tests, red-on-revert proven)

Found by the `src/services/` team during the W59 web quality pass.

### The bug
`voiceIOService.speak()` raised `ownedUtterances` **before** its remaining fallible calls, and only the utterance's own `end`/`error` events lowered it. An utterance the speech engine never *accepted* emits neither — so **any** throw after the increment leaked the count permanently. The outer handler was a bare `catch {}` with no logging, so it was invisible.

### Why the leak mattered
`cancelQueuedSpeech()` returns early only at `0`. Once the count leaked, the service believed it owned an utterance that did not exist, so the next mute anywhere called the **global** `speechSynthesis.cancel()` — truncating the MCC VoiceLoop's launch countdown mid-word. The ADV-03 guard exists precisely to stop the service flushing utterances it did not queue; a single leak left it **permanently open**, with no log line and no way to distinguish a dead synth from a normal session.

Two real producers, both silent:
- `synth.speak()` throwing — Chromium raises `InvalidStateError` when the synth engine is not started, which is exactly the state a tab is in after regaining focus mid-mission.
- `utter.addEventListener` missing on a partial utterance (a stub, or a browser edge).

### The fix and its subtlety
The rollback cannot live in a per-call `catch` — it has to wrap the **whole post-increment region**, because the leak region is wider than "speak throws". The team caught this itself: its first stub omitted `addEventListener`, so it threw *before* `synth.speak` was reached. The bare `catch {}` also became warn-with-context, per the repo's no-silent-failure rule.

### Proof
`src/services/voiceIOOwnedUtterances.test.ts` (6 tests). Reverting the rollback gives **5 failed / 1 passed**; with it, **6/6**. One of the six is a *no-over-correction* test proving a healthy `speak` still counts as owned and still fires the global cancel — so the fix does not simply disarm the guard to make the leak disappear.

---

## ISS-28 — A "keyboard operator" could not select a packet; `NaN%` rendered as a real reading

**Severity: High** (accessibility) / **Medium** (honesty of a displayed measurement) | **Status: FIXED**

Found by the small-components team during the W59 web quality pass. Both are
operator-facing defects on surfaces a mission controller actually uses.

### 1. CCSDS packet rows were unreachable by keyboard
`CCSDSPacketInspectorModal.tsx:328` — the packet rows were bare `<tr onClick>`
with `tabIndex` unset. Measured before the fix: a query for **any**
keyboard-reachable row returned **zero**. Since selecting a row is the only way
to inspect a packet, a keyboard operator could not reach the hex dump, the CRC
verdict, or the calibrated telemetry at all — the panel was mouse-only. Added
`tabIndex={0}`, Enter **and** Space activation, `aria-selected`, and an
accessible name.

Two further `aria-label: null` cases found in the same sweep: all four buttons
in `AfterActionReviewModal.tsx:88` (a screen-reader user heard "button" four
times and could not distinguish Close from Re-run from Certificate), and an
icon-only reset in `FDIRChecklistPanel.tsx:318` named by `title` alone — a
tooltip is not an accessible name, and that control **discards the run in
progress**.

### 2. `NaN%` rendered as though it were a measurement
`AfterActionReviewModal.tsx` rendered `adcs: NaN` as the literal string
`"NaN%"`. Worse, a non-finite **baseline** produced `width: NaN%` — an invalid
CSS length — so **the comparison bar silently rendered at zero width while its
label still read "NaNs"**. That is the more serious defect: an absent
measurement drawn as a complete, correctly-proportioned comparison.

Non-finite values now render `—` with an explicit "no usable reading" note.
Deliberately **dropped, not clamped**: a clamped integrity figure is a
measurement invented from an absent reading — the same failure family as ISS-25
(a corrupt TLE producing `null`/NaN values written into state as if real).

### A vacuous test the team caught in its own work
Its first width assertion scanned for malformed percentage strings and **passed
against the buggy code** — React/jsdom drop the entire `style` declaration when
the value is `NaN%`, so the broken bar is *absent*, and a scan for malformed
widths cannot see a missing element. Rewritten to assert the bar **exists** and
is `0%`, which goes red on revert. This is the fourth instance in this repo of a
test that passed while proving nothing; the pattern is now called out in every
team brief.

### Also found
`QualificationCertificateModal.test.tsx:409` asserted `/\bISO ?\d/i` — a pattern
that **could never match**, because `document.body.textContent` joins adjacent
elements with no separator, so `"Automated evaluation"` + `"ISO 27001"` reads
`"evaluationISO 27001"` and the leading `\b` never fires. The honesty guard it
was meant to be was a no-op. Verified directly: the string is in the DOM and
the pattern returns `false`. Now matches without the anchors.

### Coverage
`AfterActionReviewModal.tsx` 20% → **100%**; `aarEvaluatorObservations.ts` 40% →
**100%**; team-scope mean 85.6% → **89.4%**. `QualificationCertificateModal.tsx`
was already at 97% (the earlier 7.5% figure was stale) but went from zero tests
to 21 passing.

### Note on the E2E suite
Two 3D specs (`perf.spec.ts`, `visual-regression.spec.ts`) had been documented as
failing on this GPU-less machine. With the tree quiet they pass — **23/23**. The
earlier attribution to SwiftShader throughput was wrong: those failures were
mid-flight state from concurrent edits, not the environment.

---

## ISS-29 — "Shared buildinfo causes phantom type errors": NOT REPRODUCIBLE

**Severity: n/a** | **Status: INVESTIGATED — no defect found, no fix made**

I recommended this as the third open item. I was wrong about it, and the
correct action was to delete my own proposed fix rather than ship it.

### What I claimed
All three tsconfigs pin `tsBuildInfoFile` to a fixed path under
`node_modules/.tmp/`, so concurrent `tsc -b` runs "clobber each other" and
produce phantom errors. I cited a measured 75 → 43 error drop after
`rm -rf node_modules/.tmp` and called the hazard "real — it bit me twice."

### What I actually found when I tested it

1. **Nine concurrent runs, zero phantom errors.** Two simultaneous `tsc -b`,
   then three trials of `tsc -b` + `--noEmit -p tsconfig.tests.json` + a second
   `tsc -b` all launched together: 0 errors in every one.

2. **The `tests` buildinfo is never written.** `tsconfig.tests.json` declares
   `tsBuildInfoFile` but is **neither `composite` nor `incremental`**, so `tsc`
   ignores the setting entirely. `node_modules/.tmp/` after a run contains only
   `tsconfig.app.tsbuildinfo` and `tsconfig.node.tsbuildinfo` — there is no
   three-way collision to have. The config line is inert.

3. **Corrupting the buildinfo produced no phantom errors either** — clearing it
   and running gives 0, and so does running against a fresh one.

### The real explanation
The 75 → 43 drop was not a buildinfo artifact. At the time of the higher count,
**teams were actively writing files**; by the lower count their edits had landed.
The correlation with `rm -rf node_modules/.tmp` was coincidence — I cleared the
directory at the moment the tree happened to be quieter.

### The fix I wrote and then removed
I built `scripts/typecheck-isolated.mjs`, which wrote a throwaway tsconfig
overriding `tsBuildInfoFile` into a private temp dir. It **did not work**:
`tsc --build` enforces composite-project file-list ownership, and a shim
extending `tsconfig.app.json` fails with `TS6307: File … is not listed within
the file list of project … .tsc-isolated-app.json` because the shim's filename
does not match the config's `include: ["src"]`. (It also cannot use `-p` with
`-b` — `TS5072`.)

So the proposed fix was both **aimed at a problem that does not exist** and
**broken on its own terms**. It has been deleted rather than left in the tree as
a script that fails.

### What would be worth doing instead
Nothing, right now. If a genuine cross-agent typecheck collision is ever
observed, the evidence to gather is the failing output itself — a specific
`TS6307`/`TS5083` with two `tsc` PIDs on the same project — rather than inferring
it from a coincidence. The one real lesson from the W59 pass stands and is
already acted on: **run gate checks when the tree is quiet**, because a gate run
mid-flight measures other people's half-finished edits.

### Resolution (W59)
The decision was made and implemented at the **authority**, not at each call
site. `authorizeCommandAction` (`src/server/src/server.ts`) opened with:

```ts
if (role === 'instructor') return { allowed: true };
```

so an instructor's command was authorised on ROLE alone and the NAME was never
checked. It is now gated against `FLIGHT_COMMANDS` **before** the role check,
inside the one function both paths already call — `telecommand_uplink` and the
`host_command` relay — so one rule closes both rather than being duplicated into
each route and again into the client store. Duplicating it in three places is
how the gap opened.

Two decisions that test drove:
- **`FLIGHT_COMMANDS`, not `ACCEPTED_SCENARIO_COMMANDS`.** The latter includes
  `ENGINE_ONLY_COMMANDS` — state-restoring commands the engine implements but
  which are not uplink intents. Validating against it would have admitted them,
  trading one gap for a quieter one.
- **Role check moved BELOW the vocabulary check** for `inject`/`clear`, so those
  intents are still instructor-only while a `command` intent is validated for
  name and then for role. An empty name still falls through to the role gate;
  the zod schemas reject an empty `commandName` for `kind=command` upstream, so
  that path is unreachable in production and the test asserts the schema
  contract rather than pretending otherwise.

`tests/w59CommandVocabulary.test.ts` (6 cases) covers: unknown name rejected
for an instructor, every `ENGINE_ONLY` name rejected, **every real flight
command still accepted** (the anti-vacuity guard — without it, "rejects unknown"
also passes if the gate rejects everything), trainee authority unchanged, and
instructor-only intents still instructor-only. Red-on-revert proven: disabling
the gate turns 2 cases red.

The rejection message names the offending command, so a refusal that reaches an
operator or a journal is actionable rather than a bare denial.
