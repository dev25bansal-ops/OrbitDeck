# G2 — The fault-model contribution path

**Status**: IMPLEMENTED (2026-12-10). The registry (`faultModels.ts`), D1 gate
enforcement, and all three contributed families shipped in the 2026-11-26 wave;
the inert-parameter tail closed in G2 Slices A–C (`a533e3d3`, `e6c648e8`,
`c7511b4f` — see `docs/g2-inert-parameter-plan-2026-12-10.md`): 6 keys wired,
7 descoped, partition now 16 allow-listed / 16 live / 0 inert. §1 below is the
spike-time audit, kept as the historical record; its counts are superseded by
the Slice A–C measurements in `faultRouting.ts`'s consumption comment.
**Branch**: `spike/g2-fault-contribution` · **Date**: 2026-11-26 (audit); completed 2026-12-10
**Strategy row**: `docs/startup-strategy.md:75` (G2)
**Harmonises with**: `docs/g1-spacecraft-profile-spec.md` §3 (D3-faults)
**Executable half**: `src/web/tests/unit/g2FaultContribution.test.ts` +
`src/web/src/scenarios/faultModelsEffect.test.ts` +
`src/web/src/scenarios/faultRouting.test.ts` (partition scraper).

Every claim below is cited to `file:line` against the tree at this branch's tip.
Where a number in the strategy document is wrong, this document corrects it.

---

## 1. The audit — what actually exists

### 1.1 The four fault types, and what each really changes

The vocabulary is single-sourced at `src/shared/faultNames.ts:26-31`
(`SUPPORTED_FAULT_TYPES`), aliased at `:67-80`, resolved by
`normalizeFaultType` at `:82-85`. All four are arms inside one method of the
twin. `injectFault(faultType, intensity = 1.0, params: InjectParams = {})` is
declared at `src/web/src/sim/physicsEngine.ts:555` and stores a **copy** of the
params onto the active fault at `:559-565`; the arms read them as
`fault.params.<key>`.

| Fault | Arm | Reads params | Raises alarm(s) | Recovery command |
|---|---|---|---|---|
| `RW2_BEARING_DEGRADATION` | `physicsEngine.ts:1173-1235` | `friction_rate_per_sec` at `:1180` | `adcs_rw2_critical` `:1190`, `adcs_rw2_warn` `:1224` | `ADCS_SWITCH_WHEEL_SPARE`, clears at `:786` |
| `BATTERY_CELL2_THERMAL_RUNAWAY` | `:1238-1269` | **none** | `bat_cell2_critical` `:1259`, `bat_cell2_warn` `:1266` | `EPS_ISOLATE_BATTERY_CELL`, clears at `:826` |
| `STAR_TRACKER_LOCK_LOSS` | `:1272-1285` | `tracked_stars_drop_to` at `:1278` | `st1_loss` `:1282` | `ADCS_RESET_STAR_TRACKER` / `ADCS_SWITCH_SECONDARY_STAR_TRACKER`, clears at `:896`/`:909` |
| `PROPULSION_OVERPRESSURE` | `:1290-1313` | `pressure_ramp_rate_bar_per_sec` `:1298`, `terminal_pressure_bar` `:1299` | `prop_overpressure_warn` `:1311` | `PROPULSION_PURGE_VALVE`, clears at `:940` |

Two structural facts matter for the design and are easy to miss:

**Health is a separate table from the arms.** `healthPenaltyForFault`
(`:609-617`) hardcodes each fault's maximum penalty (50 / 65 / 25 / 20), and
`clearFault` (`:573-604`) snapshots it into `staleHealthPenalty` so the gauge
decays rather than snaps. A fault absent from that switch contributes **zero**
health penalty even if its arm runs — the AAR verdict would silently disagree
with the console.

