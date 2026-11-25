# Wave 9 — G2 scoping: the fault-model contribution path

**Branch**: `spike/g2-fault-contribution` (cut from `spike/g1-spacecraft-profile` tip)
**Date**: 2026-11-26 · **Type**: design spike (spec + failing contract test, no implementation)

## 1. Changed

| Path | Change |
|---|---|
| `docs/g2-fault-contribution-spec.md` | **New.** The G2 spec: audit, four decisions with rationale + citations, safety boundary, sequencing, first-wave brief, falsifiers. |
| `src/web/tests/unit/g2FaultContribution.test.ts` | **New.** Failing contract test; imports `src/web/src/scenarios/faultModels` which does not exist. |
| `docs/startup-strategy.md` | §4 G2 row updated with verified findings + spike pointer; §9 action 3 closed (G1), new action 4 added (G2 spike done, next step named). |

No production source touched. `src/models/twin/**`, `src/server/**` and
`src/web/src/sim/physicsEngine.ts` are untouched.

## 2. Evidence

### 2.1 The verified inert-parameter count: **13 of 17 — the strategy doc is correct**

`SUPPORTED_FAULT_PARAMETERS` (`faultRouting.ts:115-141`) = 7 + 4 + 3 + 3 = 17.
Reads verified directly in `physicsEngine.ts`:

| Live key | Read at |
|---|---|
| `friction_rate_per_sec` | `:1180` |
| `tracked_stars_drop_to` | `:1278` |
| `pressure_ramp_rate_bar_per_sec` | `:1298` |
| `terminal_pressure_bar` | `:1299` |

The remaining 13 have **no** `fault.params.<key>` member access anywhere in the
engine (grep-confirmed across `src/**/*.{ts,tsx,mjs,js}`: the only other hits are
the allow-list table itself, an archival validator's copy, the authoring modal's
example YAML, and tests). Independently pinned by
`faultRouting.test.ts:88-95` and `:137-146`.

> **The strategy document's "13 of 17" at `startup-strategy.md:104` is verified
> correct. No correction required** — the mission brief's suspicion did not hold.

### 2.2 The finding the brief did not anticipate: `faults.enabled` is unenforced

G1 shipped the D3 format (`spacecraftProfile.ts:78-84`, validated at `:377-423`)
and the accessor `getActiveFaultSelection()` (`channelResolver.ts:83-85`) — but
its own docblock (`:75-77`) says *"no consumer reads this yet"*, and a grep
confirms the accessor has **zero** call sites. So a profile can exclude a fault
and nothing at inject time consults it. The spec makes wiring this gate
**step 1** of the first G2 wave, before any new fault.

### 2.3 Exact gate commands and results

```
cd D:/OrbitDeck/src/web && npx vitest run tests/unit/g2FaultContribution.test.ts
  → Test Files  1 failed (1) | Tests  no tests | Duration 4.09s

cd D:/OrbitDeck/src/web && npx vitest run
  → Test Files  1 failed | 322 passed (323)
    Tests  5521 passed | 1 skipped (5522)
```

The single failure is the spike suite. No collateral breakage.

### 2.4 Failing-test output, verbatim

```
 RUN  v4.1.11 D:/OrbitDeck/src/web

 ❯ tests/unit/g2FaultContribution.test.ts (0 test)

⎯⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/g2FaultContribution.test.ts [ tests/unit/g2FaultContribution.test.ts ]
Error: Failed to resolve import "../../src/scenarios/faultModels" from "tests/unit/g2FaultContribution.test.ts". Does the file exist?
  Plugin: vite:import-analysis
  File: D:/OrbitDeck/src/web/tests/unit/g2FaultContribution.test.ts:59:46
  55 |  import { FLIGHT_COMMANDS } from "@shared/commandVocabulary";
  56 |  import { SUPPORTED_FAULT_TYPES } from "@shared/faultNames";
  57 |  import { FAULT_MODELS } from "../../src/scenarios/faultModels";
     |                                ^
  58 |  /**
  59 |  * Faults allowed to register with zero consumed parameters, and the reason.
 ❯ TransformPluginContext._formatLog node_modules/vite/dist/node/chunks/node.js:31147:39
 ❯ TransformPluginContext.error node_modules/vite/dist/node/chunks/node.js:31144:14
 ❯ normalizeUrl node_modules/vite/dist/node/chunks/node.js:28083:18
 ❯ node_modules/vite/dist/node/chunks/node.js:28153:30
 ❯ TransformPluginContext.transform node_modules/vite/dist/node/chunks/node.js:28119:4
 ❯ EnvironmentPluginContainer.transform node_modules/vite/dist/node/chunks/node.js:30932:14
 ❯ loadAndTransform node_modules/vite/dist/node/chunks/node.js:20671:26

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  no tests
   Start at  00:12:53
   Duration  4.09s (transform 31ms, setup 812ms, import 0ms, tests 0ms, environment 2.72s)
```

