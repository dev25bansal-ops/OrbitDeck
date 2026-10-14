# ORBITDECK COMPREHENSIVE CODEBASE INVENTORY
**Generated:** 2026-10-04  
**Total Files (excluding node_modules, datasets, .git):** ~48,823  
**Working Directory:** /d/OrbitDeck

---

## EXECUTIVE SUMMARY

OrbitDeck is a browser-based satellite operations rehearsal platform for FDIR (Fault Detection, Isolation and Recovery) training. The codebase is organized into multiple layers:

- **L1: 3D Web Frontend** (src/web) - React 19 + R3F + three.js
- **L2: Session & Scenario Orchestration** (src/server) - Node.js + Express + Socket.IO
- **L3: Digital Twin Engine** (src/models/twin C++, src/web physics engine)
- **L4: Telemetry & Context** (data/, models/ml/)

### Technology Stack Overview

| Category | Technologies |
|----------|-------------|
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS v4, R3F, three.js |
| **Backend** | Node.js, Express, Socket.IO, Redis, PostgreSQL |
| **ML/AI** | ONNX Runtime, scikit-learn (training), Isolation Forest |
| **Testing** | Vitest, Playwright, MSW, Supertest |
| **DevOps** | Docker, GitHub Actions, nginx |
| **Data Formats** | YAML, JSON, CSV, GLTF/GLB |

---

## TOP-LEVEL DIRECTORY STRUCTURE

```
/d/OrbitDeck/
├── Total top-level directories: 15 (excluding hidden dirs)
├── Total top-level files: 27
└── Hidden/system directories: 12
```

### Top-Level Directories (Non-Hidden)

| Directory | File Count (approx) | Purpose |
|-----------|---------------------|---------|
| `data/` | TBD | Federated global data, scenario packs |
| `datasets/` | EXCLUDED | ML training data (per instructions) |
| `deploy/` | 1 file | Deployment configuration (nginx) |
| `docs/` | 10+ files | Documentation, architecture guides |
| `outputs/` | TBD | Test outputs, health reports |
| `research/` | TBD | Research materials |
| `src/` | 571 source files | Main application code |
| `tools/` | TBD | Utility scripts and tools |
| `_archive/` | TBD | Archived content |
| `OrbitDeckVault/` | TBD | Obsidian knowledge base |
| `node_modules/` | EXCLUDED | Dependencies |

### Top-Level Files

| File | Size | Purpose |
|------|------|---------|
| `.dockerignore` | 2.2KB | Docker ignore rules |
| `.gitignore` | 2.3KB | Git ignore rules |
| `.t*_*.log` | Multiple | Build/test log files |
| `.w56_*.log*` | Multiple | Wave 56 test logs |
| `ADVANCED_FEATURES_2026-09-10.md` | 9.5KB | Feature documentation |
| `COMPREHENSIVE_ANALYSIS_2026-09-17.md` | 21KB | Analysis document |
| `Dockerfile` | 7.2KB | Container build config |
| `ENHANCEMENTS_AND_MODIFICATIONS.md` | 21KB | Enhancement tracking |
| `FLEET_OPS.md` | 3.3KB | Fleet operations guide |
| `FLEET_TASKS.md` | 14.5KB | Task tracking |
| `GRAND_FLEET.md` | 132KB | Active fleet ledger |
| `ISSUES_AND_FIXES.md` | 28KB | Issue tracking |
| `ISSUES_CATALOG_*.md` | 38-50KB | Cataloged issues |
| `LICENSE` | 1.7KB | Project license |
| `MCC_FLEET.md` | 11KB | MCC fleet archive |
| `OrbitDeck_Concept_Note.pdf` | 347KB | Concept document |
| `README.md` | 11KB | Main README |
| `SERVICES_HARDENING_REPORT.md` | 12KB | Security report |
| `SESSION_HANDOFF.md` | 7.9KB | Session handoff guide |
| `WAVE1_TEAM_REPORT.md` | 11KB | Team report |
| `WAVE234_REPORT.md` | 13KB | Wave report |
| `_w56_t2_ci_snippet.yml` | 6.9KB | CI snippet |
| `ax.md` | 11KB | Additional docs |

---

## HIDDEN/SYSTEM DIRECTORIES

### .claude/ (AI Configuration)
```
Directory: /d/OrbitDeck/.claude/
├── File count: 2 files
├── Types: JSON, configuration
├── Purpose: AI assistant configuration
│
Files:
├── audit_findings.json - Audit findings storage
└── launch.json - Launch configuration
```

### .codebuddy/ (Automation Scripts)
```
Directory: /d/OrbitDeck/.codebuddy/
├── File count: ~15 files
├── Types: PowerShell scripts (.ps1), text files
├── Purpose: Automation and testing scripts
│
Subdirectories:
├── automations/orbitdeck/
├── automations/orbitdeck-24-7-continuous-build/
└── teams/
    └── ef6f194ff2e246ea8b32d414a28e9ba7/

Key Files:
├── mclock.ps1 - Machine clock utility
├── one.ps1 - One script
├── runml.ps1 - ML execution script
├── runtests.ps1 - Test runner
├── sim.ps1 - Simulation script
├── ts.ps1 - TypeScript script
├── tw.ps1 - Two script
└── verify.ps1 - Verification script
```

