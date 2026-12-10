# OrbitDeck — Fault-response rehearsal for CubeSat and smallsat builders

**Pre-launch project · India-first design-partner discovery**

Rehearse one on-orbit fault-response procedure **before launch**. OrbitDeck
runs a modeled fault in a browser mission-control console. An operator works
through the procedure, and the team reviews the decisions against that
scenario's criteria. Nothing is commanded on a real vehicle.

This is for a university CubeSat lab or smallsat team preparing for design
review, assembly, integration or test. Start with a procedure the team wants
to practise or improve, not an attempt to reproduce the whole spacecraft.

## Who this is for

- **University CubeSat labs** — a lab with a near-term design review or
  integration milestone, rehearsing a procedure before flight.
- **Pre-launch smallsat startups** — a systems or mission-operations lead who
  can name one procedure to rehearse and explain the current alternative.
- **Mission integrators and institutions** — later discovery, not a current
  pipeline; a procurement path would need confirming first.

## What you do in it

1. **Pick a fault and a scenario.** Choose a modeled fault and a procedure
   to practise.
2. **Work the procedure.** Run the scenario at the mission-control console
   and respond to the fault.
3. **Review the debrief.** Check the scored after-action review against the
   scenario's criteria and decide what to change.

**What makes it different:** one physics model sits behind the web console,
the server, the C++ twin and the Unity viewer, so the same rehearsal runs
everywhere. The C++ twin is a reference re-implementation, and full parity
with the web engine is not claimed.

## What you can try

| Try this | Know the boundary |
|---|---|
| **Map a few failure modes.** The [browser mapper](../src/web/src/data/fmecaMapping.ts) checks seven modeled faults: reaction-wheel bearing degradation, battery-cell thermal runaway, star-tracker lock loss, propulsion overpressure, comms link loss, power-rail failure and sensor-rail dropout. | Exact vocabulary and keyword suggestions are preliminary; test any match in a scenario. Unmapped lines are useful. This is not spacecraft-wide fault coverage. |
| **Set up a console or replay a sample.** [Runtime YAML profiles](../src/web/src/data/profileLoader.ts) configure channels, limits and supported faults. [CSV import](../src/web/src/components/replay/RecordingImportButton.tsx) replays recorded panel values. | Profiles configure existing sources and models; they are static assets, not private per-team uploads. CSV playback is not live ingest, raw CCSDS decoding, or a way to drive the physics model. |
| **Run and debrief.** Start with a bundled drill or an authored pack. A scored after-action review (AAR) captures the result, and a reachable authenticated gateway can store it. | A save can fail; check the debrief for the stored ID. Named seats retain their identity, not a guaranteed record archive. Multiplayer room scenario IDs are limited to the bundled library. |

OrbitDeck is **not** a mission control system, flatsat substitute, hardware or
flight-software integration rig, or evidence of V&V sign-off. Use it to
rehearse the decisions; keep using your existing tools to test the spacecraft.

## Start with one procedure

Open the [Adopt guide](../src/web/src/data/adoption/content/) (`?view=adopt`)
and map a few **synthetic or approved redacted** examples. Bring a short
procedure goal and the preliminary mapping to a design-partner conversation.
Do not share raw FMECA, flight recordings, credentials or restricted material.
The mapper runs in the browser; exported notes include the input text. Do not
publish sensitive training packs or put sensitive profile assets on a shared
instance.

A **proposed pilot of up to 90 days** would cover one team, one procedure and
one agreed scenario: review coverage, run the exercise and see whether the
debrief helps the team improve the procedure. Scope, hosting, data handling and
any price would be agreed separately. This is not a sold pilot, a case study
or a catalogue SKU.

## Records and pricing

- **Bring your own archive for required review evidence.** Records are owner-scoped
  and evictable; live journals are not a durable archive. An RS256-configured
  deployment can export a signed bundle for a stored record. A reviewer must
  check the record against its canonical hash as well as check the signature;
  that confirms integrity of the hashed fields and issuance under the key,
  not whether the run's claims are true. [Conditions and readiness gaps](startup-strategy.md#2-what-already-exists-in-the-repository).
- **[Catalogue](../src/shared/commercial.ts), not checkout:** Community is free;
  University ₹2,00,000/year, Starter ₹6,00,000/year, and Pro ₹18,00,000/year are
  organisation list prices with named-seat limits. Enterprise is quote-only,
  not a claim of available enterprise delivery. There is no self-service paid
  checkout, guaranteed retention duration, or promise of an organisation-wide
  rehearsal archive. [What entitlements currently do](startup-strategy.md#5-packaging-and-pricing).
