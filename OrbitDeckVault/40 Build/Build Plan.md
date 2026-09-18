---
tags: [build, plan, roadmap]
updated: 2026-08-26
---

# OrbitDeck Build Plan

> Full implementation detail lives in [[Build Plan — Technical]]. This note is the execution skeleton.

## Strategy in one line
**Prove rehearsal works before building the full platform**: a thin vertical slice (1 satellite twin + 3 scenarios + 3D console + AAR) validated on OPSSAT-AD, piloted with one anchor operator, then widen.

## Phase 0 — Proof Slice (Weeks 1–6)
Goal: one anomaly (reaction-wheel bearing degradation), end-to-end, in a browser.
- Simulink twin v0: two-body + J2 orbit, single reaction wheel w/ friction ramp, power draw coupling. 10 Hz sync.
- Three.js console v0: 3D satellite (glTF), alarm annunciator, FDIR checklist, telemetry strip charts.
- Scenario runner v0: YAML scenario → fault injection at t+X → checklist gating → pass/fail.
- Validation gate: twin reproduces OPSSAT-AD-labeled wheel-anomaly signature qualitatively.
- **Demo asset: 90-second screen capture.** This is the XR Challenge demo video.

## Phase 1 — Anchor Pilot Platform (Weeks 7–16)
- Multi-user session (instructor injects, 2 trainees respond) via Socket.IO rooms
- +2 scenarios (battery cell thermal runaway; star-tracker lock loss) = the demo-day 3
- AAR module: 10 Hz state-vector recording, replay scrubber, decision-time report
- Auth + tenancy skeleton (single anchor customer)
- MATLAB Production Server OR compiled-twin fallback (see [[Build Plan — Technical]] §Twin Runtime Decision)
- **Exit criteria:** anchor operator runs one real drill; we capture baseline onboarding metrics

## Phase 2 — Pilot Hardening & LOI Conversion (Months 4–9)
- 30-scenario library (the moat, made visible): authoring DSL stabilized, scenario template + review rubric
- CesiumJS orbital context (ground-station windows, debris proximity)
- AWS Mumbai deployment, TLS 1.3, RBAC tenancy
- Publish pilot metrics → convert pilot to paid Starter tier

## Build sequencing rules
1. Twin physics before 3D polish — credibility is the product
2. One scenario fully done beats three half-done — each must have scoring rubric + AAR hooks from day one
3. Browser-first always; WebXR is a flag, never a dependency
4. Every scenario authored through the YAML DSL, never hardcoded — the library IS the company

## Critical dependencies
| Item | Risk | Mitigation |
|---|---|---|
| MathWorks startup license | Application pending | Academic bridge via partner institution for sprint; compiled-twin fallback removes runtime dependency |
| Anchor customer telemetry | May never arrive | OPSSAT-AD validation stands alone; pilot runs on synthetic telemetry |
| Satellite-domain co-founder | Not yet recruited | Non-negotiable per concept note §13.3 — first 48 hours of any build push |
| MATLAB Production Server cost | ₹1.2L/sat allocation | Phase 0–1 run locally/EC2 spot; production server only when paying customer exists |

## What we are NOT building yet
VR hand-tracking · Varjo enterprise tier · Gaganyaan scenarios · dataset licensing portal · multi-satellite fleet views · ISRO on-prem deployment. All are Phase 3+/Year 2.
