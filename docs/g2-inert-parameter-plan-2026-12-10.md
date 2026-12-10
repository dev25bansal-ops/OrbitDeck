# G2 fault contribution — inert-parameter scoping plan

**Date**: 2026-12-10 · **Branch**: `spike/g2-fault-contribution`
**Base**: `b25fed7a` + `73713636` (working tree secured before this work)
**Parent spec**: `docs/g2-fault-contribution-spec.md` (the contribution-path design)

## 0. What already shipped (the spec's wave plan, verified in tree)

The parent spec's §6 ordered brief is implemented:

1. **D1 gate enforcement** — `faultSelectionProblem` (`faultRouting.ts:438`) is
   consulted by `resolveScenarioFault` and the instructor inject path; a fault the
   active profile excludes is refused with `fault/not-selected`, never silently
   substituted.
2. **Registry** — `src/web/src/scenarios/faultModels.ts` (`FAULT_MODELS`, typed
   `Record<SupportedFaultType, FaultModel>`); widening the vocabulary without
   registering is a compile error. Contract tests: scraper
   (`tests/unit/g2FaultContribution.test.ts`) + real-twin effect/recovery drives
   (`src/scenarios/faultModelsEffect.test.ts`).
3. **Three new families** — `COMMS_LINK_LOSS` (FAULT 5), `POWER_RAIL_FAILURE`
   (FAULT 6), `SENSOR_RAIL_DROPOUT` (FAULT 7), each with consumed parameters,
   rulebook/channel-redline alarms, and recovery commands.
4. **Inert diagnostics** — `INERT_FAULT_PARAMETERS` (13 keys stated in code) and a
   loader-visible `fault/inert-parameter` **warning** (`loader.ts:510-518`):
   packs still load, but an operator/author now sees "this key is not read".

Spec status line ("No production implementation") is stale; the remaining G2 gap
is narrower than the original 13-of-17 framing. What is left: **13 inert keys on
the four original faults**, of which 10 shipped packs actively declare 9, all
currently hardcoded in the engine or narratively described in pack comments.
The loader warning fires on today's own library packs — the product warns about
its own content. That is the defect this plan closes.

## 1. Method

For each of the 23 allow-listed keys: (a) is `fault.params.<key>` read in
`physicsEngine.ts`? (b) which shipped packs declare it, with what value?
(c) what does the arm hardcode today? Classification rule: a key is **wire** if
the pack value and the hardcoded value are the same physical quantity (wiring
changes no default behaviour); **descope** if the key has no engine quantity, a
boolean the arm cannot honour, or a value no pack declares and no authoring UI
offers. Descope = remove from `SUPPORTED_FAULT_PARAMETERS` +
`INERT_FAULT_PARAMETERS`, from declaring packs, and from docs — the loader's
unknown-key rejection then guards it.

## 2. Classification (engine-measured 2026-12-10)

### Live today (10) — no action

| Key | Engine read | Declared by |
|---|---|---|
| `friction_rate_per_sec` | `physicsEngine.ts:1382` (default 0.0015) | 01, 06, 10 (+ archival) |
| `tracked_stars_drop_to` | `:1484` (default 1) | 03, 08 (+ archival) |
| `pressure_ramp_rate_bar_per_sec` | `:1505` (default 0.12) | 04, 07 |
| `terminal_pressure_bar` | `:1506` (default 0.12→24.5) | 04, 07 |
| `drop_rate_db_per_sec`, `link_down_to_db` | `:1534-1535` | (no pack yet) |
| `rail_drop_rate_v_per_sec`, `bus_voltage_floor_v` | `:1574-1575` | (no pack yet) |
| `sensor_temp_drop_c_per_sec`, `sensor_temp_floor_c` | `:1613-1614` | (no pack yet) |

### Wire (6) — engine hardcodes exactly the pack-declared quantity

| Key | Pack(s) | Engine today | Wiring |
|---|---|---|---|
| `friction_coeff_initial` | 01: 0.011 | `0.011` literal at `:1383`, `:1386` | `fault.params.friction_coeff_initial ?? 0.011`; the `Math.min(terminal, …)` cap and the current/temp offsets re-base on it |
| `friction_coeff_terminal` | 01: 0.085 | `0.085` cap literal at `:1383` | `?? 0.085` as the ramp cap |
| `exothermic_heating_rate_c_per_sec` | 02/05/09: 0.8 (05: 1.04 = 0.8×1.3) | `elapsed * 0.8 * intensity` at `:1448` | `?? 0.8` multiplier |
| `terminal_temperature_c` | 02/05/09: 88.0 | `Math.min(88.0, …)` at `:1448` | `?? 88.0` cap |
| `voltage_decay_rate_v_per_sec` | 02/05/09: 0.03 (05: 0.039) | `elapsed * 0.03 * intensity` at `:1449` | `?? 0.03` multiplier |
| `burst_threshold_bar` | (no pack declares) | propulsion arm has **no burst tier**; warn at `THRESHOLDS.tankPressure.warnBar` | see note below |

`burst_threshold_bar` — wire **only** as a declared threshold with a defined arm
behaviour, or descope. Recommendation: wire it as the terminal-pressure burst
guard — if `tankPressureBar` reaches the authored burst threshold, raise
`prop_overpressure_warn` at critical severity via `triggerAlarmIfNotExists`
(same id, critical tier) — because the key is already in the authoring modal's
offered set and the S08 sweep found a propulsion modal test surface. If review
prefers zero new alarm tiers, descope instead; do not leave it inert.

### Descope (7) — remove from allow-list, packs, and docs

