# OrbitDeck Agent Fleet — Organization Charter

Created 2026-11-25 by owner decision. Supersedes the "one level deep, never a
hierarchy" rule in `FLEET_OPS.md`; every other rule there (≤10 concurrent,
never push, never destructive git, commit only on green gates, no new
dependencies) still binds. `FLEET_OPS.md` remains the operational contract;
this file defines **who exists and who may dispatch whom**.

## Topology

```
principal (the user's main session / the 5-minute /loop tick)
└── fleet-commander              one mission wave end-to-end, verifies + commits
    ├── twin-division-lead       src/web/src/sim/, src/models/twin/, parity
    │   ├── cpp-twin-worker      src/models/twin/** (MSVC)
    │   ├── parity-worker        goldens, tsCppParity, parity_golden.txt
    │   └── physics-worker       src/web/src/sim/** (not physicsEngine.ts)
    ├── platform-division-lead   src/web/, src/server/, src/shared/, ML
    │   ├── web-console-worker   console UI/state/services
    │   ├── server-worker        src/server/src/** (not server.ts)
    │   └── qa-worker            tests, coverage, gate runs
    ├── unity-division-lead      unity-srd-viewer/, tools/srd-protocol-check/
    │   ├── unity-csharp-worker  Assets/Scripts/OrbitDeck/**
    │   ├── unity-build-runner   batchmode gates only (D: install)
    │   └── scene-contract-worker scenes, prefabs, W104 contract
    └── asset-release-lead       GLB/LOD1, ONNX sync, docs truth
        ├── asset-worker         models/**, tools/blender/**
        └── docs-truth-worker    Markdown only

shared read-only helpers, borrowable by any member, one at a time:
    od-scout (haiku, no write tools) · od-reviewer (sonnet, findings only)
```

18 agents total: 1 commander, 4 leads, 11 workers, 2 helpers. Definitions live
in `.claude/agents/*.md`; each embeds the ground truth its role needs (toolchain
paths, gate commands, known defect classes) so a fresh spawn does not re-derive
it.

## Budgets and limits

| Limit | Value | Why |
|---|---|---|
| Concurrent live agents | **≤10** | repo measured test flake above 10 members |
| Division leads per wave | ≤3 | same |
| Workers per lead | ≤3 | same |
| Helper spawns per worker | 1 at a time | read-only, cheap |
| Machine caps (env) | 64 concurrent / depth 20 | configured; the tighter repo limit wins |
| Delegation depth | 4 levels as charted | deeper is not chartered |

Two writers never share a file set. The fleet-wide **lead-only** files —
`server.ts`, `physicsEngine.ts`, `twinStore.ts`, `ModalLayer.tsx`,
`commandVocabulary.ts`, `index.css` — are edited only by their division lead;
workers file tickets instead.

## Dispatch protocol

Every delegation brief carries four things (the `delegation-lint` rule):
**scope** (exact paths), **deliverable** (shape of the return), **success
condition**, and **what is already ruled out**. A child sees only its prompt.

Reading a report: a subagent's report is **not proof** — the dispatcher
spot-checks the diff or the gate artifact before repeating any claim upward.
Never invent or predict a pending agent's result.

Every member's report uses the same shape: changed paths · evidence (exact
commands, exit codes, counts) · not verified / risks · next step.

## Hard rules inherited from FLEET_OPS.md

Never `git push`. Never `git reset --hard` / `checkout --` / `clean`. Commit
only on green gates (the commander commits; nobody else does). No new
dependencies. Never weaken a test to pass a gate. Red gate → halt and report.

## Gates

Run sequentially, never concurrently (parallel runs contend on this disk):

```
cd src/web    && npx tsc -b
cd src/server && npx tsc --noEmit
cd src/web    && npx vitest run
cd src/server && npx vitest run --no-file-parallelism
cd src/web    && npm run build
```

Lane-specific gates (C++ `verify_twin` G1–G5+G7, G6 red by design; Unity
batchmode compile/EditMode/player build on `D:\Unity\Editor\6000.6.5f1`; asset
budget 300 KiB + W104 parity) are stated in each agent's definition.

## How the fleet is driven

