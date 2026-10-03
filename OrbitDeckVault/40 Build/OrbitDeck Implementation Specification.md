---
tags: [architecture, build, specification, enterprise]
updated: 2026-09-21
---

# OrbitDeck Platform Implementation Specification

> Complete technical architecture and engineering specification for the OrbitDeck browser-native 3D satellite operations rehearsal platform.

> [!warning] Written from intent, not from the tree — corrections are authoritative as of the wave named in `GRAND_FLEET.md`
> This note was authored 2026-08-26 against the **concept/build-plan target**. Several load-bearing claims do not match shipped code. The corrections below are the correction layer; the original text is kept for provenance. Verify against `GRAND_FLEET.md` (repo root) for current state — see also [[OrbitDeck — Comprehensive System Analysis, Technical Remediation & Strategic Roadmap]] and [[MCC Transformation 2026-09-18]].

| Claim in this note | Reality in code (verified 2026-09-21) |
|---|---|
| "100 Hz MATLAB/Simulink physics digital twin" | MATLAB/Simulink is **not licensed and not wired**. `TWIN_RUNTIME` defaults to `js-fallback` — the authoritative twin is the TypeScript engine `src/web/src/sim/physicsEngine.ts`. See *Twin runtime* below. |
| "Deployed via MATLAB Production Server on AWS Mumbai (ap-south-1)" | No MPS deployment exists. `src/models/twin/README.md:4` describes MPS as the path for when it is "**not yet licensed**"; `:48` says "File MathWorks Startup application **before** first customer pilot." |
| Paths `src/web/…`, `services/session/src/server.ts` | Repo root is **`src/`**, not `apps/`. Real: `src/web/src/…`, `src/server/src/server.ts`, `src/shared/*.ts`, `src/models/twin/…`. |
| "PostgreSQL (auth, user records, scoring rubrics, session metadata)" | Not the system of record. Auth is **stateless JWT** (RS256/HS256; no user table). AARs are **JSONL** (`data/aar.jsonl`), scenario packs are **YAML** (`data/scenario-packs/`) — `src/server/src/persistence.ts`. Postgres is an optional write-through hook behind `PG_URL`; Redis is the optional session store + Socket.IO adapter. Neither is required for the shipped flow. |
| §3 equations presented as implemented | Most terms are **roadmap**; see *Model fidelity* below. |
| LAYER 3 diagram (Aerospace Blockset, Simscape, 6DOF, J2, drag, SRP, magnetorquers) | Superseded by the two rows above — that layer is a target, not a running subsystem. |
| §4 table: "Digital Twin Engine … 100 Hz numerical solver" | **10 Hz**, not 100 Hz. `physics.worker.ts:69` sets `const TICK_MS = 100`, and `:186` starts `setInterval(tick, TICK_MS)`. The solver is fixed-step at 100 ms, so the whole §4 row was overstated by 10x. |
| §4 table: `src/web/src/components/3d/Satellite3DViewer.tsx` | That file does not exist. The shipped component is `Satellite3DViewerR3F.tsx` (react-three-fiber). `ls src/web/src/components/3d/` has no `Satellite3DViewer.tsx`. |

## Twin runtime

`src/models/twin/README.md` defines three `TWIN_RUNTIME` paths; only the first runs today.

| `TWIN_RUNTIME` | Backend | Status |
|---|---|---|
| `js-fallback` | `src/web/src/sim/physicsEngine.ts` (TypeScript, in-browser) | **Default and authoritative** — `src/server/.env.example:28` |
| `compiled` | `src/models/twin/orbitdeck_twin_model.cpp`, class `OrbitDeck::SatelliteTwinEngine` → `liborbitdeck_twin.so` over gRPC/ctypes, CMake + `verify_twin` gate | Builds and is CI-gated; determinism reference |
| `mps` | MathWorks Production Server, AWS Mumbai `c6i.4xlarge` | **Not licensed, not implemented** — procurement item |

`src/web/src/components/mathworks/SimulinkModelViewerModal.tsx` is an artifact **viewer**, not a solver — its presence is not evidence that Simulink executes the twin. The 27.8 MB `.wasm` in the tree is `satellite.js` (SGP4 propagation), not the twin.

## Model fidelity — what the twin actually does

Quoted from `src/models/twin/README.md:36-45` (TWN-3). Where §3 below shows an equation, this is the correction:

- **Integration:** fixed-step **explicit Euler** at 100 Hz (`dt = 0.01 s`). RK4 / ODE4: *not implemented (roadmap)*. NOTE: this describes the **C++ compiled twin** (`orbitdeck_twin_model.cpp`), per `src/models/twin/README.md:40-43`. The TypeScript engine named in §4 is a different thing — it is driven at 10 Hz with a **wall-clock** delta (`physics.worker.ts:89`: `dt = min(1, max(0, (now - lastTickWallMs)/1000))`), not a fixed `0.01 s` step.
- **§3.1 wheel torque** `T = J·dω/dt + μω + T_coulomb + T_anomaly`: *not implemented (roadmap)* — wheel speeds are set **by telecommand only** and never integrated. `I = T/Kt`: *not implemented*. What is implemented, applied each step while a wheel spins (> 10 RPM): `I = 0.38 + (μ − 0.011)·35 A`, `T = min(78, 23.5 + (μ − 0.011)·650) °C`. Measured gate: μ ramped 0.011 → 0.085 yields **2.9704 A** at ≈ 71.6 °C.
- **§3.2 battery thermal ODE** `m·Cp·dT/dt = I²R + Q_exo − hA(T⁴ − T_space⁴)`: *not implemented (roadmap)* — cell temperatures fixed at 21.6 °C; panel-power and bus-load dynamics not modeled. SoC integration *is* implemented: `soc += ((solar_power_w − V_bus·I_bus·0.4)/3600)·dt·0.5`, clamped [10, 100] %.
- **Orbit:** circular only — longitude drift `(ω_orbit − ω_earth)·dt`; latitude `asin(sin(inc)·sin(2π·t/T))`, T = 95.2 min. `J2 = 1.08263e-3` is **declared but unused**; J2 nodal precession *not implemented*; eclipse not modeled (`in_eclipse` fixed `false`).
- Constants: `MU_EARTH 398600.4418 km³/s²`, `R_EARTH 6378.137 km`.

## Built after this note was written (absent from it entirely)

`src/shared/` anti-drift contracts · host-authoritative single-writer relay (`host_state`/`host_command`/`host_release`) · ADV-02 hash-chained Mission Theater session journal · ADV-05 room-scoped federated rounds with RS256-signed receipts and an explicit non-private disclaimer · ADV-01 8-command flight vocabulary with spoken forms · unified `RateLimiter` with LRU eviction · JWT issuer/audience pinning and constant-time registration-secret compare · W45/W46 pino + request-ID + `/metrics` observability · ESA-ADB telemetry index.


---

## 1. Executive Summary
OrbitDeck delivers a high-fidelity flight simulator for satellite operators. Built on modern WebGL 2.0 (Three.js), React 19, and the Web Audio API, it drives a **browser-resident TypeScript digital twin** — `TWIN_RUNTIME=js-fallback`, `src/web/src/sim/physicsEngine.ts`, with a C++ mirror at `src/models/twin/` as the compiled determinism path and MATLAB/Simulink unlicensed and unwired — to provide deterministic anomaly response (FDIR) training, real-time binary CCSDS packet inspection, space weather radiation modeling, and automated After-Action Review (AAR) certification. Multi-console missions run through a Node/Express/Socket.IO gateway with JWT RBAC, a single-writer host relay, and a SHA-256 hash-chained session journal.

---

## 2. Multi-Layer Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│ LAYER 1: 3D Web Frontend (React + React Three Fiber + Three.js)         │
│ • Interactive Mission Control Console (telemetry strips, alarms, FDIR) │
│ • Parameterized 3D satellite model with subsystem fault shader glows    │
│ • Socket.IO client (multiplayer instructor/trainee sync)               │
│ • WebXR Device API flag (one-click entry for Meta Quest 3)              │
├─────────────────────────────────────────────────────────────────────────┤
│ LAYER 2: Session & Scenario Engine (Node.js / Express / Socket.IO)      │
│ • Instructor room management & real-time failure injection              │
│ • YAML Scenario DSL parser & state sequencer                            │
│ • After-Action Review (AAR) recorder: 10 Hz state vectors & event logs  │
│ • PostgreSQL (auth, user records, scoring rubrics, session metadata)   │
├─────────────────────────────────────────────────────────────────────────┤
│ LAYER 3: Physics Digital Twin Engine (MATLAB / Simulink)                │
│ • Aerospace Blockset (6DOF orbital dynamics, J2, atmospheric drag, SRP) │
│ • Simscape Electrical & Thermal (solar arrays, Li-ion battery, heaters) │
│ • ADCS modeling (reaction wheel friction, magnetorquers, star trackers) │
│ • Deployed via MATLAB Production Server on AWS Mumbai (ap-south-1)      │
├─────────────────────────────────────────────────────────────────────────┤
│ LAYER 4: Telemetry, Geospatial & Validation Context                    │
│ • 2D Ground Track & 3D Earth, ground station pass windows, NORAD debris │
│ • CCSDS 133.0-B-2 Space Packet Protocol binary frame de-commutator      │
│ • OPSSAT-AD offline benchmark suite for model validation                │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Subsystem Mathematical Models

