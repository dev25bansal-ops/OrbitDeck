---
tags: [concept-note, source]
---

# Concept Note v1.0 — Key Extracts (as submitted)

Source: OrbitDeck_Concept_Note.pdf · DOC-OD-CN-001 · July 2026 · 35 pages
Submitted to: StartupTN XR Innovation Challenge '26, Space Applications track

## Identity
- Entity: OrbitDeck Aerospace Technologies Pvt. Ltd. (pre-incorporation, DPIIT in process)
- Pitch: "The flight simulator for satellite operators — built in your browser, no VR headset required"
- Stack: MATLAB R2024b + Simulink + Aerospace Blockset + Simscape (twin) · Three.js/R3F + WebXR (frontend) · CesiumJS (orbital context) · MQTT/Kafka/PostgreSQL/InfluxDB (telemetry)

## The four-layer architecture (§5)
1. **3D Web Frontend** — Three.js + React Three Fiber, Socket.IO multiplayer, optional WebXR (Quest 3)
2. **Digital Twin Engine** — MATLAB Production Server on AWS Mumbai (c6i.4xlarge), 100 Hz physics / 10 Hz telemetry sync
3. **Orbital Visualization** — CesiumJS 3D Earth, ground tracks, NORAD debris context
4. **Telemetry & Scenario Layer** — MQTT/Kafka CCSDS ingest, Python anomaly-injection engine, YAML scenario DSL

## The moat (§12): FDIR scenario library
30 scenarios demo day → 100 Y1 → 500 Y2 → 1,000+ Y3. Each = anomaly physics + FDIR procedure + decision-time metrics + scoring rubric; 2–4 weeks to author. First 30 span ADCS(8), Power(6), Thermal(4), RF(5), Propulsion(3), Payload(4).

## Pricing (§11)
Starter ₹20L/sat/yr · Pro ₹35L/sat/yr · Enterprise ₹1–2 cr custom · University free→₹2L. Claimed ~83% gross margin, CAC ₹3.5L, LTV ₹1.05 cr.

## Use cases (§8)
Onboarding (private ops) → ISRO LEOP rehearsal (Y2–3) → refresher drills → manufacturer handoff (Skyroot/Agnikul/Bellatrix) → universities → Gaganyaan ground ops (Y3+).

## Roadmap (§14)
Y1: v1 + anchor LOI + 30 scenarios (pre-revenue). Y2: DPIIT + seed + commercial launch (₹1–2 cr ARR). Y3: ISTRAC pilot (₹5–8 cr ARR). Y4–5: 1,000+ library, dataset licensing, BAS adjacency (₹20–40 cr ARR).

## The Ask (§18)
MathWorks mentorship activation · ecosystem intros (Pixxel/GalaxEye/Digantara/Bellatrix + IN-SPACe) · incubation infra (Chennai/Bengaluru, IIT-M RP/TICEL) · seed pathway (TNFML/Chennai Angels/IAN, ₹2–4 cr within 6 months) · DPIIT fast-track.
Commitments: v1 + 30 scenarios in 6 months · first paying customer in 12 · seed in 9 · DPIIT in 60 days · TN HQ.

## What v1.0 got wrong (see [[Corrected Claims v2]])
- §2.5 quantified pain: all five numbers needed correction or rescoping
- §3.1 landscape table: missed Slingshot DST, GMV trainers, CGI, Nominal Systems, Satrec training line
- "50+ private satellites by 2027" and "₹2–4 cr / 5-person team" both refuted
- OPS-SAT described as if still flying (deorbited May 2024)
