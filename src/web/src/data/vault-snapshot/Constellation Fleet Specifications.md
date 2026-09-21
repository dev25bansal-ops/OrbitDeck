---
tags: [constellation, fleet, spacecraft, ssa, pixxel, galaxeye, dhruva, isro]
updated: 2026-09-21
---

# Constellation & Fleet Specifications

> Parameter Sets, Orbital Characteristics, and Space Situational Awareness (SSA) Baselines for the OrbitDeck Fleet.

---

## 1. Spacecraft Fleet Matrix

| Spacecraft Name | Operator | Category / Class | Orbit Altitude | Inclination | Primary Mission & Payload | Status (as-of) |
|---|---|---|---|---|---|---|
| **Pixxel Firefly-01 (Shakuntala)** | Pixxel Space | 16U CubeSat ($24.5\,\text{kg}$) | $520\,\text{km}$ | $97.4^\circ$ SSO | 5m VNIR+SWIR Hyperspectral Earth Observation | End-of-Life — as of 2026-09-21 (see evidence below) |
| **Pixxel Firefly-02 (Anand)** | Pixxel Space | 16U CubeSat ($24.5\,\text{kg}$) | $524\,\text{km}$ | $97.4^\circ$ SSO | Commercial Agricultural & Mineral Hyperspectral Mapping | In-Orbit (Nominal) — as of 2026-08-26 |
| **GalaxEye Mission Drishti-01** | GalaxEye Space | 100kg MicroSat ($110\,\text{kg}$) | $535\,\text{km}$ | $53.0^\circ$ Mid-Inc | Co-registered Optical + X-Band SAR All-Weather Imaging | Lost Contact 2026-07-07, recovery unlikely — as of 2026-09-21 (see evidence below) |
| **Dhruva Space P-30 Pathfinder** | Dhruva Space | 100kg MicroSat ($38\,\text{kg}$) | $505\,\text{km}$ | $98.2^\circ$ SSO | Hosted Payload Services & L-Band IoT Gateway | In-Orbit (Conjunction Watch) — as of 2026-08-26 |
| **ISRO IMS-1 Sentinel** | ISRO / ISTRAC | 100kg SmallSat ($95\,\text{kg}$) | $630\,\text{km}$ | $98.0^\circ$ Polar | Multispectral Ocean & Disaster Sentinel | In-Orbit (Nominal) — as of 2026-08-26 |

**Status evidence (reconciled 2026-09-21).** The Shakuntala and Drishti rows previously read "In-Orbit" (Aug 2026 sweep). Latest recorded evidence supersedes them — [[Codebase Map — Doc Accuracy Register]] §4 (verified 2026-09-21): "*`Global Landscape Report`:136 records **Drishti having lost contact 2026-07-07** and **Shakuntala reaching end-of-life**.*" Drishti source quote ([[Global Landscape Report]] §6, India deep-dive): "*lost contact July 7, 2026* after solar/geomagnetic storm, recovery unlikely; building 2 replacements." Unchanged rows (Anand, P-30, IMS-1 Sentinel) retain their last recorded status, as of this note's last sweep (2026-08-26); the 2026-09-21 register pass found no later contradicting evidence for them.

---

## 2. Global Ground Station Network

```
┌─────────────────────────┬───────────────────┬──────────────┬───────────────┬────────────────┐
│ Ground Station Name     │ Location / Org    │ Coordinates  │ Frequency     │ Elevation Cone │
├─────────────────────────┼───────────────────┼──────────────┼───────────────┼────────────────┤
│ ISTRAC Bengaluru GS-1   │ Bengaluru, India  │ 12.97N,77.59E│ S-Band / X-Band│ 5° Horizon Con │
│ Svalbard Polar (KSAT)   │ Spitsbergen, NOR  │ 78.22N,15.63E│ X-Band / Ka-Bd│ 5° Polar Cone  │
│ Kiruna ESOC Station     │ Kiruna, Sweden    │ 67.86N,20.23E│ S-Band TM/TC  │ 5° Sub-Arctic  │
│ ISTRAC Port Blair       │ Andaman Islands   │ 11.62N,92.73E│ S-Band Relay  │ 5° Downrange   │
│ Santiago Ground Station │ Santiago, Chile   │ 33.45S,70.67W│ X-Band Downlk │ 5° South Amer. │
└─────────────────────────┴───────────────────┴──────────────┴───────────────┴────────────────┘
```

---

## 3. Autonomous Space Situational Awareness (SSA) Screening
OrbitDeck evaluates close-approach conjunction geometries in real time against NORAD Two-Line Element (TLE) ephemeris catalogs:

$$\text{Miss Distance } d_{\text{miss}} = \|\vec{r}_{\text{satellite}}(t_{\text{TCA}}) - \vec{r}_{\text{debris}}(t_{\text{TCA}})\|$$

Where Time of Closest Approach ($t_{\text{TCA}}$) generates:
- **`LOW RISK`**: $d_{\text{miss}} > 25.0\,\text{km}$
- **`MED RISK` (Watch Area)**: $1.0\,\text{km} \le d_{\text{miss}} \le 25.0\,\text{km}$ (e.g. Dhruva P-30 at $4.2\,\text{km}$)
- **`HIGH RISK` (Collision Avoidance Maneuver / COLA Required)**: $d_{\text{miss}} < 1.0\,\text{km}$
