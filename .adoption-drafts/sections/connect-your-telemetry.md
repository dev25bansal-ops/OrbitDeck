# Connecting your spacecraft telemetry onto the channel catalog

## Why this matters to you

A console is only useful if it plots the channels your spacecraft actually has. OrbitDeck's channels are declared in one place — `src/web/src/data/channelCatalog.ts` — with a definition and an extractor sitting side by side. That structure is deliberate: it used to be split across three files, and channels drifted between what was plottable and what was dead.

This section is how to add your own channel, and the one rule that keeps the console honest.

## What you need

- `src/web/src/data/channelCatalog.ts` — the catalog, which declares 35 channel definitions and 32 extractors.
- `src/web/src/types/channels.ts` — the `ChannelDef` and `ChannelExtractor` types.
- A build of the app, so you can see the new channel render.

## The contract

A `ChannelDef` carries an `id`, a `title`, a `unit`, a display `range`, an optional `nominalValue`, and optional `limits` with `warnLow`, `warnHigh`, `redlineLow` and `redlineHigh`. An extractor is a function that reads the live `SatelliteState` and returns the channel's current value.

## Step by step

1. **Add the definition.** Put it in the appropriate subsystem block — GNC, EPS, TTC, COMMS, FLIGHT or SCIENCE — with an id following the existing naming convention.

2. **Add the extractor.** The extractor reads from the state the physics engine produces. If your value comes from a field the engine does not model, you cannot extract it yet; see Honest limits.

3. **Choose limits that mean something.** The `limits` object drives the warning and redline colouring on the console strips. A channel with no limits plots but never alarms, which is often the wrong choice for a channel you care about.

4. **Check the honesty rule holds.** An id with **no** extractor is deliberately untelemetered — the science payload channels are the live example — and every console surface renders an honest `NO DATA` stub for such a channel rather than a fabricated trace. `isTelemetered()` encodes that rule next to the data it governs. If you add a definition without an extractor, you must accept the `NO DATA` stub, not a placeholder line.

5. **Rebuild and look at the strip.** A new channel appears on the consoles that plot its subsystem; confirm it renders and that its limits behave as intended.

## Honest limits

**You can only extract what the engine models.** The catalog's extractors read fields produced by `src/web/src/sim/physicsEngine.ts` and the `SatelliteState` type. A channel for a sensor your bus does not have — an accelerometer, a magnetometer you do not model, a payload detector — has no source. Adding it requires extending the engine, not just the catalog.

**Three of the 35 definitions are deliberately untelemetered.** The science payload channels exist as definitions so the consoles can show an honest `NO DATA` stub. A team used to a dashboard that fakes a trace will find this strange and should keep it: a fabricated line is worse than an empty one when an operator is diagnosing.

**The catalog is shared with the server contract in places.** Changing an id is not a local edit; check whether anything else references it before you rename.

**There is no import path for a per-spacecraft catalog.** The catalog is a source file compiled into the bundle. That means adding a channel is a code change and a rebuild, not a configuration file a customer edits at runtime.

## Worked example: adding a payload detector channel

Suppose your satellite has a detector that reports counts per second and you want it on the console. Add a definition in the SCIENCE block:

```ts
{ id: 'sci-det-counts', title: 'DETECTOR COUNTS', unit: 'cps',
  range: { min: 0, max: 5000 }, nominalValue: 1200,
  limits: { warnLow: 200, warnHigh: 4000 } },
```

Then add an extractor that reads the field your detector state populates. If the engine does not yet produce that field, the honest intermediate state is the definition with no extractor: the console will show `NO DATA`, which tells every operator the truth while the engine work is pending. Landing the definition first and the extractor second is a legitimate order, as long as the stub is honest, and it is exactly the pattern the shipped science channels follow.