---
tags: [spaceweather, radiation, saa, solar-flux, goes]
updated: 2026-08-26
---

# Space Weather & SAA Radiation Environment

> Orbital Radiation Hazards, Solar Flare Dynamics, and South Atlantic Anomaly (SAA) Intercept Modeling in OrbitDeck.

---

## 1. Space Weather Parameters & Hazards

| Parameter | Unit / Scale | Nominal | Storm Condition | Spacecraft Operational Impact |
|---|---|---|---|---|
| **Solar X-Ray Flux** | Class (A, B, C, M, X); $\text{W/m}^2$ | A to B ($< 10^{-6}\,\text{W/m}^2$) | M to X ($> 10^{-4}\,\text{W/m}^2$) | High-frequency RF communication fadeout; upper atmosphere thermal expansion increasing LEO drag. |
| **Planetary Kp Index** | 0.0 to 9.0 | $0.0 - 2.5$ | $\ge 5.0$ (G1–G5 Storms) | Geomagnetic field perturbations inducing current in magnetorquers; ionospheric scintillation. |
| **Solar Wind Velocity** | $\text{km/s}$ | $300 - 450\,\text{km/s}$ | $> 700\,\text{km/s}$ | Magnetopause compression; electrostatic charging on satellite chassis. |
| **Proton Flux** | $\text{pfu}$ ($\text{p/cm}^2\cdot\text{s}\cdot\text{sr}$) | $< 1.0\,\text{pfu}$ | $\ge 10\,\text{pfu}$ (S1–S5 Radiation Storms) | Solar cell degradation; star tracker optic sensor blinding; Single-Event Upsets (SEU). |

---

## 2. South Atlantic Anomaly (SAA) Boundary Modeling

### 2.1 Geographic Boundary
The South Atlantic Anomaly is an asymmetry in Earth's geomagnetic field where the inner Van Allen radiation belt dips to altitudes of $200 - 500\,\text{km}$.
- **Latitude Span:** $0^\circ\text{S} \text{ to } 50^\circ\text{S}$
- **Longitude Span:** $90^\circ\text{W} (270^\circ) \text{ to } 40^\circ\text{E}$

### 2.2 SAA Operational Protocol
When OrbitDeck detects the sub-satellite point crossing the SAA boundary:
1. **SEU Probability Flag:** Automatically switches from `NOMINAL` to `ELEVATED` / `CRITICAL`.
2. **Optical Sensor Protection:** Hyperspectral / OptoSAR cameras are commanded into low-gain protect mode to avoid sensor pixel latch-up.
3. **Star Tracker SEU Filter:** ADCS Kalman filter increases sensor noise variance parameter $\mathbf{R}$ to reject single-event radiation transients.
4. **HUD Notification:** Flashing radiation boundary intercept banner lights up in the **Space Weather HUD**.

---

## 3. Atmospheric Density Model
OrbitDeck integrates the **Jacchia-Bowman 2008 / NRLMSISE-00** thermospheric density model:
$$\rho_{\text{atm}} = \rho_0(h) \cdot \left[1 + \beta \cdot (F_{10.7} - \bar{F}_{10.7})\right] \cdot \exp\left(-\frac{h - h_0}{H}\right)$$

Atmospheric drag force opposing orbital velocity vector $\vec{v}$:
$$\vec{F}_{\text{drag}} = -\frac{1}{2} C_D A \rho_{\text{atm}} \|\vec{v}\| \vec{v}$$
This enables real-time orbital decay and propellant station-keeping budget rehearsal.
