---
tags: [build, technical, architecture]
updated: 2026-08-26
---

# Build Plan — Technical

> **Superseded note:** the [[OrbitDeck Implementation Specification]] correction layer supersedes the factual claims in this plan (repo layout, paths, twin runtime) — verify against it before relying on this note.

The engineering detail behind [[Build Plan]]. Stack decisions grounded in the verified research ([[Data Assets]], [[Concept Note v1 Extracts]]).

## System architecture (4 layers, from concept note §5 — unchanged in substance)

```
┌─────────────────────────────────────────────────────────┐
│ L1  3D WEB FRONTEND                                     │
│     React + React Three Fiber + Three.js                │
│     MCC console · satellite twin viewport · alarms      │
│     FDIR checklist UI · AAR replay scrubber             │
│     Socket.IO client · optional WebXR flag              │
├─────────────────────────────────────────────────────────┤
│ L2  SESSION & SCENARIO ORCHESTRATION                    │
│     Node.js + Socket.IO rooms (instructor/trainees)     │
│     YAML scenario DSL → injection scheduler             │
│     PostgreSQL (sessions, users, scores)                │
├─────────────────────────────────────────────────────────┤
│ L3  DIGITAL TWIN ENGINE                                 │
│     MATLAB/Simulink Aerospace Blockset + Simscape       │
│     100 Hz physics / 10 Hz telemetry sync               │
│     Runtime: MATLAB Production Server → later compiled  │
├─────────────────────────────────────────────────────────┤
│ L4  TELEMETRY & CONTEXT                                 │
│     MQTT (Mosquitto) / Kafka ingest · InfluxDB TSDB     │
│     CesiumJS orbital context · Space-Track/CelesTrak    │
│     OPSSAT-AD validation harness (offline)              │
└─────────────────────────────────────────────────────────┘
AWS ap-south-1 (Mumbai) · TLS 1.3 · RBAC multi-tenant
```

## Twin Runtime Decision (the key early call)

**Phase 0–1:** Simulink model runs locally / on EC2; state streamed to browser over WebSocket. No Production Server.
**Decision point at Phase 2:** MATLAB Production Server (₹1.2L/sat allocation, clean IP path, MathWorks partnership signal) **vs.** Simulink Coder → compiled shared library behind a Python/gRPC service (kills per-runtime licensing, harder iteration loop).
**Recommendation:** stay on Production Server while the MathWorks relationship is the strategic asset (challenge mentorship, co-marketing); compile only if unit economics demand it post-seed.

## Scenario DSL (the moat's file format)

```yaml
scenario_id: adcs-rw2-bearing-degradation-001
source_case: "OPS-SAT wheel anomaly class; Telemanom SMAP-A4 analog"
subsystem: adcs
inject:
  component: reaction_wheel[2]
  fault_type: friction_ramp          # step | ramp | stochastic_weibull
  onset_offset_s: 600
  params: {friction_coeff_0: 0.01, friction_rate: 0.0005}
telemetry_effects: [wheel_current, wheel_temp, momentum_bias, attitude_error]
fdir_checklist:
  - id: detect
    expects: alarm(wheel_current_deviation)
    time_budget_s: 120
  - id: isolate
    requires: confirm(wheel[2] vs wheel[1] vs star_tracker)
  - id: recover
    actions: [spin_down_wheel2, engage_safety_mode, recompute_momentum]
scoring:
  primary: recovery_success
  metrics: [decision_time_per_step, errors, checklist_order]
validation:
  dataset_ref: "OPSSAT-AD segment-class qualitative match"
```

Authoring workflow: pick published anomaly case → parameterize physics in Simulink → encode checklist + rubric in YAML → validate qualitatively against labeled data → peer-review by satellite-domain founder. 2–4 weeks/scenario as stated in the note is realistic.

## Validation harness (offline, Phase 0)

Python pipeline: load OPSSAT-AD labeled segments → run twin in replay mode → compare injected-fault telemetry signatures vs. real labeled anomalies → detection-logic precision/recall report. This artifact goes in the application appendix and every customer meeting. Datasets per [[Data Assets]].

## Frontend notes

- R3F scene graph: `MCC` root → `ConsolePanel` × N (telemetry strips, annunciator, command editor) + `SatelliteTwin` (glTF 2.0, subsystem-highlight shader for faults) + `OrbitalContext` (CesiumJS iframe or fused view — decide Phase 1)
- State: Zustand store mirroring twin vector at 10 Hz; Socket.IO delta sync; instructor mirror view = same scene, different camera + inject controls
- Performance budget: <50 ms input-to-render; 60 FPS on Intel Iris Xe integrated graphics (the "any laptop" promise — test floor is more important than WebGL ceiling)
- WebXR behind a feature flag from day one; no Quest-specific code paths in core scenes

## Repo layout (monorepo)

```
orbitdeck/
  apps/web/          # React+R3F frontend
  services/session/  # Node.js orchestrator (Socket.IO)
  services/twin/     # MATLAB model wrapper + codegen scripts
  models/twin/       # Simulink .slx + parameter sets per bus config
  scenarios/         # YAML library (THE moat — review-gated)
  datasets/          # OPSSAT-AD harness + validation reports
  infra/             # Terraform: AWS Mumbai, Mosquitto, PG, InfluxDB
```

## Milestone gates (same as [[Build Plan]], with acceptance tests)

| Gate | Acceptance test |
|---|---|
| G1 (wk 3) | Twin streams 10 Hz to browser; wheel-framp fault visible in 3D highlight |
| G2 (wk 6) | Full scenario run: inject→alarm→checklist→recover→AAR replay, <50 ms input latency |
| G3 (wk 10) | Multi-user: instructor injects from second device; trainee sees it live |
| G4 (wk 16) | Anchor pilot drill executed end-to-end; baseline metrics captured |
| G5 (mo 9) | 30 scenarios authored through DSL; AWS Mumbai tenancy hardened |

## Team mapping (three pillars, concept note §13)

- **CTO/XR lead** → L1+L2, demo polish, performance budget
- **Satellite-domain lead** → L3+scenarios, validation harness, customer technical credibility
- **Founder/CEO** → anchor LOI, MathWorks/StartupTN/IN-SPACe threads, pilot conversion