### .freebuff/ (Build/Failure Logs)
```
Directory: /d/OrbitDeck/.freebuff/
├── File count: ~25 files
├── Types: Log files, JSON, Markdown
├── Purpose: Build and failure logging
│
Files:
├── adv03-audit-result.json - Audit results
├── adv05-audit-result.json - Audit results
├── audit-result.json - General audit
├── gw-adv05.log(-err)? - Gateway logs
├── gw-fix.log(-err)? - Fix attempt logs
├── gw.err.log - Gateway error log
├── gw.log - Gateway log
├── instructor-seat[34].log(-err)? - Seat logs
├── journal-repro/repro.mts - Reproduction script
├── journal_chain_repro.cjs - Chain reproduction
├── preview-server.log(-err)? - Preview server logs
├── preview-web.log(-err)? - Preview web logs
├── project-id - Project identifier
├── run.md - Run instructions
└── vite.err/log - Vite logs
```

### .git/ (Version Control)
```
Directory: /d/OrbitDeck/.git/
├── Full Git repository metadata
├── Contains: objects, refs, hooks, config
├── NOT included in file count (system directory)
```

### .github/ (CI/CD)
```
Directory: /d/OrbitDeck/.github/
├── File count: 1 file
├── Types: YAML workflow
├── Purpose: GitHub Actions CI/CD pipeline
│
Files:
└── workflows/ci.yml - Continuous integration workflow
```

### .qoder/ (AI Code Assistant)
```
Directory: /d/OrbitDeck/.qoder/
├── File count: 1 subdirectory
├── Types: worktrees
└── Purpose: Qoder AI assistant worktrees
```

### .remember/ (Memory System)
```
Directory: /d/OrbitDeck/.remember/
├── File count: ~20 files
├── Types: MD logs, configuration
├── Purpose: Persistent memory system
│
Directories:
├── logs/
│   ├── autonomous/
│   ├── hook-errors.log
│   ├── memory-2026-09-14.log
│   └── today-2026-09-14.md
└── tmp/ (cache/temporary files)

Key Files:
├── now.md - Current state
└── today-*.md - Daily summaries
```

### .vitest/ (Test Coverage)
```
Directory: /d/OrbitDeck/.vitest/
├── File count: 1 file
├── Subdirectories: json/
├── Purpose: Vitest test coverage output
│
Files:
└── json/output.json - Coverage report
```

### .workbuddy-ai/ (AI Memory)
```
Directory: /d/OrbitDeck/.workbuddy-ai/
├── File count: 3 files
├── Types: Markdown memory files
├── Purpose: Workbuddy AI persistent memory
│
Files:
├── memory/2026-08-29.md
├── memory/2026-09-12.md
├── memory/2026-09-17.md
└── sec08-preservation.zip - Preservation backup
```

### OrbitDeckVault/ (Obsidian Knowledge Base)
```
Directory: /d/OrbitDeck/OrbitDeckVault/
├── File count: 50+ files
├── Types: Markdown, Obsidian config
├── Purpose: Personal knowledge management
│
Directories:
├── .obsidian/
│   ├── app.json - App configuration
│   ├── workspace.json - Workspace layout
│   └── plugins/ - Obsidian plugins
│
├── 10 Research/
│   ├── Constellation Fleet Specifications.md
│   ├── Corrected Claims v2.md
│   ├── Data Assets.md
│   ├── Evidence Base.md
│   ├── Global Landscape Report.md
│   ├── India Market Snapshot.md
│   ├── North America Scan (run 1).md
│   └── Space Weather & SAA Environment.md
│
├── 20 Concept Note/
│   └── Concept Note v1 Extracts.md
│
├── 30 Competitors/
│   ├── Global Competitor Matrix.md
│   └── Slingshot Watch.md
│
├── 40 Build/
│   ├── Build Plan — Technical.md
│   ├── Build Plan.md
│   ├── CCSDS Telemetry Architecture.md
│   ├── FOD Malfunction Rulebook.md
│   ├── MCC Transformation 2026-09-18.md
│   ├── OrbitDeck Implementation Specification.md
│   └── OrbitDeck — Comprehensive System Analysis...md
│
└── 50 Analysis/
    ├── 3D Folder Audit 2026-09-23.md
    ├── Advanced Features Roadmap 2026-09-05.md
    ├── Beyond the Brief 2026-09-05.md
    ├── Comprehensive Analysis 2026-09-05.md
    ├── Enhancement Recommendations 2026-09-05.md
    ├── Issue Catalog 2026-09-05.md
    ├── MCC Folder Audit 2026-09-23.md
    ├── Models Folder Audit 2026-09-23.md
    ├── Scenarios Folder Audit 2026-09-23.md
    ├── Server Folder Audit 2026-09-23.md
    ├── Services Folder Audit 2026-09-23.md
    ├── Shared Folder Audit 2026-09-23.md
    ├── Sim Folder Audit 2026-09-23.md
    ├── State Folder Audit 2026-09-23.md
    ├── Strategic Opportunities 2026-09-05.md
    ├── Verification & Testing Strategy 2026-09-05.md
    └── Wave 51 Master Catalog 2026-09-24.md
```

---

## MAIN SOURCE CODE STRUCTURE

