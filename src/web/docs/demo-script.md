# OrbitDeck 3D Viewer — 60-Second Demo Script

Walk a stakeholder through the 3D digital twin in 60 seconds. Each step is a single click.

## Steps

- **Step 1 — Default spacecraft view (0-10s):** Default camera angle shows the satellite at LVLH origin with Earth rotating beneath. The top-left header displays the spacecraft model class name and category.

- **Step 2 — ECI orbital view (10-20s):** Click the LVLH button (top-right toolbar) to toggle to ECI. The spacecraft now sweeps around a fixed Earth at the orbit radius derived from altitude. Blue orbit ring and green polyline become visible.

- **Step 3 — Trigger RW-2 fault (20-30s):** From the instructor panel (outside the 3D viewer), inject an RW-2 fault. The reaction wheel housing turns pulsing red, the RW-2 hotspot chip flashes rose in the HUD, and thermal emissive ramps up.

- **Step 4 — FLIR thermal mode (30-40s):** Click the Thermometer icon (top-right toolbar). The bus, radiator, RW-2, and OBC surfaces re-shade to the getThermalColor ramp keyed off their telemetry temperatures.

- **Step 5 — Wireframe mode (40-50s):** Click the Layers icon (top-right toolbar). The whole model switches to wireframe rendering; useful for CAD review of structural members.

- **Step 6 — Kp aurora ring (50-60s):** Wait for or trigger a high-Kp condition (Kp >= 5) from NOAA SWPC. The polar aurora ring tint intensifies and the atmosphere shell shifts colour based on Kp band.

## Closing

- Total: 60 seconds. Three demos (FLIR, wireframe, Kp aurora) require no operator action and demonstrate the live-data wiring.