The error is module-not-found, as specified.

## 3. The three key design decisions

**D1 — a fault model is a name + a registry entry + an engine arm. Never a
profile declaration.** The registry (`src/web/src/scenarios/faultModels.ts`) is
metadata about engine arms, not physics. Rejected alternatives: per-profile
parameterised instances (moves untested arithmetic into a customer's YAML and
breaks determinism/parity — G1 D3 already forbids it) and a parameterised family
adopted first (re-creates the 13-inert-keys defect by design). A contributed
fault joins `SUPPORTED_FAULT_TYPES`, so it joins `faults.enabled` by
construction — but that gate must first be *enforced* (D1-enforcement).

**D2 — the contract is five machine-checked obligations.** (1) Non-vacuity: every
declared consumed key appears as a real `fault.params.<key>` access in the engine
(TWIN-01 bar), with one explicitly enumerated, reviewed exemption for the battery
fault which reads nothing today. (2) Effect: ticking a real twin moves the
declared observable channel by more than a named epsilon — source scraping cannot
prove this. (3) Observability: the channel exists in `CHANNEL_CATALOG` and has an
extractor, so it is not a NO DATA strip. (4) Recoverability: every clearing
command is a real `FLIGHT_COMMANDS` entry and a pre/post run shows return toward
nominal. (5) Declarative-only: no function-valued field, so physics cannot move
into the registry. Contributor touches 7 files, one of them lead-owned.

**D3 — safety boundary: a contributed fault cannot fake physics.** No alarm
without a `fodThresholds.ts` guard; no health penalty claim without a
`healthPenaltyForFault` case (the default silently returns 0); no
unclearable fault; no writing outside declared observable channels; no wall
clock / unseeded RNG; no profile-authored behaviour; an alias is not a new model.

## 4. Sequencing — first three families, ordered by buyer evidence

1. **`COMMS_LINK_LOSS`** — every buyer profile (§3 of the strategy) has a TT&C
   link and a contact-loss procedure; highest-anxiety first-builder FMECA line.
   Observability already shipped: `ttc-snr`/`ttc-dl-rate`/`comms-*`
   (`channelCatalog.ts:52-61`), driven by `rf.carrierLock`/`snrDb` at
   `physicsEngine.ts:1132-1136`.
2. **`POWER_RAIL_FAILURE`** — EPS is the densest FMECA block and "power-rail" is
   named in the gap itself; `eps-bus-v`/`eps-load-i`/`eps-sa-cur-*`
   (`channelCatalog.ts:39-44`) are all live. Second because the bus threshold
   carries a persistence window (`fodThresholds.ts:42-47`).
3. **`SENSOR_RAIL_DROPOUT`** — the shipped adopter guide already marks the
   nearest row *out of scope* (`fault-taxonomy-mapping.md:54`); the guide naming
   its own gap is the strongest justification.
4. **Deployables deliberately deferred** — a search for
   `deployable|hinge|release mechanism|solar.*deploy|mechanism` across
   `src/web/src/sim`, `src/web/src/types`, `src/shared` returns **zero matches**:
   no state, no channel, no extractor. It needs three waves of twin work before
   the fault itself, so it must not be the family that first exercises a
   contribution path that does not yet exist.

## 5. Not verified / risks

- **The test's effect assertion is not yet executable.** It compiles and its
  imports resolve only once `faultModels.ts` exists; the "tick a twin and measure
  a delta" half is specified in the file's docblock and the spec, but writing a
  `physicsEngine`-driving assertion without the registry would have made this a
  half-implementation. The first wave must add it; it is named in the brief.
- **`EFFECT_EPSILON` values are placeholders.** Each is labelled as such in the
  test; the first wave replaces them with measured numbers.
- **The battery zero-parameter exemption is a decision, not a fact.** It is
  legal only because the fault is real, alarming and recoverable while reading
  no params key; a reviewer must approve extending that set.
- **D1-enforcement may break a shipped pack.** If any library pack declares a
  fault outside a profile's `enabled` set, wiring the gate will surface it. Step
  1 of the brief says to discover that first, before new faults are added.
- **C++ twin parity is out of scope.** A contributed fault reaching
  `src/models/twin/**` is a G6 decision; the spec states this explicitly.
- **No `src/server/**` change is required** (`InjectAnomalySchema` validates
  structure, not vocabulary — `faultNames.ts:13-18`, `server.ts:852-854`), but
  widening `SUPPORTED_FAULT_TYPES` re-types `LIBRARY_SCENARIO_FAULTS`
  (`faultNames.ts:49-60`) and therefore `ALLOWED_SCENARIOS` (`server.ts:821`);
  the server suite must be run in the implementing wave.
- Nothing committed, per rules.

## 6. Next step

One line: **start the implementation wave at spec §6 step 1 — wire
`faults.enabled` enforcement via `getActiveFaultSelection()`, discover any pack
it breaks, and only then add `COMMS_LINK_LOSS`.**
