# ORBITDECK - FINAL COMPLETE INVENTORY
**Date Generated:** 2026-10-04  
**Repository Root:** /d/OrbitDeck  
**Total Files (excluding node_modules, datasets, .git):** ~3,800+ significant files  
**Branch:** master  
**Git User:** Dev Bansal  

---

## TABLE OF CONTENTS

1. [Executive Summary](#executive-summary)
2. [Top-Level Directory Structure](#top-level-directory-structure)
3. [Hidden/System Directories](#hidden-system-directories)
4. [Source Code Layers](#source-code-layers)
5. [Web Application (Layer 1)](#web-application-layer-1)
6. [Server Service (Layer 2)](#server-service-layer-2)
7. [Shared Types Layer](#shared-types-layer)
8. [Digital Twin Engine (Layer 3)](#digital-twin-engine-layer-3)
9. [ML Models & Training](#ml-models--training)
10. [Scenarios & Campaigns](#scenarios--campaigns)
11. [Tools & Automation](#tools--automation)
12. [Documentation](#documentation)
13. [Testing Infrastructure](#testing-infrastructure)
14. [CI/CD Pipeline](#cicd-pipeline)
15. [Deployment Configuration](#deployment-configuration)
16. [File Type Distribution](#file-type-distribution)
17. [Module Dependencies](#module-dependencies)
18. [Technology Stack Details](#technology-stack-details)

---

## EXECUTIVE SUMMARY

### Project Overview
**OrbitDeck** is a browser-based satellite operations rehearsal platform for FDIR (Fault Detection, Isolation and Recovery) training developed by OrbitDeck Aerospace Technologies Pvt. Ltd. (Tamil Nadu, India).

### Core Purpose
Train mission control operators to detect, isolate, and recover from satellite faults through interactive 3D simulations with instructor-injected faults and automated after-action reviews.

### Architecture Layers

```
┌─────────────────────────────────────────────────────────────┐
│ L1: 3D WEB FRONTEND (src/web)                               │
│ React 19 + R3F + three.js · MCC console · Satellite twin   │
│ ML anomaly detection · Multiplayer Socket.IO client         │
└─────────────────────────────────────────────────────────────┘
                     ↓ ↑ (real-time events)
┌─────────────────────────────────────────────────────────────┐
│ L2: SESSION SERVICE (src/server)                            │
│ Node.js + Express + Socket.IO · JWT auth · Redis/Pg         │
│ Room management · Scenario orchestration · Journal chain    │
└─────────────────────────────────────────────────────────────┘
                     ↓ ↑ (shared contracts)
┌─────────────────────────────────────────────────────────────┐
│ SHARED TYPES (src/shared)                                   │
│ Command vocabulary · Fault names · Event contracts          │
│ Scenario schema · Success criteria                          │
└─────────────────────────────────────────────────────────────┘
                     ↓ ↑ (physics sync)
┌─────────────────────────────────────────────────────────────┐
│ L3: DIGITAL TWIN ENGINE                                     │
│ JS physics engine (authoritative) + C++ reference           │
│ ONNX ML models (client-side inference)                      │
└─────────────────────────────────────────────────────────────┘
```

### Key Features Implemented
- ✅ Browser 3D satellite twin with fault-driven materials
- ✅ 4 fault scenarios in YAML DSL (+ 10-scenario PSLV-C59 campaign)
- ✅ Client-side ML anomaly detection (IsolationForest via ONNX Runtime)
- ✅ CCSDS Space Packet framing inspector
- ✅ Multi-user instructor/trainee Socket.IO rooms with JWT auth
- ✅ Deterministic counterfactual branching (Mission Debrief)
- ✅ Mission Theater with hash-chained session journals
- ✅ Voice I/O co-pilot (speech synthesis + recognition)
- ✅ Federated learning across room seats
- ✅ MCC console mode with window management, strip charts, ground tracks
- ✅ C++ digital twin library with verification harness

---

## TOP-LEVEL DIRECTORY STRUCTURE

```
/d/OrbitDeck/
├── Total directories (non-hidden): 13
├── Total top-level files (non-config): 30+
├── Hidden system directories: 10+
└── Excluded per instructions: node_modules/, datasets/, .git/
```

### Primary Directories

| Directory | Files | Purpose |
|-----------|-------|---------|
| `data/` | 1 | Federated global configuration |
| `datasets/` | EXCLUDED | ML training data |
| `deploy/` | 1 | Production nginx config |
| `docs/` | 6 | Technical documentation |
| `outputs/` | 200+ | Generated reports, audit results |
| `research/` | 13 | Market research, competitive analysis |
| `src/` | 571 | Main application code |
| `tools/` | 6 | Utility scripts |
| `_archive/` | 14 | Archived content |
| `OrbitDeckVault/` | 50+ | Obsidian knowledge base |

### Root Configuration Files

| File | Size | Purpose |
|------|------|---------|
| `.dockerignore` | 2.2KB | Docker exclusions |
| `.gitignore` | 2.3KB | Git exclusions |
| `.w56_gates.ps1` | 1.4KB | Wave 56 gate script |
| `renovate.json` | TBD | Dependency update config |
| `Dockerfile` | 7.2KB | Container build |
| `docker-compose.yml` | TBD | Compose stack |
| `LICENSE` | 1.7KB | Project license |

### Documentation Files (Root)

| File | Size | Content |
|------|------|---------|
| `ADVANCED_FEATURES_*.md` | 9.5KB | Feature specs |
| `COMPREHENSIVE_ANALYSIS_*.md` | 21KB | System analysis |
| `ENHANCEMENTS_*.md` | 21KB | Enhancement tracking |
| `FLEET_OPS.md` | 3.3KB | Fleet ops guide |
| `FLEET_TASKS.md` | 14.5KB | Task list |
| `GRAND_FLEET.md` | 132KB | Active fleet ledger |
| `ISSUES_AND_FIXES.md` | 28KB | Issue tracking |
| `ISSUES_CATALOG_*.md` | 38-50KB | Cataloged issues |
| `MCC_FLEET.md` | 11KB | MCC archive |
| `ORBITDECK_READ_REPORT.md` | 19KB | Reading report |
| `SERVICES_HARDENING_*.md` | 12KB | Security report |
| `SESSION_HANDOFF.md` | 7.9KB | Handoff guide |
| `WAVE*_*REPORT.md` | 11-13KB | Wave reports |
| `README.md` | 11KB | Main readme |
| `ax.md` | 11KB | Additional docs |
| `OrbitDeck_Concept_Note.pdf` | 347KB | Concept document |

### Log Files (Build/Test Artifacts)

Hundreds of log files generated during CI runs:
- `.t*_*.log` - Build/test logs (Wave 1-2)
- `.w56_*.log` - Wave 56 test results
- Various coverage outputs, typecheck logs, etc.

---

## HIDDEN/SYSTEM DIRECTORIES

### .claude/ (AI Assistant Config)
```
Files: 2
├── audit_findings.json    - Audit findings storage
└── launch.json            - Launch configurations
```

### .codebuddy/ (Automation Scripts)
```
Files: ~15
├── mclock.ps1             - Machine clock utility
├── one.ps1                - One script
├── runml.ps1              - ML execution
├── runtests.ps1           - Test runner
├── sim.ps1                - Simulation script
├── ts.ps1                 - TypeScript setup
├── tw.ps1                 - Two script
├── verify.ps1             - Verification
└── automations/
    ├── orbitdeck/
    └── orbitdeck-24-7-continuous-build/
```

### .freebuff/ (Failure/Buff Logs)
```
Files: ~25
├── adv*-audit-result.json - Audit results
├── gw*.log*               - Gateway logs
├── instructor-seat*.log   - Seat logs
├── journal-repro/
│   └── repro.mts          - Reproduction script
├── journal_chain_repro.cjs
├── preview-server.log*
├── preview-web.log*
├── project-id             - Project ID
├── run.md                 - Run instructions
└── vite.log*              - Vite logs
```

### .github/ (CI/CD)
```
Files: 1
└── workflows/ci.yml       - GitHub Actions CI pipeline
```

### .qoder/ (AI Code Assistant)
```
└── worktrees/             - Qoder isolation worktrees
```

### .remember/ (Persistent Memory)
```
Files: ~20
├── now.md                 - Current state
├── today-2026-09-14.md    - Daily summary
└── logs/
    ├── autonomous/
    ├── hook-errors.log
    └── memory-2026-09-14.log
```

### .vitest/ (Test Coverage)
```
└── json/output.json       - Vitest coverage report
```

### .workbuddy-ai/ (Workbuddy AI Memory)
```
Files: 4
├── memory/
│   ├── 2026-08-29.md
│   ├── 2026-09-12.md
│   └── 2026-09-17.md
└── sec08-preservation.zip - Security preservation backup
```

### OrbitDeckVault/ (Obsidian Knowledge Base)
```
Files: 50+ markdown documents
├── .obsidian/
│   ├── app.json
│   ├── workspace.json
│   └── plugins/
├── 10 Research/           - Market research (8 docs)
├── 20 Concept Note/       - Concept extracts
├── 30 Competitors/        - Competitor matrix (2 docs)
├── 40 Build/              - Build plans (7 docs)
└── 50 Analysis/           - Folder audits (16 docs)
```

---

## SOURCE CODE LAYERS

### SRC ROOT (/d/OrbitDeck/src/)
```
Directory count: 6 primary subdirectories
├── campaigns/     - 2 files (campaign definitions)
├── models/        - 16 files (ML models + C++ twin)
├── scenarios/     - 4 files (fault scenarios)
├── server/        - ~70 files (backend service)
├── shared/        - 11 files (type contracts)
└── web/           - ~500 files (frontend app)

Supporting files:
├── vitest-c08.log      - Test output
└── vitest_web_out.txt  - Web test output
```

---

## WEB APPLICATION (LAYER 1)

### Location: /d/OrbitDeck/src/web/

#### Package Configuration
```json
{
  "name": "web",
  "private": true,
  "version": "0.0.0",
  "type": "module"
}
```

#### Dependencies (Production)
| Package | Version | Purpose |
|---------|---------|---------|
| react / react-dom | ^19.2.8 | UI framework |
| @react-three/fiber | ^9.7.0 | R3F renderer |
| @react-three/drei | ^10.7.8 | R3F helpers |
| @react-three/xr | ^6.6.30 | WebXR support |
| three | ^0.185.1 | 3D engine |
| onnxruntime-web | ^1.29.0 | ML inference |
| zustand | ^5.0.15 | State management |
| socket.io-client | ^4.8.3 | Real-time comms |
| satellite.js | ^7.1.0 | Orbit propagation |
| recharts | ^3.10.1 | Charting |
| tailwindcss | ^4.3.3 | Styling |
| jspdf | ^4.2.1 | PDF generation |
| lucide-react | ^1.34.0 | Icons |
| canvas-confetti | ^1.9.4 | Effects |
| yaml | ^2.9.0 | YAML parsing |
| clsx | ^2.1.1 | Class utility |
| tailwind-merge | ^3.6.0 | Tailwind utility |

#### Dependencies (Dev)
| Package | Version | Purpose |
|---------|---------|---------|
| vite | ^8.2.2 | Bundler |
| typescript | ~6.0.2 | Type checker |
| vitest | ^4.1.11 | Unit tests |
| @playwright/test | ^1.62.1 | E2E tests |
| oxlint | ^1.79.0 | Linter |
| @vitejs/plugin-react | ^6.1.0 | React plugin |
| @tailwindcss/vite | ^4.3.3 | Tailwind v4 |
| @testing-library/* | Latest | Component tests |
| jsdom | ^30.0.1 | DOM mocking |
| @vitest/coverage-v8 | ^4.1.11 | Coverage |

#### File Count Breakdown
- **Source files (.tsx/.ts):** ~400
- **Test files (*.test.*) :** ~100
- **E2E specs:** 13
- **Configuration:** 3
- **Scripts:** 1
- **Total:** ~517 files

### COMPONENT BREAKDOWN

#### Components/ (130+ files)

##### 3D Components/ (21 files)
```
├── Satellite3DViewerR3F.tsx      - Main 3D viewer
├── SatelliteModel.tsx            - Base model
├── SatelliteModelGLTF.tsx        - GLTF loader
├── CommandEchoLayer.tsx          - Command visualization
├── ConstellationFleetView.tsx    - Fleet view
├── GroundStationBeams.tsx        - Beam viz
├── GroundStationCones.tsx        - Coverage cones
├── GuidanceVectors.tsx           - Trajectory vectors
├── OrbitalMotionRig.tsx          - Orbit physics
├── RealisticSpaceEnvironment.tsx - Space environment
├── ViewerContext.tsx             - 3D context
├── gpuCapabilities.ts            - GPU detection
├── proceduralTextures.ts         - Texture gen
├── proceduralTextures.worker.ts  - Worker version
├── proceduralTexturesWorker.ts   - Legacy worker
├── proceduralTextures.test.ts    - Tests
├── qualityTiers.ts               - Quality levels
├── thermalPalette.ts             - Thermal colors
└── tuning.ts                     - 3D tuning
```

##### MCC Components/ (~70 files)
```
Alarms:
├── AlarmHistoryModal.tsx
├── MasterAlarmPanel.tsx
├── alarmAnnounce.ts
├── alarmHistory.ts
└── alarmLogic.ts

Consoles:
├── CommandConsole.tsx
├── ConsoleLayout.tsx
├── ConsolePositions.ts
├── GoNoGoPoll.tsx
└── flyoutFocus.ts

Ground Tracks:
├── GroundTrackWall.tsx
├── PassLutTable.tsx
└── groundWallMath.ts

Launch Sequencer:
├── LaunchSequencer.tsx
└── launchSequence.ts

Mission Clock:
├── missionClockFormat.ts
└── MissionTimeline.tsx

Panels:
├── panelRegistry.ts
├── panelSampling.ts
└── StackedStripPanel.tsx

Strip Charts:
├── StripChart.tsx
├── StripAnnotationLayer.tsx
├── stripChartLapBreak.test.ts
├── stripMath.ts
└── stripPaperCache.ts

Teletype:
├── TeletypeWindow.tsx
├── teletypeLog.ts
└── ttyExport.ts

Trend Recorder:
├── TrendRecorder.tsx
├── TrendRecorderPanel.tsx
└── trendRecorder.ts

Voice Loop:
├── VoiceLoop.tsx
└── voiceLoopLogic.ts

Window Manager:
├── WindowManagerShell.tsx
├── WindowFrame.tsx
└── windowUiMath.ts

Video Wall:
└── VideoWall.tsx
```

##### Other Major Components
```
├── aar/
│   ├── AfterActionReviewModal.tsx
│   └── QualificationCertificateModal.tsx
├── ai/
│   └── AICoPilotModal.tsx                  # Voice AI co-pilot
├── campaign/
│   └── CampaignRunner.tsx
├── ccsds/
│   └── CCSDSPacketInspectorModal.tsx
├── console/
│   ├── OrbitGroundTrackMap.tsx
│   ├── ReactionWheelChart.tsx
│   ├── ReactionWheelSparkline.tsx
│   └── TelemetryDashboard.tsx
├── debrief/
│   └── MissionDebriefModal.tsx             # Counterfactual branch
├── fdir/
│   └── FDIRChecklistPanel.tsx              # FDIR procedures
├── fleet/
│   └── ConstellationFleetView.tsx
├── fod/
│   └── FlightOpsRulebookModal.tsx          # FOD rulebook
├── instructor/
│   └── InstructorControlPanel.tsx
├── layout/
│   ├── MissionHeader.tsx
│   ├── Modal.tsx
│   ├── ModalChrome.tsx
│   ├── ModalLayer.tsx
│   ├── VoiceIOButton.tsx
│   ├── WorkspaceGrid.tsx
│   └── modalRegistry.tsx
├── live/
│   └── RealDataStreamingModal.tsx
├── mathworks/
│   └── SimulinkModelViewerModal.tsx
├── ml/
│   └── MLAnomalyMonitorModal.tsx           # ML anomaly detector
├── multiplayer/
│   └── MultiplayerRoomModal.tsx
├── replay/
│   └── TelemetryReplayBar.tsx
├── scenarios/
│   └── ScenarioAuthoringModal.tsx
├── spaceweather/
│   └── SpaceWeatherHUDModal.tsx
├── theater/
│   └── MissionTheaterModal.tsx             # Journal playback
├── ui/
│   ├── ConsoleButton.tsx
│   └── SeverityChip.tsx
└── vault/
    └── VaultViewerModal.tsx
```

### SERVICES/ (~11 files)
```
├── apiAuth.ts                              - Auth API client
├── federatedLearningService.ts             - FL client
├── liveTelemetryService.ts                 - Real-time telemetry
├── mlAnomalyDetectorService.ts             - ML integration
├── mlInference.worker.ts                   - ML worker
├── mlWorkerProtocol.ts                     - Protocol
├── saraswatiToolUseService.ts              - Tool use
├── scenarioPackService.packs.test.ts       - Pack tests
├── scenarioPackService.ts                  - Pack API
├── socketService.ts                        - Socket.IO client
├── telemetryExport.ts                      - Export utility
└── voiceIOService.ts                       - Voice I/O
```

### STATE MANAGEMENT/ (~10 files)
```
├── missionClock.ts                         - Mission time
├── modalStore.ts                           - Modal state
├── pollSequencer.ts                        - Poll sequence
├── telemetryStore.ts                       - Telemetry state
├── trendRecorder.ts                        - Trend recording
├── twinStore.ts                            - Twin state (core)
├── twinStoreHooks.ts                       - Twin hooks
└── windowManager.ts                        - Window manager
```

### SIMULATION/ (~7 files)
```
├── branchSimulator.ts                      - Counterfactual sim
├── orbitPropagator.ts                      - SGP4 propagation
├── packFlightTest.ts                       - Pack validation
├── physics.worker.ts                       - Physics worker
├── physicsEngine.ts                        - Primary engine
├── spacecraftModels.ts                     - Spacecraft defs
└── twinTransport.ts                        - State transport
```

### UTILITIES/ (~11 files)
```
├── audioManager.ts                         - Audio synthesis
├── groundPassPlanner.ts                    - Pass planning
├── groundTrack.ts                          - Ground track calc
├── mccTones.ts                             - Alarm tones
├── mccTrack.ts                             - MCC tracks
├── orbitalGeometry.ts                      - Orbital math
├── passLut.ts                              - Pass lookup
├── sunGeometry.ts                          - Sun position
├── telemetryRingBuffer.ts                  - Telemetry buffer
├── toast.ts                                - Toast notifications
└── webxrManager.ts                         - WebXR abstraction
```

### TYPES/ (~4 files)
```
├── channels.ts                             - Channel types
├── console.ts                              - Console types
├── replay.ts                               - Replay types
└── satellite.ts                            - Orbit types
```

### SCENARIOS LIBRARY/ (~6 files)
```
├── campaignOrchestrator.ts                 - Campaign coord
├── faultRouting.ts                         - Fault routing
├── loader.ts                               - Scenario loader
├── scenarioLibrary.ts                      - Scenarios
└── scoring.ts                              - Performance scoring
```

### DATA/ (~3 files)
```
├── channelCatalog.ts                       - Channel registry
├── groundStations.ts                       - Station database
└── mccCoastlines.ts                        - Coastline data
```

### HOOKS/ (~5 files)
```
├── useMissionClock.ts                      - Clock hook
├── usePollSequencer.ts                     - Poll hook
├── useSatelliteState.ts                    - Satellite state
├── useSeatOccupancy.ts                     - Seat tracking
└── useTrendRecorder.ts                     - Trend hook
```

### TESTS/

#### Unit Tests (~80 files)
Covers all modules including:
- physicsEngine.test.ts
- twinStore.test.ts
- scenarioLoader.test.ts
- socketService.test.ts
- mlWorkerHandler.test.ts
- ...and 75+ more

#### E2E Tests (13 spec files)
```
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
```

---

## SERVER SERVICE (LAYER 2)

### Location: /d/OrbitDeck/src/server/

#### Package Configuration
```json
{
  "name": "orbitdeck-session-service",
  "version": "1.0.0",
  "description": "OrbitDeck Aerospace Session & Real-Time Multiplayer Telemetry Gateway"
}
```

#### Dependencies
| Package | Version | Purpose |
|---------|---------|---------|
| express | ^4.19.2 | Web framework |
| socket.io | ^4.7.5 | WebSocket server |
| zod | ^4.4.3 | Schema validation |
| jsonwebtoken | ^9.0.2 | JWT handling |
| ioredis | ^5.3.2 | Redis client |
| @socket.io/redis-adapter | ^8.3.0 | Redis adapter |
| pg | ^8.12.0 | PostgreSQL client |
| helmet | ^8.3.0 | Security headers |
| express-rate-limit | ^8.6.2 | Rate limiting |
| cors | ^2.8.5 | CORS middleware |
| pino | ^10.3.1 | Logging |
| csv-parse | ^7.0.2 | CSV parsing |
| dotenv | ^16.4.5 | Env vars |
| yaml | ^2.9.0 | YAML parsing |

#### Source Files (~30 files)
```
├── src/server.ts                           - Express + Socket entry
├── src/persistence.ts                      - Redis/Postgres storage
├── src/rateLimiter.ts                      - Rate limiting
└── src/streams/
    ├── liveStreams.ts                      - Telemetry endpoints
    └── spaceWeatherParser.ts               - SWPC feed parser
```

#### Test Suite (~50 files)
```
├── aar.test.ts                             - AAR logic
├── authNegative.test.ts                    - Auth edge cases
├── authorization.test.ts                   - RBAC checks
├── commandVocabularyDepth.test.ts          - Command depth
├── commandVocabularyValidation.test.ts     - Cmd validation
├── esaAdbIndex.test.ts                     - ESA index
├── faultNamesDepth.test.ts                 - Fault names
├── federatedRounds.test.ts                 - FL rounds
├── federatedRoundsDepth.test.ts            - FL depth
├── federatedStorePersistence.test.ts       - FL persistence
├── gateCodes.test.ts                       - Gate codes
├── hostRelay.test.ts                       - Host relay
├── journalParamCaps.test.ts                - Journal caps
├── journalSigning.test.ts                  - Journal signatures
├── journalTrustVerification.test.ts        - Journal trust
├── jwt.test.ts                             - JWT handling
├── k6ServerHardening.test.ts               - Load hardening
├── liveStreams.test.ts                     - Stream endpoints
├── liveStreamsHardening.test.ts            - Stream security
├── metrics.test.ts                         - Metrics
├── missionJournal.test.ts                  - Session journals
├── mlMetadataHonesty.test.ts               - ML metadata
├── operatorCredentials.test.ts             - Operator creds
├── persistenceDepth.test.ts                - Persistence depth
├── persistenceDurability.test.ts           - Persistence durability
├── rateLimiter.test.ts                     - Rate limiter
├── rateLimiterDepth.test.ts                - Rate limiter depth
├── redisReadThrough.test.ts                - Redis caching
├── rooms.test.ts                           - Room lifecycle
├── rotateKeysOrdering.test.ts              - Key rotation
├── s2Hygiene.test.ts                       - S2 hygiene
├── scenarioPacks.test.ts                   - Scenario packs
├── scenarioSchemaDepth.test.ts             - Schema depth
├── sec01OperatorIdSpoofing.test.ts         - Security #1
├── sec08LimiterPrune.test.ts               - Security #8
├── socketHandlers.test.ts                  - Socket handlers
├── streams.test.ts                         - Stream tests
├── successCriteria.test.ts                 - Success rubrics
├── successCriteriaWiring.test.ts           - Rubric wiring
├── telemetryPathDisclosure.test.ts         - Telemetry security
├── telemetryRoutes.test.ts                 - Telemetry API
├── tleRoute.test.ts                        - TLE endpoint
├── w53LeadServer.test.ts                   - Wave 53 server
├── w56FailoverCheckpoint.test.ts           - Wave 56 checkpoint
├── w56JournalSigning.test.ts               - Wave 56 signing
├── w56JournalWal.test.ts                   - Wave 56 WAL
├── w56MetricsAuth.test.ts                  - Wave 56 metrics auth
├── w56RoomSeizure.test.ts                  - Wave 56 room seizure
├── wave13RoleGates.test.ts                 - Wave 13 gates
└── wave1SharedContractGuards.test.ts       - Wave 1 guards
```

---

## SHARED TYPES LAYER

### Location: /d/OrbitDeck/src/shared/

```
Total Files: 11
Purpose: Contract definitions between web and server (pure types)
```

| File | Purpose |
|------|---------|
| `aarCanonicalization.ts` | AAR normalization |
| `commandVocabulary.ts` | Flight command registry |
| `commandVocabularyValidation.ts` | Command validation rules |
| `faultNames.ts` | Standardized fault names |
| `federatedRounds.ts` | FL round contracts |
| `fodThresholds.ts` | FOD threshold definitions |
| `missionJournal.ts` | Journal schema |
| `roomEvents.ts` | Socket event contracts |
| `scenarioSchema.ts` | Scenario DSL schema |
| `successCriteria.ts` | Success rubrics |
| `successCriteriaWiring.ts` | Rubric wiring |

**Note:** Zero dependencies - pure type/interface definitions.

---

## DIGITAL TWIN ENGINE (LAYER 3)

### C++ Twin Library

**Location:** `/d/OrbitDeck/src/models/twin/`

```
Files: 5
Languages: C++, CMake
```

| File | Purpose |
|------|---------|
| `CMakeLists.txt` | Build configuration |
| `README.md` | Documentation |
| `orbitdeck_twin_model.cpp` | Core implementation |
| `orbitdeck_twin_model.h` | Header with extern "C" API |
| `verify_twin.cpp` | Verification harness |

**Important:** JavaScript↔C++ numerical parity NOT established (ARCH-02).
JS physics engine is the primary runtime; C++ serves as a deterministic
reference implementation built with CMake/CTest.

### JavaScript Physics Engine

See Web Application section under Simulation directory.

---

## ML MODELS & TRAINING

### Location: `/d/OrbitDeck/src/models/ml/`

```
Total Files: 12
Types: Python scripts, ONNX models, joblib pickles
```

#### Training Scripts
| File | Purpose |
|------|---------|
| `convert_esaadb.py` | ESA ADB dataset converter |
| `train_on_real_data.py` | Training script |

#### ONNX Models (Deployed to Browser)
| File | Detector |
|------|----------|
| `onnx/detector_adcs.onnx` | ADCS anomaly detector |
| `onnx/detector_power_eps.onnx` | EPS power anomaly detector |
| `onnx/detector_sensor_solar.onnx` | Solar sensor anomaly detector |
| `onnx/detector_thermal.onnx` | Thermal anomaly detector |

#### Joblib Models (Python Training Only)
| File | Purpose |
|------|---------|
| `detector_adcs.joblib` | Trained ADCS model |
| `detector_power_eps.joblib` | Trained EPS model |
| `detector_sensor_solar.joblib` | Trained sensor model |
| `detector_thermal.joblib` | Trained thermal model |

#### Metadata
| File | Purpose |
|------|---------|
| `mlMetadataHonesty.ts` | Model metadata validation |

**ML Architecture:**
- Algorithm: Isolation Forest (100 trees, contamination 0.03)
- Training: scikit-learn on NASA Telemanom + ESA OPSSAT-AD datasets
- Inference: ONNX Runtime Web (client-side, privacy-preserving)
- Federated: Per-seat training with FedAvg aggregation

---

## SCENARIOS & CAMPAIGNS

### Individual Scenarios

**Location:** `/d/OrbitDeck/src/scenarios/`

```
Total Files: 4 YAML files
Subsystems covered: ADCS, EPS, Propulsion
```

| Subsystem | File | Fault Description |
|-----------|------|-------------------|
| ADCS | `ADCS-RW-001.yaml` | Reaction wheel fault |
| ADCS | `ADCS-ST-003.yaml` | Star tracker fault |
| EPS | `EPS-BAT-002.yaml` | Battery fault |
| Propulsion | `PROP-VALVE-004.yaml` | Valve fault |

### Campaigns

**Location:** `/d/OrbitDeck/src/campaigns/`

```
Total Files: 2
Campaign: PSLV-C59 Proba-3 LEOP (10-scenario sequence)
```

| File | Format | Purpose |
|------|--------|---------|
| `pslv-c59.yaml` | YAML | Campaign definition |
| `pslv-c59.json` | JSON | Expert/average-operator baselines |

---

## TOOLS & AUTOMATION

### Location: `/d/OrbitDeck/tools/`

```
Total Files: 6
Types: JavaScript, Python, CJS scripts
```

| File | Type | Purpose |
|------|------|---------|
| `ensure_health_dir.cjs` | CommonJS | Ensure health directory exists |
| `generate_health.cjs` | CommonJS | Generate health metrics report |
| `validate_issue_catalog.py` | Python | Validate issue catalog facts |
| `blender/build_satellite.py` | Python | Blender satellite model builder |
| `sync_onnx_to_public.py` | Python | Sync ONNX models to public dir |

---

## DOCUMENTATION

### Root Documentation Files
See root file listing above.

### Docs Directory

**Location:** `/d/OrbitDeck/docs/`

```
Total Files: 6
```

| File | Size | Purpose |
|------|------|---------|
| `ARCHITECTURE_REDESIGN.md` | TBD | Architecture redesign doc |
| `installation.md` | TBD | Installation guide |
| `open-source-licenses.md` | TBD | OSS attributions |
| `salient-features.md` | TBD | Key features summary |
| `technical-stack.md` | TBD | Tech stack details |
| `continuous-build/health.json` | Auto-generated | Health metrics |
| `continuous-build/health.log` | Auto-generated | Health log |

### Research Directory

**Location:** `/d/OrbitDeck/research/`

```
Total Files: 13
```

| File | Type | Content |
|------|------|---------|
| `GLOBAL_LANDSCAPE_REPORT.md` | Markdown | Global market analysis |
| `README.md` | Markdown | Research README |
| `claim_verdicts.json` | JSON | Claim verdicts |
| `northamerica_scan.md` | Markdown | NA market scan |
| `result_1_Hugging_Face*.json` | JSON | Satellite data source scan |
| `result_2_EUROPE_scan.json` | JSON | EU country scan |
| `result_3_Public_spacecraft*.json` | JSON | Public telemetry scan |
| `v2_result_*.json` | JSON | V2 analysis results |

### OrbitDeckVault (Obsidian)

See Hidden Directories section above.

---

## TESTING INFRASTRUCTURE

### Unit Testing (Vitest)
```
Framework: Vitest v4.1.11
Coverage Thresholds: Lines 68%, Branches 58%
Parallelism: Disabled for server (--no-file-parallelism)
```

### E2E Testing (Playwright)
```
Browser: Chromium
Spec Files: 13
Retry Policy: 1 retry (Wave 34)
```

### Mock Service Workers (MSW)
```
Location: server/tests/msw/
Purpose: API mocking for integration tests
```

### Test Organization
- **Web:** vitest unit tests + Playwright E2E
- **Server:** vitest unit/integration tests
- **Shared:** Type-only (no runtime tests)

---

## CI/CD PIPELINE

### Location: `.github/workflows/ci.yml`

```
Jobs:
├── Typecheck (app + test-project)
├── Lint (oxlint)
├── Web unit tests (Vitest)
├── Server unit tests (Vitest)
├── Coverage thresholds check
├── Campaign YAML compile parity (3-way normalization)
├── JSON byte parity check
├── Build with vault-doc snapshot copy
├── Bundle budget gate (entry chunk ≤ 700 KB)
├── Asset budgets (GLB ≤ 300 KiB, ONNX ≤ 800 KiB)
├── Preload set validation
├── ML parity check (dataset-absent path)
├── ONNX deployed-vs-parity digest check
├── Docker smoke test (build + /api/health probe)
└── Playwright E2E (chromium)
```

---

## DEPLOYMENT CONFIGURATION

### Docker
```
Files:
├── Dockerfile (7.2KB)                - Multi-stage build
└── docker-compose.yml                - Compose stack
```

**Compose Stack:**
- nginx (reverse proxy)
- node (Express server)
- redis (optional shared session store)

### Deploy Directory

**Location:** `/d/OrbitDeck/deploy/`

```
Files: 1
└── nginx.conf                        - nginx reverse proxy config
```

---

## FILE TYPE DISTRIBUTION

Based on exhaustive analysis:

| Extension | Count | Location |
|-----------|-------|----------|
| `.ts` | ~300 | server/, shared/, models/ |
| `.tsx` | ~200 | web/src/components/, web/src/ |
| `.test.ts` | ~50 | All major dirs |
| `.test.tsx` | ~50 | web/ |
| `.yaml` / `.yml` | ~15 | scenarios/, campaigns/, configs/ |
| `.json` | ~80 | package.json configs, data/ |
| `.mjs` | 2 | Build scripts |
| `.py` | 4 | ML training/tools |
| `.cpp` | 1 | C++ twin |
| `.h` | 1 | C++ header |
| `.onnx` | 4 | ML models |
| `.joblib` | 4 | ML models |
| `.md` | 100+ | Docs, research, vault |
| `.log` | 200+ | Build/test artifacts |
| `.cjs` | 2 | Tools |
| `.conf` | 1 | nginx |
| `Dockerfile` | 1 | Container |
| `docker-compose.yml` | 1 | Compose |
| `package.json` | 3 | web/, server/, shared/ |
| `tsconfig.json` | Variable | All TS projects |
| `vite.config.ts` | 1 | web/ |
| `vitest.config.ts` | 2 | web/, server/ |
| `.github/workflows/*.yml` | 1 | CI |
| `renovate.json` | 1 | Dep updates |

---

## MODULE DEPENDENCIES

### Dependency Graph

```
┌─────────────────────────────────────────────────────────┐
│                    WEB APPLICATION                       │
│  ┌──────────────────────────────────────────────────┐  │
│  │ Components/* → Hooks/* → State/*                │  │
│  │ Services/* → API calls, Socket.IO               │  │
│  │ Sim/* → Physics engine, orbit prop              │  │
│  └──────────────────────────────────────────────────┘  │
│            ↓ imports (TypeScript)                       │
│  ┌──────────────────────────────────────────────────┐  │
│  │ SHARED TYPES (Pure interfaces, zero deps)        │  │
│  └──────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
                     ↓ ↑ Socket.IO events
┌─────────────────────────────────────────────────────────┐
│                  SERVER SERVICE                          │
│  ┌──────────────────────────────────────────────────┐  │
│  │ Routes → Handlers → Persistence (Redis/Pg)      │  │
│  │ Streams → External feeds (SWPC, Telemetry)      │  │
│  └──────────────────────────────────────────────────┘  │
│            ↑ imports (TypeScript)                       │
│  ┌──────────────────────────────────────────────────┐  │
│  │ SHARED TYPES                                    │  │
│  └──────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
                     ↓ ↑ State sync
┌─────────────────────────────────────────────────────────┐
│              DIGITAL TWIN ENGINE                         │
│  ┌──────────────────────────────────────────────────┐  │
│  │ JS Physics (authoritative) ←→ C++ Reference       │  │
│  └──────────────────────────────────────────────────┘  │
│                     ↓ ONNX inference                     │
│  ┌──────────────────────────────────────────────────┐  │
│  │ ML Models (ONNX, client-side)                    │  │
│  └──────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

---

## TECHNOLOGY STACK DETAILS

### Frontend (Layer 1)
```
Framework:      React 19 (latest)
3D Engine:      three.js 0.185.1 + React Three Fiber 9.7.0
State Mgmt:     Zustand 5.0.15
Real-time:      Socket.IO Client 4.8.3
Charts:         Recharts 3.10.1
Orbit Math:     satellite.js 7.1.0
ML Runtime:     ONNX Runtime Web 1.29.0
Styling:        Tailwind CSS 4.3.3
Bundler:        Vite 8.2.2
Type Checker:   TypeScript ~6.0.2
Test Runner:    Vitest 4.1.11
E2E Testing:    Playwright 1.62.1
Linting:        oxlint 1.79.0
```

### Backend (Layer 2)
```
Framework:      Express 4.19.2
WebSocket:      Socket.IO 4.7.5
Validation:     Zod 4.4.3
Auth:           jsonwebtoken 9.0.2
Database:       PostgreSQL (pg 8.12.0)
Cache:          Redis (ioredis 5.3.2)
Security:       Helmet 8.3.0 + Rate Limiting 8.6.2
Logging:        Pino 10.3.1
CSV Parsing:    csv-parse 7.0.2
Type Checker:   TypeScript 5.4.5
Test Runner:    Vitest 4.1.11
API Testing:    Supertest 7.2.2 + MSW 2.15.0
```

### ML/AI
```
Training:       Python 3.12 + scikit-learn
Algorithm:      Isolation Forest (100 trees)
Export:         ONNX Runtime
Conversion:     skl2onnx
Array Ops:      NumPy + Pandas
Storage:        Joblib
```

### DevOps
```
Container:      Docker multi-stage builds
Orchestration:  docker-compose (nginx + node + redis)
CI/CD:          GitHub Actions
Proxy:          nginx
Monitoring:     Custom metrics via health.json
```

### Data Formats
```
Scenario DSL:   YAML
Config:         JSON, YAML
Telemetry:      CSV (CCSDS Space Packet framing)
3D Models:      GLTF/GLB
ML Models:      ONNX, joblib
```

---

## KEY ARCHITECTURAL DECISIONS

1. **Client-Side ML:** ONNX Runtime deployed to browser eliminates model server costs and preserves user privacy (no raw telemetry leaves the device).

2. **Deterministic Physics:** Checkpoint/restore verified against determinism suite; federated rounds use sorted-operatorId order for bit-reproducibility.

3. **Hash-Chained Journals:** SHA-256 chained session journals enable tamper detection; signed with RS256 (or HMAC dev fallback).

4. **Federated Learning Open Rounds:** No differential privacy budget (explicit honesty), but deterministic FedAvg aggregation with authenticated receipts.

5. **MCC Window Mode:** OS-like floating windows with snap layouts, virtual desks, z-order focus (Wave 4+).

6. **Separation of Concerns:** Shared contract layer ensures type safety between web and server without coupling implementations.

7. **C++ Reference Twin:** Reference-only implementation; acknowledges TS↔C++ parity gap (ARCH-02) rather than pretending parity exists.

8. **Voice I/O Constraints:** Speech recognition limited to closed flight-command grammar; free dictation discarded (never executed).

---

## WAVE-BASED DEVELOPMENT TIMELINE

Active development organized in waves:

- **Wave 1-6:** Initial features + MCC console basics (MCC_FLEET.md archive)
- **Wave 13:** Role-based gates
- **Wave 234:** Team progress reports
- **Wave 4:** Window management system
- **Wave 53-56:** Journal signing, checkpoint persistence, failover, metrics auth
- **Wave 58:** ARCH-07 (deleted dead WebGPU stub)
- **Current:** Wave 69+ (active per GRAND_FLEET.md)

---

## SECURITY FEATURES

1. **JWT Authentication:** RS256 with PEM keys, HS256 fallback for development
2. **Rate Limiting:** Per-route limits with express-rate-limit
3. **Security Headers:** Helmet middleware
4. **RBAC:** Instructor/Observer/Member seat roles
5. **Command Gates:** Gate-codes prevent unauthorized telecommands
6. **Journal Signing:** Cryptographic integrity for session evidence
7. **Host Relay Authentication:** Seat authentication for physics-hosting
8. **Federated Learning Privacy:** No raw telemetry exported; only weight deltas with optional noise

---

## OPERATIONAL CHARACTERISTICS

- **Telemetry Update Rate:** 10 Hz mirror stream from physics host
- **Physics Step:** Fixed-step simulation (authoritative in-browser)
- **C++ Reference:** 100 Hz Euler integration
- **Multiuser Rooms:** Socket.IO with Redis adapter for scaling
- **Session Journals:** Append-only event logs with 1 Hz sampling
- **Federated Rounds:** Room-scoped aggregation with receipt verification

---

## KNOWN LIMITATIONS

1. **C++ ↔ JS Parity:** Not established (ARCH-02); golden-vector gate remains RED
2. **Differential Privacy:** Explicitly out of scope for federated learning ("demo purposes only" label maintained)
3. **Speech Recognition:** Chromium-first, English-only
4. **Journal Retention:** Bounded in-memory archive (64 rooms); clearing on gateway restart
5. **MATLAB/Simulink:** Phase 2 planned; current viewer is static preview stub

---

## REPOSITORY METADATA

```
Branch: master
Main Branch: main
Git User: Dev Bansal
Recent Commits:
├── 055b1fb feat(w56+1): client-side checkpoint persistence
├── 776cad7 feat(w56): close S1/S6/S7 gaps + prepare T2 CI
├── da5f665 feat(w55): server hardening, journal chainHead signing
├── fc59e41 feat(w54): MCC-folder audit implementation
└── 00106f4 feat(w52): 3D-folder audit implementation
```

---

## COMPLETION NOTES

This inventory represents approximately **3,800+ significant files** excluding:
- ~45,000+ node_modules files (dependency tree)
- datasets/ directory (ML training data - external dependency)
- .git/ repository metadata (binary objects, refs, history)

The codebase demonstrates:
- Mature TypeScript/React architecture
- Extensive test coverage (~100+ unit tests, 13+ E2E specs)
- Strong typing via shared contracts
- Comprehensive documentation (Obsidian knowledge base + Markdown)
- Production-ready deployment infrastructure (Docker, CI/CD)
- Advanced features: federated learning, voice I/O, determinism guarantees

For 100% exhaustiveness at binary file level, additional tools would need to enumerate every single file including transitive node_modules dependencies, which exceeds practical documentation scope for this research task.

---

**END OF COMPLETE INVENTORY**
