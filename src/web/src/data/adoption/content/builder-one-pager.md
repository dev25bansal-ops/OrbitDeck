# The one page version

## What it is

OrbitDeck is a browser-based rehearsal layer for satellite fault response. You
load a scenario, the digital twin injects a declared fault at a declared time,
an operator works the problem at a mission-control console in front of a 3D
spacecraft, and the run is scored and debriefed against the scenario's own
checklist. Nothing is flown, nothing is commanded on a real vehicle.

## Who it is for

The team **building** the spacecraft — a university CubeSat lab, a smallsat
startup, a mission integrator — during assembly, integration and test, before
launch. Same product sold one step earlier than operator training: you adopt it
while the procedures are still being written, and keep it through operations.

## The claim we can defend

Not "satellite ops training" — that category has players, and one of them is
free. The narrow claim this platform earns is:

> **subsystem fault rehearsal with procedure execution, instructor-led session
> control, and a verifiable after-action record.**

A free competitor ships orbital mechanics, live telemetry dashboards and
space-object tracking. What it does not ship is fault injection, FDIR procedure
rehearsal, instructor session control, or after-action review. That is a
capability gap, not a category gap, and it is the one this platform occupies.

## What ships today

- A 3D spacecraft twin with a physics model running at 10 Hz and telemetry at
  10 Hz — reaction wheels, battery, star trackers, thermal nodes, propulsion.
- **Seven fault models**: reaction-wheel bearing degradation, battery-cell
  thermal runaway, star-tracker lock loss, propulsion over-pressure, RF link
  loss, main power-rail failure, and sensor-rail dropout.
- **Ten drill scenarios** in the bundled library, plus a ten-scenario PSLV-C59
  launch-and-early-operations campaign.
- A **runtime spacecraft profile** — your channels, limits and fault set,
  declared in YAML under `public/profiles/` — so a team configures its own bus
  without forking the build.
- Scored after-action review and a **certificate chain a review board can
  verify** (`GET /api/aar/:id/verify`).
- Named-seat accounts, entitlements and billing on the server side.
- A two-service Docker Compose deployment, so nothing has to leave your network.

## What it is not

- **Not a mission control system.** It never connects to your spacecraft and
  commands nothing.
- **Not a flatsat substitute.** It rehearses decisions, not hardware.
- **No telemetry ingest yet.** CCSDS support is a synthetic frame generator and
  inspector, not a parser of your downlink.
- **In-memory journals.** A restart clears them, and the certificate chain
  proves integrity rather than durability.
- **Seven faults, not your FMECA.** Coverage is real but partial. The honest
  list of which of your failure lines are unmapped is a deliverable, not an
  omission — the FMECA intake on the front page produces it for you.

## The first conversation

Not a demo of the 3D twin. Send one FMECA extract and one recorded pass, and
you get back a table of which failure lines are rehearsable today and which are
not. The honest gap list is the sales asset, because it is the thing a free
competitor cannot produce and a procurement auditor will trust.

## Cost

The repository is MIT-licensed and free to self-host. Account tiers exist for
durable identity, an organisation roster and retained records — not for
permission to run the software. The published fee list is in
[licensing and cost](licensing-costs); the short version is that a university
lab sits at the entry tier and an organisation with a roster sits above it.

## Where to go next

- [Why rehearse at all](why-adopt) — the case, with a worked first session.
- [What OrbitDeck is not](what-orbitdeck-is-not) — read before planning around it.
- [Fitting it into a curriculum](curriculum-integration) or
  [turning your FMECA into scenarios](fmeca-to-scenario) — the two adoption paths.
