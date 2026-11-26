# OrbitDeck Fleet Operations Contract

Read-only reference for the orchestrator and every dispatched member. Machine
audit IDs live in [`GRAND_FLEET.md`](GRAND_FLEET.md); this file is the *rules*
the 24/7 loop runs under.

## Hard limits

| Rule | Basis |
|---|---|
| **≤10 concurrent members** | `GRAND_FLEET.md` header. Measured, not stylistic: fleet load above this produced a physics-test flake. |
| **Never `git push`** | Loop is local-only. Publishing is a human decision. |
| **Never `git reset --hard` / `checkout --` / `clean`** | The tree holds other members' uncommitted work. Losing it costs waves. |
| **Commit only on green gates** | A red commit is worse than no commit: it poisons every later bisect. |
| **Halt and report on red gates** | Do not retry destructively, do not weaken a test to make it pass. |
| **No new dependencies** | `renovate.json` owns dependency policy; a member choosing a library is an unreviewed supply-chain event. |

## File ownership

Write missions must own a **disjoint** file set declared before dispatch. Shared
files — `server.ts`, `physicsEngine.ts`, `twinStore.ts`, `ModalLayer.tsx`,
`commandVocabulary.ts`, `index.css` — are **lead-only**: they are single owner
by construction, so parallel edits to them merge-conflict every time. If a
mission needs one, it files a ticket instead of editing.

## Gates

Run sequentially, never concurrently:

```
cd src/web    && npx tsc -b
cd src/server && npx tsc --noEmit
cd src/web    && npx vitest run
cd src/server && npx vitest run --no-file-parallelism
cd src/web    && npm run build
```

Parallel test runs contend on the same disk. This tree is large enough that a
plain `find .` exceeds a 2-minute command timeout, so scans are also serialised
through the indexed search tools rather than the shell.

**Low-RAM caveat (2026-11-26):** this box runs at ~3.7 GB free RAM. A parallel
full web suite can crash vitest worker forks (`UNKNOWN: unknown error, read` /
`Worker exited unexpectedly`) — those are infrastructure crashes, NOT assertion
failures: the crashed files pass serially. Run full-suite verification with
`npx vitest run --no-file-parallelism` on this machine, or re-run any crashed
files serially before calling a red run real.

**`npm run test:json` is the trap inside the caveat above (2026-11-26).** The
server lane's script already passes `--no-file-parallelism`; the web lane's does
NOT, so regenerating `docs/continuous-build/health.json` locally with
`npm run test:json` under-reports — a crashed fork drops whole FILES from the
artifact, not just failing tests. Observed: health.json claimed 5,567 web tests
while a serial run of the same tree reported 5,599. To regenerate health
evidence on this box, run the serial form by hand and then the generator:

```
cd src/web && npx vitest run --no-file-parallelism \
  --reporter=default --reporter=json \
  --outputFile.json=../../outputs/health/web-vitest.json
node tools/generate_health.cjs
```

Deliberately NOT fixed by adding the flag to the web `package.json`: CI's `web`
job has a 15-minute budget and the serial suite alone costs ~11 minutes here,
so forcing serial in CI risks turning the health job into a timeout on a slower
runner. The asymmetry is documented instead of blindly levelled.

Baseline at checkpoint `1f056e7`: web 87 files / 1460 tests, server 29 files /
347 tests, both `tsc` clean, `build` exit 0. Counts measured as of 2026-09-21
(`git ls-files`): web 100 test files / 1,730 tests, server 31 test files / 371
tests, 10 e2e specs. A green wave may only *raise* these counts.

## Coordination

Two channels, with a strict division of labour:

- **`GRAND_FLEET.md` is the source of truth** for mission state — owner, scope,
  disposition. Every fact a later run needs must be written here.
- **Chat sessions carry wake-up signals only.** Measured behaviour: a member
  asked to echo `HANDOFF-OK ticket=W31 owner=member-4` returned
  `HANDOFF-OK owner=member-4`, silently dropping the ticket field. Round-trip
  transport is reliable; structured payloads are not. So signal over the bus,
  read state from the ledger.

**Hierarchy (2026-11-25 owner decision, supersedes the original star rule).**
The fleet is now a four-level hierarchy defined in `AGENT_FLEET.md`:
principal → `fleet-commander` (runs one wave) → division lead → worker →
shared read-only helpers (`od-scout`, `od-reviewer`). Leads have the `Agent`
tool and spawn their own workers; workers may borrow the two read-only
helpers, nothing else. The machine allows 64 concurrent subagents at depth 20,
but the measured **≤10 concurrent members** limit above still binds: at most
3 division leads live at once, at most 3 workers under each lead.

## Per-run procedure

1. `git status` must show no modified or staged tracked files. Untracked
   files owned by the user (`docs/audits/`, `docs/pricing.md`) do not block a
   run; any other uncommitted work means a prior run died mid-wave — stop and
   report instead of layering on it.
2. Read `GRAND_FLEET.md`, take the next undispatched mission IDs.
3. Declare disjoint file ownership per member, then dispatch one wave.
4. Run all five gates sequentially.
5. Green → update the ledger, commit, done. Red → revert nothing, leave the tree
   intact, and write a failure entry naming the failing gate and tests.
