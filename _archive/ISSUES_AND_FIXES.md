# OrbitDeck — Issues & Required Fixes Catalog (v3)

> **SUPERSEDED.** This v3 catalog is historical. The current issue register is
> `ISSUES_CATALOG_2026-09-12.md`, itself superseded by
> `ISSUES_CATALOG_v4_2026-09-17.md` (repo root). Read v4 for live status; this
> file is kept for its verification evidence and history.

**Date:** 2026-09-09 · **Scope:** entire repository (web, server, models, scenarios/campaigns, data, CI, infra, docs)
**Deadline anchor:** GIEC incubator submission due **before Dec 25 2026** (~15 weeks from catalog date)
**Supersedes:** ISSUES_AND_FIXES.md v2 (2026-09-06/07)

**Method.** This pass did not trust v2's status claims — every carried item was re-verified against today's source with grep/read evidence, and the verification gates were **executed**, not assumed:

| Gate | Command | Result (2026-09-09) |
|---|---|---|
| Web typecheck | `cd src/web && npx tsc -b` | **exit 0** |
| Web unit tests | `npx vitest run` | **27 files / 261 tests, all green** |
| Server typecheck | `cd src/server && npx tsc --noEmit` | **exit 2 — TS2345 at server.ts:1673** (new finding, BUG-18) |
| Server tests | `npx vitest run --no-file-parallelism` | **12 files / 122 tests, all green** |
| Git remote | `git remote -v` | **empty** (TD-01 still open) |
| Working tree | `git status --short` | **~53 modified/untracked paths** (TD-02 still open, grown) |

**ID namespace.** Fresh IDs continue the v2 scheme (`BUG/PERF/SEC/QL/ARCH/TD-nn`). Where a v2 item was re-verified fixed, it is recorded compactly in §5 so it is not re-litigated.

**Execution status (2026-09-09, later the same day):** every actionable item in this catalog has been **implemented and verified** — BUG-18, SEC-04, SEC-05, BUG-19, TD-04, QL-05, QL-06, QL-07, TD-07, PERF-03, ARCH-06, TD-05 are RESOLVED (see §7). Post-fix gates: web tsc 0, server tsc 0, web vitest 261/261, server vitest 128/128, vite build green, bundle budget 308 KB ≤ 700 KB, asset budget 760 KB ≤ 800 KB, dist-parity OK, campaign parity OK. The GLB was compressed 1.24 MB → **283 KB** with all 436 named contract nodes intact. 11.6 GB of zips deleted after green-gate verification. Work committed locally in two slices; **only TD-01 (add a git remote + push) remains open — it requires the owner's remote URL and credentials.** As of 2026-09-21 master carries 24 commits (up from 15) and still has no remote.

1. **The server does not typecheck (BUG-18).** `tsc --noEmit` exits 2 on `server.ts:1673` — the PERF-01 row-counter's stream handler is typed `(chunk: Buffer)` but Node delivers `string | Buffer`. The CI `server` job runs exactly this step, so **CI would fail on the next push**. The v2 claim "all green" was tests-only; typecheck was not run. 30-minute fix.
2. **CI has never run on the default branch (QL-05).** `.github/workflows/ci.yml` triggers on push to `main`/`develop`, but the repository branch is `master`. The entire CI safety net (typecheck, 383 tests, dist-parity, bundle budget, ML parity) has been green-by-absence. This also explains how BUG-18 shipped.
3. **Push to a remote and commit the tree (TD-01, TD-02).** Still the top operational risk: 15 commits + ~53 dirty paths exist only on this disk. (*As of 2026-09-21: 24 commits on `master`, tree committed; only the remote is still missing.*)
4. **Two residual false claims survived the v2 honesty pass (TD-04, reopened).** `ScenarioAuthoringModal.tsx:289` still tells users the scenario DSL is "loaded by MATLAB Production Server" (no such integration exists), and `RealDataStreamingModal.tsx:404` still shows a "Zero Synthetic Hallucinations" marketing badge. Both are 5-minute text fixes in the diligence-critical claims class.

---

## 1. Software bugs (reproduction, expected vs actual)

