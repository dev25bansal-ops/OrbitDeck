# ax.md — OrbitDeck

XR, MathWorks and AI integration, and what we learned building it.
Written by the OrbitDeck development team (OrbitDeck Aerospace Technologies
Pvt. Ltd., pre-incorporation, DPIIT registration in process).

## XR: a 3D-first training platform that earns immersion gradually

We made a deliberate sequencing decision early: the mission-control experience
is 3D-first but not headset-first. Every drill runs in a browser on ordinary
laptops, and the XR layer grows out of that instead of being a separate
product. Concretely, three pieces of architecture carry the XR story:

- **WebXR-ready by design.** `src/web/src/utils/webxrManager.ts` implements
  immersive-AR sessions with hit-testing so thermal states can be overlaid on a
  physical spacecraft model, plus Web Speech command recognition for hands-free
  operation while an operator's hands are on a console mock-up. The manager
  reports support explicitly (`supported | unsupported | checking`) and is
  wired through the R3F viewer, so the same scene graph that renders the
  desktop twin is what an AR session composites — there is no parallel XR
  scene to keep in sync.
- **GPU capability probing with graceful degradation.**
  `src/web/src/components/3d/gpuCapabilities.ts` probes the renderer string once
  and detects software rasterisers (SwiftShader, llvmpipe, Microsoft Basic
  Render and friends). On real GPUs we enable the full physically-based stack —
  PMREM image-based lighting generated from a procedural space environment and
  tangent-space normal maps for Kapton MLI relief. On software rasterisers
  those shader programs fail to validate and can take the whole WebGL context
  down, so we degrade to plain PBR lighting. The viewer stays alive everywhere;
  fidelity is earned where the hardware allows it. This is the same discipline
  we apply to WebXR itself: capability-gated, never assumed.
- **3D as the training surface, not decoration.** Faults change subsystem
  material states on the twin (`Satellite3DViewerR3F.tsx`), the ground track and
  pass context sit beside the console, and the space-weather HUD factors into
  scenario play (including South Atlantic Anomaly intercepts modelled in the
  physics engine). Trainees learn to read the spacecraft as a body, not just
  as curves — which is precisely the transfer we want when they move to real
  ops consoles.

The honest caveat: we have validated the desktop browser path; headset time is
part of the plan (the submission guideline's XR hardware ask covers exactly
this), and the WebXR manager is the doorway rather than a shipped, headset-tested
experience today.

## MathWorks: from Simulink lineage to a compiled-twin reality

The build plan (OrbitDeckVault, "Build Plan — Technical") is explicit about the
Simulink lineage of layer 3: MATLAB/Simulink with the Aerospace Blockset and
Simscape at 100 Hz physics / 10 Hz telemetry sync, with a Phase-2 decision point
between MATLAB Production Server and a Simulink Coder compiled library. The
reasoning was commercial as much as technical: Production Server keeps the
MathWorks relationship visible while unit economics decide when compiling kills
per-runtime licensing.

What we actually built while that decision matures is the compiled-twin path —
in C++ rather than generated from Simulink. `src/models/twin/` is a
shared-library twin with an `extern "C"` POD-state facade (`orbitdeck_twin_init`,
`_step`, `_inject_rw_bearing_fault`, `_execute_telecommand`, state getters),
fixed-step explicit Euler at 100 Hz, and a verification harness
registered with CTest that gates nominal wheel currents, the documented
friction-ramp fault signature (terminal μ 0.085 → measured ~2.97 A), ground-track
bounds, and the telecommand contract. Its two determinism gates are not the
same claim, and the distinction is load-bearing: G4 hashes two identical C++
runs, so it proves only that the compiled engine reproduces itself; G6
compares that same run against a golden vector captured from the TypeScript
engine. G6 is RED, because no such vector can be captured honestly yet — the
two engines differ in step cadence (caller-supplied 10 Hz tick vs fixed 100 Hz),
the TS engine advances a per-tick noise cursor the C++ engine has no term for,
and it pulls live space-weather feeds at runtime. JS↔C++ numerical parity is
therefore NOT established and must not be claimed. Closing it means pinning dt,
stubbing the feeds and aligning the noise term, or formally descoping the claim
with -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF.
registered with CTest that gates nominal wheel currents, the documented
friction-ramp fault signature (terminal μ 0.085 → measured ~2.97 A), ground-track
bounds, FNV-1a-hash determinism between identical runs, and the telecommand
contract. Because the API is a flat C ABI, the same twin is consumable from
Node, Python or any FFI — which means if we later author the models in Simulink
and generate code with Simulink Coder, the integration surface does not move.

