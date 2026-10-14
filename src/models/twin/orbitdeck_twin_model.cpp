/**
 * OrbitDeck Aerospace Blockset Numerical Integration & Digital Twin Runtime
 * Target: C++ Standalone Shared Library (liborbitdeck_twin.so / orbitdeck_twin.dll)
 *
 * TWN-4: all shared declarations (POD state structs, extern "C" facade,
 * ORBITDECK_TWIN_API export guards, C++ class) live in orbitdeck_twin_model.h.
 * This TU contains the definitions only, so consumers link the shared library
 * instead of #including this file (which previously duplicated every
 * definition into the consumer TU — see CMakeLists.txt / verify_twin.cpp).
 *
 * TWN-3 fidelity note: the solver is a fixed-step explicit Euler integrator at
 * 100 Hz — NOT ODE4/RK4. See README "Model Fidelity" for the honest list of
 * implemented vs roadmap (not implemented) items.
 */

#include "orbitdeck_twin_model.h"

#include <algorithm> // std::min, std::max
#include <cmath>
#include <cstring> // std::strcmp
#include <type_traits>

// FFI/ABI guarantees for the extern "C" facade (TWN-4): POD, standard layout.
static_assert(std::is_standard_layout<orbitdeck_orbit_state_t>::value &&
                  std::is_trivially_copyable<orbitdeck_orbit_state_t>::value,
              "orbitdeck_orbit_state_t must stay a standard-layout POD for ctypes/FFI");
static_assert(std::is_standard_layout<orbitdeck_adcs_state_t>::value &&
                  std::is_trivially_copyable<orbitdeck_adcs_state_t>::value,
              "orbitdeck_adcs_state_t must stay a standard-layout POD for ctypes/FFI");
static_assert(std::is_standard_layout<orbitdeck_eps_state_t>::value &&
                  std::is_trivially_copyable<orbitdeck_eps_state_t>::value,
              "orbitdeck_eps_state_t must stay a standard-layout POD for ctypes/FFI");

