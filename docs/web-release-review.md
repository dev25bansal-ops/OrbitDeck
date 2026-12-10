# OrbitDeck web review

**Scope:** `src/web` at `99d59f76` plus the local startup and review patches. The review assigned all 210 tracked production JavaScript/TypeScript paths and the new pilot section. Twelve workstreams inspected the first-party modules and their integration paths; build and tests were reviewed separately. This was a source and targeted behavior review, not a line-by-line audit of dependencies, a live gateway deployment, or a flight or physical XR validation.

## What changed

| Area | Change | Evidence |
| --- | --- | --- |
| Homepage and adoption | Start a bundled reaction-wheel rehearsal at its recovery checklist. Scope a pilot, map sample or redacted failure modes and save a local `.txt`. Optional contact opens a draft, not a submission. Explicit Play loads the below-fold clip even before lazy intersection. | [Landing](../src/web/src/components/landing/LandingView.tsx), [pilot](../src/web/src/components/landing/PilotSection.tsx), [browser coverage](../src/web/tests/e2e/startup-pilot.spec.ts), [sample drill](../src/web/tests/e2e/startup-drill.spec.ts) |
| App shell | Tools dialogs now restore focus to the persistent launcher after dismissing the transient menu. | [Modal chrome](../src/web/src/components/layout/ModalChrome.tsx) |
| Mission control | Docked desk tabs now control their own correctly labeled tabpanels; inactive instruments are not mounted. | [MCC workspace](../src/web/src/components/mcc/MccWorkspace.tsx) |
| 3D and WebXR | Cancelled entry releases late AR sessions and hit-test sources; leaving the 3D viewer tears down pending entry. | [WebXR manager](../src/web/src/utils/webxrManager.ts) |
| Twin transport | Worker failover does not replay faults from before a distinct-spacecraft swap against the replacement spacecraft. | [Twin transport](../src/web/src/sim/twinTransport.ts) |
| Scenarios and procedures | Catalog requests are bounded through JSON body decoding; a stalled body falls back to bundled scenarios. | [Scenario pack service](../src/web/src/services/scenarioPackService.ts) |
| Multiplayer | Timed-out socket attempts disconnect and stop delivering events. | [Socket service](../src/web/src/services/socketService.ts) |
| Evidence | Unreadable rows are not treated as an empty store. Recorded duration is shown without requiring an expert estimate. Worked examples are clearly display-only, not pending or stored runs. | [Pilot report](../src/web/src/components/pilot/PilotReport.tsx) |
| Telemetry and replay | A newly loaded recording takes the parked replay time; numeric overflow is rejected instead of becoming infinite telemetry or time. | [Replay bar](../src/web/src/components/replay/TelemetryReplayBar.tsx), [CSV parser](../src/web/src/data/telemetryRecording.ts) |
| Weather and analytics | An outage before the first live snapshot is no longer presented as stale live data. ONNX checks were static comparisons, not inference validation. | [Weather HUD](../src/web/src/components/spaceweather/SpaceWeatherHUDModal.tsx) |
| Instruments | Synthetic CCSDS packet timestamps encode UTC, matching the packet table. | [Packet inspector](../src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx) |
| Build and assets | The LOD validator checks the scene loaded by the viewer, not unreachable meshes and nodes elsewhere in the file. | [LOD validator](../src/web/scripts/export-satellite-lod1-glb.mjs) |

## Integrated checks

- A fresh Vite build passed the existing preload, bundle and GLB/ONNX asset checks. The preload scanner’s blind spot below still applies; this is a result for the emitted build, not proof that the scanner handles every import form.
- Both web and test-project TypeScript checks passed. Web lint reported 0 errors and 38 warnings.
- The 17 changed or added Vitest suites passed 276 tests; the standalone GLB validator suite passed 3 tests. Individual lane reports record additional targeted tests. This was not a fresh run of the entire web suite or coverage gate.
- Production Chromium verified seven journeys: the sample drill through a numeric score and four completed steps; mobile coverage export; desktop pilot navigation; three MCC deep-link and navigation cases; and floating mode plus reload. The two pilot tests also passed on a separate build configured with a synthetic email address. Three keyboard-only window-manager tests passed against a development-mode bundle: their dispatch marker is intentionally absent from production. The gateway was unavailable or mocked; no real email was sent.

## What is still open

| Priority | Gate or observation | Evidence and next check |
| --- | --- | --- |
| Before a customer-facing pilot | No approved contact mailbox, canonical site domain or public deployment was verified. | Set the optional [build-time contact](installation.md) only after the owner approves it. Update the placeholder sitemap after choosing the domain. Use synthetic data first. |
| Before relying on cross-session evidence | The console's AAR calls use a tab-scoped trainee identity; a named room/commercial seat does not guarantee access after reload or token re-mint. Retention is globally capped. | [Demo contract and storage checks](startup-demo.md#3-evidence-gates). Run a same-origin staged pilot with RS256, repeat read-back across sessions and verify backup/export before promising durable evidence. A signature proves issuance and integrity, not readiness. |
| Before sensitive inputs | Published scenario YAML and static profiles are accessible to anyone who can reach the corresponding deployment surfaces. | Follow [pilot data handling](startup-operations.md). Do not put a customer’s real procedures, flight telemetry or credentials on a shared preview. |
| Simulation consistency | A same-model reset during worker failover is still ambiguous: a snapshot with the same model ID can predate the reset. | [Replay planner](../src/web/src/sim/twinTransport.ts). Add a reset generation to the retained frame contract before claiming this race is solved; the tested fix covers different model IDs. |
| Keyboard operations | The docked desk semantics are fixed; floating window resize direction and focus/viewport edge cases remain source findings. | [Window frame](../src/web/src/components/mcc/WindowFrame.tsx) and [window geometry](../src/web/src/components/mcc/windowUiMath.ts). Reproduce keyboard grow/shrink on all edges and cover viewport changes before changing behavior. |
| Render fallback | A lazy 3D viewer chunk failure can replace the console region; a distant satellite can disappear during LOD loading. No physical WebXR hardware was exercised. | [Console fallback](../src/web/src/components/layout/WorkspaceGrid.tsx), [3D model](../src/web/src/components/3d/SatelliteModelGLTF.tsx). Test no-GPU and chunk-failure fallbacks independently of headset teardown. |
| Build guard | The preload budget scanner can miss bytes reachable only via side-effect imports or explicit HTML modulepreload. The LOD exporter also needs to retain glTF quantization metadata. | [.github CI](../.github/workflows/ci.yml) and [optimizer](../src/web/scripts/optimize-satellite-glb.mjs). Verify closure using build metadata or parsed imports and test the edge forms; validate required GLB extensions separately from the geometry count. |
| Claims and labelling | Some adjacent surfaces still show misleading availability or simulation copy: observer host affordance, partial feed status, weather/ML initialization, rulebook dwell/threshold descriptions and the Simulink RK4 note. | Correct claims only against the relevant simulation, transport or instrumentation contract; keep model fidelity and deployment readiness separate from the demo. |

The startup changes are local. No deployment, customer contact, payments, live mission data or flight qualification is implied. See [launch scope](startup-launch.md) for first-customer work.
