# Mapping your FDIR to the supported fault taxonomy

## Why this matters to you

Your failure modes and OrbitDeck's fault model are not the same set, and the gap between them decides what you can rehearse. This is the single most important reconciliation a mission team does before authoring scenarios, and it is much cheaper to do it honestly on paper than to discover it after writing ten YAML files that the loader rejects.

The taxonomy is small. That is a limitation, and it is also the reason the platform can be trusted: what it models, it models correctly.

## What you need

- `src/shared/faultNames.ts` — the fault vocabulary and its aliases.
- `src/web/src/scenarios/faultRouting.ts` — the router that resolves a fault name to engine behaviour, and the per-fault parameter allow-list.
- Your own FMECA or failure-mode register.

## The vocabulary

There are exactly **seven** supported faults:

- `RW2_BEARING_DEGRADATION` — reaction-wheel friction ramp and stalling.
- `BATTERY_CELL2_THERMAL_RUNAWAY` — an exothermic battery cell failure.
- `STAR_TRACKER_LOCK_LOSS` — loss of star-tracker lock.
- `PROPULSION_OVERPRESSURE` — a propulsion tank pressure ramp toward burst.
- `COMMS_LINK_LOSS` — an S-band transponder power-amplifier failure; TX power collapses and the downlink drops during a pass. Recovery command `COMMS_REACQUIRE_SIGNAL`, observable on the TX POWER strip (`comms-tx`).
- `POWER_RAIL_FAILURE` — a power-rail collapse that drags the regulated bus below its redline. Alarm at 24 V on `eps-bus-v`; recovery command `EPS_RESTORE_BUS_SEGMENT`.
- `SENSOR_RAIL_DROPOUT` — ONE sensor's own supply rail dies, not the bus. The battery cell-1 thermistor reading falls to an open-circuit floor while the 28 V bus, arrays and pack stay healthy. Alarm at −5 °C, that channel's own published redline, on `eps-batt-t`; recovery command `EPS_CYCLE_SENSOR_RAIL`. Use this when you want an instrument to lie while the vehicle is fine.

An alias table accepts common synonyms and maps them onto those seven — among others `FRICTION_RAMP`, `BAT_CELL2_THERMAL_RUNAWAY`, `EXOTHERMIC_THERMAL_RUNAWAY`, `SEU_RADIATION_BIT_FLIP`, `STAR_TRACKER_BLIND`, `PROP_TANK_LEAK`, `THERMAL_OVERPRESSURE_RAMP`, `CARRIER_LOCK_LOSS`, `TRANSPONDER_FAILURE`, `RAIL_FAILURE`, `BUS_UNDERVOLTAGE`, `SENSOR_POWER_LOSS` and `THERMISTOR_RAIL_LOSS`. An **unrecognised** fault name **excludes the whole pack** with a "not a supported fault" error; it does not degrade gracefully.

## Step by step

1. **Write your failure modes in a column.** Every row of your FMECA that has an operational consequence, not just the catastrophic ones.

2. **Mark each row representable, aliasable, or out of scope.** Representable means the fault exists by name. Aliasable means your name maps onto one of the six through the alias table and the *modelling assumption* is close enough. Out of scope means the engine does not model it.

3. **For each aliasable row, check the assumption.** A `PROP_TANK_LEAK` aliased onto `PROPULSION_OVERPRESSURE` gives you a pressure problem, not a propellant-loss problem. The rehearsal teaches pressure response, which may or may not be the thing you wanted.

4. **For each representable row, check which parameters actually do anything.** The router allow-lists sixteen parameter keys across the seven faults, and every one is read by the physics engine (`src/web/src/scenarios/faultRouting.ts`). Seven keys that used to be allow-listed but never read — `motor_torque_constant_kt`, `thermal_coupling_c_per_amp`, `noise_variance_rpm`, `current_ripple_amps`, `internal_short_resistance_ohm`, `corrupted_pattern_matching`, `quaternion_noise_sigma` — were descoped in December 2026; a pack declaring one is rejected at load rather than silently ignoring it. So check the allow-list before you tune: anything on it does something, anything off it does not load.