- **The 5-minute loop tick** is the scheduler. On each tick: if a wave is
  already running, report status and do nothing else; if not, take the next
  mission from the backlog below, and dispatch it — `fleet-commander` for a
  multi-division wave, or the single division lead for a one-lane mission.
- **The commander** runs a wave end-to-end only when the mission spans
  divisions; it verifies lead reports, runs the gate sequence and commits green
  work.
- Small turns (a question, one read, one edit) stay in the main session;
  spawning the fleet for those wastes tokens.

## Mission backlog (ordered, from the 2026-10-17 audit + plans)

| # | Mission | Lead | State |
|---|---|---|---|
| 0 | Repair red web gates: 2 tsc errors + 16 test failures (6 files, satellite-model/GoNoGo cluster) — gates a/c/e red on master | platform | **wave 2 running** (branch `fix/web-gates`) |
| 1 | TWIN-01: non-vacuous wheel-torque ODE + `I = T/Kt` motor current, with verify_twin assertions | twin | open — parallel-safe only if it stays out of `src/web/src/components` |
| 2 | ~~Re-run and record the three gate baselines~~ | platform + unity | **DONE for web/server (wave 1, 2026-11-25)**: server 2 gates green; web a/c/e red; Unity EditMode still unverified |
| 3 | DOC-01: remaining prose docs that contradict shipped state | assets | partial |
| 4 | Priority #2 server modularization — extract auth handlers first, backward compatible | platform | started (dedup phase) |
| 5 | Priority #4 synthetic telemetry fallback (no 503 without datasets) | platform | not started |
| 6 | LOD1 detailing pass (Blender-side weld+decimate, W104 names kept, 300 KiB budget) | assets | open |
| 7 | Priority #5 archive limit 64 → 256 rooms | platform | not started |

Mission state lives in `GRAND_FLEET.md` (source of truth) — update it in the
same wave that changes reality.

## Product direction (owner decision, 2026-11-25)

OrbitDeck is being repositioned as a startup selling to **satellite builders**
(academic labs, smallsat startups, mission integrators) adopting it for their
own spacecraft — not only operator FDIR training. Strategy spine:
`docs/startup-strategy.md`; customer one-pager: `docs/builder-one-pager.md`.
The load-bearing assumption is **G1: a customer configures their own bus
without a source change**; until G1 closes, the builder "adopt" story is
vendor-assisted only. Gap order: G4 (named trainee seats) → G1 (runtime
spacecraft profile) → G2 (fault-model path) → G3 (telemetry replay) → G5
(durable AAR store). Fleet rules that follow: no new pricing SKU until the
first pilot is sold; no retention/price claims beyond `docs/pricing.md`; do
not start G3/G5 before a real pilot produces the §6 pilot metrics.

## Tick procedure (the 5-minute loop)

Each `/loop` tick runs this, cheaply:

1. Read `.claude/fleet/state.json`. If `status: "running"`, check whether that
   wave's agent is still live (ListAgents). Live → report one line and stop.
   Dead but no report file → mark the wave failed in the state file, report the
   failure, stop (do not auto-retry a dead agent).
2. If `status: "idle"` or a report file exists: read the report, spot-check one
   claim, then take the next backlog mission above. Write the new wave into
   `state.json` (mission, agent name, started-at) before dispatching.
3. Dispatch: `fleet-commander` for multi-division waves, one division lead for
   single-lane missions. Workers never get dispatched by the tick directly.
4. Never run two heavy gate waves at once; gates are sequential by contract.
5. Bootstrap files (`.claude/agents/**`, `AGENT_FLEET.md`, `FLEET_OPS.md`,
   `.claude/fleet/**`) are fleet-owned and may be uncommitted — they do not
   block a run under the `FLEET_OPS.md` pre-run check.

## Registry note (2026-11-25)

Agent definitions in `.claude/agents/` load **at session start**. In a session
that predates them, the named types do not resolve; dispatch a built-in
(`general-purpose`) agent with the brief "read `.claude/agents/<role>.md` and
act as that role" — behavior is identical, only the type name differs. After a
session restart the names resolve directly. The loop itself is session-only
(CronCreate, job `f3909289`): a restart drops it — re-arm with `/loop 5min <prompt>`.