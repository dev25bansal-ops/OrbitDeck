---
tags: [advanced-features, roadmap, differentiation]
updated: 2026-09-05
---

# Advanced Features Roadmap 2026-09-05

Category 4 of the [[Comprehensive Analysis 2026-09-05]]: sophisticated capabilities that elevate the product's core value and competitive position. Sequenced assuming the P0/P1 waves of [[Issue Catalog 2026-09-05]] land first — trustworthiness before sophistication. Priority tiers, not dates; P2/P3 windows run Sep 28–Dec 18 before the GIEC freeze (Dec 19–24).

## Tier 1 — demo-defining (build before GIEC submission)

### A1 · Real-incident scenario library (the moat, made real)
Author 6–8 scenarios traced to published anomalies: SMAP battery/temperature channels (Telemanom labeled set), OPS-SAT reaction-wheel case, OPSSAT-AD segments, plus solar-event-driven scenarios (X-flare → HF blackout → ground-pass loss) leveraging the existing space-weather pipeline. Each scenario carries: incident citation, physics parameters, FDIR checklist, scoring rubric, and a "what the real team did" debrief card.
- **Why it wins:** content competitors need 12–18 months to replicate ([[Slingshot Watch]] counter-move #2); maps directly to the authoring-DSL fix (C2) and [[Enhancement Recommendations 2026-09-05]] §4.
- **Effort:** 2–4 weeks/scenario full-fidelity, but a 1-day parameterized version per incident is enough for GIEC; do 6–8 at demo fidelity.
- **Unmet need addressed:** nobody in [[Global Competitor Matrix]] sells per-incident operator rehearsal.

### A2 · Instructor console with live scoring (the classroom wedge)
Finish what `InstructorControlPanel` started: role-bound server authority (needs SRV-H1), live class roster, per-trainee inject controls, time pressure controls, and a live leaderboard scoring detect→isolate→recover times against the FOD rulebook thresholds.
- **Why it wins:** team drills are what institutions buy (SFRM analogy in [[Corrected Claims v2]] C3); transforms the product from "toy" to "course".
- **Effort:** ~2 weeks on top of existing Socket.IO rooms (multi-user path already works at the transport level).
- **KPI:** time-to-isolate per trainee across drills; north-star "monthly real fault rehearsals with AAR records".

### A3 · Ghost Replay — synchronized AAR scrubber
Replay a completed session: telemetry traces + alarms + checklist events + commands on one timeline, scrubbed against the 3D twin state. The FDIR panel already computes real `elapsedSeconds/stepCompletions/rejectedCommands` — thread them in (FEAT-6), persist the AAR record, then replay it.
- **Why it wins:** the debrief is where training value consolidates; no competitor ships a scrubber for subsystem faults.
- **Effort:** ~1.5 weeks (ring buffer + replay bar already exist; add checklist/command event stream to the record).
- **Note:** requires honest AAR data first — fabricated metrics would make Ghost Replay a liability.

## Tier 2 — high-value, post-GIEC

### A4 · Determinism certificate & replay verification
The sim is seeded (Mulberry32 keyed to mission time) — leverage it: hash the telemetry stream of a scripted 1000-replay run; CI asserts bit-identical output; expose "deterministically reproducible" as a certification property (the STRATEGIC_ANALYSIS "determinism cert" idea). Pairs with the twin-parity gate (C++ vs TS < 1e-6) once TWN-1/2 land.
- **Why:** regulators/prime contractors love determinism; it also makes bug reports reproducible.
- **Effort:** 3 days (runner + CI gate + cert display in the AAR).

### A5 · Validated ML anomaly detection with model cards
Beyond fixing C4: per-subsystem model cards (training data lineage, PR-AUC, threshold derivation, known failure modes) rendered in `MLAnomalyMonitorModal`, plus an "explain this score" panel showing which temporal features drove the isolation-forest split. Later: unsupervised→semi-supervised upgrade using OPSSAT-AD labels as weak supervision.
- **Why:** turns the ML modal from claim-machine into evidence-machine ([[Strategic Opportunities 2026-09-05]] P2).
- **Effort:** 1 week after the evaluation harness exists.

### A6 · LLM copilot, done safely
Today's SARASWATI is a local keyword mock with a dead server proxy (QL-02) and a dangerous forward path: the `execute_command` tool has no human-in-the-loop gate (WEB-S1). Build it properly: RAG over the FOD rulebook + scenario library (grounded citations), tool-use limited to *proposing* commands with explicit operator confirmation, streaming via the existing `/api/ai/saraswati` SSE wiring, JWT-gated (SRV-L8).
- **Why:** AI copilots are expected in 2026; the differentiator is *gated, cited* suggestions — "Zero Hallucinations" becomes a property of the design (retrieval-grounded + human gate), not a sticker.
- **Effort:** 2–3 weeks incl. eval set of 50 ground-truth queries.

### A7 · Live orbital context (TLE + conjunction awareness)
Replace synthetic TLEs with CelesTrak fetch + caching (the fabrications in TD-04 admit the gap), propagate with the existing satellite.js/SGP4 path, show actual ISS/constellation passes in the ground-pass planner, and add a "conjunction advisory" training inject (collision-avoidance drill) — a natural FDIR adjacent domain.
- **Why:** real ephemeris makes the ground track honest and demoable against "integrated with CelesTrak" claims that are currently false.
- **Effort:** 1 week (server-side fetch + cache exists for NOAA; mirror the pattern).

## Tier 3 — differentiating bets (2027)

| Feature | Description | Why it differentiates | Size |
|---|---|---|---|
| **A8 · HIL/OBC bridge** | Hardware-in-the-loop: stream scenario faults to a real dev-board OBC (ESP32/RPi CM4) via CAN/UART, watch its FDIR respond | No browser competitor does HIL; irresistible for university labs | 3–4 wk |
| **A9 · Cyber-range injects** | Malicious-frame scenarios (corrupt CCSDS payloads, replay attacks) building on the real CRC-16 path | First-mover on space-cyber training; USSF-adjacent demand without targeting USG | 2 wk |
| **A10 · Procedural memory engine** | Spaced-repetition scheduling of scenarios per trainee (SM-2 style) driven by AAR scores; "readiness score" per operator | Retention story; turns one-off training into a program | 1–2 wk |
| **A11 · WebXR console** | Quest-standable mission console via existing `webxrManager` (fix WEB-S2 innerHTML first) | The "XR Innovation Challenge" lineage made literal; demos brilliantly | 2–3 wk |
| **A12 · Scenario marketplace** | Export/import signed scenario packages; operator-authored content with revenue share | Network-effect moat; content flywheel the competitors can't license | 3–4 wk |
| **A13 · Honest federated learning** | Only after WEB-B14/15/S-3 + SRV-M6: clipped updates, real DP accounting, opt-in UI, aggregate model card | "Fleet-wide learning without sharing telemetry" is a great story *when true* | 2 wk |

## Deliberately NOT recommended now

- **Multi-instance horizontal scaling** — single-instance is honest and sufficient for pilots; finish read-through Redis only when a customer needs it ([[Enhancement Recommendations 2026-09-05]] §1).
- **MATLAB Production Server integration** — the Simulink viewer modal is currently a stub (FEAT-5); keep the C++/TS twin parity path instead (compilable, license-free) until a customer specifically requires Simulink lineage. Decision point stays Phase 2 per [[Build Plan — Technical]].
- **In-house LLM fine-tuning** — retrieval-grounded prompting (A6) dominates at this data scale.

## Links

[[Comprehensive Analysis 2026-09-05]] · [[Issue Catalog 2026-09-05]] · [[Enhancement Recommendations 2026-09-05]] · [[New Additions 2026-09-05]] · [[Strategic Opportunities 2026-09-05]] · [[Slingshot Watch]]
