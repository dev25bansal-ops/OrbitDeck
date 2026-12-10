# Detailing queue — status

Branch: `spike/g2-fault-contribution`. Loop job: `85638746` (every 5 min, session-only).
Each 5-min fire advances exactly one item. Rule: ≤10 agents live, one area at a time.

| # | Area | Report | Status |
|---|------|--------|--------|
| 1 | 3D twin & assets | `docs/detailing/3d-twin.md` (361 lines) | DONE (pre-loop) |
| 2 | Tools & workspaces | `docs/detailing/tools.md` (199 lines) | DONE (pre-loop) |
| 3 | Ground track & orbit visuals | `docs/detailing/ground-track.md` | DONE — Findings/Top 5 filled (fleet read the whole scope; 384-test aggregate + 110 targeted re-run green)
| 4 | Server, realtime & persistence | `docs/detailing/server.md` | DONE — draft completed: realtime/proxy/route/persistence sections merged (S-1…S-32, Top 5, Deliberately left out); gates: tsc exit 0, forks-pool suite 973 passed / 1 skipped exit 0 (threads pool loses only the subprocess prodTestSurface suite to low RAM — see report) |
| 5 | Sim engine, scenarios, campaign, AAR | `docs/detailing/sim-engine.md` | PENDING — finish draft (findings/Top 5 pending) |
| 6 | MCC console & telemetry | `docs/detailing/mcc-console.md` | PENDING — finish findings markers |
| 7 | Landing & public surfaces | `docs/detailing/landing.md` | PENDING — new audit (protect user's uncommitted redesign) |
| 8 | Unity SRD viewer | `docs/detailing/unity.md` | PENDING — new audit (D: Unity install) |

## Machine constraints (baked into every brief)

- vitest: always `--pool=threads --maxWorkers=1` (fork pool hangs on low free RAM).
- Never weaken/skip/delete tests; T2-B1 pin stays red.
- Never touch `docs/audits/` or `src/models/twin/shared/`. No new npm deps.
- Never commit, never push (branch has no remote copy).