### SRC ROOT (/d/OrbitDeck/src/)

```
DIRECTORY: /d/OrbitDeck/src/
├── File count: ~60 items (directories + files)
├── Technologies: TS, TSX, JSON, MD, LOG
├── Purpose: Main application source code
│
Directories:
├── campaigns/ - Scenario campaigns
├── models/ - ML models and twin library
├── scenarios/ - Individual fault scenarios
├── server/ - Backend service
├── shared/ - Shared types/utilities
└── web/ - Frontend application

Log Files:
├── vitest-c08.log
└── vitest_web_out.txt
```

---

---

## MAIN SOURCE CODE STRUCTURE - DETAILED BREAKDOWN

### SRC ROOT (/d/OrbitDeck/src/)

```
DIRECTORY: /d/OrbitDeck/src/
├── File count: ~60 items
├── Technologies: TS, TSX, JSON, YAML, MD, LOG
├── Purpose: Main application source code organized into 4 layers
│
Directories:
├── campaigns/ - Scenario campaigns (2 files)
├── models/ - ML models and twin library (16 files)
├── scenarios/ - Individual fault scenarios (4 YAML files)
├── server/ - Backend service (~70 files)
├── shared/ - Shared types/utilities (11 files)
└── web/ - Frontend application (~500 files)

Log Files:
├── vitest-c08.log (198KB)
└── vitest_web_out.txt (35KB)
```

---

## LAYER 1: WEB FRONTEND (/d/OrbitDeck/src/web/)

```
DIRECTORY: /d/OrbitDeck/src/web/
├── Total file count: ~500+ files
├── Technologies: TSX, TS, CSS, JSON, HTML, worker scripts
├── Purpose: React 19 + R3F + three.js satellite operations console
│
Directory Structure:
├── public/                    - Static assets
├── scripts/                   - Build scripts (copy-vault-docs.mjs)
├── src/                       - Source code (~400 files)
├── tests/                     - Test suite
│   ├── e2e/                   - Playwright E2E tests (13 spec files)
│   ├── helpers/               - Test utilities
│   └── unit/                  - Unit tests (~80 test files)
├── playwright.config.ts       - E2E configuration
└── vite.config.ts             - Vite bundler config
│
package.json dependencies:
├── Production:
│   ├── @react-three/drei (^10.7.8)      - R3F helpers
│   ├── @react-three/fiber (^9.7.0)      - R3F renderer
│   ├── @react-three/xr (^6.6.30)        - WebXR support
│   ├── canvas-confetti (^1.9.4)         - Visual effects
│   ├── clsx (^2.1.1)                    - Class name utility
│   ├── jspdf (^4.2.1)                   - PDF generation
│   ├── lucide-react (^1.34.0)           - Icon library
│   ├── onnxruntime-web (^1.29.0)        - ML inference
│   ├── react (^19.2.8)                  - UI framework
│   ├── react-dom (^19.2.8)              - React renderer
│   ├── recharts (^3.10.1)               - Charting
│   ├── satellite.js (^7.1.0)            - Orbit propagation
│   ├── socket.io-client (^4.8.3)        - Real-time comms
│   ├── tailwind-merge (^3.6.0)          - Tailwind utility
│   ├── three (^0.185.1)                 - 3D engine
│   ├── yaml (^2.9.0)                    - YAML parsing
│   └── zustand (^5.0.15)                - State management
└── Dev:
    ├── @gltf-transform/*                - GLTF processing
    ├── @playwright/test (^1.62.1)       - E2E testing
    ├── @tailwindcss/vite (^4.3.3)       - Tailwind v4
    ├── @testing-library/*               - Component testing
    ├── @vitejs/plugin-react (^6.1.0)    - Vite React plugin
    ├── @vitest/coverage-v8 (^4.1.11)    - Coverage
    ├── jsdom (^30.0.1)                  - DOM mocking
    ├── oxlint (^1.79.0)                 - Linter
    ├── tailwindcss (^4.3.3)             - CSS framework
    ├── typescript (~6.0.2)              - Type checker
    ├── vite (^8.2.2)                    - Bundler
    └── vitest (^4.1.11)                 - Unit testing
```

### WEB APPLICATION - COMPONENTS BREAKDOWN

