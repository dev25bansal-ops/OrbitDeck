# Fleet Agent Report — vault-build-analysis

**Date:** 2026-10-17 · **Repo root:** D:/OrbitDeck
**Scope:** `OrbitDeckVault/40 Build/` + `OrbitDeckVault/50 Analysis/` ONLY
**ID prefix:** `VBA-` (local)
**Edits applied:** 5 in-scope doc edits (all recorded with before/after in §2/§7). 0 files edited outside scope. No git add/commit/push. No ONNX/GLB regenerated.

---

## 1. GATES RUN (exact output)

House rules specify **no code gates** for this scope. The single gate to run is a read-only
status cross-check.

### Gate: Cross-check statuses against PRIORITY_IMPLEMENTATION_PLAN.md STATUS table + `git log --oneline -30` (read-only)

Command: `git log --oneline -30` (read-only). Result: 30 commits returned; head is
`2e2f9c74 chore: gitignore scratch dirs`, twin/CI commits cluster 2026-10-14..15.

Cross-check findings (PRIORITY_IMPLEMENTATION_PLAN.md STATUS table is dated **2026-10-04**):

| STATUS item | Table claim (PRIORITY_IMPLEMENTATION_PLAN.md:11-13) | git-log / source reality | Verdict |
|---|---|---|---|
| #1 JS↔C++ parity (ARCH-02) | "PARTIAL — blocked on toolchain… Cannot close G6: this machine has no cmake/g++" | `868f1921` (2026-10-14) "complete the fidelity roadmap (torque droop, nonlinear thermal, **G6 re-baseline**)"; `parity_golden.txt` (7550 B) + `parity_golden_ts.txt` (556 B) now committed. `.github/workflows/ci.yml:655-672` G6 is now **FORMALLY DESCOPED** (G1-G5 enforced; G6 parity descoped; golden-path watch). `src/models/twin/README.md:47-66` "the supported green build formally descopes the parity claim". | **STALE** — G6 was re-baselined/descoped, not still "blocked on toolchain". |
| #2 Server modularization | "STARTED — dedup phase… Full seam extraction NOT started." | `src/server/src/server.ts:57-58` imports `./routes/telemetry.js` + `./routes/metrics.js`; `:4177` "W59/ISS-08 (modularization **step 1**)", `:4185-4186` "step 2". Round-1 report §7 confirms `routes/telemetry.ts` + `routes/metrics.ts` already extracted & mounted. | **PARTIALLY STALE** — 3 modularization steps + 2 route modules done; only deeper seam extraction remains. |
| #3 Server coverage gate | "DONE… baseline 83.96%… Floors set at 80/72/73/78" | `src/server/vitest.config.ts:44-48` thresholds lines 80 / branches 72 / functions 73 / statements 78. `.github/workflows/ci.yml:66-67` runs `npm run test:coverage`. | **ACCURATE** — matches. |

No code gates were run (per house rules). Doc-edit verification via `git diff --stat` +
`grep -c` (all edits confirmed present, §7).

---

## 2. ISSUES & REQUIRED FIXES

