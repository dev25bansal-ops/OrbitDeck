---
tags: [wave-52, 3d, report]
agent: A4
date: 2026-09-24
head: 52824ac
items: [1.4, 1.5]
files:
  - src/web/tests/e2e/perf.spec.ts
  - src/web/src/components/3d/FrameBudgetOverlay.tsx
  - src/web/tests/unit/qualityTiers.test.ts
---

# Wave 52 — A4 Perf Gate Hardening Report

Scope: audit items **1.4** (skip-decision auditable) and **1.5** (kill the
self-referential percentile test) from `3D Folder Audit 2026-09-23.md`. Three
files changed; `frameBudgetOverlay.test.ts` was inspected but needed no change.

## What changed

### Item 1.5 — real quantile pinned (FrameBudgetOverlay.tsx + qualityTiers.test.ts)

- Extracted the probe's inline quantile into an exported pure helper,
  `frameTimeQuantile(samples: readonly number[], q: number): number`
  (`src/web/src/components/3d/FrameBudgetOverlay.tsx:61-77`). Behavior is
  bit-identical to the old inline lambda (sorts a copy, index
  `min(n-1, floor(q*n))`, empty → 0) — the probe's published stats do not
  change.
- `useFrame` now computes p50/p95 through the exported helper, so probe and
  test exercise the **same** implementation.
- Deleted the test's self-re-implementation in `qualityTiers.test.ts` and
  pinned the real helper against values computed **by hand** for the fixed
  array `[3,7,1,9,2,8,5,4,6,10]` (sorted `[1..10]`, n=10): p50=6, p95=10,
  q=0→1, q=1→10, q=2→10 (clamped), empty→0, single-sample→itself, plus a
  non-mutation check. The hand computation is documented inline in the test
  file.

### Item 1.4 — the skip can no longer hide the gate (perf.spec.ts)

New skip policy:

- **Before:** `p50 > 150` → log + skip, no assertion, unconditionally. A
  regression that pushed a marginal runner into the degraded regime converted
  a fail into a pass, and an environment that had always asserted could
  silently start skipping.
- **After:** a skip is permitted **only** when ALL of:
  1. `PERF_P95_BUDGET_MS` was **not** explicitly pinned (an operator who pins
     the budget is asking for the gate, not a skip), and
  2. the tier is **provably** software-GL: `source === 'probe'` **and**
     `label === 'safe'` (the GPU probe itself detected software GL; any
     override-sourced tier or a `reduced`/`full` tier never qualifies).
  In every other environment the skip branch is unreachable — the strict
  `p95 < PERF_P95_BUDGET_MS` assertion runs (and fails) exactly as it would
  have before the environment degraded. Degraded-but-not-skippable runs get a
  `frame-budget-skip-rejected` attachment before asserting.
- **Both honest skip sites** (the warmup skip and the degraded-regime skip)
  now additionally assert the hard ceiling
  `p95 < Number(process.env.PERF_ABS_CEILING_MS ?? 1000)` (audit 1.4b): the
  gate degrades to a coarse tripwire, never vanishes. In the warmup-skip
  branch the snapshot must also be non-null (stats were published moments
  earlier by the liveness check, so null there is a crash).
- The 200 ms default budget is **unchanged**, and `PERF_P95_BUDGET_MS`
  continues to override it.

Why this is strictly stricter, never looser: no environment that previously
asserted the p95 budget can now avoid it (the skip is conditionalized on
provable software GL + unpinned budget; everything else falls through to the
same assertion as before). The only skip that remains is the honest
degraded-software-GL one, and it now carries a hard-ceiling assertion it did
not have before. No other spec was touched.

## Verification (real exit codes, run in src/web)

| Command | Exit code |
| --- | --- |
| `npx tsc -b` | 0 |
| `npx tsc --noEmit -p tsconfig.tests.json` | 0 |
| `npx vitest run tests/unit/qualityTiers.test.ts tests/unit/frameBudgetOverlay.test.ts --no-file-parallelism` | 0 (2 files, 20/20 tests passed) |

Notes: vitest emitted a pre-existing warning about the Vite config using
`__dirname` with the native config loader — unrelated to this change, not an
error. The full Playwright suite was intentionally **not** run (lead runs it
at closeout per fleet rules). No npm installs were performed.

## Not done

- Item 1.4's audit-note alternative ("track `frame-budget-skipped`
  attachments as a trend alarm") — the assertive fail-when-skipping
  mitigation was implemented instead.
- No changes to `frameBudgetOverlay.test.ts` (item 1.5 pins live in
  `qualityTiers.test.ts` per the work order; the file still passes as-is).
- Audits 1.1–1.3, 1.6–1.11 are owned by other agents.