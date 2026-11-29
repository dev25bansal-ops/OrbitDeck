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
- Scored after-action review and a **certificate a review board can check
  without the operator's credentials**. The owner exports a signed bundle
  (`POST /api/aar/:id/export-signed`), which carries the canonical record hash
  and an RSA signature over it; anyone holding that bundle verifies it against
  the deployment's public key at the public endpoint
  (`GET /api/aar/verify-signed`) with no mission token. A tampered hash fails
  verification. Two honest boundaries remain: the signature proves **integrity
  and issuance, not that the underlying claims are true** — a review board
  confirms the record was not altered after issue, not that the operator
  performed well; and it works only on a deployment configured with an RSA key
  pair — one running on the shared-secret fallback refuses to issue a signature
  it cannot make publicly verifiable, returning `501 NO_RS256_KEYS` rather than
  a bundle nobody could check. The owner-scoped `GET /api/aar/:id/verify` still
  exists for the operator checking their own record.
- **Real live data, already working** (Tools → Real ingest feeds): ESA OPS-SAT
  ground-truth frames, NASA JPL Telemanom (81 channels, 104 anomaly sequences),
  NOAA SWPC space weather, and live CelesTrak NORAD element sets. Not your
  spacecraft's downlink — that is the gap below — but real agency data, not
  simulator output, so you can see how the console behaves on telemetry nobody
  wrote for a demo.
- Named-seat accounts, entitlements and billing on the server side.
- A two-service Docker Compose deployment, so nothing has to leave your network.

## What it is not

- **Not a mission control system.** It never connects to your spacecraft and
  commands nothing.
- **Not a flatsat substitute.** It rehearses decisions, not hardware.
- **No ingest of *your* downlink yet.** CCSDS support is a synthetic frame
  generator and inspector, not a parser of your spacecraft's telemetry. Real
  agency data is a separate, shipped feature (see the list above) — the gap is
  specifically your own captured telemetry, not real data as such.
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