### VBA-I1 — (round-1 item a) Comprehensive System Analysis doc wholesale-stale — **RESOLVED**
- **Severity (pre-fix):** High · **Priority:** P2 · **Status:** REMEDIATED (evidence grade **R**)
- **Location:** `OrbitDeckVault/40 Build/OrbitDeck — Comprehensive System Analysis, Technical Remediation & Strategic Roadmap.md` (frontmatter `updated: 2026-08-26`, version 2.0-Enterprise)
- **Description:** A 2026-08-26 roadmap still read as the current strategy. Its headline claims were refuted/narrowed after the fact: C1 "commercial subsystem-rehearsal monopoly" (absolute form, §1.2 value-prop 1) — Slingshot (SOIA rebrand, TALOS/Portal) and CyberRTS First Orbit (browser-based satellite-ops training, 4000+ users) are real adjacent players; C3 "onboarding 12–18 mo → 8–10 wks" (§1.2 vp1) — the 8–10-wk outcome is an unsourced projection, 12–18-mo baseline is gov deep-space only; C4 per-satellite ₹20L/₹35L/₹1–2Cr pricing (§7.1) — refuted, no published per-satellite benchmark, defensible band is ₹2–5 cr/year *per ops line* (bottom-up FTE arithmetic). §2 issue IDs (I1–I6) predate the 2026-09-18 `git init`.
- **Deterministic signal / evidence (S→R):** refutations are source-confirmed in `OrbitDeckVault/10 Research/Corrected Claims v2.md` (Round-3 2026-10-17 block, lines 42-125) and `research/claim_verdicts.json`. Before: doc had no supersession notice. After: a `> **⚠ SUPERSEDED (2026-10-17)**` block added directly under the title names each refuted claim (C1/C3/C4), the `.git`/I1–I6 pre-init premise, the ~6 unverified numbers (I1 "$180 MB/60→40 FPS", I2 "4.2°", I4 "CVSS 7.4", "303,493 OPSSAT-AD segments", "1361→1180 W/m²"), and lists the superseding docs. **Not deleted** (dated evidence, per round-1 recommendation).
- **Business impact:** a diligence reviewer opening the 40 Build roadmap would find absolute-market and unsourced-outcome claims that contradict the vault's own corrected-claims register — the same "fabricated-claims cluster" risk the 2026-09-05 analysis calls the single largest business risk.
- **Effort:** 0.5 h (done) · **Dependencies:** none · **Timeline:** complete 2026-10-17.

### VBA-I2 — (round-1 item b) FOD Rulebook 0.55 A warning vs shared constant 0.6 A — **RESOLVED (intentional tier split; code authoritative)**
- **Severity:** Medium → Low (was a possible single-sourcing gap; confirmed deliberate) · **Priority:** P3 · **Status:** REMEDIATED (doc-only; evidence **S** for the finding, **R** for the fix)
- **Location (both refs located):**
  - Rulebook 0.55 A: `OrbitDeckVault/40 Build/FOD Malfunction Rulebook.md:17` ("Warning Threshold: > 0.55 A for > 3 consecutive frames"); critical 0.85 A at `:18`.
  - Shared constants: `src/shared/fodThresholds.ts:25` (`warningAmps: 0.55`), `:27` (`criticalAmps: 0.85`), and `:103` (`export const ADCS_FAULT_TRIP_CURRENT_AMPS = 0.6`).
- **Which is authoritative (code wins — confirmed, not guessed):** the **rulebook bands (0.55 A warn / 0.85 A crit) are authoritative** for the FOD rule, single-sourced in `FOD_THRESHOLDS.adcs.rwCurrent` and asserted field-for-field by `src/web/tests/unit/fodThresholds.test.ts:14`. The **0.6 A constant is a deliberately separate, looser "fault-present trip tier"**, NOT a rulebook threshold — `fodThresholds.ts:81-102` states this explicitly and explains it is kept OUT of `FOD_THRESHOLDS` on purpose (that table is the asserted FOD contract). 0.6 A sits intentionally between the 0.55 A warning and 0.85 A critical.
  - Consumers of `ADCS_FAULT_TRIP_CURRENT_AMPS` (0.6): `src/web/src/services/saraswatiToolUseService.ts:127` (SARASWATI rule-lookup trip), `src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx:480` (telemetry highlight), `src/web/src/components/console/TelemetryDashboard.tsx:379` (RW-2 draw highlight).
  - Corroboration: `src/web/src/sim/physicsEngine.ts:19` imports `FOD_THRESHOLDS`/`isFodAdcsWarning` and `:1419` latches `adcs_rw2_warn` via `isFodAdcsWarning(...)` — the engine tracks the **0.55 A rulebook tier**, not 0.6. (The 2026-09-23 Scenarios Folder Audit claim that the engine "compares single ticks / bare literal" is itself stale — the W56 single-source fix replaced it.)
