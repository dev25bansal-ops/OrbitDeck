---
tags: [moc, mission-control, product]
created: 2026-09-18
---

# MOC - Mission Control Product

Navigation hub for the OrbitDeck product spine: from the submitted StartupTN concept note, through the architecture specification and phased build plans, to the current mission-control (MCC) transformation of the console into an ISRO/NASA-class flight experience. Start at the concept note for the "why", the build plans for the "how", and the MCC session note for "what is happening now".

## Core concepts

- [[Concept Note v1 Extracts]] — the submitted StartupTN XR note (DOC-OD-CN-001, Jul 2026): identity, 4-layer architecture, FDIR scenario moat, pricing.
- [[Build Plan]] — phased execution skeleton: Proof Slice (wks 1–6) → Anchor Pilot (wks 7–16) → widen.
- [[Build Plan — Technical]] — engineering detail behind the plan: stack decisions, twin runtime decision, validation gates, milestone acceptance tests.
- [[OrbitDeck Implementation Specification]] — complete system architecture, subsystem mathematical models, and component map.
- [[MCC Transformation 2026-09-18]] — current session note: dark MCC theme, MET/TET clocks, master alarm, console positions, GO/NO-GO poll, launch sequencer, video wall.

## Resources

- [[OrbitDeck — Comprehensive System Analysis, Technical Remediation & Strategic Roadmap]] — the earlier v2.0-Enterprise audit (Aug 2026): architecture evaluation, remediation catalog, GTM roadmap.
- [`GRAND_FLEET.md`](../../GRAND_FLEET.md) — live build ledger in the repo (outside the vault); authoritative for MCC work-package status. ([`MCC_FLEET.md`](../../MCC_FLEET.md) is the archived predecessor — superseded by GRAND_FLEET.md as of 2026-09-21.)
- [[Archive Manifest]] — raw JSON evidence behind the market claims this product targets.

## Related MOCs

- [[MOC - Operations Docs]] — the flight-operations knowledge (procedures, telemetry, environment, fleet) the console simulates.
- [[MOC - Anomaly Detection & ML]] — the fault-data and validation science underpinning FDIR rehearsal.
- [[MOC - Analysis & Issues]] — audits that gate and shape the build (the MCC transformation implements its roadmap tiers).
- [[MOC - Market & Competitors]] — the verified gap and competitive context the product is built for.