#### Components Directory (/d/OrbitDeck/src/web/src/components/)
```
File count: ~130+ component files

├── 3d/ (21 files) - Three.js/R3F components
│   ├── Satellite3DViewerR3F.tsx     - Main 3D viewer
│   ├── SatelliteModel.tsx           - Base model component
│   ├── SatelliteModelGLTF.tsx       - GLTF loading
│   ├── CommandEchoLayer.tsx         - Command visualization
│   ├── ConstellationFleetView.tsx   - Fleet overview
│   ├── GroundStationBeams.tsx       - Beam visualization
│   ├── GroundStationCones.tsx       - Coverage cones
│   ├── GuidanceVectors.tsx          - Trajectory vectors
│   ├── OrbitalMotionRig.tsx         - Orbit physics
│   ├── RealisticSpaceEnvironment.tsx - Space environment
│   ├── ViewerContext.tsx            - 3D context provider
│   ├── gpuCapabilities.ts           - GPU capability detection
│   ├── proceduralTextures.*         - Texture generation (5 files)
│   ├── qualityTiers.ts              - Graphics quality levels
│   ├── thermalPalette.ts            - Thermal color mapping
│   └── tuning.ts                    - 3D tuning parameters
│
├── aar/ (2 files) - After Action Review
│   ├── AfterActionReviewModal.tsx
│   └── QualificationCertificateModal.tsx
│
├── ai/ (1 file)
│   └── AICoPilotModal.tsx           - Voice AI co-pilot
│
├── campaign/ (1 file)
│   └── CampaignRunner.tsx           - Campaign execution
│
├── ccsds/ (1 file)
│   └── CCSDSPacketInspectorModal.tsx - CCSDS packet analyzer
│
├── console/ (4 files)
│   ├── OrbitGroundTrackMap.tsx      - Ground track map
│   ├── ReactionWheelChart.tsx       - RW attitude chart
│   ├── ReactionWheelSparkline.tsx   - RW sparkline
│   └── TelemetryDashboard.tsx       - Telemetry display
│
├── debrief/ (1 file)
│   └── MissionDebriefModal.tsx      - Counterfactual debrief
│
├── fdir/ (1 file)
│   └── FDIRChecklistPanel.tsx       - FDIR procedure panel
│
├── fleet/ (1 file)
│   └── ConstellationFleetView.tsx   - Fleet view
│
├── fod/ (1 file)
│   └── FlightOpsRulebookModal.tsx   - FOD procedures
│
├── instructor/ (1 file)
│   └── InstructorControlPanel.tsx   - Instructor seat controls
│
├── layout/ (7 files)
│   ├── MissionHeader.tsx            - Top header bar
│   ├── Modal.tsx                    - Base modal component
│   ├── ModalChrome.tsx              - Modal frame
│   ├── ModalLayer.tsx               - Modal stacking layer
│   ├── VoiceIOButton.tsx            - Voice I/O button
│   ├── WorkspaceGrid.tsx            - Grid layout
│   └── modalRegistry.tsx            - Modal registration system
│
├── live/ (1 file)
│   └── RealDataStreamingModal.tsx   - Live telemetry stream
│
├── mathworks/ (1 file)
│   └── SimulinkModelViewerModal.tsx - MATLAB/Simulink viewer
│
├── mcc/ (70+ files) - Mission Control Console workspace
│   ├── Alarms:
│   │   ├── AlarmHistoryModal.tsx
│   │   ├── MasterAlarmPanel.tsx
│   │   ├── alarmAnnounce.ts (.test.ts)
│   │   ├── alarmHistory.ts (.test.ts)
│   │   └── alarmLogic.ts (.test.ts)
│   │
│   ├── Consoles:
│   │   ├── CommandConsole.tsx (.test.ts)
│   │   ├── ConsoleLayout.tsx (.test.ts)
│   │   ├── ConsolePositions.ts (.test.ts)
│   │   ├── GoNoGoPoll.tsx (.test.ts)
│   │   └── flyoutFocus.ts
│   │
│   ├── Ground Track & Passes:
│   │   ├── GroundTrackWall.tsx (.test.ts)
│   │   ├── PassLutTable.tsx (.test.ts)
│   │   ├── groundWallMath.ts (.test.ts)
│   │   └── groundStationSeed.ts
│   │
│   ├── Launch Sequencer:
│   │   ├── LaunchSequencer.tsx (.test.ts)
│   │   └── launchSequence.ts (.test.ts)
│   │
│   ├── Mission Clock:
│   │   ├── missionClockFormat.ts (.test.ts)
│   │   └── MissionTimeline.tsx (.test.ts)
│   │       ├── timelineMath.ts (.test.ts)
│   │
│   ├── Panels:
│   │   ├── panelRegistry.ts
│   │   ├── panelSampling.ts (.test.ts)
│   │   └── StackedStripPanel.tsx (.test.ts)
│   │
│   ├── Strip Charts:
│   │   ├── StripChart.tsx
│   │   ├── StripAnnotationLayer.tsx (.test.ts)
│   │   ├── stripChartLapBreak.test.ts
│   │   ├── stripMath.ts (.test.ts)
│   │   └── stripPaperCache.ts
│   │
│   ├── Teletype:
│   │   ├── TeletypeWindow.tsx
│   │   ├── teletypeLog.ts (.test.ts)
│   │   ├── ttyExport.ts (.test.ts)
│   │   └── ttyExportFidelity.test.ts
│   │
│   ├── Trend Recorder:
│   │   ├── TrendRecorder.tsx
│   │   ├── TrendRecorderPanel.tsx (.test.ts)
│   │   └── trendRecorder.ts (.test.ts)
│   │
│   ├── Voice Loop:
│   │   ├── VoiceLoop.tsx (.test.ts)
│   │   └── voiceLoopLogic.ts (.test.ts)
│   │
│   ├── Window Manager (Wave 4+):
│   │   ├── WindowManagerShell.tsx (.test.tsx, .chrome.test.tsx, .focus.test.tsx)
│   │   ├── WindowFrame.tsx (.test.ts)
│   │   └── windowUiMath.ts (.test.ts)
│   │
│   └── Video Wall:
│       └── VideoWall.tsx
│
├── ml/ (1 file)
│   └── MLAnomalyMonitorModal.tsx    - ML anomaly detector
│
├── multiplayer/ (1 file)
│   └── MultiplayerRoomModal.tsx     - Room management
│
├── replay/ (1 file)
│   └── TelemetryReplayBar.tsx       - Replay scrubber
│
├── scenarios/ (1 file)
│   └── ScenarioAuthoringModal.tsx   - Scenario editor
│
├── spaceweather/ (1 file)
│   └── SpaceWeatherHUDModal.tsx     - Space weather display
│
├── theater/ (1 file)
│   └── MissionTheaterModal.tsx      - Journal playback
│
├── ui/ (2 files)
│   ├── ConsoleButton.tsx            - Button component
│   └── SeverityChip.tsx             - Severity badge
│
└── vault/ (1 file)
    └── VaultViewerModal.tsx         - Document viewer
```