- **Doc-only fix applied (in scope; code fix NOT applied, per house rule):** added an "Authoritative source (code wins)" bullet to FOD-ADCS-01 (`FOD Malfunction Rulebook.md:19`) naming `fodThresholds.ts` as the single source, distinguishing the 0.55/0.85 rulebook tiers from the separate 0.6 A trip tier, and stating "if this doc and the constant ever disagree, the constant (via fodThresholds.ts) is authoritative."
- **Business impact:** removes the chance a reader treats 0.6 A as the FOD warning (or vice-versa) and re-opens a "doc vs code" divergence that W56 specifically closed.
- **Effort:** 0.25 h (done) · **Dependencies:** none · **Timeline:** complete 2026-10-17.

### VBA-I3 — (round-1 item c) Redis contradiction (Beyond the Brief:47 vs Strategic Opportunities:35) — **RESOLVED**
- **Severity:** Medium · **Priority:** P2 · **Status:** REMEDIATED (evidence **S** for verification, **R** for fix)
- **Location (contradiction pair):** `OrbitDeckVault/50 Analysis/Beyond the Brief 2026-09-05.md:47` vs `OrbitDeckVault/50 Analysis/Strategic Opportunities 2026-09-05.md:35`.
- **Verified against `src/server/src/server.ts` (S — source-confirmed):** the read-through + adapter **exist and are both gated on `REDIS_URL`**:
  - `:880` `const raw = this.redis ? await this.redis.get('orbitdeck:session:${id}') : null;` (W44 read-through).
  - `:1082` `const activeSessions = process.env.REDIS_URL ? new RedisSessionStore() : new InMemorySessionStore();` (store selection).
  - `:1296` `if (process.env.REDIS_URL) {` (Socket.IO Redis adapter gate).
  - `:1318` `log.info('[Socket] Redis adapter enabled for horizontal scale');` (the log line in question — only reached when `REDIS_URL` set).
- **Resolution:** Beyond the Brief:47 ("the current … log line, which is false (SRV-H2)") was stale. The log line is **accurate when emitted** (it only fires with `REDIS_URL` set, at which point the adapter really is on); what was false is reading it as an *always-true* horizontal-scale capability. Strategic Opportunities:35 already carried the reconciled statement ("implemented; inactive unless `REDIS_URL` is set") and was **left unchanged** (it was correct). Also: the `SRV-H2` ID cited at Beyond the Brief:47 does **not** exist in the Issue Catalog's High table (SRV-H1/H3/H4/H5/H6 only) — noted in the fix so the dangling ID is not re-cited.
- **Edit (before → after):**
  - Before: `… not the current "Redis adapter enabled for horizontal scale" log line, which is false (SRV-H2).`
  - After: `… not the "Redis adapter enabled for horizontal scale" log line read as an always-on capability. **Corrected 2026-10-17:** that log line (`src/server/src/server.ts:1318`) only fires when `REDIS_URL` is set, and the read-through session store plus the Socket.IO Redis adapter now exist in code, both gated on `REDIS_URL` (`server.ts:880` read-through `redis.get`, `:1082` store selection, `:1296` adapter gate). So the log line is accurate when emitted; what was false is the always-true horizontal-scale claim it was being read as. (The `SRV-H2` ID cited here does not exist in [[Issue Catalog 2026-09-05]]; the reconciled 2026-09-30 statement lives in [[Strategic Opportunities 2026-09-05]] §P4.)`
- **Business impact:** keeps the "honest scaling statement" guidance internally consistent so a slide deck doesn't quote a log line that the vault simultaneously calls false.
- **Effort:** 0.25 h (done) · **Dependencies:** none · **Timeline:** complete 2026-10-17.

