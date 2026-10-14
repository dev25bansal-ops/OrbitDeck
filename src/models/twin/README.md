# OrbitDeck Twin — Compiled Fallback (I5)

## Purpose
Fallback when MATLAB Production Server (MPS) on AWS Mumbai is not yet licensed.

- **MPS path:** `TWIN_RUNTIME=mps` — twin runs via MathWorks Production Server
  (procurement item; see `OrbitDeckVault/20 Concept Note/Concept Note v1 Extracts.md:17`
  for instance spec, `OrbitDeckVault/40 Build/Build Plan.md:47` for cost notes).
- **Compiled path:** `TWIN_RUNTIME=compiled` — this C++ shared library (`liborbitdeck_twin.so`)
  via gRPC/ctypes.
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
```

What a **plain checkout** (default flags, `ORBITDECK_REQUIRE_TS_CPP_PARITY=ON`)
does:

- `ctest --test-dir build` — the registered command passes
  `parity_golden.txt`, so G6 is **enforced**. The file exists (committed) and
  holds the TypeScript vector, so G6 fails by **value mismatch** and ctest
  reports one red test (`verify_twin` exits 1; G1–G5 pass inside it). That is
  the intended, honest state — the build is not broken.
- `./build/verify_twin` (no argument) — with default flags the missing golden
  argument hard-fails the gate (it never silently skips) → exit 1.
- `./build/verify_twin <path to parity_golden.txt>` — the G6-enforced run:
  prints `FNV-1a c++ … vs golden … -> MISMATCH`, exit 1. ctest does exactly
  this.
- I5 gate demo — the friction-ramp readout (0.011 → 0.085 ⇒ steady-state
  `I = 2.97035 A`, `T = 71.6065 °C`, hand-derived from the model maps; see
  the G2 comment in `verify_twin.cpp`) prints under `[G2]` in every run.

The **supported green build** formally descopes the parity claim:

```bash
cmake -S . -B build -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF
cmake --build build --config Release
./build/verify_twin        # G1-G5 enforced; G6 prints FORMALLY DESCOPED; exit 0
ctest --test-dir build -LE parity
```

`-DORBITDECK_REQUIRE_TS_CPP_PARITY` (exactly as declared in CMakeLists.txt;
default ON) compiled OFF defines `ORBITDECK_DESCOPE_TS_CPP_PARITY` in the
harness, which suppresses **only** the missing-golden hard fail: passing the
golden path still enforces G6 — and still fails by mismatch — in any build,
descope or not. `ctest -LE parity` excludes the parity-labeled test; since
`verify_twin` is the only registered test, that filter runs nothing today and
exists so the exclusion stays meaningful as more tests are added. CI uses
exactly this configuration (`.github/workflows/ci.yml`, job
`verify-compiled-twin`: descope configure, direct no-arg run for G1–G5,
`ctest -LE parity`). No document may claim the twins are numerically
identical while G6 stays red. (Binary location: `build/verify_twin` on
single-config generators, `build/Release/verify_twin(.exe)` on multi-config
ones such as MSVC.)

## Verification gate (`verify_twin`, TWN-1)
Real assertions with a non-zero exit code on any violation:
1. **Nominal:** 1000 steps — every RW current < 0.50 A (measured max 0.38 A); no NaN/Inf in any orbit/ADCS/EPS field.
2. **Bearing fault:** RW-2 friction ramped at the documented rate (0.0015/s ⇒ 4934 steps at dt = 0.01 s) to terminal μ = 0.085, then held. Steady-state fault current **pinned at 2.970350 A ± 0.005** (enforced range 2.5–3.5; the pin is hand-derived from the model's current map `I = 0.38 + (μ − 0.011)·35` at the held μ = 0.085010 — see the G2 comment in `verify_twin.cpp`). Other wheels stay < 0.5 A; RW-2 temp **pinned at 71.6065 °C ± 0.1** (enforced range 70–78 °C; hand-derived from `T = min(78, 23.5 + (μ − 0.011)·650)` at the same μ).
3. **Ground track:** latitude stays within ±90° over a full 95.2-min orbit (571,200 steps), swinging to ±82.6° = asin(sin 97.4°) (FEAT-18).
4. **C++ self-determinism (G4):** two identical fault + telecommand runs inside the same
   process produce identical output vectors (FNV-1a hash match). This proves the compiled
   twin is deterministic *against itself*; it says **nothing** about TypeScript parity.
5. **Facade contracts (G5):** `reset` restores nominals; telecommand accept/reject; invalid fault wheel ids are no-ops; a deselected wheel reports 0.0 A current.
6. **Model pins (G7):** two physics claims the Model-Fidelity section now makes are pinned to the code. (a) *Wheel bearing-fault droop* — driving RW-1's μ past the 0.03 knee at the documented 0.0015/s rate drags its reported speed below the 2450 RPM setpoint by a hand-derived pinned amount (μ → 0.050 ⇒ 2450 − (0.050−0.03)·12000 = **2210 RPM**, pinned ±1 RPM), while an unfaulted control wheel holds its setpoint **exactly** (proving the droop is the fault's, not a global error); this is the assertion that was RED against the removed vacuous ODE. (b) *Cell thermal equilibrium* — at zero bus load the full nonlinear heat balance settles the cell at the 21.6 °C nominal (pinned ±1e-6 °C), the value the I5 pins depend on.
7. **TypeScript/C++ parity (G6):** the same run hashed and compared against the
   golden vector `parity_golden.txt`, which **exists (committed) and holds the
   TypeScript value** — that is the value G6 exists to check the C++ engine
   against — so the gate fails by **value MISMATCH** rather than by absence.
   The engines are not step-identical by construction (recovery-tail semantics
   after the spare switch; a seeded ±0.04 A RW-2 noise band on the TS side),
   so this gate is RED by design and `verify_twin` exits non-zero in every run
   that enforces it (the golden path is passed — ctest does this by default).
   The only supported way to build green is `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`
   (exactly as declared in CMakeLists.txt; default ON), which *formally
   descopes* the parity claim. No document may claim the twins are numerically
   identical until a real TS/C++ bit-identity exists — do not fabricate the
   vector, and do not hand-tune a hash to force a MATCH. Use `ctest -LE parity`
   to exclude the parity-labeled test while this stays red.

**Current assertion count (re-counted on the present tree, 2026-10-14):** 51
`CHECK` invocations in the harness source — G1: 5, G2: 11 (including the two
hand-derived value pins), G3: 4, G4: 3, G5: 17 (including the two null-facade
checks W64 added for the nullptr-telecommand guard), G7: 9 (the wheel-droop
and thermal-equilibrium pins added with the Item A/C rework), G6: 2. G6's two
sit in mutually exclusive branches — `CHECK(false)` for the no-golden case
(compiled out of descope builds by `#if defined(ORBITDECK_DESCOPE_TS_CPP_PARITY)`)
and `CHECK(hc == golden)` for the golden comparison — so exactly one of them
executes per run: **every run in a default build executes 50 assertions**
(enforced or no-golden), and a descope build run with no golden argument
executes 49. The prior "41" figure (2026-10-13) predated the merged RK4/thermal
items (41 → 42) and this revision's G7 block (42 → 51).