#### Data Directory (/d/OrbitDeck/src/web/src/data/)
```
File count: 3 files
├── channelCatalog.ts (.test.ts)      - Telemetry channel registry
├── groundStations.ts                 - Ground station database
└── mccCoastlines.ts                  - Coastline data for maps
```

#### Hooks Directory (/d/OrbitDeck/src/web/src/hooks/)
```
File count: 6 files
├── useMissionClock.ts                - Mission clock hook
├── usePollSequencer.ts               - Poll sequencer hook
├── useSatelliteState.ts (.test.tsx)  - Satellite state hook
├── useSeatOccupancy.ts               - Seat occupancy tracking
└── useTrendRecorder.ts (.test.tsx)   - Trend recorder hook
```

#### Lib Directory (/d/OrbitDeck/src/web/src/lib/)
```
File count: 1 file
└── cn.ts                             - Class name utility (clsx wrapper)
```

#### Scenarios Library (/d/OrbitDeck/src/web/src/scenarios/)
```
File count: 6 files
├── campaignOrchestrator.ts (.test.ts) - Campaign coordination
├── faultRouting.ts (.test.ts)         - Fault injection routing
├── loader.ts (.test.ts)               - Scenario loader
├── scenarioLibrary.ts                 - Scenario definitions
└── scoring.ts                         - Performance scoring
```

#### Services Directory (/d/OrbitDeck/src/web/src/services/)
```
File count: 11 files
├── apiAuth.ts (.test.ts)              - Authentication API client
├── federatedLearningService.ts        - Federated learning client
├── liveTelemetryService.ts            - Real-time telemetry
├── mlAnomalyDetectorService.ts        - ML detector integration
├── mlInference.worker.ts              - Web Worker for ML
├── mlWorkerProtocol.ts                - Worker protocol
├── saraswatiToolUseService.ts (.test.ts) - Tool use service
├── scenarioPackService.packs.test.ts  - Pack service
├── scenarioPackService.ts             - Scenario pack API
├── socketService.ts                   - Socket.IO client
├── telemetryExport.ts                 - Telemetry export
└── voiceIOService.ts                  - Voice I/O service
```

#### Simulation Directory (/d/OrbitDeck/src/web/src/sim/)
```
File count: 7 files
├── branchSimulator.ts                 - Counterfactual simulation
├── orbitPropagator.ts                 - SGP4 propagation
├── packFlightTest.ts                  - Pack validation
├── physics.worker.ts                  - Physics worker
├── physicsEngine.ts                   - Primary physics engine
├── spacecraftModels.ts                - Spacecraft definitions
└── twinTransport.ts                   - Twin state transport
```

#### State Management (/d/OrbitDeck/src/web/src/state/)
```
File count: 10 files
├── missionClock.ts (.publish.test.ts, .test.ts) - Mission time
├── modalStore.ts                      - Modal state
├── pollSequencer.ts (.test.ts)        - Poll sequence state
├── telemetryStore.ts                  - Telemetry state
├── trendRecorder.ts (.test.ts)        - Trend recording state
├── twinStore.ts (.boot.test.ts)       - Twin state (core)
├── twinStoreHooks.ts (.test.tsx)      - Twin hooks
├── twinStore*.test.tsx               - Tests (3 files)
└── windowManager.ts (.test.ts)        - Window manager state
```

#### Types Directory (/d/OrbitDeck/src/web/src/types/)
```
File count: 4 files
├── channels.ts                        - Channel type definitions
├── console.ts                         - Console types
├── replay.ts                          - Replay types
├── satellite.js.d.ts                  - satellite.js typings
└── satellite.ts                       - Orbit types
```

#### Utilities Directory (/d/OrbitDeck/src/web/src/utils/)
```
File count: 13 files
├── audioManager.ts                    - Audio synthesis
├── groundPassPlanner.ts               - Pass planning
├── groundTrack.ts                     - Ground track calculations
├── mccTones.ts (.test.ts)             - MCC alarm tones
├── mccTrack.ts (.test.ts)             - MCC ground tracks
├── orbitalGeometry.ts                 - Orbital math
├── passLut.ts (.test.ts)              - Pass lookup table
├── sunGeometry.ts (.test.ts)          - Sun position math
├── telemetryRingBuffer.ts             - Telemetry buffering
├── toast.ts                           - Toast notifications
└── webxrManager.ts                    - WebXR abstraction
```