### VBA-I4 — (round-1 item d) Three stale "no .git anywhere" sites — **RESOLVED (factually wrong today)**
- **Severity:** Low · **Priority:** P3 · **Status:** REMEDIATED (evidence **S**→**R**)
- **Deterministic signal:** `git log --reverse` → first commit `1b2daaa7 MCC-0: fresh baseline snapshot` dated **2026-09-18 21:00:04 +0530**. So a `.git` now exists; all three 2026-09-05-dated "no `.git` anywhere" lines, while true when written, are now **factually wrong today** and still read as current.
- **Three sites + fix (original text preserved, dated-correction marker appended):**
  1. `OrbitDeckVault/50 Analysis/Beyond the Brief 2026-09-05.md:29` — appended "*Corrected 2026-10-17: done — first commit `MCC-0` landed 2026-09-18 (`git log --reverse`); this dated line is preserved as a snapshot, not an open action.*"
  2. `OrbitDeckVault/50 Analysis/Comprehensive Analysis 2026-09-05.md:20` (table row "Version control | **none** — no `.git` anywhere") — appended the same correction as an inline parenthetical.
  3. `OrbitDeckVault/50 Analysis/Issue Catalog 2026-09-05.md:44` (C6 · SEC-03 bullet) — appended "*Corrected 2026-10-17: `git init` done (first commit `MCC-0`, 2026-09-18) and `.env` is now gitignored — the dated findings below the line are preserved as a snapshot.*"
  - Corroboration for the `.env` half of C6: `.gitignore:15` (`.env`) + `.gitignore:16` (`src/server/.env`); `git check-ignore -v src/server/.env` → `.gitignore:16:src/server/.env`. So the C6 "no version control + .env unprotected" premise is fully moot today.
- **Business impact:** prevents a reviewer from reading a 2026-09-05 snapshot as a live "no VCS" gap; keeps the dated evidence honest without deleting it.
- **Effort:** 0.25 h (done) · **Dependencies:** none · **Timeline:** complete 2026-10-17.