### BUG-18 — Server typecheck fails: TS2345 in `getFastCsvTotalRows` (+ latent UTF-8 miscount)  **NEW**
- **Severity:** High · **Priority:** P0 · **Effort:** 0.5–1 h · **Depends on:** none · **Blocks:** QL-05 (CI pass), all CI-gated work
- **Evidence:** `cd src/server && npx tsc --noEmit` → exit 2:
  `src/server.ts(1673,27): error TS2345: Argument of type '(chunk: Buffer) => void' is not assignable to parameter of type '(chunk: string | Buffer<ArrayBufferLike>) => void'.`
  The handler at [server.ts:1673](src/server/src/server.ts) does `stream.on('data', (chunk: Buffer) => { for (…chunk[i] === 0x0A…) })` on a `createReadStream` with the **default utf8 encoding**, so Node may legally deliver string chunks.
- **Expected vs actual:** expected — clean typecheck; actual — CI `server` job's "Typecheck (tsc --noEmit)" step fails.
- **Reproduction:** `cd src/server && npx tsc --noEmit; echo $?` → `2`. No test catches it because vitest transpiles without type-checking (tests pass 122/122).
- **Latent runtime hazard (same line):** with utf8 decoding, a multi-byte character split across a 1 MB chunk boundary can change the byte pattern near `0x0A` (multi-byte sequences never contain 0x0A, but string chunks make `chunk[i]` a *code unit*, not a byte — a code-unit scan can over/under-count newlines on boundary splits). Effect: wrong `totalRows` in the OPSSAT catalog. Fix both by counting bytes properly: open the stream with `{ encoding: null }` (binary) or use `stream[Symbol.asyncIterator]` on buffers, and drop the annotation mismatch.
- **Fix:** type the handler as `(chunk: Buffer | string)` with a Buffer guard, or force binary mode; re-run `tsc --noEmit` until exit 0.

