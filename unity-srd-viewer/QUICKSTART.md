# OrbitDeck — Sony Spatial Reality Display (XR/SRD) Quickstart Guide

This guide describes how to run and represent the OrbitDeck 3D Digital Twin live on the **Sony Spatial Reality Display (ELF-SR1 / ELF-SR2)**.

---

## 1. Architecture Overview

```
 ┌─────────────────────────────────────────────────────────────┐
 │                OrbitDeck Gateway / Web Host                 │
 │   - Authoritative Physics Engine (100 Hz ODE, RK4, J2)      │
 │   - Real-time Telemetry Stream: altitude, velocity, temps   │
 │   - Anomaly & Fault Injection: RW bearing, lock loss, etc.  │
 └──────────────────────────────┬──────────────────────────────┘
                                │ socket.io v4 mirror_state (10 Hz)
                                v
 ┌─────────────────────────────────────────────────────────────┐
 │        Unity 6 SRD Viewer (Standalone Player / Editor)      │
 │   - Optical Center: (0, 0.08, 0.065) m in display volume    │
 │   - Scale: worldUnitsPerMeter = 0.055 (~30cm wingspan)      │
 │   - Subsystems: 4x Reaction Wheels, Solar Wings, S-Band Dish│
 │   - FLIR False-Color Thermal Mode (6-stop temperature ramp) │
 │   - Sony SRD Manager: Eye-tracking stereoscopic volumetric  │
 └──────────────────────────────┬──────────────────────────────┘
                                │
                                v
 ┌─────────────────────────────────────────────────────────────┐
 │       Sony Spatial Reality Display (ELF-SR1 / ELF-SR2)      │
 │   - Glasses-free 3D holographic projection                  │
 │   - Real-time eye-sensing parallax tracking                 │
 │   - True depth perception inside the holographic volume     │
 └─────────────────────────────────────────────────────────────┘
```

---

## 2. One-Click Launch

Run the launcher from PowerShell:

```powershell
cd D:\OrbitDeck\unity-srd-viewer
.\run-srd-display.ps1
```

This will:
1. Verify the OrbitDeck gateway on port 4000.
2. Spin up the 10 Hz telemetry mock-host streaming live telemetry and anomaly scripts into room `srd-demo`.
3. Launch the 3D digital twin on the Sony display.

---

## 3. Interactive Holographic Controls

While standing in front of the Sony XR display, you can interact with the digital twin using keyboard & mouse:

