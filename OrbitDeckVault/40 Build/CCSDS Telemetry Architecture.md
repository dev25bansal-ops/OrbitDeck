---
tags: [telemetry, ccsds, protocols, ground-segment]
updated: 2026-08-26
---

# CCSDS 133.0-B-2 Space Packet Protocol (SPP) Telemetry Architecture

> Standard Space-Ground Telemetry Transport & Frame De-commutation Implementation in OrbitDeck.

---

## 1. Overview
OrbitDeck adheres to the **Consultative Committee for Space Data Systems (CCSDS)** standards for packetized telemetry (TM) and telecommand (TC). The platform generates and parses standard binary Space Packets with Application Process Identifiers (APIDs).

---

## 2. Packet Structure (CCSDS 133.0-B-2)

```
┌──────────────────────────────────────────────┬──────────────────────────────┐
│ PACKET PRIMARY HEADER (6 Bytes / 48 Bits)    │ PACKET DATA FIELD            │
├──────────────────────┬───────────────┬───────┼───────────────┬──────────────┤
│ Packet ID (16 bits)  │ Packet Seq    │ Length│ Secondary     │ User Data    │
│ • Version (3 bits)   │ Control       │(16b)  │ Header        │ (Variable)   │
│ • Type (1 bit: TM/TC)│ • Flags (2b)  │       │ (Time Code)   │              │
│ • Sec Hdr Flag (1b)  │ • Count (14b) │       │ (6 Bytes)     │              │
│ • APID (11 bits)     │               │       │               │              │
└──────────────────────┴───────────────┴───────┴───────────────┴──────────────┘
```

---

## 3. OrbitDeck APID Allocation Table

| APID (Hex) | APID Name | Subsystem | Update Rate | Engineering Parameters Decoded |
|---|---|---|---|---|
| `0x101` | `ADCS_ATTITUDE_ESTIMATION` | ADCS | 10 Hz | Quaternions ($q_0, q_1, q_2, q_3$), Body Angular Rates ($\omega_x, \omega_y, \omega_z$), Mode |
| `0x102` | `ADCS_WHEEL_TELEMETRY` | ADCS | 10 Hz | RW 1–4 Speed (RPM), Motor Current (A), Temperature (°C), Friction Coefficient |
| `0x201` | `EPS_BUS_VOLTAGE_CURRENT` | EPS | 10 Hz | 28V Bus Voltage, Total Current Draw, Port/Stbd Solar Generation (W) |
| `0x202` | `EPS_BATTERY_CELL_MATRIX` | EPS | 5 Hz | Cells 1–4 Voltages (V), Individual Temperatures (°C), State of Charge (%) |
| `0x301` | `THERMAL_NODAL_STATUS` | Thermal | 2 Hz | OBC, Battery, Payload, RW Bay, S-Band Tx Temperatures (°C), Heater Status |
| `0x401` | `RF_DOWNLINK_BER_SNR` | Comms | 5 Hz | S-Band Tx Power (dBm), Rx Signal (dBm), SNR (dB), Bit Error Rate (BER), Doppler (Hz) |
| `0x501` | `PROPULSION_PRESSURE_RCS`| Propulsion | 5 Hz | RCS Tank Pressure (Bar), Propellant Mass Remaining (kg), Chamber Temp (°C) |

---

## 4. De-commutation & Ingestion Flow
1. **Binary Ingest:** Telemetry frames arrive via WebSocket transport from MATLAB Production Server / physics engine.
2. **Header Parsing:** Primary header (Packet ID, Sequence Count, Packet Length) is validated against CRC-16 polynomial $x^{16} + x^{12} + x^5 + 1$.
3. **Engineering Calibration:** Raw integer ADC counts are mapped to physical floating-point values via calibrated polynomial transfer functions:
   $$\text{Value}_{\text{physical}} = c_0 + c_1 \cdot \text{Count} + c_2 \cdot \text{Count}^2$$
4. **Hex Payload Inspection:** The raw binary bytes are presented in the **CCSDS Packet Inspector** modal for real-time validation by flight software engineers.