| Key | Why |
|---|---|
| `motor_torque_constant_kt` | RW torque is not modelled per-wheel in the arm; pack comment itself says "narrative only" (K7-18). No engine quantity exists. |
| `thermal_coupling_c_per_amp` | Wheel temperature is hardcoded `24.1 + (frictionCoeff-0.011)*650` (`:1386`); coupling constant is a different physical model (steady-state °C/A), not the ramp coefficient. Wiring it would change pack 01's thermal curve silently. |
| `noise_variance_rpm` | No pack declares it; speed noise is a fixed seeded ±20 RPM term (`:1387`). No authoring demand. |
| `current_ripple_amps` | No pack declares it; current noise is fixed seeded ±0.04 A (`:1385`). |
| `internal_short_resistance_ohm` | Pack-declared (0.08 Ω; 200 Ω in 05/09 with comments equating it to the 0.05 A/s ramp) but the arm's extra current is a fixed `0.05 A/s` ramp capped 2.0 A (`:1452`) — resistance→current needs a pack-voltage model the arm does not have. The pack comments already admit the equivalence is manual. |
| `corrupted_pattern_matching` | Boolean `true` in pack 03. The arm is already full lock loss; a boolean mode the arm cannot half-honour. |
| `quaternion_noise_sigma` | Pack 03 declares 0.25. The arm perturbs yaw at a fixed rate (`:1490`); there is no quaternion state or noise-sigma quantity to wire it to without inventing one. |

### BATTERY zero-parameter exemption — revisited

Spec §3.2.1 exempted `BATTERY_CELL2_THERMAL_RUNAWAY` from non-vacuity because it
read no key. Wiring the three battery keys above ends that exemption: the arm
reads parameters, `FAULT_MODELS.BATTERY_CELL2_THERMAL_RUNAWAY.consumedParameters`
is non-empty, and the exemption entry is deleted from the contract test. This is
the honest resolution the spec anticipated ("it must either grow a consumed
parameter or be registered with an explicit exemption" — it grows three).

## 3. Slice plan (each independently shippable, gates green between)

**Slice A — RW-2 (FAULT 1).** Wire `friction_coeff_initial` +
`friction_coeff_terminal` (defaults 0.011 / 0.085, exactly today's literals, so
pack 01's trajectory is bit-identical at default). Descope
`motor_torque_constant_kt`, `thermal_coupling_c_per_amp`, `noise_variance_rpm`,
`current_ripple_amps`: remove from `SUPPORTED_FAULT_PARAMETERS` +
`INERT_FAULT_PARAMETERS`, from packs 01 (+ archival ADCS-RW-001.yaml mirror),
and from the scraper comment's inert list; `faultModels.ts` gains the two
consumed entries. Pin: new sensitivity test — injecting with
`friction_coeff_terminal: 0.04` saturates later/lower than default; effect test
on `gnc-rw2-current` still green. Update the partition counts in
`faultRouting.ts` comment (10 live → 12, inert 13 → 11) in the same commit; the
scraper tests enforce the match.

**Slice B — Battery (FAULT 2).** Wire `exothermic_heating_rate_c_per_sec` (0.8),
`terminal_temperature_c` (88.0), `voltage_decay_rate_v_per_sec` (0.03); descope
`internal_short_resistance_ohm` from allow-list + packs 02/05/09 (+ archival
EPS-BAT-002), rewriting the 05/09 comments that equated 200 Ω to the ramp.
Remove the battery zero-parameter exemption. Sensitivity: pack 05's declared
1.04 / 0.039 (the ×1.3 "hotter" variant) now actually runs hotter — the first
time that pack's authored difference is real; add a test pinning 05-vs-02
temperature delta > 0.

**Slice C — Star tracker (FAULT 3) + propulsion (FAULT 4).** Descope
`corrupted_pattern_matching` + `quaternion_noise_sigma` (packs 03 + archival
ADCS-ST-003; keep `tracked_stars_drop_to`). Decide `burst_threshold_bar` per
§2 note (wire-as-guard recommended); if descoped, no pack changes needed (none
declares it). Update adoption content (`fault-taxonomy-mapping.md` 4-of-17
partition sentence → current counts) and `contribute-and-support.md:25` per
spec §6 step 5.

**Slice D — Docs/registry reconciliation.** Spec status line, strategy-doc
references if any cite the old counts, `docs/read-atlas` is historical (leave).
Final partition: **16 live / 0 inert** (or 15/1-decision if burst is descoped,
with the descope recorded here).

## 4. Risks and guards

- **Golden/parity tests**: defaults are bit-identical literals, so nominal
  trajectories must not move. Any golden hash change = wiring error, stop.
- **Scraper tests are the contract**: `faultRouting.test.ts` (partition +
  citation lines) and `g2FaultContribution.test.ts` go red first if comment,
  registry, and engine disagree — update all three in the same commit.
- **Server validator** shares `SUPPORTED_FAULT_PARAMETERS` surface via
  `scenarioSchema`; removing keys tightens it — run server scenario-schema
  suites in the same pass.
- **Archival packs** (`src/scenarios/**` YAML mirrors) are documentation-only
  (runtime lives in the web library, S05 finding) — mirror the descope edits
  there so `validate_archival_packs.ts` stays green, but do not treat archival
  as runtime evidence.

## 5. Verification already run (baseline, pre-change)

- `src/web/src/scenarios/faultRouting.test.ts` — partition/citation scraper.
- `src/web/tests/unit/faultRouting.test.ts`, `faultParameterContract.test.ts`.
- `src/web/tests/unit/g2FaultContribution.test.ts` + `g2FaultGate.test.tsx`.
- `src/web/src/scenarios/faultModelsEffect.test.ts` — real-twin effect/recovery.
- Server: `scenarioSchemaDepth.test.ts`, `commandVocabularyDepth.test.ts`.
