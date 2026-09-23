---
title: "Wave 51 Folder Audits — Master Catalog & Implementation Order"
date: 2026-09-24
verified_at_commit: 52824ac223b79dc8e879d6ddf34e040b503adb2d
tags: [audit, codebase-map, wave-51, master-catalog]
---

# Wave 51 Master Catalog

Nine folder-owner agents (full tool access, subagents permitted) audited the
nine core folders read-only at HEAD 52824ac, each producing a 5-category
catalog (issues / enhancements / advanced features / new additions /
verification & testing) plus beyond-category findings. Every finding carries
file:line evidence; prior-audit claims were re-verified, not carried.

## Member reports

| # | Folder | Note | Key severity |
|---|---|---|---|
| F1 | sim | [[Sim Folder Audit 2026-09-23]] | 2 High, 3 Medium |
| F2 | state | [[State Folder Audit 2026-09-23]] | 1 High (mirror tear) |
| F3 | services | [[Services Folder Audit 2026-09-23]] | SVC-B1 verify before narrowing |
| F4 | mcc | [[MCC Folder Audit 2026-09-23]] | 4 P2 a11y/numerics/registry |
| F5 | 3d | [[3D Folder Audit 2026-09-23]] | 2 P2 worker-recovery |
| F6 | server | [[Server Folder Audit 2026-09-23]] | 3 High, 2 Medium |
| F7 | shared | [[Shared Folder Audit 2026-09-23]] | 2 High (journal unkeyed) |
| F8 | models | [[Models Folder Audit 2026-09-23]] | 2 High (metric cherry-pick) |
| F9 | scenarios | [[Scenarios Folder Audit 2026-09-23]] | 4 Medium-High (threshold drift) |

## Lead verification (trust but verify)

Spot-verified at cited lines BEFORE this synthesis (evidence-first):
- server.ts:1537 saraswati `req.body` destructure — CONFIRMED null-body crash path.
- server.ts:3763 unguarded `fs.promises.open` — CONFIRMED.
- server.ts:2554-2562 canJoinRoom instructor branch — partial: checks
  instructorSocketId presence, not createdBy ownership; full-function read
  owed at implementation time.
- 02_EPS-BAT-002.yaml:68 cites `EPS_ENABLE_EMERGENCY_SHEDDING`;
  commandVocabulary.ts:25-64 has only `EPS_SHED_NONESSENTIAL_LOADS` — CONFIRMED.
- physicsEngine.ts:940-951 battery critical at >55 °C, no voltage conjunct;
  YAML crit 45/emerg 55; rulebook emergency = temp AND voltage — CONFIRMED
  three-way drift.
- twinTransport.ts:521-540 fresh MainThreadTwinTransport on failover, pending
  commands replayed, no checkpoint seed — CONFIRMED directionally.
- twinStore.ts:168-175 local onSnapshot ingests regardless of following (only
  the alarm-announce flag flips) while onMirrorState ingests host state —
  CONFIRMED mirror-tear mechanism.

## Master severity rollup (priorities for implementation waves)

### Wave 52 — Critical/High correctness & safety (this phase)
1. **S1 (server B-2)** null-body crash → process-level async guard on all
   JSON routes. Effort ~1 d. Also closes B-3 (guarded fs open) in one pass.
2. **S2 (server B-6)** `canJoinRoom` must require the joining instructor to be
   the session's `createdBy` unless `session.instructorSocketId` is unset AND
   the token identity matches the room creator — closes cross-instructor room
   seizure. Effort ~2 d incl. tests.
3. **S3 (state MIRROR-TEAR)** gate the local transport's ingest while
   `following` (`twinStore.ts:168-175`). Effort ~1 d + twinStoreRoom test that
   RUNS the ticker.
4. **S4 (sim failover continuity)** seed the fallback twin from
   `restoreCheckpoint` (engine's only-callable, zero-caller API) + make the
   3 s liveness watchdog pause-aware (disarm on stopTicker). Effort ~3 d.
5. **S5 (sim TLE integrity)** add a TLE checksum validator (line1/line2 digit
   mod-10) with honest per-model altitude/period coherence assertions;
   regenerate or replace the 10 invalid TLEs in `spacecraftModels.ts`.
   Effort ~2 d (regeneration is the risky half — needs a vetted TLE source).
6. **S6 (scenarios threshold single-source)** machine-readable FOD thresholds
   in `src/shared`, consumed by engine alarms + scenario YAMLs + a new
   validator check — kills the three-way drift class. Effort ~3 d.
7. **S7 (scenarios command-reference)** schema-level assertion that every
   scenario `command_snippet` exists in `commandVocabulary` (fails closed,
   with a message naming the bad command). Effort ~1 d. Fix the existing
   EPS citation after.
8. **S8 (shared journal signing)** sign `chainHead` (RS256, reuse the
   RoundReceipt pattern) — an attacker-chosen fork must be undetectable no
   more. Effort ~2 d incl. verifier tests.

### Wave 53 — Medium/demo-quality
- 3d: dead-worker regeneration + request/protocol timeout (P2, ~2 d).
- mcc: WM flyout focus containment + numeric near-miss echo (P2, ~1 d each).
- services: SVC-B1 socket re-auth budget on wake; CSV formula-injection
  hardening (P2, ~2 d total).
- state: debrief fork-seed reset; per-listener try/catch fan-outs (P3-P2, ~2 d).
- server: graceful-shutdown drain fix; O(n²) journal write→append-only WAL
  (P2, ~3 d); `/metrics` auth (P2, 0.5 d).
- models: metadata freshness gate + full-metric surfacing (replaces the
  cherry-picked headline; P1 for pitch integrity, ~1 d).
- scenarios: `inject.parameters` wired into engine ramps; onset_time_s honored
  by the console path (P2, ~3 d).

### Wave 54 — Enhancements / advanced features (roadmap-grade)
- WebXR session mode (3d E-1 tractable 2-4 d) — Phase 3 item.
- Host mirror throttle 4-5 Hz; persistent mission sessions; replay-from-store.
- MathWorks N-API twin bridge (models A-1/A-2) — Phase 2 item.
- comms/thermal scenario packs (8 new YAMLs) — Phase 1.2 item.

## Verification & testing strategy (composite, category 5/6)

1. Additive tests only; each fix ships with a sensitivity probe (revert the
   fix → test goes red) before commit.
2. New gates: TLE checksum/coherence unit block; scenario
   threshold-vs-rulebook + command-reference validator extensions; journal
   fork-tamper negative; worker-death/hang protocol tests; a ticker-running
   mirror-tear test.
3. Missing lanes to add to CI when a remote exists: server load/soak via the
   existing `k6-load.js`, visual-regression track, graceful-shutdown test.

## Closeout discipline

Every implementation wave follows the standing recipe: disjoint ownership,
lead-only files untouched except by lead, tests never edited to pass, gate
wording must match commands actually run (four-point check, member by
member), full gates green, GRAND_FLEET entry, single commit. No push (no
remote).