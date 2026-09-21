---
tags: [moc, codebase-map, architecture, technical]
created: 2026-09-21
---

# MOC - Codebase Map

> This theme spans folders — its sources are the shipped tree under `src/`, the deploy config at the repo root, and the evidence notes in `10 Research` and `50 Analysis`. It is the only part of the vault that describes the code **as it is now**, rather than as designed or as audited. Enter through the system overview, then take the module note for whichever part you are touching.

## Core concepts

- [[Codebase Map — System Overview]] — the map: layer diagram, directory responsibility, boot sequence, the 10 Hz → rAF data path, failure handling
- [[Codebase Map — Server Gateway]] — every route and socket event with its authz gate, the seat/RBAC boundary, and where state is actually persisted
- [[Codebase Map — Shared Contracts]] — the anti-drift layer: scenario DSL, fault and command vocabularies, journal and federated-round contracts
- [[Codebase Map — Data, Twin And ML]] — physics engine, store conventions, the 3D scene, and the ONNX model ↔ metadata parity verdict
- [[Codebase Map — Console UI]] — MCC panels, the registry-driven modal layer, and the design system's real (two-system, 13-token) state
- [[Codebase Map — Testing And Gates]] — what CI enforces versus what is only configured; the true test inventory; coverage holes
- [[Codebase Map — Defect Register]] — 47 verified defects with `file:line`, severity, and the three to fix first
- [[Codebase Map — Doc Accuracy Register]] — the systematic prose rot, measured against the tree, plus the fix that would stop it recurring
- [[Codebase Map — Governance And Fleet]] — the 200-mission board, the ≤10 cap, the five gates, and the ID namespaces the vault never defined

## Resources

- [`GRAND_FLEET.md`](../../GRAND_FLEET.md) — outside the vault; authoritative for mission state
- [`FLEET_OPS.md`](../../FLEET_OPS.md) — outside the vault; authoritative for process rules and the gate list
- [`README.md`](../../README.md) — outside the vault; product pitch, and the largest single concentration of stale numbers
- [[OrbitDeck Implementation Specification]] — the earlier correction layer; still right about layout, now superseded on detail
- [[Issue Catalog 2026-09-05]] and [[Verification & Testing Strategy 2026-09-05]] — the prior audit generation, dated and largely closed
- [[MCC Transformation 2026-09-18]] — the session note for waves 1–7, the closest thing to a changelog

## Related MOCs

- [[MOC - Mission Control Product]] — concept → spec → build → MCC; design intent, this map is implementation fact
- [[MOC - Analysis & Issues]] — the 2026-09-05 audit family; [[Codebase Map — Defect Register]] is its successor, not its restatement
- [[MOC - Anomaly Detection & ML]] — fault data and validation science; see [[Codebase Map — Data, Twin And ML]] §6 for what the deployed models actually do
- [[MOC - Operations Docs]] — flight-ops knowledge (FOD, CCSDS, weather, fleet); the twin's physics constants live in [[Codebase Map — Data, Twin And ML]] §1
- [[MOC - Market & Competitors]] — market evidence and vendor threat; unrelated to the tree