5. **Accept the out-of-scope rows as engine work.** If a failure mode matters enough to rehearse, it matters enough to implement. See [contributing](contribute-and-support) for how a new fault joins the vocabulary.

## Honest limits

**Seven faults is the whole vocabulary.** A realistic small-satellite FMECA has dozens of failure modes. Most of yours will not map, and the ones that do map through an alias will map with a changed modelling assumption. Plan for that before you promise a rehearsal programme.

**The parameter allow-list is exact — and it used to not be.** Until December 2026, a majority of the allow-listed fault parameters were accepted but never read: a well-tuned-looking YAML file behaved exactly like the default. Those keys have since been wired into their engine arms (six) or removed from the allow-list (seven), so today every allow-listed key changes behaviour and every other key is rejected at load. Check your packs against the current list in `faultRouting.ts` before you promise a sweep measures anything.

**`inject.target_component` is schema-declared but never read.** It is documentation metadata; setting it changes nothing.

**Aliasing is not modelling.** Mapping `SEU_RADIATION_BIT_FLIP` onto a supported fault gives you a rehearsal of *something*, not of a bit flip. Be explicit with your team about which rehearsal they are actually doing.

**Extending the vocabulary is a code change, not a configuration change.** The fault list is compiled into the shared package and consumed by both the web client and the server's room validation.

**The gap is measurable, and it is measured against real spacecraft.** ESA's Anomaly Dataset is 200 annotated anomaly types from a real mission, tagged on four axes. Against the seven univariate, local, single-component faults this engine models, the published distribution is:

- **153 types (78% of the 196 fully tagged rows) are multivariate subsequences** — several channels drifting together over a span of time, 91 of them plain `Anomaly` and 62 a `Rare Event`.
- **31 types (16%) are univariate subsequences** — one channel, over time.
- **12 types (6%) are point events**, a single sample going wrong.
- **4 carry the category `Communication Gap`** and no shape at all.

`Category` over the full 200 splits 118 Anomaly, 78 Rare Event, 4 Communication Gap; `Locality` is 113 global against 83 local.

The modelling implication is direct: **roughly four fifths (78%) of what actually went wrong on ESA's spacecraft is multivariate and evolving, while each shipped fault drives one component down one dimension.** This is not a guess. `physicsEngine.ts` arms each fault on a single quantity and gives it a matching single-quantity recovery tail: `COMMS_LINK_LOSS` ramps TX power (with BER and data rate riding along), `POWER_RAIL_FAILURE` ramps the bus, `SENSOR_RAIL_DROPOUT` ramps cell-1 temperature. They are *coherent* multivariate — an operator sees several readings move — but they are not *independent* multivariate faults, which is what the ESA distribution is full of. That distinction is the honest shape of the gap, and the 78% is the number to quote when you argue for engine work rather than scenario work.

Reading the anomaly *labels* is a shipped feature (see `ccsds-integration`); reading the *taxonomy* into a view of its own is not yet.

## Worked example: an FMECA row through the taxonomy

Take the row *"Reaction wheel bearing degradation → increased friction → attitude jitter → recover by switching to cold spare."* It maps directly to `RW2_BEARING_DEGRADATION`, and the parameter that matters is `friction_rate_per_sec` — one of the six live keys. You can tune how fast the wheel degrades and rehearse the isolation-and-switch procedure in a library scenario close to your own.

A comms row is now expressible too: *"Transponder PA failure → carrier lock lost during a pass → recover by re-acquiring the signal."* maps to `COMMS_LINK_LOSS`, whose two live parameters are `drop_rate_db_per_sec` and `link_down_to_db`, recovered with `COMMS_REACQUIRE_SIGNAL` and observed on the TX POWER strip (`comms-tx`) — the pass-independent witness, since SNR is zero both healthy and faulted outside a pass.

Now take *"Gyro bias drift → attitude estimation error → recover by re-calibrating."* There is no gyro in the vocabulary and no alias that means gyro. The honest mapping is **out of scope**: you can rehearse the *attitude-estimation* consequence by aliasing onto `STAR_TRACKER_LOCK_LOSS` if the recovery procedure is similar enough, but you would be rehearsing a sensor-loss response, not a bias-drift response. Marking it out of scope is the honest choice, and it is the one that tells your team where the engine work is.