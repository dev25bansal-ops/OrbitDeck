# OrbitDeck for satellite builders — rehearse your procedures before you fly them

You are building a satellite. You have an FMECA, a procedure set, and a team
that has never worked an off-nominal pass together. You cannot fault flight
hardware on demand, and a flatsat campaign for every procedure costs weeks you
do not have.

OrbitDeck is a browser-based rehearsal platform. Your team practises
detect–isolate–recover against a simulated twin, an instructor injects faults
from a second seat, and every run ends with a scored after-action record with a
verifiable certificate hash your review board can check. It does not fly your
spacecraft, command it, or replace your mission control system.

## What you can do today

- **Run the stack on your own hardware.** Docker Compose, two services, no data
  leaves your network. (`docker-compose.yml`, `docs/installation.md`)
- **Map your FMECA onto the faults we support** — reaction-wheel bearing
  degradation, battery cell-2 thermal runaway, star-tracker lock loss,
  propulsion overpressure — and rehearse the procedures around them.
- **Author your own scenario packs** in a YAML DSL with 11 required keys, and
  flight-test each pack before you publish it: a headless twin injects your
  fault and replays your command snippets, rejecting a pack whose procedure
  cannot execute. (`src/shared/scenarioSchema.ts`, `src/web/src/sim/packFlightTest.ts`)
- **Rehearse as a team** — instructor, trainee and observer seats over
  Socket.IO; any seat can host physics and stream the twin to the others.
- **Produce evidence** — a deterministic counterfactual "what if" branch from
  any replay frame, and a SHA-256 after-action certificate chain verifiable
  server-side. (`src/shared/aarCanonicalization.ts`, `GET /api/aar/:id/verify`)
- **Embed the dynamics library** — a C++ twin with a flat C API, reproducible
  on two toolchains, for your own rig or analysis script. (`src/models/twin`)

## What we do not cover yet — read this before you plan around it

This is the page that decides whether OrbitDeck fits your programme. We would
rather you learn it now than in week three.

- **Your spacecraft is not configured yet without a code change.** The channel
  catalog and the fault set are compiled into the build. Adding your own
  channels or faults is currently a source change and a rebuild, not a config
  file. This is our top engineering priority.
- **Four fault families only.** If your FMECA tail is dominated by comms,
  sensor, power-rail or deployable failures, most of your high-severity lines
  will not map today.
- **No telemetry ingest.** We cannot replay a log your flight software already
  produced. CCSDS support is a synthetic frame generator and inspector, not a
  parser.
- **Journals are in-memory** and the after-action store is globally bounded
  (10,000 records / 32 MiB). A durable store is a paid-pilot deliverable, not
  shipped.
- **Determinism is split.** The JavaScript engine is the runtime; the C++
  twin is reference-only, and JS↔C++ parity is not established (three fields
  per step differ, documented and intentional).
- **We are not a flight system.** Rehearsal only. No command authority.

The full, always-current list is inside the product at `?view=adopt` →
**Limits** — it is generated from every section, so it cannot drift from what
the rest of the guide claims.

## How a 90-day engagement runs

Stand the stack up (weeks 1–2) → map your channels and triage your FMECA
(weeks 3–4) → author and flight-test one pack per mapped line (weeks 5–8) →
run four rehearsals over your highest-severity lines with after-action review
(weeks 9–12). At the end you can author and run your own scenarios without us,
and you hold a written gap list of the lines we do not cover.

That gap list is the point. It is a roadmap document signed by you.

## Pricing

Per organisation, per year. University ₹2,00,000 · Starter ₹6,00,000 · Pro
₹18,00,000 · Enterprise quote-only. Named seats are a roster limit inside the
organisation, not a per-seat price. The free Community tier runs a complete
drill — author, rehearse, certify — because a free tier that cannot run a drill
is a demo. Full evidence register: `docs/pricing.md`.

Contact: OrbitDeck Aerospace Technologies Pvt. Ltd. (pre-incorporation, DPIIT
in process), Tamil Nadu, India.
