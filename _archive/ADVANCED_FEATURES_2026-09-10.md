# Advanced Features — 10 codebase-grounded proposals (2026-09-10)

Method: every proposal names the existing seam it builds on (verified in code today), the advanced technique it introduces, and an honest trade-off. Ordered by strategic value: the first three convert existing half-built strength into demo-visible differentiation; the middle four open new capability classes; the last three deepen the evidence/prognostics story. Estimates are focused-engineering days including tests, consistent with the ENH-01..07 estimates (which ran true: ENH-07 shipped in ~1 day of agent work against a 5–8 day human estimate because the server half already existed).

---

## ADV-01 — Deterministic time-travel: branch "what-if" replay from any history frame ★ flagship

- **Element/seams:** `TelemetryRingBuffer` (600 × 32 frames, on-disk), `TelemetryReplayBar` (ground-truth playback exists), `SatelliteDigitalTwin` constructor's `missionStartMs` pinning (added for the T-04 flake fix — the twin is epoch-pinnable), `determinismRun.test.ts` (the physics is already asserted deterministic).
- **What it is:** At any replay frame, "FORK COUNTERFACTUAL": re-instantiate the twin seeded from that frame's full state, apply a different command timeline (or none), and run the branch alongside the real history. The AAR/debrief view overlays both: "had RW-2 → RW-4 been uplinked 30 s earlier, body rates would have damped 41 s sooner and peak current stayed at 0.62 A vs 3.0 A."
- **Advanced techniques:** full-state checkpoint/restore for the twin (the physics is pure apart from wall-clock — already proven by the determinism suite); branch clocks driven by simulated mission time instead of `Date.now()`; side-by-side store instances rendered through the same ENH-01 slice machinery (a second `twinStore`-like instance, not a fork of React state).
- **Benefits:** a training capability competitors' 2D dashboards cannot fake — evidence-based debrief ("show, don't tell"); the single most defensible feature for an instructor audience.
- **Trade-offs:** the twin must expose a full-state snapshot/restore API (audit needed: RNG, wall-clock reads, live-feed pollers must be freezeable); 2× physics cost only while a branch is open. Effort **3–5 d**.
- **Sequencing:** after ADV-08 (predictor alarms make the branch overlay stronger), before ADV-02 (the theater replays branches).

## ADV-02 — Mission theater: room-level session recording, replay, and multi-seat debrief

- **Element/seams:** ENH-07's mirror stream (10 Hz snapshots already leave the host), `GET/POST /api/aar` + certificate-hash canonicalization (`persistence.ts`), the gateway's RS256 keys.
- **What it is:** the instructor/observer seats get a synchronized mission timeline of the *actual* trainee run (mirrors are already a recording — persist them), and after the mission the whole room scrubs it together with per-seat AARs linked by `roomId`.
- **Advanced techniques:** gateway-side journaling of room events (inject/telecommand/host markers) with the mirror stream either sampled (1 Hz) or client-uploaded on mission end; evidence bundle = AAR + event journal + integrity percentages, hash-chained with the existing canonicalization so `GET /api/aar/:id/verify` extends to the whole session.
- **Benefits:** turns ENH-07's transport into a product surface (the evaluator seat becomes real); "certified training evidence that verifies" is procurement-grade differentiation.
- **Trade-offs:** storage growth per session (bounded: 1 Hz × 32 channels × 2 h ≈ a few MB JSONL); mirror persistence must not add host latency (queue-and-flush, never block the tick). Effort **3–4 d**.
- **Sequencing:** needs nothing else; naturally absorbs ADV-09's evidence export.

## ADV-03 — Voice I/O co-pilot: spoken uplink grammar + alarm annunciation

- **Element/seams:** `audioManager` (audio cues exist; **no** TTS/STT anywhere in the codebase — greenfield), the fixed command allowlist (`TRAINEE_ALLOWED_CMDS`, SARASWATI tool enum — a small closed vocabulary), `executeCommand`'s async result contract (ENH-03).
- **What it is:** (a) spoken alarm callouts via `speechSynthesis` ("ADCS: reaction wheel 2 current spike — acknowledge"); (b) push-to-talk uplink where recognition is constrained to the allowlisted command grammar and executes through the *same* `executeCommand` path with its existing result toasts — voice is an input method, never a bypass.
- **Advanced techniques:** grammar-biased recognition (Web Speech API with a phrase list, not free dictation), phonetic-confusability guardrails ("safe hold"/"sale hold" — confirm-before-execute on low-confidence matches), worker-side cadence buffering so recognition never contends with the render loop, mute-state integration with `audioManager`.
- **Benefits:** hands-busy training realism + accessibility (the console becomes operable without a keyboard); natural demo moment that costs little because the command vocabulary is already closed and validated.
- **Trade-offs:** Web Speech API support varies (Chromium-first, graceful degradation to text-only); mic permissions need a designed first-run state; recognition quality on laptop mics. Effort **2–3 d**.
- **Sequencing:** independent; pairs well with ADV-10 (spoken callsouts of predicted alarms).

