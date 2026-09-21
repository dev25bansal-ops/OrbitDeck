---
tags: [meta, home]
updated: 2026-09-21
---

# 🛰️ OrbitDeck Vault

**OrbitDeck — the flight simulator for satellite operators, built in your browser.**

A browser-native 3D-interactive **satellite FDIR (fault detection, isolation & recovery) mission-control rehearsal platform**. OrbitDeck Aerospace Technologies Pvt. Ltd. (pre-incorporation, DPIIT in process) · StartupTN XR Innovation Challenge '26 · Tamil Nadu. This vault holds the research evidence base, concept-note grounding, competitive intelligence, build engineering docs, and full-codebase analyses; the live build board is the repo's [`GRAND_FLEET.md`](../GRAND_FLEET.md) (200-mission fleet board), with the completed MCC transformation ledger archived at [`MCC_FLEET.md`](../MCC_FLEET.md).

> **Start here:** [[Codebase Map — System Overview]] (what the tree actually is, verified 2026-09-21) · [[Comprehensive Analysis 2026-09-05]] (codebase audit) · [[MCC Transformation 2026-09-18]] (mission-control build — waves 1–7 complete, grand fleet wave 8 in flight) · [[Global Landscape Report]] (market evidence) · [[Index]] (full note list)

---

## Maps of Content

Topic-based navigation hubs in `map-of-content/` — cross-cutting by theme rather than by folder:

- [[MOC - Mission Control Product]] — concept note → build plans → implementation spec → current MCC transformation.
- [[MOC - Anomaly Detection & ML]] — telemetry datasets, fault environment, ML validation and findings.
- [[MOC - Market & Competitors]] — landscape evidence, corrected claims, competitor matrix, Slingshot watch.
- [[MOC - Analysis & Issues]] — the 2026-09-05 codebase audit family (8 notes) and issue catalog.
- [[MOC - Operations Docs]] — FOD rulebook, CCSDS telemetry, space weather, constellation fleet specs.
- [[MOC - Codebase Map]] — the shipped tree as it is now: modules, routes, contracts, gates, defects.

Raw JSON evidence in `90 Archive/` is inventoried by [[Archive Manifest]].

## 10 Research

Sourced evidence base from the Aug 25–26 2026 global research sweep (33 agents, ~2,400 primary-source fetches).

- [[Global Landscape Report]] — 48KB synthesis of the global satellite-ops rehearsal/digital-twin landscape across 8+ dimensions, with CONFIRMED/REPORTED/UNVERIFIED markers.
- [[Corrected Claims v2]] — diligence-safe rewrites of the concept note's five core claims (C1–C5), each verified against a fetched primary source.
- [[Evidence Base]] — the human-factors & training-duration primary sources (Bruno et al. 1993, NASA NTRS; ISS SFRM baselines) behind the problem statement.
- [[India Market Snapshot]] — verified Aug 2026 state of Indian private space operators; replaces the refuted "50+ private sats by 2027" figures.
- [[North America Scan (run 1)]] — raw direct-fetch scan of the North American operator training/simulation ecosystem (2026-08-25).
- [[Data Assets]] — open telemetry datasets usable to build and validate the digital twin (OPSSAT-AD, Telemanom, ESA corpora).
- [[Space Weather & SAA Environment]] — solar X-ray flux, Kp index, proton flux, and South Atlantic Anomaly boundary modeling in OrbitDeck.
- [[Constellation Fleet Specifications]] — bus/orbit parameter sets for the demo fleet (Pixxel Firefly, GalaxEye Drishti, Dhruva P-30, ISRO IMS-1) and the ground-station network.

## 20 Concept Note

- [[Concept Note v1 Extracts]] — key extracts from the submitted StartupTN concept note DOC-OD-CN-001 (July 2026): identity, 4-layer architecture, FDIR scenario moat, pricing.

## 30 Competitors

- [[Global Competitor Matrix]] — condensed threat matrix of every adjacent vendor (Slingshot, Nominal Systems, GMV, CGI, Kratos…), scored against the C1 narrow claim.
- [[Slingshot Watch]] — the single most important competitor watch file (Slingshot Aerospace, $69.2M USSF MENTAT award); check monthly.

## 40 Build

Engineering execution and architecture documentation.

