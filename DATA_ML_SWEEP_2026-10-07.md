# Data/ML + web sweep — 2026-10-07

Third pass on this repo. Two targets: the **Data/ML** surface and **orbitdeck-web**
(the `src/web` app). All gates green at the end.

## Gates

| Gate | Result |
|------|--------|
| `npx tsc -b` (web) | **0 errors** |
| `tsc --noEmit -p tsconfig.tests.json` | **0 errors** |
| `npx tsc --noEmit` (server) | **0 errors** |
| web `vitest run` | **4,957 passed / 0 failed**, 266 files |
| server `vitest run` | **632 passed / 0 failed** |
| `npm run build` | **exit 0** |
| `npm run lint` | **exit 0, zero warnings** |

Web tests: 4,953 → **4,957** (+4 net: +3 new date-spread pins, +1 split of the
flaky timing test into a scaling test plus an eviction companion).

---

## Finding 1 — a flaky gate, and it was failing for the wrong reason

`src/components/3d/frameStatsWindow.test.ts` went **red on the first full-suite
run** of this session (`full 31.8ms` vs `empty 8.1ms`, a 3.9x ratio against a 3x
budget) while passing **14/14 in isolation, three runs in a row**.

The implementation is genuinely O(1) — a `Float64Array` ring with a rolling `head`
(`frameStatsStore.ts:105-110`), no `shift`, no `splice`. So the assertion was
measuring the runner, not the code: it took ONE wall-clock sample per shape, and a
single GC pause on the 8.1 ms baseline blew a relative budget.

**A regression alarm that fires on a GC pause is worse than no alarm** — it trains
the reader to ignore the failure, which is how the repo's four documented
false-greens happened.

Fixed by measuring the property that actually distinguishes the implementations:
**cost growth with CAPACITY**, not full-vs-empty wall time. A ring writes one slot
(flat in capacity); `push()+shift()` memmoves the whole array (linear). The test now
takes the **minimum of 5 runs** at capacity 120 and 1,200 and asserts the ratio
stays under 4x.

- **Red-on-revert PROVEN**: injected the O(n) memmove push → ratio **8.01x** → red,
  with a diagnostic naming the regression.
- Result: **20 ms, was ~9 s** — faster *and* deterministic.
- Added a companion pinning that the window still EVICTS, so "flat cost" cannot be
  satisfied by a broken ring that never discards (an ever-growing array is also flat).

---

## Finding 2 — the evaluation table presented one model's date as all four models'

**Live, user-visible defect.** `MLAnomalyMonitorModal.tsx` rendered, above the
Subsystem-Level Operating Points table:

```
Computed {modelCatalog.ADCS?.evaluation?.computedAt} against the test split…
```

One model's date, printed above **four** rows. The shipped metadata is not uniform:

| Subsystem | `evaluation.computedAt` |
|---|---|
| ADCS | 2026-09-05 |
| THERMAL | 2026-09-05 |
| SENSOR_SOLAR | 2026-09-05 |
| **POWER_EPS** | **2026-09-21** |

So an operator reading one date over the table concludes all four were evaluated
together; they were not, and nothing in the row order says which one differs.

**The repo had already identified this exact hazard** —
`src/models/ml/mlMetadataHonesty.ts` quotes it verbatim: *"A single 'computed
<date>' caption above the table implies one evaluation run; that was never true."*
It ships `distinctEvaluationDates` and `buildMlHonestyReport` for it, with 15
passing tests. **Nothing in the UI imported that module**, so no surface was gated.

Fixed in the UI: the caption now reports the real spread —
`Computed on 2 different dates (2026-09-05, 2026-09-21) — each row's date is its own`
— and still reports a single date when the models genuinely agree.

- **Red-on-revert PROVEN**: restored the ADCS-only caption → exactly 2 of 3 new
  tests red (`caption must name evaluation date 2026-09-21`; `caption still presents
  ADCS's 2026-09-05 as the table's single date`), while the uniform-catalog control
  stayed green.
- Tests use the REAL metadata, with an explicit guard that the fixture still mixes
  dates — so the pin cannot silently become vacuous.

---

## Finding 3 — a guard module with no consumer

`src/models/ml/mlMetadataHonesty.ts` is imported by **exactly one file: its own
test.** `summarizeMetrics`, `assessMetadataFreshness`, `isPresentableAsCurrent`
and `distinctEvaluationDates` have **zero production callers**.

I did **not** wire it up. Two honest reasons:

1. The defect it describes was real and is now fixed where it actually occurred —
   but fixed by reading the metadata field directly, because threading a new
   cross-tree import into that component was a larger change than an honest caption
   needed. The result is two independent implementations of one rule.
2. The **staleness** half is genuinely unused, but has nothing to report today:
   measured against the 180-day budget, all four models are **16–32 days old**
   (today 2026-10-07). So the missing gate hides no current problem — it is a
   latent safeguard, not an active one.

Recorded in the module's docstring so the next reader is not misled into thinking
anything is gated by it, and told to collapse the duplication if it gains a consumer.