## ADV-04 — WebXR mission deck: walk-around station inspection

- **Element/seams:** `webxrManager.ts` exists (Enter WebXR button already in the header), ENH-02 quality tiers give the mobile-XR floor (tier rules already codified), the 3D twin's telemetry hotspot pins are the anchor points.
- **What it is:** the 3D twin becomes a station you walk around: grab-to-inspect components, hotspots pinned to live telemetry (RW-2's pin glows with its fault state), floor-scale reference of the 16U bus for spatial situational awareness during FDIR.
- **Advanced techniques:** WebXR session + controllers via three's XR path (already stubbed), late-locked hotspot billboards driven by the ENH-01 slices (zero re-render reads), tier-gated geometry so XR runs on standalone headsets, comfort-mode locomotion.
- **Benefits:** the demo-day showstopper; no competitor in the browser-sim class has a WebXR seat; reuses 100% of the existing scene.
- **Trade-offs:** SwiftShader/CI cannot run XR — needs a real device in the QA loop (E2E must remain desktop-gated); comfort and motion-sickness constraints cap interaction complexity. Effort **4–6 d**.
- **Sequencing:** after ADV-01/02; the tiers and perf gate make this safe to attempt.

## ADV-05 — Federated anomaly detection: real rounds over the room layer

- **Element/seams:** `federatedLearningService` (honest "demo purposes" weight-delta aggregate — the comments name exactly what's missing), ONNX IsolationForest stack with per-channel evaluation metadata, ENH-07 rooms (multi-console transport + JWT operator identity), the gateway's metrics registry.
- **What it is:** each console trains locally on its own ring buffer and contributes updates to room-scoped rounds; the host (or gateway) aggregates and publishes the round result; every participant sees round accounting (who contributed, when, what delta) with the demo-honesty labels upgraded to "authenticated participants, non-private updates".
- **Advanced techniques:** FedAvg over the normalized feature-space projection; signed round receipts (RS256 — the keys and JWT identity already exist); deterministic aggregation order (round results must be reproducible for tests).
- **Benefits:** converts a disclosed demo stub into a defensible "the fleet learns together" story — the exact question GIEC evaluators ask about ML claims; stays honest by *upgrading* the honesty labels rather than removing them.
- **Trade-offs:** must resist scope creep toward formal DP (out of scope; say so); round coordination adds the first multi-consumer writer to the mirror path (implemented as pure REST round endpoints — no socket-mirror writer was needed). Effort **3–5 d**.

## ADV-06 — Scenario compiler v2: physics-grounded pack validation ("flight-tested packs")

- **Element/seams:** `ScenarioAuthoringModal` + YAML compiler, `shared/scenarioSchema.ts` (shared contract), pack hot-merge (ENH-04), the twin transport's main-thread fallback (headless compile harness).
- **What it is:** before an instructor publishes a pack, the compiler *simulates* it: spins a headless twin, injects the declared fault, walks the FDIR checklist's acceptance criteria, and reports "completable in ≤ N s at declared intensity" — or rejects with the exact failing criterion.
- **Advanced techniques:** worker-side headless twin run (the transport's fallback twin runs anywhere); acceptance-criteria reachability checks (e.g., RW-4 spin-up threshold reachable given the fault ramp); alarm-latency bounds asserted at compile time.
- **Benefits:** instructor content pipeline scales without mid-demo surprises; every published pack carries a "flight-tested" stamp evaluators can verify.
- **Trade-offs:** compile-time simulation must be time-bounded (a pathological pack cannot hang the modal); compiler diagnostics become user-facing UX. Effort **3–4 d**.

## ADV-07 — Real-pass ingest: CCSDS frames from datasets through the live console

- **Element/seams:** CCSDS packet inspector (synthesizes packets today) + `ccsdsSequence.test.ts` (sequence checking exists), the on-disk OpsSat/Telemanom/ESA-ADB datasets and the ENH-09 presence probe, worker inference infrastructure.
- **What it is:** a packet-sink mode: stream real archived passes (dataset files, or recorded CCSDS frames) through the same parser into the console — "train on yesterday's real pass", with sequence/CRC anomalies surfaced as trainee-visible events.
- **Advanced techniques:** worker-side demux/pagination over large dataset files (the gateway already streams CSV ranges); replay-clock discipline so real frames drive the mission clock without breaking determinism guarantees.
- **Benefits:** bridges rehearsal→ops; a browser console that ingests actual flight frames is a category claim, not a feature claim.
- **Trade-offs:** dataset licensing/shape variance (the ENH-09 probe already gates presence honestly); ingest clock vs sim clock needs a visible mode switch. Effort **2–4 d**.

## ADV-08 — Prognostic trend alarms: bounded extrapolation over the ring buffer

- **Element/seams:** `TelemetryRingBuffer` (12-channel float32 @ 10 Hz — the exact input needed), `physicsEngine`'s threshold alarms, `audioManager`, SARASWATI's hardcoded "~90s momentum saturation" template (would be replaced by a computed number).
- **What it is:** a per-channel watchdog that projects 30–60 s ahead ("RW-2 current crosses the 0.85 A critical line in ≈ 42 s") and raises an amber *predictor* alarm class before thresholds breach — feeding the annunciator, voice callouts (ADV-03), and the AI co-pilot.
- **Advanced techniques:** fixed-lag linear/Kalman extrapolation with hard clamps (bounded, deterministic, twin-consistent so the determinism suite stays true); predictor alarms carry their provenance (window, slope, confidence) so they are explainable, not magic.
- **Benefits:** moves the product from reactive alarms to prognostics — the core FDIR value proposition ("detect, isolate, *anticipate*"); immediately makes every scenario harder and more realistic.
- **Trade-offs:** false-positive tuning is real work (start with hysteresis + conservative windows); projections must never leak into the physics state (display layer only). Effort **2–3 d**.

## ADV-09 — Certified evidence export: signed session bundles

- **Element/seams:** AAR persistence + certificate-hash canonicalization (server-side verify endpoint), RS256 keys, ENH-05 metrics registry.
- **What it is:** one-click "evidence bundle" per mission: AAR record + room event journal + integrity percentages + alarm timeline, hash-chained and signed by the gateway, verifiable via the existing `/api/aar/:id/verify` pattern extended to the bundle.
- **Advanced techniques:** canonical-JSON hash chain (the canonicalization module already exists — this is its natural second consumer), detached signature over the chain head, bundle schema shared through `src/shared` (ENH-10 pattern).
- **Benefits:** procurement- and audit-grade differentiation: training evidence that *anyone* can verify offline, not just a screenshot.
- **Trade-offs:** bundle schema is a compatibility commitment (version it from day one); overlaps ADV-02 — either fold in or sequence after. Effort **3–4 d** (2 d if folded into ADV-02).

## ADV-10 — Adaptive difficulty engine (explainable, bounded)

- **Element/seams:** AAR history (`GET /api/aar` — per-operator records exist), fault intensity (0–2 already validated end-to-end), scenario packs (content supply), predictor alarms (ADV-08) as a difficulty knob.
- **What it is:** after each mission, a bounded controller proposes the next scenario's difficulty (intensity ramp, earlier onset, predictor-only hints off, alarm noise events) based on measured operator performance (score, reaction time, rejections) — with a visible "why" line ("last two missions recovered 40% under expert time → intensity 1.0 → 1.3").
- **Advanced techniques:** capped-step controller (max ±0.3 per mission, hard intensity ceiling) so difficulty changes are always explainable and never feel rigged; operator history keyed by JWT operatorId (already minted per console).
- **Benefits:** retention/replayability and personalized training curves from data the system already records; zero new infrastructure.
- **Trade-offs:** must never surprise an instructor mid-course (difficulty changes display prominently and can be pinned off per room); AAR history is self-reported metrics — fine for difficulty, never for certification. Effort **2–3 d**.

---

## Suggested sequencing (dependency-aware)

1. **ADV-08** (prognostics) — small, immediately demo-visible, feeds everything else.
2. **ADV-03** (voice I/O) — independent quick win; pairs with ADV-08 callouts.
3. **ADV-02 + ADV-09** (mission theater + evidence export) — productizes ENH-07.
4. **ADV-01** (time-travel branching) — flagship; uses ADV-08/02 surfaces.
5. **ADV-06** (flight-tested packs), **ADV-10** (adaptive difficulty) — instructor pipeline.
6. **ADV-05** (federated rounds), **ADV-07** (real-pass ingest) — ML/ops credibility.
7. **ADV-04** (WebXR) — showstopper, device QA required, do when the rest is stable.

All ten share one architectural rule proven by ENH-01..07: land the honest contract first (shared types, validated relays, disclosed limitations), then layer the sophistication on top.
