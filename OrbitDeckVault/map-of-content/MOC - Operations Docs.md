---
tags: [moc, operations, fdir, ccsds, space-weather]
created: 2026-09-18
---

# MOC - Operations Docs

Navigation hub for the flight-operations reference layer: the procedures, protocols, environments, and fleet parameters that make OrbitDeck's rehearsal credible. These are the "space domain truth" documents — what the console simulates and what the twin is tuned against.

## Core concepts

- [[FOD Malfunction Rulebook]] — official subsystem malfunction decision trees, telemetry thresholds, and mandatory FDIR procedures (ADCS, EPS, and more).
- [[CCSDS Telemetry Architecture]] — CCSDS 133.0-B-2 Space Packet Protocol framing, OrbitDeck APID allocation table, and de-commutation.
- [[Space Weather & SAA Environment]] — solar X-ray flux, Kp, proton flux, SAA boundary model, and the on-intercept operational protocol.
- [[Constellation Fleet Specifications]] — demo-fleet bus/orbit parameter sets (Pixxel Firefly, GalaxEye Drishti, Dhruva P-30, ISRO IMS-1), ground-station network, SSA conjunction screening.

## Resources

- [[Evidence Base]] — human-factors research on how operators actually fail these procedures.
- [[MCC Transformation 2026-09-18]] — where each doc surfaces in the UI: strip-chart limit bands (FOD), ground-station wall (fleet specs), Kp channels (space weather), telemetry plumbing (CCSDS).
- [[OrbitDeck Implementation Specification]] — the mathematical models consuming these parameters.

## Related MOCs

- [[MOC - Mission Control Product]] — the console that presents these operations.
- [[MOC - Anomaly Detection & ML]] — detection/validation built on these thresholds and datasets.
- [[MOC - Analysis & Issues]] — audits checking simulation fidelity against these docs.
- [[MOC - Market & Competitors]] — institutional ops context (ISTRAC-style networks) cited in the market notes.
