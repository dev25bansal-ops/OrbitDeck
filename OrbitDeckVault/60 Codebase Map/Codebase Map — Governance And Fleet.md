---
tags: [codebase-map, governance, meta, build]
updated: 2026-09-21
---

# Codebase Map — Governance And Fleet

> How this repo is actually worked on: a rolling mission board, a hard concurrency cap, five sequential gates, and an unattended loop. Read end to end 2026-09-21.

## 1 · The three governance files

| file | job | authority |
|---|---|---|
| [`GRAND_FLEET.md`](../../GRAND_FLEET.md) | 200-mission board: owner, scope, disposition per mission ID | **source of truth for mission state** |
| [`FLEET_OPS.md`](../../FLEET_OPS.md) | the *rules* the loop runs under — limits, ownership, gates, per-run procedure | source of truth for **process** |
| [`MCC_FLEET.md`](../../MCC_FLEET.md) | waves 1–6 MCC ledger | archived; `README.md:136` says so |
| [`FLEET_TASKS.md`](../../FLEET_TASKS.md) | W01–W100 packages, 60 DONE / 40 STAGED | explicitly self-superseded at `:3-5`; the STAGED list is the fallback backlog |

## 2 · Hard limits, and why each exists

| rule | basis |
|---|---|
| **≤10 concurrent members** | Measured, not stylistic: fleet load above it produced a physics-test flake. Read-only audit missions fan out wide — this campaign ran 8 then 5 |
| **Never `git push`** | The loop is local-only. Publishing is a human decision |
| **Never `reset --hard` / `checkout --` / `clean`** | The tree holds other members' uncommitted work; losing it costs waves |
| **Commit only on green gates** | A red commit is worse than none: it poisons every later bisect |
| **Halt and report on red** | Do not retry destructively; do not weaken a test to make it pass |
| **No new dependencies** | `renovate.json` owns dependency policy; a member choosing a library is an unreviewed supply-chain event |
| **A report is not evidence** | Wave 41: one member's interim report invented files, line numbers and failed attempts that its own exit ledger disproved, while its final report and shipped fix were sound. Same member, same file, both outcomes. Reports now must paste `grep -H` output from their own log files and `git status --short`, and the lead diffs and re-runs before any claim reaches a register |

## 3 · File ownership

Write missions declare a **disjoint** file set before dispatch. Shared files — `server.ts`, `physicsEngine.ts`, `twinStore.ts`, `ModalLayer.tsx`, `commandVocabulary.ts`, `index.css` — are **lead-only**: single owner by construction, so parallel edits merge-conflict every time. A mission that needs one files a ticket instead of editing.

This rule has a measurable cost. `server.ts` has outgrown the 3,763 lines this note first recorded — read `repo.serverTsLines` in [`docs/continuous-build/health.json`](../../docs/continuous-build/health.json) rather than trusting a number typed into prose — three tickets sit permanently blocked behind it, and the split (W43, "2–3 day refactor at ~2,300 lines; high regression risk") has been deferred three weeks. The rule that prevents collisions is now the ceiling on throughput — see [[Codebase Map — Server Gateway]] §7.

## 4 · The five gates, run sequentially

```
cd src/web    && npx tsc -b
cd src/server && npx tsc --noEmit
cd src/web    && npx vitest run
cd src/server && npx vitest run --no-file-parallelism
cd src/web    && npm run build
```

Parallel test runs contend on the same disk. The tree is large enough that a plain `find .` exceeds a 2-minute command timeout, so scans go through the indexed search tools rather than the shell — this is not a style preference, both limits were hit in practice.

Baseline at checkpoint `1f056e7`: web 87 files / 1,460 tests, server 29 files / 347 tests, both `tsc` clean, build exit 0. A green wave may only **raise** these counts — the current measured values live in [`docs/continuous-build/health.json`](../../docs/continuous-build/health.json), which is generated from a real run and never retyped; live docs link it (Doc Accuracy Register §6/§8).

The five above are the floor, not the whole gate set. Since Wave 34/40 the authoritative list is `.github/workflows/ci.yml`: tests-project `tsc`, `oxlint` (errors fail, warnings advisory), **coverage thresholds** as a real gate (lines 68 / branches 58), campaign YAML-compile parity, the vault-doc digest check, Playwright E2E, and the `health-report` job (`generate_health.cjs --check` freshness + the catalog inventory + `--self-test` + `--facts`). With no git remote configured, CI is wiring for a future remote, so the lead runs the same set serially before every commit. Wave 41 measured the parallel form green 4/4 at 103 files, so `--no-file-parallelism` is no longer required for determinism — it remains the comparison form for historical logs.

## 5 · Mission-class ID namespaces

The repo uses **two incompatible finding namespaces** and the vault says "do not renumber either" without ever defining them. This is that definition.

