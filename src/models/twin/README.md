# OrbitDeck Twin — Compiled Fallback (I5)

## Purpose
Fallback when MATLAB Production Server (MPS) on AWS Mumbai (`c6i.4xlarge` per `OrbitDeckVault/40 Build/Build Plan.md:42`) is not yet licensed.

- **MPS path:** `TWIN_RUNTIME=mps` — twin runs via MathWorks Production Server (Startup Tier $3,500/yr `Concept Note §9.2 in progress`).
- **Compiled path:** `TWIN_RUNTIME=compiled` — this C++ shared library (`liborbitdeck_twin.so`) via gRPC/ctypes.
- Decision point Phase 2 per `Build Plan — Technical.md:38`.

## API / consumption (TWN-4)
All public declarations live in `orbitdeck_twin_model.h`:
- Standard-layout POD state structs `orbitdeck_orbit_state_t`, `orbitdeck_adcs_state_t`, `orbitdeck_eps_state_t` (FFI-friendly; every field has a documented nominal default).
- `extern "C"` facade: `orbitdeck_twin_init`, `orbitdeck_twin_reset`, `orbitdeck_twin_destroy`, `orbitdeck_twin_step`, `orbitdeck_twin_inject_rw_bearing_fault`, `orbitdeck_twin_execute_telecommand`, `orbitdeck_twin_get_orbit/adcs/eps`, `orbitdeck_twin_get_mission_time_s`.
- Windows export guard: building the DLL defines `ORBITDECK_TWIN_EXPORTS` → `__declspec(dllexport)`; consumers get `__declspec(dllimport)`; `ORBITDECK_TWIN_STATIC` opts out for static linking.
- The C++ class `OrbitDeck::SatelliteTwinEngine` remains available for C++ consumers of the import library.

`verify_twin` includes the header only and links the shared library (it no longer `#include`s the .cpp, which previously duplicated every definition into the test TU).

## Build

```bash
cmake -S . -B build
cmake --build build --config Release
ctest --test-dir build     # runs verify_twin (registered via enable_testing/add_test)
./build/verify_twin        # I5 gate: friction ramp 0.011 -> 0.085 => I 0.38 -> ~2.97 A (measured)
                          # NOTE: exits 1 on a clean checkout — gate G6 is RED by design
                          # (see "Verification gate" below). Not a broken build.
```

## Verification gate (`verify_twin`, TWN-1)
Real assertions with a non-zero exit code on any violation:
1. **Nominal:** 1000 steps — every RW current < 0.50 A (measured max 0.38 A); no NaN/Inf in any orbit/ADCS/EPS field.
2. **Bearing fault:** RW-2 friction ramped at the documented rate (0.0015/s ⇒ 4934 steps at dt = 0.01 s) to terminal μ = 0.085, then held. Measured fault current **2.9704 A** (gate: > 2.5 A; mapping `I = 0.38 + (μ − 0.011)·35`). Other wheels stay < 0.5 A; RW-2 temp ≈ 71.6 °C (cap 78 °C).
3. **Ground track:** latitude stays within ±90° over a full 95.2-min orbit (571,200 steps), swinging to ±82.6° = asin(sin 97.4°) (FEAT-18).
4. **C++ self-determinism (G4):** two identical fault + telecommand runs inside the same
   process produce identical output vectors (FNV-1a hash match). This proves the compiled
   twin is deterministic *against itself*; it says **nothing** about TypeScript parity.
5. **Facade contracts (G5):** `reset` restores nominals; telecommand accept/reject; invalid fault wheel ids are no-ops; a deselected wheel reports 0.0 A current.
6. **TypeScript/C++ parity (G6):** the same run hashed and compared against a golden vector
   captured from `physicsEngine.ts`. **This gate is RED by design and `verify_twin` exits
   non-zero until `parity_golden.txt` exists** — the two engines are not yet step-comparable
   (TS is a caller-supplied 10 Hz `update(dtSeconds = 0.1)` with a per-tick seeded noise
   cursor and live space-weather feeds; this engine is fixed 100 Hz, closed and offline).
   The only supported way to build green is `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`, which
   *formally descopes* the parity claim. No document may claim the twins are numerically
   identical until a golden vector has actually been captured. Do not fabricate the vector.
   Use `ctest -LE parity` to run the rest of the harness while this stays red.

## Model Fidelity — what the twin ACTUALLY does (TWN-3)
Mirrors `orbitdeck_twin_model.cpp` (class `OrbitDeck::SatelliteTwinEngine`):
- Constants: `MU_EARTH 398600.4418 km³/s²`, `R_EARTH 6378.137 km`. `J2 1.08263e-3` is declared but **unused — not implemented (roadmap)**.
- Integration: **fixed-step explicit Euler** at 100 Hz (`dt = 0.01 s`). Runge-Kutta 4 / ODE4: **not implemented (roadmap)**.
- Orbit kinematics: circular orbit — longitude drift `(ω_orbit − ω_earth)·dt`; ground-track latitude `asin(sin(inc)·sin(2π·t/T))` with T = 95.2 min (FEAT-18). J2 nodal precession: **not implemented (roadmap)**. Eclipse entry/exit: **not modeled** (`in_eclipse` fixed false).
- ADCS: wheel speeds are set **by telecommand only** (`ADCS_SWITCH_WHEEL_SPARE`) and are **never integrated** — `T = J·dω/dt + μ·ω` is **not implemented (roadmap)**. What is implemented is a friction → current/temperature mapping, applied each step when a wheel spins (> 10 RPM): `I = 0.38 + (μ − 0.011)·35 A`, `T = min(78, 23.5 + (μ − 0.011)·650 °C)`. `I = T/Kt`: **not implemented**.
- Fault-injection contract: `orbitdeck_twin_inject_rw_bearing_fault(wheel, rate)` adds `rate·dt` to that wheel's μ each call (invalid wheel ids are ignored); friction is otherwise constant. `ADCS_SWITCH_WHEEL_SPARE` deselects RW-2 (speed 0, μ reset to 0.011, current driven to 0.0 A) and spins up RW-4 at 1800 RPM. A wheel below the 10 RPM spin threshold is **de-energized** (`I = 0.0 A`) every step, so a deselected wheel never reports a stale current.
- EPS: battery SoC integration `soc += ((solar_power_w − V_bus·I_bus·0.4)/3600)·dt·0.5`, clamped to [10, 100] %. With the TWN-2 initialization (`solar_power_w = total_current_a = 0`) the SoC is exactly conserved. Thermal ODE `m·Cp·dT/dt = I²R + Q_exo − hA(T⁴ − T_space⁴)` (`Implementation Specification.md:64`): **not implemented (roadmap)** — cell temperatures are fixed at 21.6 °C. Panel-power and bus-load dynamics: **not modeled**.

For pilot, the TypeScript twin `src/web/src/sim/physicsEngine.ts` remains authoritative.
This C++ library provides **reproducible single-process determinism** (gate G4 above) —
it does **not** establish numerical parity with the TypeScript twin (see gate G6).

## License Gate
File MathWorks Startup application before first customer pilot. Keep this fallback building in CI so commercial use is never blocked.