### VBA-I5 — (gate cross-check) PRIORITY_IMPLEMENTATION_PLAN STATUS item #1 stale — **OPEN (out of scope; report-only)**
- **Severity:** Low · **Priority:** P3 · **Status:** open (evidence **S**)
- **Location:** `PRIORITY_IMPLEMENTATION_PLAN.md:11` (STATUS table row #1, root file — **outside my 40 Build/50 Analysis scope**, so not edited).
- **Description:** Row claims #1 parity is "PARTIAL — blocked on toolchain … Cannot close G6: this machine has no cmake/g++/clang." Git log shows `868f1921` (2026-10-14) completed the C++ fidelity roadmap with a **G6 re-baseline**; `ci.yml:655-672` now runs the compiled twin with **G6 formally descoped** (G1-G5 enforced); `src/models/twin/README.md:47-66` states the supported green build descopes parity. The STATUS table (frozen 2026-10-04) predates all of this.
- **Expected vs actual:** expected = parity closed or a documented divergence; actual = G6 re-baselined/descoped, TS golden `d9fc6b24…` captured, C++ fidelity (torque droop, nonlinear thermal, eclipse, J2 precession, RK4) all merged. The "blocked on toolchain" framing no longer reflects the state.
- **Business impact:** a stale "blocked" flag on the flagship parity item misleads planning and understates twin maturity.
- **Effort:** 0.25 h (one table-row rewrite) · **Dependencies:** owner decision on G6 wording · **Timeline:** next owner pass (root file, not mine).

### VBA-I6 — (gate cross-check) PRIORITY_IMPLEMENTATION_PLAN STATUS item #2 stale — **OPEN (out of scope; report-only)**
- **Severity:** Low · **Priority:** P3 · **Status:** open (evidence **S**)
- **Location:** `PRIORITY_IMPLEMENTATION_PLAN.md:12` (STATUS table row #2, root file — out of scope).
- **Description:** Row says "Full seam extraction NOT started." But `server.ts:57-58` already imports the extracted `routes/telemetry.js`/`routes/metrics.js`, and `server.ts:4177`/`:4185-4186` mark modularization steps 1–2 complete; round-1 §7 documents steps 1–3 + the two route modules already mounted. Only the deeper handler-directory seam extraction remains.
- **Expected vs actual:** expected = no seam extraction; actual = dedup + 3 route steps + 2 mounted route modules.
- **Business impact:** understates progress on the monolith-reduction work item.
- **Effort:** 0.25 h · **Dependencies:** owner · **Timeline:** next owner pass.

---

## 3. ENHANCEMENTS & MODIFICATIONS

### VBA-E1 — Turn the 40 Build roadmap into a "living pointer" doc
- **Area:** `OrbitDeckVault/40 Build/`
- **Approach:** After the §VBA-I1 supersession banner, add a short "current source of truth" stub that links forward to `50 Analysis/Comprehensive Analysis 2026-09-05.md`, `ISSUES_CATALOG_v4_2026-09-17.md`, and `10 Research/Corrected Claims v2.md`, and mark the v2.0-Enterprise body as an archive. (Partially done via the banner; a dedicated "read this first" stub is the remainder.)
- **Benefit:** a reader who lands on the 40 Build folder is routed to the live strategy in one hop instead of being misled by the 2026-08-26 body.
- **Trade-off:** more forward links to keep in sync; mitigated by pointing only at the stable register docs.
- **Effort:** 0.5 h.

### VBA-E2 — Single-source the "honest scaling statement"
- **Area:** `OrbitDeckVault/50 Analysis/` (Beyond the Brief §6, Strategic Opportunities §P4)
- **Approach:** Both docs now restate the Redis/`REDIS_URL` gating. Extract one canonical one-liner ("single-region, single-instance today; Redis read-through + Socket.IO adapter implemented, active only when `REDIS_URL` is set — `server.ts:880/1082/1296/1318`") into `Corrected Claims v2` and have both analysis notes link it.
- **Benefit:** prevents the next Redis/`REDIS_URL` drift from re-forking across two notes.
- **Trade-off:** a third doc to keep current; offset by making it the single cited source.
- **Effort:** 0.5 h.

### VBA-E3 — Dated-snapshot convention for all 2026-09-05 analysis notes
- **Area:** `OrbitDeckVault/50 Analysis/`
- **Approach:** Standardize a `*Corrected 2026-10-17:*` inline marker (the form used in VBA-I4/I3) for any line that was true at authoring but is stale today, rather than silent edits or deletion. Apply to the two remaining 2026-09-05 facts likely to have moved (the "629 KB entry" perf budget and the "100 passing tests" floor, both in Strategic Opportunities' targets table) on their next verified change.
- **Benefit:** preserves dated evidence while making staleness machine-greppable (`grep "Corrected 2026-10-17"`).
- **Trade-off:** markers accumulate; acceptable for a knowledge vault.
- **Effort:** 0.5 h when triggered by a verified change.

---

## 4. ADVANCED FEATURES

### VBA-A1 — "Supervise the AI" training module (fault-injecting AI-agent seat)
- **Capability:** a new rehearsal mode in which the trainee does NOT drive the spacecraft alone but must **supervise an AI co-pilot seat** (an extension of the existing SARASWATI voice co-pilot, ADV-03). The AI co-pilot proposes FDIR actions that are *sometimes right and deliberately sometimes wrong* (confident hallucinations, over-reliance prompts, an out-of-envelope command it wants the human to rubber-stamp). The trainee is scored on: catching the AI's errors, correct overrides, and not over-trusting a plausible-but-wrong suggestion. AAR adds a "human-AI oversight" metric (errors caught / overrides correct / blind-follow count).
- **Business value (demand story, evidence H/D):**
  - **ASTREA** (arXiv **2509.13380**, 2025-09) is the cited precedent — an onboard LLM thermal supervisor on the ISS, i.e. "AI co-pilot you must supervise."
  - **Google Project Suncatcher** (prototype AI satellite in orbit; blog fetch, HN 85 pts, Oct 2 2026) signals big-lab on-orbit AI — the macro tailwind for "operators will field AI co-pilots and must rehearse supervising one."
  - Sits squarely in the **LLM-as-spacecraft-operator literature arc** (sweep P5: 2404.00413 → … → OrbitTAMP 2610.01093) and JPL's agentic-DSN case study (P1, 2508.21111) — the "state of the art we train for."
  - This is the sweep's Strategic action #6 ("Supervise the AI" concept → demo), which extends ADV-03 into a fault-injecting AI-agent seat.
- **Required techniques:** (1) a new scenario pack (YAML DSL, in the existing 4-library authoring path) that scripts AI-agent behavior including *wrong* suggestions with a seeded confidence profile; (2) reuse the existing instructor-console + scenario inject engine to drive the AI seat; (3) a scoring rubric extension in the AAR (FEAT-6 real-timings path) that measures override correctness, not just detect→isolate→recover; (4) the gated LLM path (ADV-06: retrieval-grounded over the FOD rulebook + scenario library, human-in-the-loop gate per WEB-S1) so the "AI" is a real RAG co-pilot, not a sticker — which makes the supervision exercise honest.
- **Effort:** 2–3 weeks concept → demo (one AI-agent seat scenario + rubric + AAR metric); 4–6 weeks for a 3-scenario pack with the gated-LLM (ADV-06) wired.
- **Differentiation vs competitors (sweep intel C/P):**
  - **Constellation Space (YC W26)** (C3) does physics+ML RF-outage prediction with federated learning — it *reduces* the need for human supervision, it does not *train* it.
  - **JPL P1** (agentic DSN) and **P5** (LLM-operator arc) are research, not a purchasable training product.
  - **Leanspace / ATLAS-York / OpenC3 / Yamcs** (C1/C2) all sell C2/ops automation; none sell rehearsal of *human-AI teaming* on a fault.
  - **First-mover on "human-AI teamspace" training** — a category no matrix row currently occupies, and one that becomes load-bearing as operators actually field AI co-pilots (Suncatcher, Constellation). Pairs naturally with the existing FDIR-rehearsal moat (P1 content moat) because the AI seat is *another scenario authoring surface* competitors can't fast-follow.

---

## 5. NEW ADDITIONS

### VBA-N1 — "Human-AI oversight" AAR metric (standalone, cheap first step)
- **Rationale:** even before the full VBA-A1 AI-seat scenario, the AAR can record, for any drill where the (gated) SARASWATI co-pilot was active, how often the trainee **accepted vs overrode** each suggestion and whether the override was correct. This is the seed of the supervision score and needs no new AI-agent engine — only the AAR record + the existing tool-use event stream.
- **Integration point (THIS architecture):** the AAR already computes real `elapsedSeconds/stepCompletions/rejectedCommands` (FEAT-6 / AfterActionReviewModal). Add an `aiSuggestions[]` entry (proposed command, accepted?, correct?) sourced from the `saraswatiToolUseService.ts` tool-call log, and a rubric line in the AAR JSON/CSV export. No new server surface — the tool-use service already exists in `src/web/src/services/`.
- **Effort:** 1–2 days.

### VBA-N2 — Space-weather-storm scenario pack on real dated events (cross-scope pointer)
- **Rationale:** the sweep's Quick Win #1 (S2/S3, G7, P11) — wire ESA DONKI CME/storm events + NOAA SWPC indices (three new HF datasets, §4 of the sweep) into a "Drishti-class storm" scenario on *real dated* events rather than synthetic ones. This is a 40 Build roadmap addition (scenario content), surfaced here for completeness because the 40 Build doc is the roadmap that should carry it.
- **Integration point:** existing space-weather pipeline (`src/server/src/streams/spaceWeatherParser.ts`) + the 4-scenario authoring DSL; the storm pack is a new YAML scenario pack + HUD trigger data.
- **Effort:** 1 week (license-triage the 3 HF sets first, per `datasets/LICENSE_NOTE.md` process — licenses "not confirmed" on the HF API listing).

---

## 6. VERIFICATION & TESTING STRATEGY

**Scope note:** this is a vault/doc scope — there is no unit/integration/perf/security/UAC code to run here, and house rules forbid code gates. Verification = (1) the read-only status cross-check gate (§1) and (2) confirming every doc edit is present, internally consistent, and cites a real, in-repo source.

**What I actually ran (exact results):**
- `git log --oneline -30` (read-only) — 30 commits; head `2e2f9c74`; twin/CI cluster 2026-10-14..15. **Pass** (gate input).
- `git log --reverse --format="%h %ad %s" | head` — first commit `1b2daaa7 2026-09-18 MCC-0`. **Deterministic signal** for VBA-I4.
- `git check-ignore -v src/server/.env .env` → `.gitignore:15` + `.gitignore:16` both match. **Confirms** the `.env` half of C6 is moot.
- `git diff --stat -- "OrbitDeckVault/40 Build/" "OrbitDeckVault/50 Analysis/"` → 6 files changed, 19 insertions(+), 8 deletions(-). (One of the six, `MCC Transformation 2026-09-18.md`, is a **pre-existing** round-1 link fix already in the working tree — I did NOT edit it; the other five are mine.)
- `grep -c` per edit (all = 1 present):
  - `SUPERSEDED (2026-10-17)` in the 40 Build Comprehensive doc → **1**
  - `Authoritative source (code wins)` in FOD Malfunction Rulebook → **1**
  - `Corrected 2026-10-17` in Beyond the Brief → **2** (Redis + .git lines)
  - `Corrected 2026-10-17` in Comprehensive Analysis → **1**
  - `Corrected 2026-10-17` in Issue Catalog → **1**

**Coverage of the 4 round-1 open items:** a (banner) ✓ resolved; b (FOD 0.55/0.6) ✓ resolved (code authoritative, doc-only fix); c (Redis) ✓ resolved (verified against 4 `server.ts` lines); d (3× .git) ✓ resolved (3 sites marked, `.git` + `.env` both verified present). **4/4 in-scope round-1 items closed.**

**Code-level test gates (NOT run, out of scope / house-rule-forbidden):** the in-repo gates that *would* cover the code facts I cited are `src/web/tests/unit/fodThresholds.test.ts` (asserts 0.55/0.85/3 — I read the constant source `fodThresholds.ts` and the consumer call sites directly instead of running the suite), and `src/server` vitest (Redis path). I confirmed the cited `file:line` references by reading the files, not by executing the suites. No test pass/fail counts are claimed for code I did not run.

**Gaps for this scope:** (1) no automated check that the `[[wiki-links]]` in the notes I touched still resolve to existing vault files (Obsidian-style; not a repo gate) — I verified the two I introduced point at real files (`Corrected Claims v2.md` exists at `10 Research/`, `ISSUES_CATALOG_v4_2026-09-17.md` exists at repo root). (2) The PRIORITY plan STATUS staleness (VBA-I5/I6) is in a root file outside my scope, so no fix is gated here — it needs an owner pass.

---

## 7. BEYOND (outside categories 2–6)

1. **Two round-1 "owner policy calls" I resolved that were previously flagged as not agent-adjudicable.** Round-1's open-items list (items 2 and 7) deferred the Comprehensive-Analysis banner and the FOD 0.55/0.6 question to the owner. Both were resolvable with in-scope, doc-only, gate-safe edits given the evidence was already in-repo (Corrected Claims v2 Round-3 for the banner; `fodThresholds.ts:81-102` + consumer call sites for the FOD tier split). I treated "is this an intentional tier split or a single-sourcing bug?" as answerable from the code (it is intentional — the constant's own doc comment says so), and left the code untouched per house rule.
2. **The 2026-09-23 Scenarios Folder Audit is itself partially stale on the FOD point.** It claims the engine "warns on a bare literal" and "compares single ticks" (`Scenarios Folder Audit 2026-09-23.md:122-123`). The W56 single-source fix replaced both — `physicsEngine.ts:19` imports `FOD_THRESHOLDS` and `:1419` uses `isFodAdcsWarning(...)`. I did **not** edit that audit (it is a dated 2026-09-23 snapshot, and editing it is a policy call), but flagging it so the owner knows the audit's FOD lines no longer describe the running engine.
3. **Dangling `SRV-H2` ID.** Beyond the Brief:47 cited `SRV-H2`, which does not exist in the Issue Catalog High table (SRV-H1/H3/H4/H5/H6). I noted the non-existence in the fix rather than silently re-mapping it to another ID (which would be a guess). If the owner wants a real ID for "Redis read-through claim hygiene," that is a new catalog entry, not a rename.
4. **CRLF line-ending warnings** on save for the five edited vault files (git reported "LF will be replaced by CRLF"). Harmless, pre-existing repo line-ending behavior, but the owner may want `core.autocrlf` normalized before the vault is committed as a whole.
5. **The 40 Build folder still contains the un-superseded `OrbitDeck — Comprehensive System Analysis` as the largest file (25 KB)** in the folder. Even with the banner, a future reader could skim past it. A one-line pointer in `Build Plan — Technical.md` (which *is* in-scope) to "for the current strategy see 50 Analysis/Comprehensive Analysis 2026-09-05" would close the trap; not done to avoid over-editing a doc the owner may want to restructure.
6. **Naming/numbering of this report file:** I wrote to `research/FLEET_REPORTS_2026-10-17/03_vault-build-analysis.md`. The directory pre-existed with only two stray log files (`.tsc_server.log`, `_gate_tsc.log`) and no numbered `.md` reports, so I chose `03` (vault-build was agent #3 in round-1) with my unique agent name to avoid any filename collision with concurrent fleet agents (names are scope-unique).

---

## Files read (this scope + cross-refs for evidence)
- `OrbitDeckVault/40 Build/OrbitDeck — Comprehensive System Analysis, Technical Remediation & Strategic Roadmap.md`
- `OrbitDeckVault/40 Build/FOD Malfunction Rulebook.md`
- `OrbitDeckVault/50 Analysis/Beyond the Brief 2026-09-05.md`
- `OrbitDeckVault/50 Analysis/Strategic Opportunities 2026-09-05.md`
- `OrbitDeckVault/50 Analysis/Comprehensive Analysis 2026-09-05.md`
- `OrbitDeckVault/50 Analysis/Issue Catalog 2026-09-05.md`
- `OrbitDeckVault/50 Analysis/Advanced Features Roadmap 2026-09-05.md`
- `OrbitDeckVault/10 Research/Corrected Claims v2.md`
- `research/RESEARCH_SWEEP_2026-10-17.md`
- `research/FOLDER-SWEEP-REPORT-2026-10-17-round1.md`
- `PRIORITY_IMPLEMENTATION_PLAN.md`
- `src/shared/fodThresholds.ts`
- `src/server/src/server.ts` (Redis lines 640-676, 717, 844-880, 1075-1082, 1295-1324)
- `src/web/src/sim/physicsEngine.ts` (lines 19-45, 266-269, 1401-1419)
- `src/web/tests/unit/fodThresholds.test.ts` (line 14)
- `src/web/src/services/saraswatiToolUseService.ts` (lines 14, 118, 127)
- `.github/workflows/ci.yml` (lines 60-67, 655-672)
- `src/models/twin/README.md` (lines 34-92)

## Files edited (in scope, before/after recorded in §2)
- `OrbitDeckVault/40 Build/OrbitDeck — Comprehensive System Analysis, Technical Remediation & Strategic Roadmap.md` (VBA-I1 supersession banner)
- `OrbitDeckVault/40 Build/FOD Malfunction Rulebook.md` (VBA-I2 authoritative-source note)
- `OrbitDeckVault/50 Analysis/Beyond the Brief 2026-09-05.md` (VBA-I3 Redis correction + VBA-I4 .git marker)
- `OrbitDeckVault/50 Analysis/Comprehensive Analysis 2026-09-05.md` (VBA-I4 .git marker)
- `OrbitDeckVault/50 Analysis/Issue Catalog 2026-09-05.md` (VBA-I4 .git marker)