## Parity measurement status (W59/ARCH-02) — MEASURED, NOT ASSUMED

Both halves of the comparison now exist, so the gap is a measurement rather than
an assumption. **Parity is NOT established, and G6 now enforces that.**

| Engine | FNV-1a of the fixed `parity_run()` scenario |
|---|---|
| TypeScript (`physicsEngine.ts`, dt pinned to 0.01) | `d9fc6b24cd4adac0` |
| C++ (`verify_twin.cpp`, fixed 100 Hz) | `8834ee2acbb4375e` |

**† W64 caveat — CLOSED 2026-10-14 by re-measurement.** This value was
previously a 2026-10-04 measurement that predated commit b60b28b (W64), which
edited `orbitdeck_twin_model.cpp`/`.h`: a nullptr telecommand guard in
`ExecuteTelecommand` (dead code for the hashed scenario — it never passes a
null), a comment refresh, and removal of the unused `J2` constant. By
inspection that diff touches none of the formulas the `parity_run()` hash
covers, but the harness had not been re-run since.

It has now been re-run. Built with **CMake 4.2.0 + GCC 16.2.0 (MinGW-w64
UCRT)**, `MinGW Makefiles` generator, `-O2` via `CMAKE_BUILD_TYPE=Release`;
`verify_twin parity_golden.txt`. Result:

The hash changed to `8834ee2acbb4375e` after J2 nodal precession landed (node drift alters the sampled ground-track longitude). README's table reflects this re-measurement (2026-10-14, GCC 16.2.0). It does **not** change the verdict — G6 still compares against the TypeScript vector `d9fc6b24cd4adac0` and fails by value mismatch.

**Re-measured again 2026-10-14 with clang 22.1.5** (`clang++ -std=c++17 -O2
-DORBITDECK_TWIN_STATIC`, x86_64-pc-windows-msvc) after the Item A/C rework
(wheel bearing-fault droop + full nonlinear cell thermal ODE). The measured
hash is **unchanged at `8834ee2acbb4375e`** — the parity scenario's RW-2
friction only reaches 0.0185 (below the 0.03 droop knee, so no wheel speed
moves) and cell temperatures are not in the 21-double snapshot, so neither
change perturbs the hash. Two compilers, two stdlibs, the same value:
clang 22.1.5 and GCC 16.2.0 both produce `8834ee2acbb4375e`. This also
surfaced a **stale `#` comment in `parity_golden.txt`** — its C++-value line
and W64 note still read `24a84f74c1490bb3` (the pre-J2 value), contradicting
the table above. That comment is corrected to `8834ee2acbb4375e` with both
toolchains' measurements recorded (the golden's VALUE line is unchanged — it
remains the TypeScript vector).

The TS row is re-verified on every web test run by
`src/web/tests/unit/tsCppParity.test.ts`, which re-runs the same scenario and
ports this file's 64-bit FNV-1a byte-for-byte.

**Reproducing the re-measurement** (needs CMake >= 3.16 and a C++17 compiler;
the repo has no toolchain pinned, so both are prerequisites):

```bash
cmake -S . -B build -G "MinGW Makefiles" -DCMAKE_BUILD_TYPE=Release   # GCC/MinGW
cmake --build build
./build/verify_twin src/models/twin/parity_golden.txt   # G6 enforced -> MISMATCH (exit 1)
```

Note the generator flag: without it CMake picks a Visual Studio generator and
fails with `CMAKE_CXX_COMPILER not set` on a machine with MSVC absent but MinGW
present. `build/` is not in the repo's `.gitignore`, so the documented build
path leaves untracked noise — see `.gitignore` (lane/cpp-twin).

`parity_golden.txt` holds the **TypeScript** vector — that is the value G6
exists to check the C++ engine against — so `verify_twin` reports `MISMATCH`
and exits non-zero. That is the correct state, and it is enforced rather than
descoped.

### The two divergences, pinned BEFORE the comparison
1. **Spare-switch semantics.** C++ `ADCS_SWITCH_WHEEL_SPARE` writes
   `rw_frictions[1] = 0.011` and `rw_currents[1] = 0.0` in the same step. The TS
   `clearFault()` instead schedules a recovery tail — exponential toward
   nominal, τ = 2.5 s, running 10 s of mission time. Any window spanning step 250
   disagrees by construction.
2. **Noise term.** The TS engine adds a seeded ±0.04 A band to RW-2 current
   (Mulberry32 keyed to the tick cursor). This engine has no analogue — friction
   maps deterministically to current.