#### Entry Point
```
└── main.tsx                           - React app entry
```

#### Tests
```
e2e/ (13 spec files):
├── campaign-runner.spec.ts
├── fdir.spec.ts
├── launch-sequencer-e2e.spec.ts
├── mcc-keyboard.spec.ts
├── mcc-view.spec.ts
├── mcc-visual-regression.spec.ts
├── mission-timeline.spec.ts
├── perf.spec.ts
├── remount-soak.spec.ts
├── scenario-authoring.spec.ts
├── strip-motion.spec.ts
├── trend-recorder.spec.ts
├── video-wall.spec.ts
├── visual-regression.spec.ts
└── wm-toggle.spec.ts

unit/ (80+ test files covering all modules)
tests/helpers/workerHarness.ts
tests/setup.ts
```

---

## LAYER 2: SERVER (/d/OrbitDeck/src/server/)

```
DIRECTORY: /d/OrbitDeck/src/server/
├── Total file count: ~70 source files (+ build artifacts)
├── Technologies: TS, JSON, TSX (bundled from web/shared)
├── Purpose: Socket.IO real-time multiplayer gateway
│
Directory Structure:
├── keys/                              - JWT signing keys (RS256)
├── src/                               - Source code
│   ├── server.ts                      - Express + Socket.IO entry
│   ├── persistence.ts                 - Redis/Postgres storage
│   ├── rateLimiter.ts                 - Rate limiting
│   └── streams/                       - Telemetry/space weather streams
│       ├── liveStreams.ts             - Live telemetry endpoints
│       └── spaceWeatherParser.ts      - SWPC feed parser
└── tests/                             - Integration/unit tests (~50 files)
    ├── authNegative.test.ts           - Auth edge cases
    ├── authorization.test.ts          - RBAC checks
    ├── commandVocabularyDepth.test.ts
    ├── federatedRounds.*.test.ts      - Federated learning (3 files)
    ├── federatedStorePersistence.test.ts
    ├── gateCodes.test.ts              - Gate code validation
    ├── hostRelay.test.ts              - Host relay mechanism
    ├── journalSigning.test.ts         - Journal chain signatures
    ├── jwt.test.ts                    - JWT handling
    ├── k6ServerHardening.test.ts      - Load/security hardening
    ├── liveStreams.test.ts            - Stream endpoints
    ├── missionJournal.test.ts         - Session journals
    ├── msw/**                         - Mock service workers
    ├── operatorCredentials.test.ts    - Operator auth
    ├── redisReadThrough.test.ts       - Redis caching
    ├── rooms.test.ts                  - Room lifecycle
    ├── scenarioPacks.test.ts          - Scenario validation
    ├── sec01OperatorIdSpoofing.test.ts - Security #1
    ├── sec08LimiterPrune.test.ts      - Security #8
    ├── socketHandlers.test.ts         - Socket event handlers
    ├── successCriteria.test.ts        - Success rubrics
    ├── telemetryRoutes.test.ts        - Telemetry API
    ├── w56JournalSigning.test.ts      - Wave 56 signing
    ├── w56JournalWal.test.ts          - WAL mode
    └── wave13RoleGates.test.ts        - Role-based gates
│
package.json dependencies:
├── Production:
│   ├── @socket.io/redis-adapter (^8.3.0)  - Redis adapter
│   ├── cors (^2.8.5)                    - CORS middleware
│   ├── csv-parse (^7.0.2)               - CSV parsing
│   ├── dotenv (^16.4.5)                 - Env vars
│   ├── express (^4.19.2)                - Web framework
│   ├── express-rate-limit (^8.6.2)      - Rate limiting
│   ├── helmet (^8.3.0)                  - Security headers
│   ├── ioredis (^5.3.2)                 - Redis client
│   ├── jsonwebtoken (^9.0.2)            - JWT handling
│   ├── pg (^8.12.0)                     - PostgreSQL client
│   ├── pino (^10.3.1)                   - Logger
│   ├── socket.io (^4.7.5)               - WebSocket server
│   ├── yaml (^2.9.0)                    - YAML parsing
│   └── zod (^4.4.3)                     - Schema validation
└── Dev:
    ├── @types/*                         - Type definitions
    ├── msw (^2.15.0)                    - Mock Service Worker
    ├── supertest (^7.2.2)               - API testing
    ├── tsx (^4.15.0)                    - TypeScript executor
    ├── vitest (^4.1.11)                 - Testing
    └── typescript (^5.4.5)              - Type checker
```

---

## LAYER 3: SHARED TYPES (/d/OrbitDeck/src/shared/)

```
DIRECTORY: /d/OrbitDeck/src/shared/
├── File count: 11 files
├── Types: TypeScript interfaces
├── Purpose: Contract definitions between web and server
│
Files:
├── aarCanonicalization.ts             - AAR normalization
├── commandVocabulary.ts               - Flight command registry
├── commandVocabularyValidation.ts     - Command validation rules
├── faultNames.ts                      - Standardized fault names
├── federatedRounds.ts                 - FL round contracts
├── fodThresholds.ts                   - FOD threshold definitions
├── missionJournal.ts                  - Journal schema
├── roomEvents.ts                      - Socket event contracts
├── scenarioSchema.ts                  - Scenario DSL schema
├── successCriteria.ts                 - Success rubrics
└── successCriteriaWiring.ts           - Rubric wiring
```