| Key / Input | Action |
|---|---|
| **`[V]`** or **`[Tab]`** | **Toggle View Preset**: Toggle between `WholeSatellite` (scale ~0.055, entire 30 cm wingspan fits inside volume) and `BusDetail` (scale ~0.16, zoomed in on internal reaction wheels and sensors). |
| **`[E]`** | **Toggle Subsystem Exploded View**: Smoothly displace structural panels outward by 4.5 cm to reveal internal flight avionics (OBC, PCDU, battery, wheel rotors) in full 3D stereo depth. |
| **`[T]`** | **Toggle FLIR Thermal Mode**: Real-time 6-stop false-color thermal scan across the bus and radiator surfaces. |
| **`[F]`** | **Toggle Fault Annunciators**: Toggle amber warning / red pulse highlights on anomalous components. |
| **`[C]`** | **Toggle 3D Subsystem Callouts**: Show/hide floating 3D holographic annotations (RW-2 RPM/temp, Star Tracker lock, Solar Array EPS, S-Band Dish link). |
| **`[L]`** | **Toggle Solar Illumination**: Switch between realistic orbital solar vector tracking and studio key lighting. |
| **`[G]`** | **Toggle Ground Cones**: Show/hide Earth ground station LOS cones (Bangalore, Svalbard, Wallops) and uplink beams. |
| **`[W]`** | **Toggle Space Weather & SAA**: Show/hide South Atlantic Anomaly radiation hazard zone, solar wind proton flux, and polar auroral ovals. |
| **`[B]`** | **Toggle Magnetic Torquers**: Show/hide 3-axis magnetorquer dipole moments, Earth geomagnetic B-field, and desaturation torque vector. |
| **`[P]`** | **Toggle Cinematic Presentation**: Autonomous multi-shot choreographed presentation tour for stakeholder demos. |
| **`[K]`** | **Toggle Telemetry Replay**: Freeze live stream to scrub backwards in time frame-by-frame (`[,]` / `[.]` or arrow keys). |
| **`[X]`** | **Trigger RCS Thruster Burn**: Fires a calibrated 1.5-second test burn with supersonic nozzle expansion plumes. |
| **`[O]`** | **Toggle Constellation Fleet**: Show/hide 6-satellite formation with optical inter-satellite laser (OISL) cross-links. |
| **`[Y]`** | **Toggle Stream Health Badge**: Show/hide live 10 Hz stream monitor (Hz, LIVE/DEGRADED/DROPPED, staleness) for deployment health checks. |
| **`[U]`** | **Toggle 3D Guidance Vectors**: Show/hide body axes (X:Roll, Y:Pitch, Z:Yaw) and orbital guidance vectors (Sun LOS, Nadir, Velocity vector). |
| **`[I]`** | **Toggle 3D Flight Gauges**: Show/hide left perimeter holographic flight gauges (EPS Battery SoC %, Power Net/Drain, Propellant mass/pressure, RF link SNR). |
| **`[M]`** | **Toggle Spatial Audio**: Mute/unmute procedural reaction wheel gyro whine, telemetry pings, and caution chimes. |
| **`[D]`** | **Toggle Demo Simulator Override**: Force the autonomous 10 Hz demo simulation even while the gateway is healthy; press again to return to AUTO (live when `mirror_state` is fresh, demo fallback after 2 seconds stale). |
| **`[H]`** | **Toggle Holographic HUD**: Shows/hides the 3D floating telemetry bar. |
| **`[Space]`** | **Reset Rotation**: Returns the satellite to its real-time telemetry attitude orientation. |
| **Mouse Drag / WASD** | **Free Orbit Inspection**: Rotate the satellite around azimuth and elevation to inspect from any angle in 3D. |
| **`[1]`** | **ADCS Focus / Inject**: Focuses on Reaction Wheels (in demo mode: toggles RW-2 bearing friction excursion). |
| **`[2]`** | **EPS Focus / Inject**: Focuses on Solar Arrays (in demo mode: toggles Star Tracker 1 optical lock-loss). |
| **`[3]`** | **Thermal Focus / Inject**: Focuses on Radiator (in demo mode: toggles Eclipse umbra darkness). |
| **`[4]`** | **Comms Focus / Inject**: Focuses on S-Band Dish (in demo mode: activates RW-4 backup wheel). |
| **`[0]`** | **Reset All Faults**: Clears all active anomalies and restores nominal telemetry. |

---

## 4. Hardware Calibration for Sony ELF-SR1 / ELF-SR2

1. **Hardware Connection**: Ensure the USB 3.0 cable and HDMI/DisplayPort cable from the Sony SR Display are connected. Windows Device Manager should show:
   - Cameras: `SRD Camera`
   - Monitors: `Generic Monitor (SR Display)`
2. **Display Settings**: Set the Sony display resolution to recommended:
   - ELF-SR1: **3840 × 2160 (4K)** at 100% scale.
   - ELF-SR2: **3840 × 2160 (4K)** at 100% scale.
3. **Face Tracking**: Ensure your face is positioned approximately 30–75 cm in front of the screen. The high-speed vision sensor at the top of the bezel will automatically lock onto your eyes.

---

## 5. Verification Commands

Run these to verify the twin pipeline:

```bash
# 1. Verify the COMMITTED SCENE boots, wires the real satellite, binds all 12 W104
# nodes, and survives ApplyState telemetry without throwing (batchmode smoke gate):
"D:/Unity/Editor/6000.6.5f1/Editor/Unity.exe" -batchmode -quit -nographics \
  -projectPath D:/OrbitDeck/unity-srd-viewer \
  -executeMethod OrbitDeck.SrdViewer.SceneBuilder.SrdSceneSmokeGate.Run

# 2. Run the 103-test Unity EditMode suite:
"D:/Unity/Editor/6000.6.5f1/Editor/Unity.exe" -batchmode -runTests -testPlatform EditMode \
  -projectPath D:/OrbitDeck/unity-srd-viewer

# 3. Verify SRD wire protocol client against real server (553/553 mirrors @ 10 Hz):
node tools/srd-protocol-check/harness.mjs

# 4. Verify mock-host 10 Hz telemetry stream:
node tools/srd-mock-host/self-test.mjs

# 5. Verify cross-language contracts (W104 nodes x5 copies, 19 tuning pairs, data model fields):
cd src/web && npx vitest run tests/unit/w104ContractParity.test.ts \
  tests/unit/unityTuningParity.test.ts tests/unit/dataModelFieldParity.test.ts
```