- [[Build Plan]] — phased execution skeleton: Proof Slice (wks 1–6) → Anchor Pilot (wks 7–16) → widen.
- [[Build Plan — Technical]] — the engineering detail behind the build plan: 4-layer stack, twin runtime decision, validation gates, milestone acceptance tests.
- [[OrbitDeck Implementation Specification]] — complete system architecture, mathematical models, and component map.
- [[FOD Malfunction Rulebook]] — official subsystem malfunction decision trees, telemetry thresholds, and mandatory FDIR procedures.
- [[CCSDS Telemetry Architecture]] — CCSDS 133.0-B-2 Space Packet Protocol framing, APID allocation, and de-commutation.
- [[OrbitDeck — Comprehensive System Analysis, Technical Remediation & Strategic Roadmap]] — the v2.0-Enterprise audit (Aug 2026): architecture evaluation, remediation catalog, GTM roadmap.
- [[MCC Transformation 2026-09-18]] — session note for the mission-control transformation (complete, waves 1–7): dark MCC theme, MET/TET clocks, master alarm, ground-station wall, strip charts, console positions, GO/NO-GO poll, launch sequencer, video wall, voice loop — then window manager (float/snap/tiling/keyboard/virtual desks), TCC telecommand console, SGP4 ground tracks, mission timeline Gantt with REV lanes, trend recorder, teletype hardcopy + PDF, seat occupancy.

## 50 Analysis

Full-codebase analysis run 2026-09-05 (four independent deep audits + fresh build/test verification).

- [[Comprehensive Analysis 2026-09-05]] — entry point: verified state, headline verdict, and links to the six category notes.
- [[Strategic Opportunities 2026-09-05]] — Category 1: where OrbitDeck can win, five differentiation pillars, measurable targets.
- [[Issue Catalog 2026-09-05]] — Category 2: 73 consolidated findings (6 Critical / 17 High / 30 Medium / 20 Low) with severity, repro, effort, wave.
- [[Enhancement Recommendations 2026-09-05]] — Category 3: subsystem-by-subsystem upgrades with approach, benefit, trade-offs.
- [[Advanced Features Roadmap 2026-09-05]] — Category 4: Tier 1–3 capabilities sequenced before the GIEC freeze.
- [[New Additions 2026-09-05]] — Category 5: new modules and integrations (git/CI, Docker, observability).
- [[Verification & Testing Strategy 2026-09-05]] — Category 6: test pyramid, coverage gaps, CI gates.
- [[Beyond the Brief 2026-09-05]] — what wasn't asked but matters: GIEC submission readiness, claims integrity, governance.

## 60 Codebase Map

Implementation truth for the current tree, produced 2026-09-21 by a 13-member read-only fleet that read all 443 tracked text files end to end. Every claim carries a `file:line`; unconfirmed ones are marked `(unverified)`. Enter via [[MOC - Codebase Map]].

- [[Codebase Map — System Overview]] — layer diagram, directory responsibility, boot sequence, the 10 Hz → rAF data path, failure handling.
- [[Codebase Map — Server Gateway]] — all 24 HTTP routes and 8 Socket.IO events with authz gates, the seat/RBAC boundary, persistence model.
- [[Codebase Map — Shared Contracts]] — the `src/shared` anti-drift layer and the scenario/campaign DSLs, including the legacy dialect that fails its own validator.
- [[Codebase Map — Data, Twin And ML]] — physics engine, store conventions, 3D scene, and the ONNX model ↔ metadata parity verdict (passes on bytes, fails on two channels).
- [[Codebase Map — Console UI]] — 108 components, the registry-driven modal layer, and the two-coexisting design systems.
- [[Codebase Map — Testing And Gates]] — measured test inventory (93/10+15/29) versus the five figures docs claim, and the gates that pass while their subject is broken.
- [[Codebase Map — Defect Register]] — 47 defects with severity and `file:line`; the three to fix first are named.
- [[Codebase Map — Doc Accuracy Register]] — the systematic prose rot across root docs, `docs/`, and this vault, plus the fix that would stop it recurring.
- [[Codebase Map — Governance And Fleet]] — the 200-mission board, the ≤10 cap, the five gates, and the definition of every ID namespace in use.

## 90 Archive

Raw JSON evidence from all 12 research sweeps (North America, Europe, APAC, India) — `90 Archive/` folder, 10 JSON files. Not indexed; cited in-place by the research notes above.

---

*Research basis: 33 agents, ~2,400 primary-source fetches, Aug 25–26 2026. All claims carry CONFIRMED / REPORTED / UNVERIFIED status markers traceable to URLs.*
