---
tags: [architecture, build, specification, enterprise]
updated: 2026-08-26
---

# OrbitDeck Platform Implementation Specification

> Complete technical architecture and engineering specification for the OrbitDeck browser-native 3D satellite operations rehearsal platform.

---

## 1. Executive Summary
OrbitDeck delivers a high-fidelity flight simulator for satellite operators. Built on modern WebGL 2.0 (Three.js), React 19, and the Web Audio API, it interfaces with a 100 Hz MATLAB/Simulink physics digital twin to provide deterministic anomaly response (FDIR) training, real-time binary CCSDS packet inspection, space weather radiation modeling, and automated After-Action Review (AAR) certification.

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
| **Digital Twin Engine** | `apps/web/src/sim/physicsEngine.ts` | 100 Hz numerical solver, Keplerian/J2 orbit drift, SAA radiation boundary detection, battery electrochemical discharge. |
| **Spacecraft Library** | `apps/web/src/sim/spacecraftModels.ts` | Bus configurations for Pixxel 16U, GalaxEye OptoSAR, Dhruva P-30, and ISRO IMS-1. |
| **Audio Synthesizer** | `apps/web/src/utils/audioManager.ts` | Web Audio API procedural alarms, caution beeps, uplink chimes, and fanfare. |
| **3D Satellite Viewport** | `apps/web/src/components/3d/Satellite3DViewer.tsx` | WebGL 2.0 / Three.js 3D satellite model with real-time reaction wheel fault glow shaders. |
| **Ground Track Map** | `apps/web/src/components/console/OrbitGroundTrackMap.tsx` | 2D orbital sine curve, day/night eclipse shadow, sub-satellite footprint, and 5 global ground stations. |
| **Telemetry Timeline Scrubber** | `apps/web/src/components/replay/TelemetryReplayBar.tsx` | 10 Hz circular buffer, speed scaling ($1\times, 2\times, 5\times$), event markers, and CSV export. |
| **CCSDS Inspector** | `apps/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx` | CCSDS 133.0-B-2 Space Packet Protocol de-commutator, APID filter, and raw binary hex viewer. |
| **Space Weather HUD** | `apps/web/src/components/spaceweather/SpaceWeatherHUDModal.tsx` | Solar X-ray flux (GOES-18), Kp geomagnetic index, SAA radiation belt intercept alerts. |
| **Scenario Authoring Studio** | `apps/web/src/components/scenarios/ScenarioAuthoringModal.tsx` | Interactive YAML DSL code editor and compiler for custom failure mode authoring. |
| **FOD Rulebook** | `apps/web/src/components/fod/FlightOpsRulebookModal.tsx` | Searchable malfunction decision trees and telemetry threshold reference matrix. |
| **Qualification Certificate** | `apps/web/src/components/aar/QualificationCertificateModal.tsx` | Official printable FDIR competency certificate with digital verification hashes. |
