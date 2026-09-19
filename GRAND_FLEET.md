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

Progress: 24/200 missions dispatched (A01–A08 all closed; 9 fixers/writers running).

## Gates log
- (append per wave: tsc / vitest counts / entry KB / commit hash)