We are also honest about the seam: the in-app Simulink model viewer
(`SimulinkModelViewerModal.tsx`) is currently a static preview stub — it
presents the intended model architecture, parameters and codegen story, but it
is not connected to a live Simulink runtime. We would rather ship it labelled
as a preview than dress it up as integration. The twin README documents model
fidelity with the same honesty (J2 precession, RK4 integration and full wheel
dynamics are declared as unimplemented roadmap items, not hidden behind
cheerful variable names).

## AI: measured detectors, human-confirmed authority

Our AI integration has three layers, and the design principle across all of
them is that the model advises and the human decides.

- **Anomaly detection with recorded evaluation.** Four IsolationForest
  detectors (100 trees) are trained per subsystem on real agency telemetry —
  NASA Telemanom channels and ESA OPSSAT-AD segments — with a 26-feature
  lag/diff/rolling window, exported to ONNX, and executed in the browser via
  onnxruntime-web. We resisted the temptation to quote a single accuracy
  number. Instead, every model ships with evaluation against the labeled
  Telemanom test split recorded in its metadata, including the unflattering
  parts: event-level recall of 0.967 for SENSOR_SOLAR (29 of 30 labeled events)
  but, for example, 0.647 event recall and low point-level precision for ADCS.
  That metadata is a contract with ourselves — we cannot quietly claim detection
  quality we did not measure, and per-channel tables show exactly where the
  detectors miss.
- **Human-gated command authority.** The SARASWATI assistant explains anomalies
  and suggests telecommands, but a suggested command executes only when the
  operator presses the uplink control in the UI. This was not a UX convenience
  decision; it is our AI-safety posture. A mis-scored anomaly costs a trainee a
  moment of confusion; an autonomous wrong telecommand in a training tool
  teaches the wrong reflex about automation trust. The interlock is the
  operator, and the AAR records what was accepted and rejected.
- **Retrieval-grounded copilot (roadmap).** The near-term AI plan is to ground
  the assistant in the FOD malfunction rulebook and scenario library with
  retrieval, so its explanations cite the rulebook entry rather than free-form
  generation, and to keep an optional server-side model path behind an
  explicit API-key configuration (the server already degrades to a local
  tool-use fallback when no key is configured).

## Developer learnings

1. **Stale build artefacts are a truthfulness problem, not just a hygiene
   problem.** We once shipped a built `dist/server.js` older than its source —
   the tests passed against source while the artefact silently regressed on a
   security fix. That incident produced our CI dist-parity gate: the built
   output is grepped for the security-relevant token, because source passing
   tests is not the same as the artefact being correct.
2. **Fabricated demo metrics are diligence liabilities.** Earlier iterations of
   the demo contained synthetic AAR timings and a certificate with no real
   hash. We replaced them with real recorded run metrics (elapsed time,
   per-step timings, rejected-command counts from the actual session) and a
   SHA-256 digest computed from the run record via Web Crypto — rendered as
   "unavailable" until the digest resolves, never a placeholder number. The
   lesson: in front of due-diligence reviewers, one invented number poisons
   every real one.
3. **Seeded determinism is what makes replay verification possible.** The C++
   twin's verify harness hashes output vectors (FNV-1a) across identical
   runs — a self-consistency check inside the compiled engine, not a
   cross-engine comparison,
   and the same philosophy shows up in the scenario system, where injections
   are scheduled from data rather than from wall-clock improvisation. If runs
   are not reproducible, "after-action review" is just storytelling.
4. **Record the evaluation you wish you could quote later — including the bad
   rows.** Wiring labeled-test evaluation into the model metadata at training
   time (thresholds, normalization constants, per-channel precision/recall)
   means every future claim about detection quality has a source. It also
   forces us to see, in the same table, that the ADCS detector is far weaker
   than SENSOR_SOLAR — which is a roadmap item, not an embarrassment to hide.
5. **Graceful degradation is a feature you must design once, deliberately.** The
   GPU probe exists because software rasterisers crashed the whole viewer; the
   503-with-explanation telemetry endpoints exist because missing datasets used
   to be a stack trace. Both are now contract behaviour that tests assert.
6. **Write the honest README first.** The twin's README enumerates what is not
   implemented next to what is. That single document has prevented more
   over-claiming in this project than any review process, because it gives
   every writer (including us) a truthful baseline to copy from.
7. **Test-infrastructure collisions are architecture signals.** Server tests
   needing `--no-file-parallelism` because workers fight over port 4000 told us
   the server's port binding was not injectable; we now know exactly where that
   refactor belongs, and the constraint is documented rather than folklore.

## Where this leaves us

The platform's substance is a browser 3D twin, a scripted fault pipeline, real
public telemetry and measured ML — with XR as a capability-gated growth path,
MathWorks as a decision point we have consciously deferred (while keeping the
compiled-twin path warm), and AI that advises under human authority. The
learnings above are as much a part of the submission as the features: they are
how we intend to keep the next ten months of milestones honest.