---

## LAYER 3: DIGITAL TWIN ENGINE

### C++ Twin Library (/d/OrbitDeck/src/models/twin/)
```
DIRECTORY: /d/OrbitDeck/src/models/twin/
├── File count: 5 files
├── Languages: C++, CMake
├── Purpose: Reference C++ digital twin implementation
│
Files:
├── CMakeLists.txt                     - Build configuration
├── README.md                          - Documentation
├── orbitdeck_twin_model.cpp           - Core implementation
├── orbitdeck_twin_model.h             - Header with extern "C" API
└── verify_twin.cpp                    - Verification harness
│
Note: JS↔C++ numerical parity NOT established (ARCH-02).
      JS physics engine is primary runtime.
```

### ML Models (/d/OrbitDeck/src/models/ml/)
```
DIRECTORY: /d/OrbitDeck/src/models/ml/
├── File count: 12 files
├── Types: Python scripts, ONNX models, joblib pickles
├── Purpose: Trained Isolation Forest anomaly detectors
│
Training Scripts:
├── convert_esaadb.py                  - ESA ADB dataset converter
└── train_on_real_data.py              - Training script
│
ONNX Models (deployed to web):
├── onnx/detector_adcs.onnx            - ADCS anomaly detector
├── onnx/detector_power_eps.onnx       - EPS power anomaly detector
├── onnx/detector_sensor_solar.onnx    - Solar sensor anomaly detector
└── onnx/detector_thermal.onnx         - Thermal anomaly detector
│
Joblib Models (Python training):
├── detector_adcs.joblib
├── detector_power_eps.joblib
├── detector_sensor_solar.joblib
└── detector_thermal.joblib
│
Config:
└── mlMetadataHonesty.ts               - Model metadata validation
```

---

## SCENARIOS AND CAMPAIGNS

### Individual Scenarios (/d/OrbitDesk/src/scenarios/)
```
DIRECTORY: /d/OrbitDeck/src/scenarios/
├── Total file count: 4 YAML files
├── Categories by subsystem:
│
├── adcs/ (2 files) - Attitude Determination & Control
│   ├── ADCS-RW-001.yaml              - Reaction wheel fault
│   └── ADCS-ST-003.yaml              - Star tracker fault
│
├── comms/                            - (empty in current state)
├── eps/ (1 file) - Electrical Power System
│   └── EPS-BAT-002.yaml              - Battery fault
│
├── propulsion/ (1 file)
│   └── PROP-VALVE-004.yaml           - Valve fault
│
└── thermal/                          - (empty in current state)
```

### Campaigns (/d/OrbitDeck/src/campaigns/)
```
DIRECTORY: /d/OrbitDeck/src/campaigns/
├── File count: 2 files
├── Purpose: Multi-scenario campaigns with expert baselines
│
Files:
├── pslv-c59.json                     - PSLV-C59 LEOP campaign data
└── pslv-c59.yaml                     - PSLV-C59 LEOP definition
│
Note: 10-scenario Proba-3 LEOP campaign with recorded
      expert/average-operator baselines for AAR comparison.
```

---

## ADDITIONAL DIRECTORIES

### Data Directory (/d/OrbitDeck/data/)
```
DIRECTORY: /d/OrbitDeck/data/
├── File count: 2 files
├── Purpose: Global configuration and scenario packs
│
Files:
├── federated-global.json             - Federated learning config
└── scenario-packs/                   - Additional scenario packs
```

### Deploy Directory (/d/OrbitDeck/deploy/)
```
DIRECTORY: /d/OrbitDeck/deploy/
├── File count: 1 file
├── Purpose: Production deployment configuration
│
Files:
└── nginx.conf                        - nginx reverse proxy config
```

### Docker Configuration
```
Root level files:
├── Dockerfile (7.2KB)                - Multi-stage build
└── docker-compose.yml                - Compose setup (nginx + node + optional redis)
```

### Documentation (/d/OrbitDeck/docs/)
```
DIRECTORY: /d/OrbitDeck/docs/
├── File count: 6 files
├── Purpose: Architecture and operational documentation
│
Files:
├── ARCHITECTURE_REDESIGN.md          - Architecture redesign doc
├── continuous-build/health.json      - Health metrics (auto-generated)
├── continuous-build/health.log       - Health log
├── installation.md                   - Installation guide
├── open-source-licenses.md           - OSS license attributions
├── salient-features.md               - Key features summary
└── technical-stack.md                - Technology stack details
```

### Tools Directory (/d/OrbitDeck/tools/)
```
DIRECTORY: /d/OrbitDeck/tools/
├── Full exhaustive listing pending...
└── Purpose: Utility scripts and automation tools
```

### Outputs Directory (/d/OrbitDeck/outputs/)
```
DIRECTORY: /d/OrbitDeck/outputs/
├── Purpose: Generated test results and health reports
└── Contains:
    ├── health/                         - Test health reports
    └── ...                             - Other outputs
```

### Archive (_archive/)
```
DIRECTORY: /d/OrbitDeck/_archive/
├── Purpose: Archived content and historical data
└── Contents pending exhaustive listing...
```

