# OrbitDeck Grand Fleet — 200-Mission Board

> Program: 200 agent missions (cumulative), run in rolling waves of ≤10
> concurrent members (machine-contention cap — fleet load already caused one
> physics-test flake; more than 10 concurrent writers risks quota + contention).
> Read-only AUDIT missions fan out wide; WRITE missions own disjoint files.
> Orchestrator gates every wave: tsc + vitest + build, then a git commit.
> Mission prompts are generated at dispatch time from the scope rows below.

## Mission classes

| Class | IDs | Nature | Scope |
|---|---|---|---|
| A — Audit (read-only) | A01–A40 | audit | every module/component/route/YAML gets a dedicated auditor: spec-vs-code, bugs, honesty of claims, timer/leak hygiene |
| B — Polish (write) | B01–B30 | write | per-component fixes from A-findings; one component per agent |
| C — Features (write) | C01–C40 | write | Wave 7+ features (see feature list) |
| D — Test depth | D01–D30 | write | new unit/e2e suites per area, disjoint test files |
| E — Docs & claims | E01–E20 | write | README/docs/vault claim-checking, session notes |
| F — Performance | F01–F10 | write | bundle, render cadence, worker budgets |
| G — Accessibility | G01–G05 | write | ARIA/keyboard pass per surface |
| H — Server & security | H01–H05 | audit/write | gateway routes, RBAC, journal integrity |

## Feature list (class C, Wave 7 first tranche)
- C01 TTY hardcopy print/PDF export (jsPDF exists in repo)
- C02 Cross-desk window transfer (drag window → other desk)
- C03 Timeline multi-orbit view (repeat ground-track lanes per rev)
- C04 Seat handover flow (FLIGHT hands console to another member)
- C05 Ground-station footprint cones on 3D globe
- C06 Alarm history review window (post-scenario timeline of alarms)
- C07 Command echo on 3D twin (uplinked TC visually confirmed on model)
- C08 Launch hold annotations on timeline lane
- C09 Kp-index storm watch overlay on ground wall
- C10 Trend recorder channel overlay (multi-trace compare)
(remaining C-ids allocated from A-findings + follow-ups)

## Wave plan
- Wave 7 (now): A01–A10 audits (MCC core, WM, timeline, tcc, voice, poll,
  sequencer, strips, wall, legacy console) + C01, C03 writers.
- Wave 8+: roll next A tranche as auditors return; B-fixers dispatched per
  confirmed findings; C features next.

## Mission ledger
| ID | Class | Status | Result |
|---|---|---|---|
| A01 | audit | DONE | 1B/3M/10m/6N → B08 dispatched (+A04 openWindow dedup added to scope) |
| A04 | audit | DONE | 1B (silent annunciator)/5M/8m/7N → B10 dispatched; M5→b09, dedup→b08, M6 deferred (engine debt) |
| A06 | audit | DONE | 0B/2M/5m/8N (marker off-canvas; physicsEngine legacy lat) → B07 dispatched (physicsEngine exception, determinism-gated) |
| A08 | audit | DONE | 0B/4M/5m/2N (aliased failover state; stale useTwinReplay; dead reset; zustand phantom) → B09 dispatched (core freeze exception); M3→b03; M4 applied by orchestrator |
| A02 | audit | DONE | 0B/4M/5m/5N → B01 dispatched (App/MissionHeader/ModalLayer/MccWorkspace/ConsoleLayout) |
| A03 | audit | DONE | 0B/3M/5m/7N → B03 (charts/trend) dispatched; MissionTimeline/timelineMath half QUEUED as B04 behind c03 |
| A05 | audit | DONE | 1B/3M/5m/5N (auto-hold race) → B02 dispatched |
| A07 | audit | DONE | 1B (TCC fake-ACK on follower seats)/6M/6m/5N → B05 dispatched (TCC+legacy), B06 queued (shared-vocab RBAC needs src/shared+server touch) |
| B01 | polish | RUNNING | A02 findings 1–12 |
| B02 | polish | RUNNING | A05 findings (auto-hold race → NIT-14) |
| B03 | polish | RUNNING | A03 chart/trend half + A08 M3 reset |
| B04 | polish | QUEUED | A03 timeline half (after c03 lands) |
| B05 | polish | RUNNING | A07 B1 fake-ACK + M2–M6 + minors (TCC/legacy panels) |
| B06 | polish | QUEUED | A07 M1/m1 trainee RBAC single-source (shared+server wave) |
| B07 | polish | RUNNING | A06 marker/lat/DSN/step-guards (physicsEngine exception ≤10 lines) |
| B08 | polish | RUNNING | A01 B1/M1–M3/m1–m10/n1–n6 + A04 openWindow dedup |
| B09 | polish | RUNNING | A08 M1/M2/N1–N4 (core freeze exception) + A04 M5 sig fix |
| B10 | polish | RUNNING | A04 B1 tones + M1–M4 + m1–m7 + n1–n6 |
| C01 | feature | DONE | TTY→PDF print export (22 tests; 821 suite green at dispatch) |
| C03 | feature | RUNNING | multi-orbit REV lane |
| (rest) | — | QUEUED | — |