### BUG-19 — SARASWATI `/api/ai/saraswati` checks `ANTHROPIC_API_KEY` then never uses it  **NEW**
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.25 h (remove dead config) / 2–4 h (wire real proxy) · **Depends on:** none
- **Evidence:** [server.ts:989-1040](src/server/src/server.ts): the route 401s unauthenticated callers (good), then returns 503 `fallback: true` when `ANTHROPIC_API_KEY` is unset — but when it **is** set, the "streaming" branch still emits the same hardcoded canned SSE ("SARASWATI (simulated co-pilot tool-use)…"). No `fetch` to Anthropic exists anywhere in the route.
- **Expected vs actual:** expected — configuring an API key enables live LLM tool-use (per the route's own comment "wire real proxy by uncommenting fetch below"); actual — operators who set the secret get byte-identical canned output, and the key sits in the environment as an unused credential (worse security posture for zero benefit).
- **Reproduction:** set `ANTHROPIC_API_KEY=sk-…`, `POST /api/ai/saraswati` with a valid JWT and `Accept: text/event-stream` → response is the canned simulation, identical with and without the key.
- **Fix (pick one):** (a) delete the key check and label the route purely as simulated tool-use (honest, 15 min); or (b) implement the real Anthropic tool-use proxy with SARASWATI_TOOLS and a per-operator spend cap (2–4 h). Do not leave the dead check.

### Carried, verified-open bug residuals

### BUG-09 — Campaign pause cancels pending fault-injection timers; sub-second boundary ordering on resume not rollback-safe
- **Severity:** Low · **Priority:** P3 · **Effort:** 1–2 h · **Depends on:** none
- **Status (re-verified 2026-09-09):** timer handles are cancelled on pause (`campaignOrchestrator.ts` uses absolute wake times); the residual is the sub-second ordering between a resumed tick and a fire-pending-inject at the same boundary. Verified benign for single-user demos; document and defer to the post-submission pause-state cycle.

### Fixed and re-verified this pass (spot-checked in source; suites green)
BUG-01..08, BUG-10..17 carry from v2 as RESOLVED. Direct source evidence collected 2026-09-09: BUS INTEGRITY renders `toFixed(1)`; RW-4 spin-up tail damps pitch rate to 0.001 °/s ([physicsEngine.ts:531-549](src/web/src/sim/physicsEngine.ts)); propulsion clamp ceiling 24.5 bar sits below the 25.0 bar burst threshold and above the 23.0 alarm ([physicsEngine.ts:932](src/web/src/sim/physicsEngine.ts)); alarm IDs use a monotonic sequence counter (no `Math.random()`/`Date.now()` in the alarm path); TD-06 tautologies replaced with real dual-state eclipse assertions ([physicsEngine.test.ts:296-301](src/web/tests/unit/physicsEngine.test.ts)); `ccsds.test.ts` imports the **production** `crc16Ccitt` from the modal ([ccsds.test.ts:2](src/web/tests/unit/ccsds.test.ts)); e2e uses the `actionButton.or(aarModal)` locator union.

---

## 2. Performance bottlenecks (measured impact)

### PERF-03 — `satellite.glb` is 1.24 MB — 2.2× the documented size, and no asset budget gate exists  **NEW**
- **Severity:** Medium · **Priority:** P2 · **Effort:** 1–2 h · **Depends on:** TD-02 (commit first, then optimize in its own commit)
- **Evidence:** `ls -la src/web/public/models/satellite/satellite.glb` → **1,239,948 bytes**. v2/README record 552 KB / "2,701 tris"; the Blender detailing pass nearly doubled the asset. The GLB is fetched by every console load (public asset, no lazy route). CI's bundle-budget gate measures only `dist/assets/index-*.js` — binary assets have no gate at all, so this regression was invisible.
- **Measurable impact:** +0.69 MB over the documented size; on a 10 Mbps downstream that is ~+0.55 s to interactive on every cold load (worse on the demo-day venue Wi-Fi and any mobile/WebXR device). First-load budget discipline is a stated salient feature.
- **Fix:** (a) run the Blender export through gltf-transform with Draco/meshopt + texture resizing and verify the glTF node-contract tests still pass (`gltfPipeline.test.ts`); (b) extend the CI bundle gate with a `public/models/**` size budget so assets can't regress silently again.

### PERF-01 — OPS-SAT cache-miss row counting — RESOLVED, with a follow-up note
- Verified implemented ([server.ts:1653-1694](src/server/src/server.ts)): mtime-keyed cache, in-flight dedup, byte-scan counter. **Residual:** the counter's correctness hazard is BUG-18 (type + UTF-8 boundary). The heavy parse path is genuinely fixed; do not re-open.

### PERF-02 — Model catalog sample counts read from real metadata — verified in source (`getTrainedModelCatalogSamples`, `mlTrainedModelsMetadata.json`). Closed.

---

## 3. Security vulnerabilities (CVSS 3.1 estimates)

The server's auth posture re-verified strong this pass: privileged token issuance fail-closed behind `TOKEN_REGISTRATION_SECRET`; `/api/admin/jwks-rotation-status` gated (instructor/observer JWT **or** registration secret, 401 otherwise); `/api/rooms` instructor-only with zod allowlists; per-socket and per-IP rate limiters on join/inject/telecommand/federated/TLE; helmet CSP enabled; JSON body capped at 16 KB; CORS deny-by-omission in production wildcard mode; TLE route allowlisted with 2 h cache and in-flight dedup.

### SEC-04 — Registration-secret comparison is not constant-time  **NEW**
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.25 h · **Depends on:** none
- **CVSS 3.1 estimate:** 3.7 (AV:N/AC:H/PR:N/UI:N/S:U/C:L/I:N/A:N)
- **Evidence:** `/api/admin/jwks-rotation-status` compares `secretHeader === TOKEN_REGISTRATION_SECRET` with a plain string equality ([server.ts:1141-1160](src/server/src/server.ts)); same pattern in `/api/auth/token` privileged-role gate. String comparison short-circuits on the first differing byte.
- **Practical risk:** low — network jitter dominates byte-level timing for a long random secret, and the auth rate limiter (20/min) caps probing — but the fix is one line and this is a diligence-visible pattern.
- **Fix:** use `crypto.timingSafeEqual` over length-pinned Buffers (return false on length mismatch) in both comparison sites; add to `authNegative.test.ts`.

### SEC-05 — `trust proxy` default assumes exactly one reverse-proxy hop; direct exposure permits XFF spoofing to bypass IP rate limits  **NEW**
- **Severity:** Low (in the documented topology) · **Priority:** P3 · **Effort:** 0.5–1 h · **Depends on:** none
- **CVSS 3.1 estimate:** 6.5 worst-case (AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:L/A:L) — only when the Node process is exposed directly (no proxy). In the shipped docker-compose/nginx topology the default is correct and the exposure is theoretical.
- **Evidence:** `app.set('trust proxy', TRUST_PROXY_HOPS)` with default 1 ([server.ts:96-100](src/server/src/server.ts)). The code comment correctly documents the trade-off; the gap is that nothing *enforces* the assumption at boot.
- **Fix:** cheap boot-time sanity check — if `TRUST_PROXY_HOPS > 0` and the process is not behind the expected proxy (e.g., compose service name / env `ORBITDECK_BEHIND_PROXY` unset), log a loud warning; document the direct-exposure setting (`TRUST_PROXY_HOPS=0`) in `docs/installation.md`.

### Resolved this pass (re-verified in source)
SEC-01 (imagery licence exclusion documented), SEC-02 (admin route gated — code read and confirmed), SEC-03 (key-permission checklist in docs/installation.md §1.5).

---

## 4. Code quality issues

### QL-05 — CI workflow: wrong trigger branches + stale embedded test counts — the safety net has never run on the default branch  **NEW**
- **Severity:** High · **Priority:** P1 · **Effort:** 0.5 h · **Depends on:** BUG-18 (the first run it ever catches will fail until that is fixed)
- **Evidence:**
  1. [.github/workflows/ci.yml](.github/workflows/ci.yml) `on: push: branches: [main, develop]` — the repository's branch is **`master`** (`git branch` verified). Every push to the default branch has skipped CI entirely; `pull_request` targeting master *would* run, but with no remote (TD-01) no PR can exist either. Green-by-absence for the project's entire history.
  2. Job names hardcode stale counts: "tests (80)", "expect 80/80", "216 vitest" — actual current baselines are **122** server / **261** web (measured this pass). README.md repeats the same stale numbers.
- **Fix:** add `master` to push branches (keep `main` if a rename is planned); update names/comments to the live counts or drop the numbers from names (counts belong in a comment that also states the date); while there, add the PERF-03 asset-budget step.

### QL-06 — Dead/empty residue on disk  **NEW**
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.5–1 h · **Depends on:** TD-02 (commit before deleting, so history records intent)
- **Evidence (each verified 2026-09-09):**
  - `src/web/src/sim/calibration.ts` — **zero importers** (repo-wide grep for `calibration` imports: 0 matches). v2 claimed this module was deleted; it is present again (or was never removed). Either delete it or wire it into a test.
  - `src/models/models/ml/` — empty nested duplicate tree (0 files under `src/models/models`), the exact duplication SESSION_HANDOFF §4 flagged.
  - `report.json` (repo root) — 8 references to the pre-restructure `apps/web` layout; it is a stale audit artifact from the old session and now misleading next to this catalog. Archive to `_archive/` or delete.
- **Fix:** delete all three (archive report.json), note in commit message.

### QL-07 — Documentation drift: claimed baselines no longer match measured reality  **NEW**
- **Severity:** Low (per item) · **Priority:** P2 — diligence-facing; this project's credibility standard makes mismatched claims a real cost · **Effort:** 1 h · **Depends on:** none
- **Evidence:**
  - README "Tests and verification": web **216** (actual 261), server **80** (actual 122). CI names repeat both.
  - README/`docs/salient-features.md`: satellite.glb "**552 KB** / 2,701 tris" (actual 1.24 MB — see PERF-03).
  - v2 header claimed "252 web unit tests … 117 server tests" at a time the actual counts were already different — the catalog itself drifted; keep this register synced at each pass.
  - Quickstart says `cp .env.example .env` under `src/web` step framing; only `src/server/.env.example` exists (web needs no env file — reword so the instruction is unambiguous).
- **Fix:** one documentation pass updating counts, sizes, and the env-file instruction; add "update these numbers" to the release checklist.

### Resolved this pass (re-verified)
QL-01 (root reports moved to `_archive/reports/` — verified on disk; working-tree deletions still need the TD-02 commit), QL-02 (`src/scenarios/README.md` present and accurate), QL-03 (`research/README.md` present), QL-04 (`src/web/src/components/3d/README.md` + `gltfPipeline.test.ts` contract tests present and passing).

---

## 5. Architectural problems

### ARCH-02 — `server.ts` monolith: 2,382 lines and growing (3,892 lines as of 2026-09-21, `wc -l`)
- **Severity:** Medium · **Priority:** P3 · **Effort:** 1–2 days · **Depends on:** none (post-submission window)
- **Status (re-verified):** grew 2,287 → 2,382 lines since v2 (and to 3,892 by 2026-09-21). The BUG-18 type failure is a direct cost of the monolith: the row-counter lives inline beside 27 route handlers instead of in a streamed-CSV module with its own types. Clean seams already exist (`rateLimiter.ts`, `persistence.ts`, `streams/*`) — the split is mechanical: extract CSV/ESA-ADB serving (≈300 lines), TLE/space-weather proxies (≈250), AAR routes, and the Socket.IO handlers into modules. Keep staged post-submission; do not destabilize before Dec 25.

### ARCH-05 — Session/room/federated state is process-local; multi-instance scaling blocked  **NEW (documents a known, honestly-labelled limit)**
- **Severity:** Medium · **Priority:** P3 · **Effort:** 3–5 days · **Depends on:** ARCH-02 (extract state modules first)
- **Evidence:** `activeSessions`, room maps, the federated global store, and all caches are in-memory; Redis exists as a read-through session cache only (`redisReadThrough.ts`), with the sticky-sessions limitation documented in code and README. A second server instance would split room state invisibly. Fine for the incubator demo (single instance); a blocker for any post-submission multi-instance deployment.
- **Fix path:** promote the Redis store to write-through for sessions/rooms, move the federated global to Redis hashes, enable the Socket.IO Redis adapter (already a dependency: `@socket.io/redis-adapter`).

### ARCH-06 — Campaign JSON copy has no drift guard (same class as the v1 corpus duplication)  **NEW**
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.5 h · **Depends on:** QL-05 (lands in CI)
- **Evidence:** `src/campaigns/pslv-c59.json` (canonical YAML-compiled copy) and `src/web/src/data/pslv-c59.json` (runtime import) are currently **byte-identical** (md5-verified this pass) — but nothing prevents silent drift, which is exactly the failure mode that produced v1's BUG-06 corpus contradiction. The YAML is canonical; the JSON is a build artifact checked in by hand.
- **Fix:** CI step comparing the two (or generate the web copy at build time from the YAML).

### Resolved this pass (re-verified)
ARCH-01 (`DEFAULT_AAR_BASELINE` exported in `types/satellite.ts`, consumed by both call sites), ARCH-03 (synthetic-AAR badge in `AfterActionReviewModal.tsx`), ARCH-04 (FLEET_TASKS tiering).

---

## 6. Technical debt (effort + business impact)

### TD-01 — Git has no remote — single-disk single-point-of-failure  **STILL OPEN (Critical)**
- **Severity:** Critical · **Priority:** P0 · **Effort:** 0.25 h · **Depends on:** nothing
- **Evidence:** `git remote -v` → empty (re-verified 2026-09-09; still empty as of 2026-09-21). 15 commits in Sep 2026, clean history (secrets/datasets/coverage verified ignored in v2 and re-checked via `.gitignore`) — 24 commits total on `master` as of 2026-09-21 — exist only on this machine.
- **Fix:** `git remote add origin <private-repo> && git push -u origin master`. **Today.**

### TD-02 — Uncommitted verified work in the tree  **STILL OPEN (High), scope grown**
- **Severity:** High · **Priority:** P0 · **Effort:** 0.5 h · **Depends on:** TD-01 (push after)
- **Evidence (re-verified):** `git status --short` shows ~53 paths: the Blender satellite v2 (`build_satellite.py`, `satellite.glb` 1.24 MB, `SatelliteModelGLTF.tsx`, `gltfPipeline.test.ts`), the BUG-01..17 fix set across 25+ source/test files, doc updates, `_archive` moves, new `research/README.md` + `src/scenarios/README.md`, new `src/web/public/textures/` (earth/cloud sets). Web 261/261 and server 122/122 green with all of it in tree.
- **Fix:** commit in coherent slices (3D asset, bug-fix set, docs/archive), push. **Note:** `tsc --noEmit` in `src/server` fails (BUG-18) — fix that first or the first CI run on the new remote is red.

### TD-04 — Residual overstated UI claims  **REOPENED (partial regression of the v2 fix)**
- **Severity:** Medium (credibility) · **Priority:** P1 · **Effort:** 0.5 h · **Depends on:** none
- **Evidence (each verified 2026-09-09):**
  - [ScenarioAuthoringModal.tsx:289](src/web/src/components/scenarios/ScenarioAuthoringModal.tsx): "Scenario DSL compiles into deterministic injection vectors **loaded by MATLAB Production Server**." No MATLAB integration exists; the runtime loader is `src/web/src/scenarios/loader.ts`. v2 fixed the *Simulink* modal but missed this second modal carrying the same claim.
  - [RealDataStreamingModal.tsx:404](src/web/src/components/live/RealDataStreamingModal.tsx): badge "**Zero Synthetic Hallucinations** · Verified Agency Feeds Only" — marketing language in the exact class v2 removed from MLAnomalyMonitorModal. Reword to a factual statement ("live agency feeds; no synthetic interpolation").
  - SimulinkModelViewerModal re-verified **honestly framed** ("Architecture Roadmap", "Target latency", in-browser twin named authoritative) — TD-03 stays closed.
- **Business impact:** the vault's own claims register marks claim-inflation as the #1 diligence-killer; both fixes are minutes.

### TD-07 — Repository application code has no LICENSE file  **NEW**
- **Severity:** Medium · **Priority:** P2 · **Effort:** 0.25 h (+ decision) · **Depends on:** none
- **Evidence:** no `LICENSE*` at repo root (verified). README itself admits: "The repository application code itself carries no licence file yet; this is tracked for resolution before any external distribution." GIEC evaluators and any incubator partner cannot legally reuse or fork the code; datasets are already correctly licensed (CC BY 4.0 / Apache-2.0 / CC BY 3.0 IGO — verified in docs).
- **Fix:** choose and apply a licence (MIT or Apache-2.0 recommended for a pre-incorporation startup seeking adoption; proprietary if the strategy changes), record the decision in `docs/open-source-licenses.md`.

### TD-05 — 11.6 GB of redundant ESA zip archives on disk  **STILL OPEN (Low)**
- **Severity:** Low · **Priority:** P2 · **Effort:** 0.5 h (+11.6 GB reclaimed) · **Depends on:** TD-02 (separate deliberate step)
- **Evidence (re-verified, byte counts):** `datasets/raw/esa_adb/ESA-Mission{1,2,3}.zip` = 3.78 + 4.10 + 3.73 GB = **11.6 GB**, sitting beside their fully extracted trees and the csv/ conversion that is the actual serving path (async byte-offset index). Stale `src/web/test-results/` and `coverage/` debris also present.
- **Fix:** after one green server run against csv/, delete the zips; clean debris.

---

## 7. Consolidated priority register

| ID | Issue | Sev | Pri | Effort | Status | Target |
|---|---|---|---|---|---|---|
| TD-01 | No git remote — push everything | Critical | **P0** | 0.25 h | **OPEN — needs owner's remote URL** | immediately on remote creation |
| TD-02 | Commit ~53 dirty paths (3D asset + 17 bug fixes + docs) | High | **P0** | 0.5 h | **RESOLVED** (2 local commits; push pending TD-01) | 2026-09-09 |
| BUG-18 | server.ts:1673 TS2345 — server typecheck fails (CI-blocking) + UTF-8 row-count hazard | High | **P0** | 0.5–1 h | **RESOLVED** (binary-mode byte scan; tsc exit 0) | 2026-09-09 |
| QL-05 | CI triggers miss `master`; stale counts in job names | High | **P1** | 0.5 h | **RESOLVED** (master added; count-agnostic names; YAML parse verified) | 2026-09-09 |
| TD-04 | Residual false claims (MATLAB-loads-DSL, Zero-Hallucination badge) | Medium | **P1** | 0.5 h | **RESOLVED** (both reworded) | 2026-09-09 |
| BUG-19 | SARASWATI dead ANTHROPIC_API_KEY check | Medium | P2 | 0.25–4 h | **RESOLVED** (dead gate removed; honest simulated labeling; 3 regression tests) | 2026-09-09 |
| TD-07 | No LICENSE file for app code | Medium | P2 | 0.25 h | **RESOLVED** (MIT + attribution notes; README/licences doc updated) | 2026-09-09 |
| PERF-03 | satellite.glb 1.24 MB, no asset budget gate | Medium | P2 | 1–2 h | **RESOLVED** (283 KB via gltf-transform quantize; node contract tests green; 800 KB CI gate added) — DATED NOTE 2026-10-01: that single 800 KB cap was later SPLIT by file class. Today the gate is GLB <= 300 KiB and ONNX <= 800 KiB (`check_budget`, ci.yml:270-297), so the 800 KB figure above is the state as of 2026-09-09, not the current GLB budget. | 2026-09-09 |
| QL-07 | Doc drift: test counts, GLB size, env instructions | Low | P2 | 1 h | **RESOLVED** (all counts updated to measured 261/128 baselines) | 2026-09-09 |
| ARCH-06 | Campaign JSON copy drift guard in CI | Low | P2 | 0.5 h | **RESOLVED** (parity gate in web job) | 2026-09-09 |
| TD-05 | 11.6 GB ESA zips + debris cleanup | Low | P2 | 0.5 h | **RESOLVED** (zips + test-results/coverage debris deleted after green-gate verification; extracted trees + csv/ untouched) | 2026-09-09 |
| QL-06 | Dead module + empty tree + stale report.json | Low | P3 | 0.5–1 h | **RESOLVED** (calibration.ts deleted; src/models/models removed; report.json → _archive/reports/) | 2026-09-09 |
| SEC-04 | Non-constant-time secret comparison | Low | P3 | 0.25 h | **RESOLVED** (timingSafeEqual in both sites + 3 tests) | 2026-09-09 |
| SEC-05 | trust-proxy topology assumption unenforced | Low | P3 | 0.5–1 h | **RESOLVED** (boot warning + ORBITDECK_BEHIND_PROXY flag in compose) | 2026-09-09 |
| BUG-09 | Pause-window inject/tick ordering | Low | P3 | 1–2 h | **DEFERRED** | post-submission |
| ARCH-02 | server.ts split (2,382 lines at the time; 3,892 as of 2026-09-21) | Medium | P3 | 1–2 d | **STAGED** | post-submission |
| ARCH-05 | Process-local state blocks multi-instance | Medium | P3 | 3–5 d | **STAGED** | post-submission |
| BUG-01..08,10..17 | v2 bug-fix set | — | — | — | **RESOLVED** (verified) | 2026-09-07 |
| PERF-01/02, SEC-01..03, QL-01..04, ARCH-01/03/04, TD-03, TD-06 | v2 fix set | — | — | — | **RESOLVED** (verified) | 2026-09-07 |

---

## 8. Recommended timeline (to the Dec 25 2026 submission)

**Phase 0 — today (~2 h):** BUG-18 type fix (`tsc --noEmit` exit 0) → TD-02 commit in slices → TD-01 add remote + push → QL-05 add `master` to CI triggers and push again so the first-ever default-branch CI run is green. Exit: nothing load-bearing lives on one disk; CI is real.

**Phase 1 — this week (~half a day):** TD-04 honest-claims residuals (two modals) → BUG-19 (delete the dead key check or wire the proxy) → TD-07 licence decision → QL-07 documentation counts pass → SEC-04 `timingSafeEqual`. Exit: every claim in the UI and docs matches measured reality; first diligence red flag cleared.

**Phase 2 — by end of October (~1 day total):** PERF-03 GLB optimization + asset budget gate in CI → ARCH-06 campaign-drift guard → TD-05 zips/debris cleanup after a green server run → QL-06 dead-code removal. Exit: catalog down to Low/P3 and post-submission items only.

**Phase 3 — Nov–Dec buffer:** SEC-05, BUG-09 if the pause-state cycle is touched, rehearsal demos, mid-December freeze. ARCH-02 and ARCH-05 explicitly scheduled **after** submission.

**Dependency chain:** BUG-18 → TD-02 → TD-01 → QL-05 (first meaningful CI run) → ARCH-06/PERF-03 gates land in CI; TD-02 → TD-05 (keep the 11.6 GB deletion out of the model commit); ARCH-02 → ARCH-05 (extract state modules before making them shared).

---

*Method note: statuses above were re-verified on 2026-09-09 against source (grep/read with line evidence) and executed gates (tsc: web 0 / server 2; vitest: web 261/261, server 122/122; git status/remote; byte counts). Items marked RESOLVED carry inline source evidence from this pass or were spot-verified with the cited file:line; items marked OPEN were re-confirmed against the working tree today. Keep this register synced with the live counts at every pass.*