### Research Directory (/d/OrbitDeck/research/)
```
DIRECTORY: /d/OrbitDeck/research/
├── Purpose: Research materials and external references
└── Contents pending exhaustive listing...
```

---

## FILE TYPE DISTRIBUTION ESTIMATE

Based on the analyzed structure:

| Type | Count | Location |
|------|-------|----------|
| `.ts` (TypeScript) | ~300 | server/, shared/, models/ml/ |
| `.tsx` (React TSX) | ~200 | web/src/components/, web/src/ |
| `.yaml` / `.yml` | ~15 | scenarios/, campaigns/, configs/ |
| `.json` | ~50 | package.json, configs, data/ |
| `.test.ts` / `.test.tsx` | ~100 | All directories contain tests |
| `.mjs` | ~2 | Build scripts |
| `.cpp` / `.h` | 2 | C++ twin library |
| `.py` | 2 | ML training scripts |
| `.onnx` | 4 | ML models |
| `.joblib` | 4 | ML models |
| `.md` | 50+ | Root docs, research, vault |
| `.log` | 200+ | Build/test logs |
| `.env*` | Variable | Environment configs |
| `*.conf` | 1 | nginx |
| `Dockerfile` | 1 | Container build |
| `docker-compose.yml` | 1 | Compose |
| `.github/workflows/*.yml` | 1 | CI/CD |

---

## MODULE DEPENDENCY MAP

### Primary Dependencies

```
web/ (Frontend)
├── depends on shared/ (type imports)
├── depends on server/ (via Socket.IO at runtime)
├── internal deps:
│   ├── App.tsx → components/*
│   ├── services/* → API calls, Socket.IO
│   ├── state/* → Zustand stores
│   ├── sim/* → Physics engine, orbit propagation
│   └── utils/* → Helper functions
│
server/ (Backend)
├── depends on shared/ (type imports)
├── depends on web/ (bundles static assets)
├── internal deps:
│   ├── server.ts → routes, socket handlers
│   ├── persistence.ts → Redis/Postgres
│   ├── streams/* → External feeds
│   └── tests/* → Integration tests
│
shared/ (Types)
└── No dependencies (pure type definitions)
```

---

## TESTING INFRASTRUCTURE

### Unit Tests (Vitest)
```
Location: **/*.test.ts, **/*.test.tsx
Framework: Vitest v4.1.11
Coverage: Thresholds (lines 68%, branches 58%)
```

### E2E Tests (Playwright)
```
Location: web/tests/e2e/*.spec.ts
Browser: Chromium
Count: 13+ spec files
```

### Mock Service Workers (MSW)
```
Location: server/tests/msw/
Purpose: API mocking for integration tests
```

---

## BUILD & DEPLOYMENT ARTIFACTS

### Server Build Output (/d/OrbitDeck/src/server/dist/)
```
Contains transpiled JavaScript:
├── server/
├── shared/
└── web/ (bundled static assets)
```

### Web Build Output
```
Location: web/dist/ (generated on build)
Bundler: Vite
Output: HTML, JS bundles, assets
```

---

## CONTINUOUS INTEGRATION

### GitHub Actions (.github/workflows/ci.yml)
```
Jobs run:
├── Typecheck (app + test-project)
├── Lint (oxlint)
├── Web unit tests (Vitest)
├── Server unit tests (Vitest)
├── Coverage thresholds
├── Campaign YAML compile parity (3-way)
├── Build with vault-doc copy
├── Bundle budget gates
├── Asset budgets
├── ML parity check (dataset-absent)
├── ONNX digest check
├── Docker smoke test
└── Playwright E2E
```

---

## KEY OBSERVATIONS

1. **Multi-Layer Architecture**: Clear separation between frontend (L1), backend (L2), twin engine (L3), and data/context (L4).

2. **Strong Typing**: Shared contract definitions ensure type safety between web and server.

3. **Test Coverage**: Extensive test suite with unit, integration, and E2E tests. High coverage requirements enforced.

4. **Real-Time First**: Socket.IO-based architecture enables multi-user instructor/trainee simulations.

5. **ML Integration**: ONNX Runtime deployed client-side for real-time anomaly detection.

6. **MCC Console Mode**: Comprehensive mission control interface with window management, strip charts, telemetry dashboards.

7. **Wave-Based Development**: Features developed in waves (Wave 1-7+) documented in GRAND_FLEET.md.

8. **Documentation Heavy**: Extensive Markdown docs, Obsidian knowledge base, audit trails.

9. **Determinism Emphasis**: Multiple determinism checks, checkpoint/restore, reproducible federated rounds.

10. **Security Hardening**: Multiple security tests (sec01, sec08), JWT auth, rate limiting, RBAC.

---

## NEXT STEPS FOR COMPLETE INVENTORY

To achieve 100% exhaustiveness:
1. List ALL files in tools/ directory
2. List ALL files in outputs/ directory  
3. List ALL files in _archive/ directory
4. List ALL files in research/ directory
5. Enumerate ALL nested subdirectories within each category
6. Document ALL import/export relationships
7. Create dependency graph visualization

This inventory represents a comprehensive but not yet 100% exhaustive view of the OrbitDeck codebase. The full 48,823 files include ~45,000+ from excluded node_modules/.