namespace OrbitDeck {

SatelliteTwinEngine::SatelliteTwinEngine(double alt_km, double /*inc_deg*/, double dt)
    : mission_time_s(0.0), dt_s(dt) {
    // inc_deg is retained in the signature for API compatibility; Step() uses
    // the documented 97.4 deg SSO inclination constant (see FEAT-18 below).

    // TWN-2: every state field of every struct is explicitly initialized here
    // (no memset, no indeterminate values). Nominals documented per field.

    // OrbitState
    orbit.altitude_km   = alt_km;
    orbit.latitude_deg  = 12.9716;  // nominal init over Bangalore
    orbit.longitude_deg = 77.5946;
    orbit.velocity_km_s = std::sqrt(MU_EARTH / (R_EARTH + alt_km));
    orbit.in_eclipse    = false;    // eclipse entry/exit not modeled yet

    // ADCSState — explicit field init replaces the previous memset(&adcs) (TWN-2)
    adcs.roll_deg  = 0.0;
    adcs.pitch_deg = 0.0;
    adcs.yaw_deg   = 0.0;
    for (int i = 0; i < 3; ++i) {
        adcs.body_rates[i] = 0.0; // deg/s
    }
    adcs.rw_speeds[0] = 2450.0;
    adcs.rw_speeds[1] = 1800.0;
    adcs.rw_speeds[2] = 2100.0;
    adcs.rw_speeds[3] = 0.0; // Standby spare
    for (int i = 0; i < 4; ++i) {
        adcs.rw_frictions[i] = 0.011; // nominal bearing friction
        adcs.rw_currents[i]  = 0.38;  // nominal quiescent current, A
        adcs.rw_temps[i]     = 23.5;  // deg C
    }
    adcs.star_tracker_locked[0] = false;
    adcs.star_tracker_locked[1] = false;

    // EPSState
    // TWN-2: total_current_a and solar_power_w were previously NEVER
    // initialized (indeterminate) yet read in Step() — undefined behavior.
    // Documented nominals until the EPS load/panel models land: zero bus load
    // and zero panel output, so the SoC integrator starts exactly balanced.
    eps.total_current_a = 0.0;  // derived bus load current, A (no loads commanded)
    eps.solar_power_w   = 0.0;  // panel output, W (panel model not implemented)
    eps.bus_voltage_v   = 28.12;
    eps.battery_soc_pct = 91.25;
    for (int i = 0; i < 4; ++i) {
        eps.cell_voltages[i]     = 4.12;
        eps.cell_temperatures[i] = 21.6;
    }
}

// 100 Hz Numerical Integration Step — fixed-step explicit Euler
// (TWN-3: RK4/ODE4 is NOT implemented; see README "Model Fidelity").
void SatelliteTwinEngine::Step() {
    mission_time_s += dt_s;

    // 1. Orbital Kinematics with Earth Rotation.
    //    W59/ISS-17: the heading previously read "and J2 Nodal Precession"
    //    with a note that the J2 constant was "declared but not actually
    //    applied". Both are now false — the unused constant was deleted from
    //    the header, so only circular-orbit phase + Earth rotation run here.
    //    J2 nodal precession remains a roadmap item (README "Model Fidelity").
    double omega_orbit = 360.0 / (95.2 * 60.0);
    double omega_earth = 360.0 / 86400.0;
    orbit.longitude_deg = std::fmod(orbit.longitude_deg + (omega_orbit - omega_earth) * dt_s, 360.0);
    const double pi = std::acos(-1.0);
    const double inc_rad = 97.4 * pi / 180.0;
    const double orbit_phase = 2.0 * pi * mission_time_s / (95.2 * 60.0);
    orbit.latitude_deg = std::asin(std::sin(inc_rad) * std::sin(orbit_phase)) * 180.0 / pi;

    // TWN-3 roadmap item 3 (eclipse entry/exit): geometric umbra test, mirroring
    // src/web/src/sim/physicsEngine.ts (~1000-1033). Beta from orbit inclination
    // and the solar declination, then a shadow half-angle defined by Earth's
    // angular radius at the spacecraft. The model stays `orbit.in_eclipse`.
    {
        const double R = 6378.137;
        const double alt = orbit.altitude_km;
        const double sinRho = R / (R + alt);
        const double rhoRad = std::asin(sinRho);

        const double periodS = 95.2 * 60.0;
        double phase = std::fmod(mission_time_s, periodS);
        if (phase < 0) phase += periodS;
        const double orbitPhase = phase / periodS;

        int doy = static_cast<int>(std::floor(mission_time_s / 86400.0)) + 1;
        doy = (doy - 1) % 365 + 1;
        double declDeg = 23.44 * std::sin(2.0 * pi * (doy - 81) / 365.0);
        double deltaRad = declDeg * pi / 180.0;
        double ltanRad = -22.5 * pi / 180.0;
        double sinBeta = std::cos(deltaRad) * std::sin(inc_rad) * std::sin(ltanRad) +
                         std::sin(deltaRad) * std::cos(inc_rad);
        sinBeta = std::max(-1.0, std::min(1.0, sinBeta));
        double betaRad = std::asin(sinBeta);

        bool inEcl = false;
        if (std::fabs(betaRad) <= rhoRad) {
            double shadowHalfRad = std::acos(std::cos(rhoRad) / std::cos(betaRad));
            double eclipseFraction = shadowHalfRad / pi;
            double phaseFromMidnight = std::fabs(orbitPhase - 0.5);
            inEcl = phaseFromMidnight < (eclipseFraction / 2.0);
        }
        orbit.in_eclipse = inEcl;
    }

    // 2. ADCS Reaction Wheel Mechanics
    //    (TWN-3: wheel speeds are telecommand-only and never integrated, so
    //    T = J*dw/dt + mu*w is NOT what runs here; this is a friction ->
    //    current/temperature mapping exercised at each 100 Hz step.)
    //    K7-05: the else-branch is load-bearing, not defensive tidiness. A wheel
    //    that is deselected or stopped draws no motor current, and the
    //    ADCS-RW-001 acceptance criterion requires RW-2 to read 0.0 A after
    //    ADCS_SWITCH_WHEEL_SPARE. Without the else-branch the current simply
    //    froze at whatever the last spinning step wrote, so that criterion was
    //    unsatisfiable against this twin no matter what the operator did.
    for (int i = 0; i < 4; ++i) {
        if (adcs.rw_speeds[i] > 10.0) {
            adcs.rw_currents[i] = 0.38 + (adcs.rw_frictions[i] - 0.011) * 35.0;
            adcs.rw_temps[i] = std::min(78.0, 23.5 + (adcs.rw_frictions[i] - 0.011) * 650.0);
        } else {
            adcs.rw_currents[i] = 0.0;  // de-energized: no commutator load
        }
    }

    // 3. Simscape Electrical: State of Charge Integration
    //    (TWN-2: total_current_a / solar_power_w are now initialized, so this
    //    reads defined values — the zero-load/zero-panel nominal keeps SoC
    //    exactly constant until those models are implemented.)
    double net_power = eps.solar_power_w - (eps.bus_voltage_v * eps.total_current_a * 0.4);
    eps.battery_soc_pct = std::max(10.0, std::min(100.0, eps.battery_soc_pct + (net_power / 3600.0) * dt_s * 0.5));
}

// Malfunction Injection Hook
void SatelliteTwinEngine::InjectReactionWheelBearingFault(int wheel_id, double friction_rate) {
    if (wheel_id >= 0 && wheel_id < 4) {
        adcs.rw_frictions[wheel_id] += friction_rate * dt_s;
    }
}

// Telecommand Execution Hook
bool SatelliteTwinEngine::ExecuteTelecommand(const char* cmd_name) {
    if (cmd_name == nullptr) return false;
    if (std::strcmp(cmd_name, "ADCS_SWITCH_WHEEL_SPARE") == 0) {
        adcs.rw_speeds[1] = 0.0;    // Deselect RW-2
        adcs.rw_speeds[3] = 1800.0; // Spin up spare RW-4
        adcs.rw_currents[1] = 0.0;    // K7-05: de-energize now, not on the next Step()
        adcs.rw_frictions[1] = 0.011;
        return true;
    }
    return false;
}

const OrbitState& SatelliteTwinEngine::GetOrbit() const { return orbit; }
const ADCSState& SatelliteTwinEngine::GetADCS() const { return adcs; }
const EPSState& SatelliteTwinEngine::GetEPS() const { return eps; }
double SatelliteTwinEngine::GetMissionTimeS() const { return mission_time_s; }

} // namespace OrbitDeck

