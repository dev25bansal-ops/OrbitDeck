# OrbitDeck — Builder One-Pager

**Date**: 2026-11-29 · Derived from `docs/startup-strategy.md`. Every claim here
cites a shipped file or is labelled a planning assumption. If the product
changes, this page is wrong — that is the point of keeping it short.

---

## What it is

OrbitDeck is a **browser-based rehearsal layer for satellite fault response**.
A team loads a scenario, the digital twin injects a declared fault at a
declared time, an operator works the problem at a mission-control console in
front of a 3D spacecraft, and the run is scored and debriefed against the
scenario's own checklist. Nothing is flown. Nothing is commanded on a real
vehicle.

## Who it is for

The team **building** the spacecraft — a university CubeSat lab, a smallsat
startup, a mission integrator — during AIT and Phase B/C, before launch. Same
product, sold one step earlier in the lifecycle than operator training
(`startup-strategy.md` §1).

## The claim we can defend

Not "satellite ops training" — that category has players. The defensible
narrow claim (`docs/pricing.md` §6.1) is:

> **subsystem fault rehearsal with procedure execution, instructor-led session
> control, and a verifiable after-action record.**

The closest free competitor (CyberRTS "First Orbit") ships orbital mechanics,
live telemetry dashboards and SDA tracking — and, per a depth check of its
shipped product, **no fault injection, no FDIR procedure rehearsal, no
instructor session control, and no after-action review**. The gap is a
capability gap, not a category gap.

## What ships today (cite-able)

| Capability | Where | State |
|---|---|---|
| 3D twin, 10 Hz physics / 10 Hz telemetry | `src/web/src/sim/physicsEngine.ts`, 3D view | shipped |
| 7 fault models (4 original + comms, power-rail, sensor-rail) | `src/shared/faultNames.ts` `SUPPORTED_FAULT_TYPES` | shipped |
| 10 drill scenarios + a 10-scenario PSLV-C59 LEOP campaign | `src/web/src/scenarios/library/`, `src/campaigns/pslv-c59.yaml` | shipped |
| Runtime spacecraft profile — your channels, limits, faults, no fork | `src/web/public/profiles/`, `docs/g1-spacecraft-profile-spec.md` | shipped |
| Scored after-action review + verifiable certificate chain | `src/web/src/components/aar/`, `GET /api/aar/:id/verify` | shipped |
| Named-seat accounts, entitlements, billing webhook | `src/server/src/routes/commercial.ts` | shipped |
| On-prem two-service deployment, no data leaves your network | `docker-compose.yml` | shipped |

## What it is not (read this before planning around it)

- **Not a mission control system.** It never connects to your spacecraft and
  commands nothing (`what-orbitdeck-is-not.md`).
- **Not a flatsat substitute.** It rehearses *decisions*, not hardware.
- **No telemetry ingest yet** (gap G3): CCSDS support is a synthetic frame
  generator + inspector, not a parser of your downlink.
- **In-memory journals** (gap G5): a restart clears them. The certificate chain
  proves integrity, not durability.
- **Seven faults, not your FMECA.** Coverage is real but partial; a pilot's
  first deliverable is the honest list of which of *your* lines are unmapped.

## The first conversation

Not a 3D demo. Send one FMECA extract and one recorded pass; we return a table
of which failure lines are rehearsable today and which are not. **The honest
gap list is the sales asset** — it is what a free competitor cannot produce and
a procurement auditor will trust (`startup-strategy.md` §6).

## Pricing (published, `src/shared/commercial.ts`)

Community (free) · University ₹2,00,000/yr · Starter ₹6,00,000/yr ·
Pro ₹18,00,000/yr · Enterprise (quote). Per organisation per year, named seats
as the roster limit. No per-spacecraft price. No retention-duration promise.

## Where to look next

- Strategy spine and falsifiers: `docs/startup-strategy.md`
- Competitive evidence: `docs/pricing.md` §6
- Adopt in-product: `?view=adopt` (16-team guide, honest-limits register)
