---
tags: [operations, fdir, procedures, standards]
updated: 2026-08-26
---

# Flight Operations Directive (FOD) Malfunction Rulebook

> Official Subsystem Malfunction Decision Trees, Telemetry Thresholds, and Mandatory FDIR Procedures for OrbitDeck Flight Controllers.

---

## 1. ADCS Subsystem Malfunctions

### FOD-ADCS-01: Reaction Wheel High Motor Current Excursion
- **Telemetry Parameter:** `ADCS_RW_CURRENT_AMPS` (Transducer: Motor Driver H-Bridge Sensor)
- **Nominal Operating Envelope:** $0.35 - 0.45\,\text{A}$ at steady-state speed
- **Warning Threshold:** $> 0.55\,\text{A}$ for $> 3$ consecutive frames
- **Critical Emergency Threshold:** $> 0.85\,\text{A}$ OR Bearing Temperature $> 45.0^\circ\text{C}$
- **Immediate Mandatory Action:**
  1. Uplink command: `ADCS_SWITCH_WHEEL_SPARE`
  2. Command active reaction wheel to safe spin-down ($0\,\text{RPM}$)
  3. Spin up cold redundant wheel RW-4 to target momentum ($1800\,\text{RPM}$)
  4. Verify attitude rate damping $< 0.005^\circ/\text{s}$
- **Consequence of Delay:** Bearing seizure induces momentum transfer to satellite bus, causing body tumble $> 0.5^\circ/\text{s}$ and loss of Earth nadir lock.

---

### FOD-ADCS-02: Star Tracker Optical Pattern Lock Loss
- **Telemetry Parameter:** `ST_TRACKED_STARS`, `ST_QUATERNION_VALID_FLAG`
- **Nominal Operating Envelope:** $\ge 12$ stars tracked; valid quaternion residual $< 0.01^\circ$
- **Critical Threshold:** Tracked stars $< 3$ OR `Quaternion_Valid == FALSE` for $> 3$ seconds
- **Immediate Mandatory Action:**
  1. Designate Star Tracker #2 as primary navigation source: `ADCS_SWITCH_SECONDARY_STAR_TRACKER`
  2. Issue FPGA warm reboot to ST-1: `ADCS_RESET_STAR_TRACKER(trackerId=1)`
  3. Verify star pattern matching restored ($> 14$ stars)
- **Consequence of Delay:** Attitude control Kalman filter diverges on open-loop noise, causing antenna mispointing and Loss of Signal (LOS).

---

## 2. EPS Subsystem Malfunctions

### FOD-EPS-01: Li-Ion Battery Cell Exothermic Runaway
- **Telemetry Parameter:** `BAT_CELL_TEMP_C`, `BAT_CELL_VOLTAGE_V`
- **Nominal Operating Envelope:** $15.0 - 25.0^\circ\text{C}$; $3.80 - 4.15\,\text{V}$ per cell
- **Emergency Threshold:** Cell temperature $> 45.0^\circ\text{C}$ AND Voltage $< 3.20\,\text{V}$
- **Immediate Mandatory Action:**
  1. Uplink PDU solid-state relay bypass: `EPS_ISOLATE_BATTERY_CELL(cellId=2)`
  2. Command emergency load shedding: `EPS_ENABLE_EMERGENCY_SHEDDING`
  3. De-power non-essential optical/SAR payload
  4. Verify 28V regulated bus stabilizes $> 26.5\,\text{V}$
- **Consequence of Delay:** Exothermic thermal runaway propagates to adjacent cells, causing irreversible battery pack explosion and total vehicle loss.

---

### FOD-EPS-02: 28V Regulated Bus Undervoltage
- **Telemetry Parameter:** `BUS_VOLTAGE_V`
- **Nominal Operating Envelope:** $28.0 \pm 0.5\,\text{V}$
- **Critical Threshold:** $V_{\text{bus}} < 24.5\,\text{V}$ for $> 1.5$ seconds
- **Immediate Mandatory Action:**
  1. Uplink: `EPS_ENABLE_EMERGENCY_SHEDDING`
  2. Place On-Board Computer in Low-Power Safe Hold
- **Consequence of Delay:** Power-On-Reset (POR) brownout loop causing loss of attitude control and thermal battery freezing in eclipse.

---

## 3. Propulsion Subsystem Malfunctions

### FOD-PROP-01: RCS Cold-Gas Manifold Overpressure
- **Telemetry Parameter:** `PROP_TANK_PRESSURE_BAR`
- **Nominal Operating Envelope:** $14.0 - 18.0\,\text{Bar}$
- **Warning Threshold:** $> 21.0\,\text{Bar}$
- **Immediate Mandatory Action:**
  1. Uplink manifold pneumatic purge: `PROPULSION_PURGE_VALVE`
  2. Vent excess propellant through secondary thruster nozzle
  3. Verify pressure settles between $15.0$ and $17.5\,\text{Bar}$
- **Consequence of Delay:** Mechanical relief burst causing uncommanded delta-V trajectory perturbation and uncontrolled spin.
