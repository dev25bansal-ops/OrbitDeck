# Configuring orbit and ground stations for your mission

## Why this matters to you

The console's ground-track wall, the pass planning and the day/night environment all derive from three things you configure: the spacecraft's orbital elements, the ground-station registry, and the pass look-up table. Get them right and the console shows *your* mission geometry. Leave them at the defaults and your operators rehearse against somebody else's orbit.

## What you need

- `src/web/src/sim/spacecraftModels.ts` — the spacecraft model registry, including altitude, inclination and optional TLE lines.
- `src/web/src/data/groundStations.ts` — the ground-station registry.
- `src/web/src/utils/passLut.ts` — the pass look-up table computation.

## What each one drives

**The spacecraft model** carries `orbitAltitudeKm`, `inclinationDeg`, an optional `orbitalPeriodMin`, and optional `tleLine1` / `tleLine2` for the SGP4 propagator. These determine the ground track, the orbital velocity shown on the console, and the environment the twin renders.

**The ground-station registry** holds the stations the console knows about — the shipped set includes ISTRAC and DSN entries — with the geometry needed to compute passes.

**The pass LUT** is computed from the two above: when each station will next see the spacecraft, for how long, and at what elevation.

## Step by step

1. **Add your spacecraft as a model entry.** Give it an id, a name, a category, a bus type, its mass and its orbital parameters. If you have a TLE, include both lines; without one the propagator falls back to the circular orbit derived from altitude and inclination.

2. **Add your ground stations.** Your own ground station's latitude, longitude and altitude is the minimum; add the stations your operators actually talk to, including the ones you do not own.

3. **Check the ground track against reality.** Load the console's ground-track view with your model and compare the trace against your own mission-planning tool. A wrong inclination or a transposed coordinate shows up immediately and is much cheaper to find here than during a rehearsal.

4. **Check a pass prediction.** Pick a station and a time you know from your own planning, and compare the pass window the LUT produces. Small differences are expected; a pass that is entirely absent or hours out usually means a units or coordinate-frame error.

5. **Freeze the configuration you train against.** Operations procedure rehearsals are only comparable if everyone is rehearsing the same orbit and the same stations.

## Honest limits

**The propagation is SGP4 from a TLE when you supply one, and a circular approximation otherwise.** A circular approximation is fine for a ground-track picture and wrong for anything that depends on eccentricity. If your orbit is meaningfully elliptical, supply a TLE.

**The ground-station registry is a source file, not a configuration service.** Adding a station is a code change and a rebuild, not an admin screen.

**A pass LUT is a planning aid, not a scheduling tool.** It tells you when a station *could* see the spacecraft; it does not account for your station's other commitments, its hardware, or its operators.

**The shipped constellation registry is demo data.** The fleet view is explicitly labelled as a sample snapshot, and its orbital parameters are illustrative. Do not derive your mission's geometry from it.

**Time systems are the classic source of error and are not configurable.** Check what epoch your TLE uses and how the console's mission clock relates to it before trusting a pass prediction to the minute.

## Worked example: putting a real CubeSat on the wall

A team has a 3U CubeSat in a 550 km, 97.6° sun-synchronous orbit and a TLE from the last element set. They add a model entry with `orbitAltitudeKm: 550`, `inclinationDeg: 97.6`, `orbitalPeriodMin` around 95, and the two TLE lines. They add their own ground station and the two commercial stations they buy time on.

They open the ground-track view and immediately see the near-polar trace they expect, with the ascending node drifting as the TLE implies. They then check one pass they know from their own planning and find it within a minute of the LUT's prediction — good enough for a rehearsal. They commit the model entry and note the TLE epoch in their scenario README, because a stale TLE will silently move the ground track over the course of a rehearsal programme.