**Every alarm is gated by a shared rulebook guard, not a bare literal.**
`src/shared/fodThresholds.ts:58-79` holds `isFodAdcsWarning`,
`isFodAdcsEmergency`, `isFodBatteryEmergency`, `isFodBatteryWarning`,
`isFodPropulsionWarning`. The thresholds themselves are the frozen object at
`:1-56`. That file's header at `:35-37` records why: a literal with no constant
behind it meant nothing asserted the alarm and nothing could change it safely.

### 1.2 The verified inert-parameter count: **13 of 17 — the strategy doc is correct**

`SUPPORTED_FAULT_PARAMETERS` at `src/web/src/scenarios/faultRouting.ts:115-141`
enumerates 7 + 4 + 3 + 3 = **17** keys. Reading the four arms above, exactly
**four** are consumed:

| Live key | Read at |
|---|---|
| `friction_rate_per_sec` | `physicsEngine.ts:1180` |
| `tracked_stars_drop_to` | `physicsEngine.ts:1278` |
| `pressure_ramp_rate_bar_per_sec` | `physicsEngine.ts:1298` |
| `terminal_pressure_bar` | `physicsEngine.ts:1299` |

The other **13** clear the allow-list gate at `faultRouting.ts:179-200` and reach
the twin, and no arm reads them. This is not a new finding — it is already
pinned by a test that scrapes the engine source
(`src/web/src/scenarios/faultRouting.test.ts:88-95` asserts the set is exactly
those four names; `:137-146` asserts the comment's own N-of-M count matches).
**The strategy document's "13 of 17" at `startup-strategy.md:104` is verified
correct, and needs no correction.**

The trap worth restating, because the contribution path must not reproduce it
(`faultRouting.ts:95-99`): `physicsEngine.ts:1181` hardcodes
`Math.min(0.085, 0.011 + ...)` — the same numbers the shipped pack declares for
`friction_coeff_initial` / `friction_coeff_terminal`. The pack agrees with the
twin by coincidence of value, not by being read. A contributed fault that
"works" because its defaults happen to match a hardcoded constant is the exact
defect this spec exists to prevent.

### 1.3 What G1 actually shipped, and the one thing it did not

G1's D3 decision (`docs/g1-spacecraft-profile-spec.md:199-240`) is: *a profile
selects a subset of the four faults and supplies, at most, a default intensity
per fault; it does not define physics.*

That shipped. `ProfileFaultSelection` is at `src/web/src/data/spacecraftProfile.ts:78-84`,
parsed and validated at `:377-423` (unknown names rejected with
`profile/unknown-fault`), and exposed by `getActiveFaultSelection()` at
`src/web/src/data/channelResolver.ts:83-85`.

**But that accessor has no consumer.** Its own docblock at
`channelResolver.ts:75-77` says so: *"no consumer reads this yet … a read-only
view for the scenario layer to adopt in a later wave"*. A `grep` across
`src/web/src`, `src/server/src` and `src/shared` finds exactly one reference to
the faults block — the accessor itself. So:

> **G1 v1 is the configuration half of a gate whose wire is not connected.**
> `faults.enabled` cannot currently stop an instructor injecting a fault the
> customer's spacecraft does not admit, because nothing consults it at inject
> time.

This matters to G2 in both directions. It means G2 does **not** have to invent an
interaction with an enforced gate — it has to define one for a gate that is
declared but inert, and the first implementation wave must wire both at once.
Shipping contributed faults into a selection layer that nothing enforces would
reproduce the G2 defect one level up.

### 1.4 The server side a contributed fault must reach

`src/server/src/server.ts:821` derives `ALLOWED_SCENARIOS` from
`LIBRARY_SCENARIO_FAULTS` (`src/shared/faultNames.ts:49-60`), which is typed
`Record<string, SupportedFaultType>` — so it is **compile-bound** to the four.
The relay schema `InjectAnomalySchema` at `server.ts:852-854` deliberately
accepts any `[A-Z0-9_]{1,64}` token, and the inject route at `:3143-3180`
broadcasts it. That is the documented design (`faultNames.ts:13-18`): the server
validates *structure*, not *vocabulary*, precisely so an instructor may inject a
fault the twin no-ops (SRV-L9). A contributed fault therefore needs the shared
union widened — that alone re-types `LIBRARY_SCENARIO_FAULTS` and the web
allow-list — and needs **no** server route change.

### 1.5 What the shipped adopter docs already promise

`src/web/src/data/adoption/content/fault-taxonomy-mapping.md:14-24` tells the
builder there are exactly four faults, lists them, and at `:34` and `:42` states
the 4-of-17 partition correctly. At `:36` it points to
[contributing](contribute-and-support) "for how a new fault joins the
vocabulary". That page's answer is
`contribute-and-support.md:25`:

> *"A new fault is a code change across the shared package, the router and the
> physics engine. It also needs the parameter allow-list extended and, if it
> should be usable in multiplayer, the room-validation list updated."*

That is **true but not a contract**. It names no test, no observability
requirement, and no recovery-command obligation. A contributor following it
exactly can ship a fault whose parameters are all inert — which is precisely the
G2 defect. Closing G2 means replacing that sentence with a checklist whose every
line a test enforces.

---

## 2. Decision D1 — what a "fault model" IS in this architecture

**A fault model is a name in the shared vocabulary plus an engine arm that reads
at least one declared parameter and raises at least one rulebook-gated alarm
that a flight command can clear. It is never a per-profile declaration.**

Three candidate shapes were considered:

| Shape | Verdict |
|---|---|
| A profile-declared instance of an existing family (e.g. "my wheel has a different friction curve") | **Rejected.** G1 D3 already forbids it, and correctly: it moves untested arithmetic into a customer's YAML file, which breaks the twin's determinism and parity story (the same reasoning as G6 at `startup-strategy.md:108`). |
| A parameterised *family* with per-profile parameters | **Rejected as the default.** It is the right shape only after an arm exists and its parameters are read. Adopting it first re-creates the 13-inert-keys defect deliberately. |
| **A new `SupportedFaultType` member + a registry entry + an engine arm** | **Adopted.** Compile-time, testable, and the only shape in which "declared" and "read" can be made the same statement. |

The registry is the new artefact: `src/web/src/scenarios/faultModels.ts`. Its
job is **metadata about engine arms**, never physics. The engine stays the single
place behaviour lives (D3's rule, unchanged). The registry's reason to exist is
that it is machine-checkable against `physicsEngine.ts` as text and against the
twin as a running object — which is how "declared but inert" becomes
unshippable rather than merely discouraged.

**Interaction with `faults.enabled`.** Because a contributed fault joins
`SUPPORTED_FAULT_TYPES`, it joins `ProfileFaultSelection.enabled` by
construction (`spacecraftProfile.ts:377-423` validates against that union) — a
customer profile selects it with no format change. But the gate must be
*enforced*, not merely parsed. This spec therefore adds one requirement to the
first implementation wave, and it is a bug fix G1 left behind:

> **D1-enforcement**: `resolveScenarioFault` (`faultRouting.ts:271-295`) and the
> instructor inject path must consult `getActiveFaultSelection()`; a fault not
> in `enabled` is refused with a named diagnostic, not silently substituted by
> `DEFAULT_FALLBACK_FAULT` (`faultNames.ts:36`). Null selection = today's full
> set (`channelResolver.ts:79-81`).

Without that line, a contributed fault would be selectable in a profile that
explicitly excluded it, and the profile format would be a promise the runtime
does not keep.

---

## 3. Decision D2 — the minimal honest contract for adding one

### 3.1 Files a contributor touches

| # | File | Change | Owner |
|---|---|---|---|
| 1 | `src/shared/faultNames.ts` | Add to `SUPPORTED_FAULT_TYPES` (`:26-31`); add alias rows at `:67-80` if the physical name differs from the rehearsal name | platform |
| 2 | `src/web/src/scenarios/faultModels.ts` | **New.** One registry entry (§3.2) | platform |
| 3 | `src/web/src/scenarios/faultRouting.ts` | Add the consumed keys to `SUPPORTED_FAULT_PARAMETERS` (`:115-141`) — **only the keys the arm reads** | platform |
| 4 | `src/web/src/sim/physicsEngine.ts` | The arm, plus its `healthPenaltyForFault` case (`:609-617`) and `recoveryTailKeyForFault` case (`:638-646`) | **lead-owned** — contributor proposes, lead merges |
| 5 | `src/shared/fodThresholds.ts` | New thresholds + a guard function, only if the fault needs a band the frozen object lacks (`:1-56`) | platform |
| 6 | `src/shared/commandVocabulary.ts` | The recovery command in `FLIGHT_COMMANDS` (`:38`), and `TRAINEE_ALLOWED_COMMANDS` (`:86`) if a trainee may execute it | platform |
| 7 | `src/web/src/scenarios/library/` + `src/shared/faultNames.ts:49-60` | A library pack exercising the fault, and its `LIBRARY_SCENARIO_FAULTS` entry (this is what makes it room-selectable, `server.ts:821`) | platform |

Files 4–6 are the ones `contribute-and-support.md:25` already names in prose.
Files 2 and 7, and the obligations in §3.2, are what it omits.

### 3.2 The registry entry — what the failing test pins

```ts
// src/web/src/scenarios/faultModels.ts  (does not exist yet)
export interface FaultModel {
  readonly type: SupportedFaultType;
  /** Keys the ENGINE ARM reads — not the allow-list. Must be non-empty. */
  readonly consumedParameters: readonly {
    readonly key: string;
    readonly unit: string;
    readonly defaultValue: number;
  }[];
  /** Alarm ids this fault raises, via triggerAlarmIfNotExists. */
  readonly alarms: readonly string[];
  /** Flight commands that clear it (clearFault reachable from the command). */
  readonly recoveryCommands: readonly string[];
  /** A channel id that moves when the fault is active — the operator can SEE it. */
  readonly observableChannelId: string;
}
```

Four assertions make the entry honest, and each is a test rather than a
convention:

1. **Non-vacuity (the TWIN-01 bar).** For every `consumedParameters` entry, the
   token `fault.params.<key>` appears as a real member access in
   `physicsEngine.ts` (the `?raw` scrape pattern already used at
   `faultRouting.test.ts:52-59`). A registry entry with zero consumed
   parameters fails. This is why `BATTERY_CELL2_THERMAL_RUNAWAY` — which reads
   no key today — cannot be registered as-is; it must either grow a consumed
   parameter or be registered with an explicit, named zero-parameter exemption
   that the test enumerates. Silent vacuity is impossible; a *declared* exception
   is a design decision with a citation.
2. **Effect, not just a token.** Ticking a real twin with the fault active must
   change `observableChannelId`'s value relative to a no-fault run, by more than
   a named epsilon. Source scraping cannot prove this; the test drives the
   engine. A parameter that is read but cancels out (or is clamped to a constant)
   fails here.
3. **Observability.** `observableChannelId` must exist in `CHANNEL_CATALOG`
   (`src/web/src/data/channelCatalog.ts:25`) and be telemetered — the exact
   contract `isTelemetered()` encodes (`channelCatalog.ts:15-18`, honesty rule).
   A fault whose only effect is on a NO DATA channel is not rehearsable and is
   refused.
4. **Recoverability.** Every `recoveryCommands` entry must be in
   `FLIGHT_COMMANDS` (`commandVocabulary.ts:38`), and the test must prove a
   pre/post: inject → command → the observable channel returns toward nominal
   (the `clearFault` path at `physicsEngine.ts:573-604` plus the recovery tail at
   `:656-669`). A fault with no clearing command trains an unrecoverable
   emergency, which is not what an FDIR rehearsal is.

### 3.3 What the contract deliberately does NOT require

- Per-fault *visual* coverage in the 3D scene. Useful, not load-bearing; a
  contributed fault must not be blocked on asset work.
- An ONNX/ML anomaly detector for the fault. That lane is separate and
  author-at-source applies.
- A server route. §1.4 shows none is needed.

---

## 4. Decision D3 — the safety boundary: what a contributor cannot do

This repo's honest-limits culture (`startup-strategy.md:8-12`,
`pricing.md` §9) means a contributed fault must not be able to fake physics.
Stated as prohibitions, each with the guard that enforces it:

1. **Cannot fabricate a reading with no rulebook basis.** Every alarm must be
   raised through a guard in `src/shared/fodThresholds.ts` (the pattern all four
   arms follow, `:58-79`). A new threshold literal in the engine is rejected in
   review — `fodThresholds.ts:35-37` records why that rule exists.
2. **Cannot claim a health penalty it does not pay.** Every fault needs a
   `healthPenaltyForFault` case (`physicsEngine.ts:609-617`); the default at
   `:615` returns 0, so an omission is silent, not loud. The test asserts the
   penalty is non-zero for a registered fault.
3. **Cannot be unclearable.** No recovery command in `FLIGHT_COMMANDS` = no
   registration.
4. **Cannot write outside its declared channels.** An arm may only mutate state
   whose values appear in channels the registry declares as observable. Review
   obligation; the observability test catches the common case.
5. **Cannot break determinism.** No wall clock, no unseeded `Math.random` — the
   arms use `this.seededRandom(...)` (`:1183`, `:1185`, `:1231`) and
   `missionTimeSeconds`, never `Date.now()` for physics (`injectFault` uses
   `Date.now()` at `:563` only for `startTime` bookkeeping, and the arms read
   `startMissionTime` at `:1175`/`:1240`/`:1292`). The determinism gate and
   `physicsGolden.test.ts` enforce this.
6. **Cannot be a profile-declared behaviour.** D3's rule, restated: a customer
   selects which faults their spacecraft admits; they never author an arm.
7. **Cannot claim coverage it lacks.** An alias onto an existing fault is not a
   new fault model and must not be documented as one
   (`fault-taxonomy-mapping.md:46`: "Aliasing is not modelling").

What a contributor **can** do is bounded by §3.1 and nothing else. The boundary
is deliberately narrow: the product's defensibility claim is *subsystem-level
fault rehearsal with procedure execution* (`startup-strategy.md:88-92`), which is
only true while every fault in the vocabulary is one the engine actually flies.

---

## 5. Decision D4 — sequencing: the first three families

Chosen from the buyer profiles at `startup-strategy.md:64-77` and the gap text at
`:104` ("comms, sensor, power-rail, deployables"), not from what is easiest.
Order is by (FMECA density for the named buyer) × (observability already shipped).

### 5.1 **COMMS_LINK_LOSS** — first

- **Buyer evidence.** Every profile at `startup-strategy.md:66-77` — the
  university CubeSat lab, the pre-launch startup, the integrator — has a TT&C
  link and a stored-command/contact-loss procedure. For a first-time builder,
  "we lost contact" is the highest-anxiety failure in the FMECA, and the recovery
  procedure (wait for the next pass, re-plan the ground station, use stored
  commands) is pure rehearsal material.
- **Observability already shipped.** `ttc-snr` (`channelCatalog.ts:52`),
  `ttc-dl-rate` (`:53`), `comms-tx`/`comms-ul-rate`/`comms-ber`/`comms-freq`
  (`:58-61`), all extracted from `s.rf.*` (`:160-168`), and `rf` is already
  driven by link geometry at `physicsEngine.ts:1132-1136` (`carrierLock`,
  `rxSignalDbm`, `snrDb`). This is the highest observability-per-line in the
  repo — but that is a *consequence* of choosing the right family, not the
  reason for it.
- **Recovery command.** Ground-side (no flight command) or an
  antenna/transponder reset — the wave must decide which and add it to
  `FLIGHT_COMMANDS`.

### 5.2 **POWER_RAIL_FAILURE** — second

- **Buyer evidence.** EPS is the densest FMECA block on almost every smallsat,
  and "power-rail" is named explicitly in the gap at `startup-strategy.md:104`.
  A bus undervoltage or solar-string loss is the failure that forces load
  shedding — a procedure with a real operator decision and a real AAR score.
- **Observability already shipped.** `eps-bus-v` (`channelCatalog.ts:39`),
  `eps-load-i` (`:41`), `eps-sa-cur-p`/`eps-sa-cur-s` (`:43-44`), extracted at
  `:145-150`; the solar drivers exist at `physicsEngine.ts:1063-1064`
  (`sunAngleDeg`) and `:1143-1159` (`powerWatts` → `totalSolarPower`).
- **Why not first.** Comms has the wider buyer base; power-rail's bands
  (`fodThresholds.ts:42-47`, `bus.criticalV` 24.5 with a 1.5 s persistence
  window) need a persistence-aware arm, which is more engine work than comms.

### 5.3 **SENSOR_RAIL_DROPOUT** — third

- **Buyer evidence.** The shipped adopter guide already tells the builder this is
  the next hole: `fault-taxonomy-mapping.md:54` walks the row *"Gyro bias drift →
  attitude estimation error"* and marks it **out of scope**, noting there is no
  gyro in the vocabulary. A guide that names its own gap is the strongest
  possible justification for filling it next.
- **Observability.** Attitude-rate telemetry already exists and attitude is
  already perturbed by two arms (`physicsEngine.ts:1231-1232`, `:1283`), so a
  dropout can be observed without new channels — but it needs a decision on
  whether it maps to the existing `STAR_TRACKER_LOCK_LOSS` (in which case it is
  an alias, not a new model, per §4.7) or a genuinely distinct sensor.

### 5.4 Why **deployable stall** is deliberately not in the first wave

The gap text names "deployables", so this needs an explicit answer rather than
silence. A search across `src/web/src/sim`, `src/web/src/types` and
`src/shared` for `deployable|hinge|release mechanism|solar.*deploy|mechanism`
returns **no matches**. There is no deployable state, no deployment channel, and
no telemetry to observe. A deployable-stall fault would therefore require new
twin state, new channels, new extractors and new thresholds before the fault
itself — three waves of work, not one, and it would be the first contributed
fault whose observability test could not pass until all of it landed. It belongs
after the contribution path has been exercised three times, not before it exists.

---

## 6. Ordered brief for the first implementation wave

1. **Wire the gate G1 left inert** (D1-enforcement, §2). `resolveScenarioFault`
   and the instructor inject path consult `getActiveFaultSelection()`; add the
   refusal diagnostic; pin it with a test. No new fault types in this step.
2. **Land the registry skeleton + its contract test**, with the four existing
   faults migrated into it. The battery fault's zero-consumed-parameter
   exemption (§3.2.1) is decided here, explicitly.
3. **`COMMS_LINK_LOSS`** — arm, thresholds if needed, recovery command, library
   pack, registry entry. Full §3.2 contract green.
4. **`POWER_RAIL_FAILURE`**, then **`SENSOR_RAIL_DROPOUT`**, each on the same
   template.
5. **Replace** `contribute-and-support.md:25` with a pointer to this spec's §3
   checklist and the contract test — prose that names a test cannot rot the way
   prose that names three filenames did.

Each step is independently shippable and each leaves the gates green. No step
touches `src/models/twin/**`; a contributed fault that should reach the C++
fallback twin is a separate parity decision (G6, `startup-strategy.md:108`).

---

## 7. Falsifiers for this spec

1. **If the first pilot's FMECA triage leaves most high-severity lines unmapped
   even after three new families**, the fault vocabulary is the wrong abstraction
   and the right answer is a generic parameterised fault family (the shape
   rejected in §2) — revisit with evidence from the pilot, not before.
2. **If contributors cannot get an arm through review without lead ownership**
   (file 4 in §3.1), the contribution path is nominal and G2 is not closed;
   measure time-to-merged-fault on the first external contribution.
3. **If `faults.enabled` enforcement (step 1) breaks a shipped library pack**,
   the profile format and the library are already inconsistent and that takes
   precedence over any new fault.