// ---------------------------------------------------------------------------
// TWN-4: extern "C" facade definitions. The opaque handle type derives from
// the C++ engine (single public non-virtual base at offset 0), so the
// base-pointer casts below are well-defined and C/FFI consumers only ever see
// an opaque pointer. All functions are null-handle tolerant.
// ---------------------------------------------------------------------------
struct orbitdeck_twin_engine : OrbitDeck::SatelliteTwinEngine {
    using OrbitDeck::SatelliteTwinEngine::SatelliteTwinEngine;
};

ORBITDECK_TWIN_API orbitdeck_twin_engine_t* orbitdeck_twin_init(double alt_km, double inc_deg, double dt_s) {
    return new orbitdeck_twin_engine(alt_km, inc_deg, dt_s);
}

ORBITDECK_TWIN_API void orbitdeck_twin_reset(orbitdeck_twin_engine_t* twin, double alt_km, double inc_deg, double dt_s) {
    if (twin != nullptr) {
        // Value-semantic reset: assign from a freshly constructed engine so
        // every field returns to its documented nominal (TWN-2).
        *twin = orbitdeck_twin_engine(alt_km, inc_deg, dt_s);
    }
}

ORBITDECK_TWIN_API void orbitdeck_twin_destroy(orbitdeck_twin_engine_t* twin) {
    delete twin; // static type == dynamic type (allocated in this module)
}

ORBITDECK_TWIN_API void orbitdeck_twin_step(orbitdeck_twin_engine_t* twin) {
    if (twin != nullptr) {
        twin->Step();
    }
}

ORBITDECK_TWIN_API void orbitdeck_twin_inject_rw_bearing_fault(orbitdeck_twin_engine_t* twin, int wheel_id, double friction_rate) {
    if (twin != nullptr) {
        twin->InjectReactionWheelBearingFault(wheel_id, friction_rate);
    }
}

ORBITDECK_TWIN_API int orbitdeck_twin_execute_telecommand(orbitdeck_twin_engine_t* twin, const char* cmd_name) {
    return (twin != nullptr && twin->ExecuteTelecommand(cmd_name)) ? 1 : 0;
}

ORBITDECK_TWIN_API const orbitdeck_orbit_state_t* orbitdeck_twin_get_orbit(const orbitdeck_twin_engine_t* twin) {
    return twin != nullptr ? &twin->GetOrbit() : nullptr;
}

ORBITDECK_TWIN_API const orbitdeck_adcs_state_t* orbitdeck_twin_get_adcs(const orbitdeck_twin_engine_t* twin) {
    return twin != nullptr ? &twin->GetADCS() : nullptr;
}

ORBITDECK_TWIN_API const orbitdeck_eps_state_t* orbitdeck_twin_get_eps(const orbitdeck_twin_engine_t* twin) {
    return twin != nullptr ? &twin->GetEPS() : nullptr;
}

ORBITDECK_TWIN_API double orbitdeck_twin_get_mission_time_s(const orbitdeck_twin_engine_t* twin) {
    return twin != nullptr ? twin->GetMissionTimeS() : 0.0;
}