What the two **do** agree on is the fault model: both derive
`μ = 0.011 + elapsed·rate` capped at 0.085, asserted to 9 decimal places. The
divergence is concentrated in recovery semantics and noise, not in the physics
being modelled.

### The trap this measurement avoids
G6 compares the C++ hash against **whatever is in `parity_golden.txt`**. Writing
the C++ value there makes the gate pass trivially — the engine matching itself —
which is precisely the "hand-tune a hash to force a MATCH" the PARITY note below
forbids. That mistake was made and reverted during this work; the file now holds
the TypeScript vector, and a comment in it says why it must stay that way.

### Building and running

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
./build/Release/verify_twin src/models/twin/parity_golden.txt   # G6 enforced -> MISMATCH (exit 1)
./build/Release/verify_twin                                     # no golden argument (exit 1 with
                                                                # default flags; descope build: exit 0)
```

The first line is the G6-enforced run — the same command ctest registers, and
it fails by **value mismatch** against the committed TypeScript vector, which
is the honest state today. The second line: with the default flags the missing
golden argument is a hard fail (exit 1); in a **descope build** it prints
`parity FORMALLY DESCOPED` for G6, passes G1–G5, and exits 0. The descope
build is configured with `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF` (default ON;
see the Build section above), which is what the CI job does: it enforces G1–G5
(all provable today) and reports G6 rather than hiding it. See
`.github/workflows/ci.yml`, job `verify-compiled-twin`.

### Closing G6 — an owner decision, not a build detail
Either **(a)** reconcile the recovery semantics and stub the noise term on both
sides for the parity scenario only, or **(b)** formally descope and record that
the TS twin is authoritative while this library is reference-only.

Option (a) risks proving parity for a scenario neither engine actually runs in
production, which is a weaker claim than it looks. Option (b) matches the
evidence available today. The C++ harness earns its keep either way: G1–G5
verify the compiled engine's physics, determinism and facade contracts, and they
now run in CI where previously nothing built this library at all.

## Model Fidelity — what the twin ACTUALLY does (TWN-3)
Mirrors `orbitdeck_twin_model.cpp` (class `OrbitDeck::SatelliteTwinEngine`):
- Constants: `MU_EARTH 398600.4418 km³/s²`, `R_EARTH 6378.137 km`. W59/ISS-17 removed the unused `J2` declaration entirely — a named constant for an unimplemented term reads as a claim the code does not back. That rule now applies to every constant in the model: the wheel-droop pair `R_W_DROOP_KNEE 0.03`, `R_W_DROOP_RPM_PER_FRIC 12000` and the six `CELL_THERMAL_*` members (heat capacity, emissivity, Stefan-Boltzmann, area, internal R, environment T) are all **used by Step()**, and each one is therefore backed by the code. J2 nodal precession: **now implemented** (TWN-3 item 2, applied below).
- Integration: **fixed-step Runge-Kutta 4 (RK4)** at 100 Hz (`dt = 0.01 s`) for the battery SoC (`d_soc/dt = (solarPower - 0.4 * V_bus * I_bus)/3600 * 0.5`); the ODE is lifted into the four-stage form so any future coupling that depends on the state will be integrated instead of Euler-dropped. The cell-temperature ODE is integrated at the same 100 Hz grid with fixed-step Euler (see the EPS bullet). The orbit/attitude bookkeeping remains analytic at the same grid; a true coupled RK4 over those quantities is a later roadmap item. `orbitdeck_twin_model.cpp` names the RK4 stages explicitly (`k1`..`k4` in Step()).
- Orbit kinematics: circular orbit — longitude drift `(ω_orbit − ω_earth)·dt`; ground-track latitude `asin(sin(inc)·sin(2π·t/T))` with T = 95.2 min (FEAT-18). J2 nodal precession: **now implemented** (TWN-3 item 2) — the SSO RAAN advances at the Sun-tracking rate 0.9856 deg/day, added to the ground-track longitude term. Eclipse entry/exit: **now implemented** (TWN-3 item 3) — geometric umbra test, `in_eclipse` set during Step() (see orbitdeck_twin_model.cpp).
- ADCS: wheel speed is a **setpoint-held quantity**, not an integrated state — matching the web twin, which holds a spinning wheel at its commanded setpoint and integrates no wheel ODE (the previous "torque ODE" `T = J·dω/dt + μ·ω` was vacuous: it computed `dω/dt = (μ·ω − μ·ω)/J = 0` structurally, so an injected friction change moved speed by exactly zero; it has been removed). A degrading bearing instead **drags the reported speed below the setpoint** via the web twin's linear friction droop `speed = setpoint − max(0, μ − 0.03)·12000` (src/web/src/sim/physicsEngine.ts:1172; the seeded ±20 RPM noise term is the deliberate TS/C++ noise divergence and is omitted here). An injected friction change therefore produces a **visible, bounded** droop — at the capped terminal μ = 0.085 a 1800 RPM wheel reports 1800 − 0.055·12000 = 1320 RPM — not a snap and not an integration (pinned by gate G7). Wheel setpoints stay **commanded by telecommand** — `ADCS_SWITCH_WHEEL_SPARE` writes the RW-2 = 0 / RW-4 = 1800 RPM setpoints. Friction→current/temperature mapping `I = 0.38 + (μ − 0.011)·35 A`, `T = min(78, 23.5 + (μ − 0.011)·650 °C)` every spinning step (K7-05). Motor current: this is the **same empirical friction→current map the web twin uses** (physicsEngine.ts:1170), not a `T/Kt` derivation — the web does not derive current from a torque constant either, so there is no `I = T/Kt` to port (see the constants bullet). Droop parameters: `R_W_DROOP_KNEE = 0.03`, `R_W_DROOP_RPM_PER_FRIC = 12000` (used in Step(); see the header).
- Fault-injection contract: `orbitdeck_twin_inject_rw_bearing_fault(wheel, rate)` adds `rate·dt` to that wheel's μ each call (invalid wheel ids are ignored); friction is otherwise constant. `ADCS_SWITCH_WHEEL_SPARE` deselects RW-2 (speed 0, μ reset to 0.011, current driven to 0.0 A) and spins up RW-4 at 1800 RPM. A wheel below the 10 RPM spin threshold is **de-energized** (`I = 0.0 A`) every step, so a deselected wheel never reports a stale current.
- EPS: battery SoC integration `soc += ((solar_power_w − V_bus·I_bus·0.4)/3600)·dt·0.5`, clamped to [10, 100] %. With the TWN-2 initialization (`solar_power_w = total_current_a = 0`) the SoC is exactly conserved. - Thermal ODE: **now integrated (TWN-3 item 5) as the full nonlinear heat balance** — the `Implementation Specification.md:42` form `m·Cp·dT/dt = I²R − hA·(T⁴ − T_env⁴)` (T in kelvin, `Q_exo = 0` for a healthy cell), applied per cell at the 100 Hz grid. The cell exchanges heat with the TCS-held interior environment `T_env = 21.6 °C`, so at zero bus load (`I²R = 0`) the equilibrium is exactly the 21.6 °C nominal the I5 pins depend on — that is why the model radiates to the TCS interior rather than to deep space (a "radiate to space" variant with physically sane constants settles far below 21.6 °C and would break the pins). Constants are the named `CELL_THERMAL_*` header members (all used by Step() — no unused constant, per W59/ISS-17); the 21.6 °C equilibrium is pinned by gate G7.

For pilot, the TypeScript twin `src/web/src/sim/physicsEngine.ts` remains authoritative.
This C++ library provides **reproducible single-process determinism** (gate G4 above) —
it does **not** establish numerical parity with the TypeScript twin (see gate G6).

## License Gate
File MathWorks Startup application before first customer pilot. Keep this fallback building in CI so commercial use is never blocked.