---

## Model-quality reality check (measured, not judged)

The reported test-split metrics are **honest and poor**. Quoting them:

| Subsystem | Point F1 | Point precision | Point recall | Event F1 | Event recall |
|---|---|---|---|---|---|
| ADCS | **0.029** | **0.025** | 0.035 | 0.135 | 0.647 |
| THERMAL | 0.143 | 0.268 | 0.098 | 0.279 | 0.870 |
| POWER_EPS | 0.251 | 0.228 | 0.279 | 0.206 | 0.879 |
| SENSOR_SOLAR | 0.552 | 0.418 | 0.812 | 0.280 | 0.967 |

ADCS point-precision of **2.5%** means roughly 16 of every 17 flags are false. The
repo is aware and handles it correctly: the UI renders point-level and event-level
figures **side by side** (`:846-849`) and explains the low precision in prose
(`:915-917`), and `mlMetadataHonesty.ts` exists to stop the flattering
event-recall number being quoted alone. This is a genuine strength — the honesty
infrastructure is real, and the numbers are not hidden.

**The right reading: the ML is not decision-grade.** Event-recall ~0.65–0.97 with
event-precision ~0.08–0.16 means "look here", not "this is an anomaly". That is a
defensible operating point for an advisory monitor and an indefensible one for an
automated response — worth stating plainly to any evaluator.

---

## What I did NOT change (deliberately)

- **The `__dirname` server-boot defect** from the rating pass (2026-10-07,
  `PROJECT_RATING.md`): the server boots only when `ORBITDECK_REPO_ROOT` is
  exported, and neither `npm run dev`, `npm start` nor `.env` supplies it. **Still
  open.** It is the single highest-value one-line fix in the repo and it remains
  unowned — it is in `src/server`, outside this pass's two targets.
- **`mlMetadataHonesty` wiring** — see Finding 3; flagged, not forced.
- **The 377 uncommitted files.** Still uncommitted.

## Constraints respected

Only `src/web/src/components/{ml,3d}/`, `src/web/src/components/ml/*.test.tsx`
and one docstring in `src/models/ml/` were touched. No tsconfig, package.json, or
dependency changes. Every scratch file (backups, probe scripts) removed; verified
with `ls`.
---

# Cycle 2 — mlMetadataHonesty wired in (2026-10-07, later)

## Finding 4 completed: the unwired guard now has a consumer

Cycle 1 flagged that `src/models/ml/mlMetadataHonesty.ts` was imported only by its
own test — `distinctEvaluationDates`, `assessMetadataFreshness`,
`isPresentableAsCurrent` and `buildMlHonestyReport` had **zero production callers**,
so the honesty contract they encode gated nothing.

Now wired: `MLAnomalyMonitorModal.tsx` imports `distinctEvaluationDates` and
`MlEvaluationBlock` from the module instead of re-deriving the rule locally. Two
implementations of one honesty contract would drift, and only one of them was tested.

### The wiring immediately caught a real discrepancy

The component's own pin (`names the date SPREAD…`) went **red the moment the module
replaced the local implementation** — which is the pin doing its job.

Cause: `distinctEvaluationDates` compares **full ISO timestamps**, so two evaluations
on the same calendar day at different clock times count as two. Correct for the
module's purpose; wrong for a caption that prints `YYYY-MM-DD`, because
"2 different dates" beside rows that all read `2026-09-05` is itself a false
statement — the operator cannot see the difference being claimed.

Fixed by deduping again at **day granularity**, which is what the caption displays,
with the distinction documented in place. This is a good example of why the pin was
worth writing: it caught a semantic mismatch that typechecking could not.

## Cycle 2 gates

| Gate | Result |
|------|--------|
| `npx tsc -b` | **0 errors** |
| ML surface tests (`components/ml`, `data`, `mlAnomalyDetectorService`) | **148 passed / 0 failed**, 6 files |
| `npm run lint` | exit 0, zero warnings |

## Team sweep launched over the rest of `src/`

`src/web` and much of `src/server` were already swept in the previous waves. The
genuinely un-swept territory, now assigned to three teams with strict write
boundaries:

| Team | Territory |
|------|-----------|
| `team-models` | `src/models/` — ML pipeline, Python trainers, `.joblib`/`.onnx` artifacts, C++ twin + parity claim |
| `team-server` | `src/server/` — incl. the still-open `__dirname` boot defect and a boot smoke test |
| `team-shared` | `src/shared/`, `src/scenarios/`, `src/campaigns/` — threshold single-sourcing, journal canonicalisation, socket contract drift |

Every folder under `src/` is now assigned. No two teams share a file.

### Handed to team-shared: a specific high-risk hypothesis

`journalEntryCanonical` is `JSON.stringify({kind, prevHead, payload})`. Key ORDER
follows insertion order, so if the server and the browser build a payload object with
different key orders, **the same entry hashes differently on each side** and a valid
journal verifies as tampered. Worth proving either way for both event and mirror
payloads — the journal is the qualification-certificate evidence chain.