| prefix | meaning | source |
|---|---|---|
| `A` / `B` / `C` / `D` / `E` / `F` / `G` / `H` (S) | mission **classes**: A audit, B polish, C features, D test depth, E docs, F perf, G a11y, H server/security | `GRAND_FLEET.md` |
| `SRV-*` `WEB-*` `T3D-*` `FEAT-*` `MLF-*` `TWN-*` `DAT-*` `S-*` `ARCH-*` | issue-catalog findings, by subsystem | `ISSUES_CATALOG_v4_2026-09-17.md` |
| `SEC-` `BUG-` `PERF-` `QL-` `TD-` | the other catalogue's IDs, same era | `COMPREHENSIVE_ANALYSIS_2026-09-17.md` |
| `W01…W100` | historical work packages | `FLEET_TASKS.md` |
| `M00…M12` `A01-A18` `B01-B10` `C01-C13` `D01-D37` `E1-E2` `F1-F2` `G01-G05` | per-wave mission IDs | `GRAND_FLEET.md` |
| `ADV-0x` `ENH-0x` `N1-N12` `A1-A13` `P1-P5` `G1-G5` `C1-C5` | proposals, gates, product claims | the `50 Analysis` and `40 Build` vault notes |

`.claude/audit_findings.json` is the cautionary case: 43 findings, all marked `isReal: true`, all paths under `apps/web/…` — a directory that no longer exists. It is fully orphaned, and four of its findings (10 Hz effect churn, fake-AAR scoring, hardcoded fleet claims) were rediscovered ~24 waves later as the A18 honesty cluster. **A finding ledger whose paths rot is a finding ledger that gets re-derived.** That is the argument for this folder.

## 6 · Board state as counted, not as stated

Counting distinct worked mission IDs in `GRAND_FLEET.md` gives **88 structured IDs** (A01–A18, B01–B10, C01–C10, D01–D37, E1–E2, F1–F2, G01–G05, S1–S2, T1, M1) plus **18 ad-hoc tickets** from waves 11–14 and 29–30 — about 106 closed work items. Undispatched: B11–B14, C11–C13 by name, and roughly 79 unallocated class slots.

Three stated progress totals disagree with that and with each other: `:694` says 24/200, `:259` says 70/200, `:733` says 62/200. And `:17` defines the D class as D01–D30 while D31–D37 were dispatched and `:259` declares "D-CLASS (D01–D30) COMPLETE".

**DONE entries where the evidence is weaker than the claim:**

| entry | why |
|---|---|
| Wave 9 D04 `:225-229` | "rewrite never landed; lead **re-targeted all liveStreams tests at actual behavior**" — tests rewritten to match the implementation, then cited as proof. Circular, and it is exactly the move `FLEET_OPS.md` forbids |
| Wave 9 C07 `:211-214` | a whole 3D command-echo feature closed on "2 unit tests" after the member produced no artifact |
| Wave 9 F2 `:230-235` | before/after RTT measured by the same author, and the evidence file was **deleted** after capture |
| Wave 11 BUG-01 / PERF-07 `:279-283` | DONE while self-reporting "campaign/checklist ref-sites **NOT re-verified this pass**" |
| Wave 12 audit `:324-325` | "agent returned no result — re-dispatch in Wave 13", yet Wave 12 is titled ALL CLOSED |
| Wave 29 `:644-649` | DONE for a comment-only diff with `tsc` as the only gate — no test run |
| Wave 30 `:665-666` | "35/35 pass, no skips" — true today (0 skip markers), but `.vitest/json/output.json` from 2026-09-12 shows those same 35 **skipped with success:false** |
| Wave 7 ledger `:680-691` | still says B01–B10 RUNNING, B04/B06 QUEUED, C03 RUNNING, contradicting `:37` "Wave 7: DONE" — the block has been stale for ~24 waves |
| Wave 28 `:630` | reports "85 files/1435" *after* Wave 26 reported "87 files/1425" — the file count went down |

## 7 · The 24/7 loop

Installed as a recurring job reading `FLEET_OPS.md` as its contract, one wave per run, `outputMode: independent` so each run is a fresh conversation inheriting the constraints rather than rediscovering them. Per run: confirm `git status` is clean, take the next undispatched IDs, declare disjoint ownership, dispatch, run the five gates sequentially, then either update the ledger and commit on green, or leave the tree intact and write a failure entry naming the failing gate on red.

Two design facts came out of testing the coordination primitives, and they are why the contract is shaped this way:

1. **The chat-session bus round-trips but drops structured payload.** Asked to echo `HANDOFF-OK ticket=W31 owner=member-4` verbatim, a member returned `HANDOFF-OK owner=member-4`. Transport is reliable; field-level payloads are not. So the ledger is the source of truth and the bus carries **wake-up signals only**.
2. **Nested spawning is not available.** A dispatched worker has no `Agent` tool, so delegation is exactly one level deep and the topology is a star with the orchestrator at the centre — never a hierarchy. A member that needs help reports the blocker; the orchestrator dispatches.

> [!warning] Status of this section
> The loop commits locally and **never pushes**. As of 2026-09-21 it had been armed but had not yet executed a run, and Wave 31 was not run as a supervised pass first. The architecture is validated at the primitive level, not end to end.

Related: [[MCC Transformation 2026-09-18]], [[Codebase Map — Doc Accuracy Register]], [[Codebase Map — Defect Register]].