> [!warning] Design target, not shipped behaviour
> Read every equation in §3 against the **Model fidelity** table above. The J2 term, RK4, the
> torque ODE, `I = T/Kt`, eclipse modelling and the §3.2 thermal ODE are all
> **not implemented (roadmap)** in either twin.

### 3.1 ADCS Reaction Wheel Friction Degradation
The reaction wheel motor torque equation incorporates both viscous friction and Coulomb friction, augmented by an exponential bearing degradation anomaly ramp:

$$T_{\text{motor}} = J_{\text{rw}} \frac{d\omega}{dt} + \mu_{\text{viscous}}\omega + T_{\text{coulomb}}\operatorname{sgn}(\omega) + T_{\text{anomaly}}(t)$$

Motor current draw is derived directly via torque constant $K_t$:
$$I_{\text{motor}} = \frac{T_{\text{motor}}}{K_t}$$

When bearing degradation occurs:
$$\mu_{\text{bearing}}(t) = \mu_0 + \alpha_{\text{degradation}} \cdot t$$
As $\mu_{\text{bearing}}$ rises from $0.011$ to $>0.080$, motor current surges from $0.38\,\text{A}$ to $>2.8\,\text{A}$, causing thermal escalation ($>70^\circ\text{C}$).

---

### 3.2 Battery Cell Exothermic Runaway (Simscape Electrical)
$$m_{\text{cell}} C_p \frac{dT_{\text{cell}}}{dt} = I_{\text{cell}}^2 R_{\text{internal}} + Q_{\text{exothermic}}(T) - h_{\text{radiation}} A_{\text{cell}} (T_{\text{cell}}^4 - T_{\text{space}}^4)$$

Where $Q_{\text{exothermic}}$ triggers an Arrhenius exponential heating profile when $T_{\text{cell}} > 45^\circ\text{C}$ unless solid-state relay bypass is commanded (`EPS_ISOLATE_BATTERY_CELL`).

---

## 4. Key Subsystem Implementation Files

| Component | Source Path | Key Responsibilities |
|---|---|---|
| **Digital Twin Engine** | `src/web/src/sim/physicsEngine.ts` | **10 Hz** numerical solver (driven by `TICK_MS = 100` in `src/web/src/sim/physics.worker.ts:69`), Keplerian/J2 orbit drift, SAA radiation boundary detection, battery electrochemical discharge. NOT 100 Hz — see the correction layer above. |
| **Spacecraft Library** | `src/web/src/sim/spacecraftModels.ts` | Bus configurations for Pixxel 16U, GalaxEye OptoSAR, Dhruva P-30, and ISRO IMS-1. |
| **Audio Synthesizer** | `src/web/src/utils/audioManager.ts` | Web Audio API procedural alarms, caution beeps, uplink chimes, and fanfare. |
| **3D Satellite Viewport** | `src/web/src/components/3d/Satellite3DViewerR3F.tsx` | WebGL 2.0 / Three.js / react-three-fiber 3D satellite model with real-time reaction wheel fault glow shaders. (There is no `Satellite3DViewer.tsx`; the R3F component is the shipped one.) |
| **Ground Track Map** | `src/web/src/components/console/OrbitGroundTrackMap.tsx` | 2D orbital sine curve, day/night eclipse shadow, sub-satellite footprint, and 5 global ground stations. |
| **Telemetry Timeline Scrubber** | `src/web/src/components/replay/TelemetryReplayBar.tsx` | 10 Hz circular buffer, speed scaling ($1\times, 2\times, 5\times$), event markers, and CSV export. |
| **CCSDS Inspector** | `src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx` | CCSDS 133.0-B-2 Space Packet Protocol de-commutator, APID filter, and raw binary hex viewer. |
| **Space Weather HUD** | `src/web/src/components/spaceweather/SpaceWeatherHUDModal.tsx` | Solar X-ray flux (GOES-18), Kp geomagnetic index, SAA radiation belt intercept alerts. |
| **Scenario Authoring Studio** | `src/web/src/components/scenarios/ScenarioAuthoringModal.tsx` | Interactive YAML DSL code editor and compiler for custom failure mode authoring. |
| **FOD Rulebook** | `src/web/src/components/fod/FlightOpsRulebookModal.tsx` | Searchable malfunction decision trees and telemetry threshold reference matrix. |
| **Qualification Certificate** | `src/web/src/components/aar/QualificationCertificateModal.tsx` | Official printable FDIR competency certificate with digital verification hashes. |
