# Connecting your spacecraft telemetry onto the channel catalog

## Why this matters to you

A console is only useful if it plots the channels your spacecraft actually has. OrbitDeck's channels are declared in one place — `src/web/src/data/channelCatalog.ts` — with a definition and an extractor sitting side by side. That structure is deliberate: it used to be split across three files, and channels drifted between what was plottable and what was dead.

Since G1 you do **not** edit that source file to get your own channel set. You write a spacecraft profile — a YAML file under `public/profiles/` — and select it at boot with `?profile=<name>`. This section is how to write one, and the one rule that keeps the console honest.

## What you need

- `docs/g1-spacecraft-profile-spec.md` — the profile format, normative, with the reasons each rule exists.
- `public/profiles/default.yaml` — the bundled catalog re-serialised as a profile; the working reference for every field.
- `public/profiles/example-cubesat.yaml` — a worked, valid 3U CubeSat profile to copy: three re-labelled shipped channels, three dark declarations, and a three-of-seven fault selection.
- `src/web/src/types/channels.ts` — the `ChannelDef` and `ChannelExtractor` types the profile compiles onto.
- A build of the app, so you can see the profile's channels render.

## The contract

A `ChannelDef` carries an `id`, a `title`, a `unit`, a display `range`, an optional `nominalValue`, and optional `limits` with `warnLow`, `warnHigh`, `redlineLow` and `redlineHigh`. An extractor is a function that reads the live `SatelliteState` and returns the channel's current value.

A profile channel is that same `ChannelDef` plus exactly one extra key: `extractor`, a **string name**, never a function. The name must be one of the 32 shipped extractor names — the shipped channel ids (`src/web/src/data/channelCatalog.ts:113-181`). The compiler (`src/web/src/data/spacecraftProfile.ts`) resolves the name against that registry and stores the shipped function itself, so a profile can select a signal the twin already telemeters but can never fabricate one.

## Step by step

1. **Copy the example and rename it.** `cp public/profiles/example-cubesat.yaml public/profiles/<your-bus>.yaml`. The profile `id` must match `/^[a-z0-9][a-z0-9-]*$/`, `schemaVersion` is the integer `1`, and `name` is free text. The file name is what `?profile=` selects, so keep both in the same kebab-case grammar.

2. **Re-label the signals you already have.** For each shipped channel you want, keep its `id` and `extractor` and write your own `title`, `range` and `limits`. This is the common case: the twin computes the value, your operators read it under your mnemonic, with your alarm bands. The example re-titles `ttc-snr` as `DOWNLINK Eb/N0` and tightens its warn line.

3. **Declare the channels you do not have yet, honestly.** A channel with **no** `extractor` key is deliberately untelemetered: the definition is kept, `isTelemetered()` is false, and every console surface renders an honest `NO DATA` stub rather than a fabricated trace. Declare your magnetometer or payload detector this way while its telemetry path does not exist — the example does exactly that, and its YAML comments say why each channel is dark.

4. **Choose limits that mean something.** The `limits` object drives the warning and redline colouring on the console strips. Bands must nest — `redlineLow <= warnLow <= warnHigh <= redlineHigh` — or the compiler rejects the profile with `profile/bad-limits` rather than painting an inverted caution band. A channel with no limits plots but never alarms, which is often the wrong choice for a channel you care about.

5. **Select the profile and look at the strip.** Rebuild the web app (the file is served from `public/`), then open the console with `?profile=<your-bus>`. A profile **replaces** the bundled catalog rather than merging with it, so every channel you want must be declared. A missing or broken profile falls back to `default.yaml` with a visible `[spacecraftProfile]` diagnostic, never to an empty console.

## Honest limits

**You can only extract what the engine models.** The registry's extractors read fields produced by `src/web/src/sim/physicsEngine.ts` and the `SatelliteState` type. A channel for a sensor your bus does not have — an accelerometer, a magnetometer you do not model, a payload detector — has no source and stays dark until the engine grows that field.

**A profile re-labels and re-ranges; it does not add a signal.** The `extractor` names are a closed registry of the 32 shipped signals (`docs/g1-spacecraft-profile-spec.md` §2, limit 1). You can rename, re-range, re-limit and add unlimited dark channels without a rebuild — but a genuinely new telemetered signal, a 33rd extractor, is still a vendor build: compile it into `channelCatalog.ts` and the registry. A profile that names an extractor the build does not ship fails to compile with `profile/unknown-extractor` rather than silently reading NO DATA.

**The bundled default catalog still has three deliberately dark definitions.** `default.yaml` carries the 35 bundled definitions and 32 extractors; the three science payload channels exist as definitions so the consoles can show an honest `NO DATA` stub. A team used to a dashboard that fakes a trace will find this strange and should keep it: a fabricated line is worse than an empty one when an operator is diagnosing.

**The default profile is pinned to the catalog.** `public/profiles/default.yaml` is provably equivalent to `channelCatalog.ts` field for field, and the equivalence test fails if either side drifts. Changing an id in the default profile is not a local edit; your own profile is free to use whatever ids it likes, but the shipped default is not.

**A profile is a build artefact, not an upload.** v1 loads the file baked into the image or mounted read-only under `public/profiles/`; there is no per-account profile store or upload route yet (`docs/g1-spacecraft-profile-spec.md` §1, §6).

## Worked example: adding a payload detector channel

Suppose your satellite has a detector that reports counts per second and you want it on the console before its telemetry path exists. Declare it in your profile with no extractor:

```yaml
  - id: sci-det-counts
    title: DETECTOR COUNTS       # your mnemonic
    unit: cps
    range: { min: 0, max: 5000 }
    nominalValue: 1200
    limits: { warnLow: 200, warnHigh: 4000 }
    # No `extractor:` key — deliberate. The twin does not model your detector,
    # so the console renders NO DATA instead of a fabricated trace.
```

The console will show `NO DATA`, which tells every operator the truth while the engine work is pending. Landing the definition first and the extractor second is a legitimate order, as long as the stub is honest — and it is exactly the pattern the shipped science channels follow. When the detector becomes a real housekeeping signal, that is the point at which a vendor build adds the extractor and your profile gains one line: `extractor: <the new registered name>`.