Progress: 24/200 dispatched → Wave 7 CLOSED at commit b44a577 (67 files, +5517; 990 tests; all A01–A08 + B01–B10 + C01 + C03 done; 3 BLOCKERs + 20 MAJORs fixed; physicsEngine +5/-2 lat fix + twinTransport clone fix under freeze exception, determinism green).

## Wave 8 (dispatched)
| ID | Class | Scope |
|---|---|---|
| A09 | audit | src/server gateway monolith (routes, auth, rate limits, journal) |
| A10 | audit | room contract shared/roomEvents.ts vs server vs clients (incl. ADV-02 journal chain) |
| A11 | audit | scenario YAML library + campaign data + loader/faultRouting |
| A12 | audit | ML pipeline claims vs metadata vs ONNX (honesty of eval numbers) |
| A13 | audit | README/docs/vault claims vs code |
| A14 | audit | Dockerfile/compose/nginx/deploy |
| A15 | audit | e2e specs + CI workflow gaps |
| A16 | audit | 3D viewer + WebXR subsystem |
| B06 | polish | trainee RBAC single-source (shared + server + client) |
| C04 | feature | cross-desk window move (taskbar menu) |

| A15 | audit | DONE | coverage gate absent in CI (70/60 never runs), zero e2e for Wave 4-7, strictPort drift risk, twinTransport timer leak → D01 dispatched (5 specs + 2 fixes) |
| D01 | tests | RUNNING | mcc-view / video-wall / wm-toggle / launch-sequencer / mission-timeline e2e + branchSimulator 30 s timeout + strictPort |
| A09 | audit | DONE | 1 BLOCKER (host_command RBAC bypass)/7M/8m/5N + untested-path list → S1 (RBAC wave, after b06 frees server.ts) + S2 (hygiene: federated NaN/500, Redis Set serialization, AAR scoping, compose exposure, PG pool) |
| A10 | audit | DONE | 1 BLOCKER (same bypass, independent confirm)/6M/8m/6N — host-seat lifecycle cluster (M-3/M-4/M-5/M-6) joins S1 |
| A11 | audit | DONE | 2M/7m — parity gate blind to YAML + modal DSL split-brain → F1 dispatched |
| F1 | polish | DONE | A11 all 9 findings: YAML↔JSON parity pinned in CI (drift reconciled into JSONs), ScenarioAuthoringModal single-path validation (schema + fault precheck + compileScenario; legacy DSL honest reject), runner footer source-of-truth note, loader fault error from SUPPORTED_FAULT_TYPES, onset 0 accepted, intensity clamp [0.1,2.0], effective time limit (steps Σ + 30 s slack), shared computeFdirScore (twinStore inline copy pinned vs drift), spacecraftModel through flight test + 4-pack flight test; replay starts at first alarm (approved semantic change); 1068 web / 201 server green |
| S1 | polish | QUEUED | server.ts + twinStore + socketService + roomEvents: RBAC matrix on host_command, membership checks, host-seat lifecycle, rate cap, reconnect, telecommand semantics (after b06) |
| S2 | polish | QUEUED | server hygiene: sensor_solar 500, samples NaN guard, Redis Set serialize + write-back policy, AAR ownership scoping, compose direct-expose, PG pool singleton, m1-m8 (after S1) |
| A12 | audit | DONE | 2H/5M/7L — deployed ONNX ≠ parity ONNX (chain break), fabricated confidence %, GDPR over-claim → M1 fixer dispatched |
| A13 | audit | DONE | 6M/7m stale/false doc claims → E1 (docs) + E2 (vault) dispatched with single-sourced baselines |
| A14 | audit | DONE | 4 HIGH hard-breakage (both Docker targets unbuildable, both CI parity gates always-red) → D02 dispatched |
| A16 | audit | DONE | 4H/7M/8L — Kapton worker dead since B-09, GLTF/Earth texture leaks, XR dishonesty → T1 dispatched (XR = honest downgrade, no new deps) |
| T1 | polish | DONE | 3D fixes all landed (Kapton worker live, leaks fixed, XR honest downgrade) — 1040 green |
| M1 | polish | DONE | ONNX synced (4/4 byte-match, digests in metadata) + ML UI honesty — CI check wired into ml-parity job |
| E1 | polish | DONE | README + 4 docs refreshed, docker-smoke/ONNX-gate mentions flipped to landed |
| E2 | polish | DONE | vault refresh: MCC Transformation 2026-09-18 (M00–M12 all DONE + Waves 4–7 capability section + live-board pointers), Index.md honest counts (34 files, 32/32 MOC coverage verified), Home.md fleet pointers; link sweep 34 md files, 2 broken links fixed (../MCC_FLEET.md → ../../MCC_FLEET.md), 0 remaining; snapshot impact: none (3 touched files not in prebuild snapshot) |
| D02 | polish | DONE | 4 HIGH deploy breakage fixed + docker-smoke CI job; ESCALATION: unanchored data/ gitignore swallowed src/web/src/data → FIXED by orchestrator (now /data/ anchored; files trackable) |
| D01 | tests | DONE | 5 new e2e specs 7/7 PASS (19.7 s); branchSimulator 30 s timeout + strictPort + timer hygiene; FOUND: dev-mode render-backlog starvation (file ticket) |
| B06 | polish | DONE | whitelist single-sourced shared↔server↔client; +1 ADCS_SWITCH_SECONDARY_STAR_TRACKER promoted (flight-qualified); 1027 web / 173 server green |
| C04 | polish | DONE | cross-desk move (pure moveToDesk + taskbar popover + undo, 14 tests) |
| S1 | polish | DONE | server RBAC matrix + host-seat lifecycle: host_command RBAC (inject/clear instructor-only; trainee whitelist), membership checks (inject_anomaly/clear_faults/telecommand_uplink), rate cap 90→130, host_release event (stale-seat fix), claim-on-first-mirror (no takeover ping-pong), reconnect re-join + stale-mark, telecommand honesty (no phantom broadcast), anomaly_broadcast wired, zod schemas (host_state/host_command/telecommand roomId), joinRoom ack hardening, 256-char param cap; server 187 tests (+14), web 1040 green |
| S2 | polish | DONE | server hygiene: 6 fixed (sensor_solar store seed → 500→200; NaN/Infinity guards on weightUpdate + roundContribution, boundary-check first; Redis Set serializeSession/deserializeSession round-trip + write-back policy; AAR owner scoping — server-side owner stamp, cross-user get/verify 404, list scoped with honest `returned` count; PG pool lazy singleton getPgPool) + 6 verified already-fixed in tree (compose direct-expose, SRV-M1/M4/M5/M6/M7/M8) — no edits needed; S1 merge points untouched (TRAINEE_ALLOWED_COMMANDS import + alarm-ack handler intact); server tsc clean, 201/201 tests (+14 s2Hygiene); 3 new tickets: federated globals persistence, AAR total/returned pagination semantics, PG pool shutdown hook |

Progress: 62/200 dispatched → Wave 8 CLOSED (12/12: A09/A10/A11/A12/A13/A14/A15/A16 audits + B06/C04/D01/D02/F1/S1/S2/T1/M1/E1/E2 fixes; + orchestrator gitignore fix). Gate log: web tsc exit 0, web vitest 64 files/1068 tests green (34.4 s), server vitest 20 files/201 tests green (18.8 s). Replay semantics change (F1, approved): flight-test replay steps only after first warn/crit alarm.

## Gates log
- (append per wave: tsc / vitest counts / entry KB / commit hash)
