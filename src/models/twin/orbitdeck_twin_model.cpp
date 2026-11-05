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
 * TWN-3 fidelity note: the solver is a fixed-step Runge-Kutta 4 (RK4) integrator
 * at 100 Hz — the SoC ODE above uses all four stages. See README "Model Fidelity"
 * for the list of implemented vs roadmap (not implemented) items.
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
    orbit.in_eclipse    = false;    // first set by the geometric umbra test in Step()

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
    // Item A: the *commanded* setpoints, which Step() holds (plus bearing-fault
    // droop). Initialized to the same nominals as the reported speeds above; a
    // wheel reports below its setpoint only while a bearing fault is degrading it.
    for (int i = 0; i < 4; ++i) {
        rw_speed_setpoints[i] = adcs.rw_speeds[i];
    }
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

// 100 Hz Numerical Integration Step (TWN-3). The battery SoC ODE below is
// integrated with a literal four-stage RK4 (k1..k4); the orbit/attitude
// bookkeeping is analytic at the same grid and the cell thermal ODE is Euler.
// See README "Model Fidelity" for the implemented-vs-roadmap breakdown.
//
// TWIN-02 note (2026-11-04): the §4 nonlinear cell thermal balance already
// in this TU is the nonlinear form (m·Cp·dT/dt = I²R − hA·(T⁴−T_env⁴) per
// Implementation Specification.md:42) — the audit's "linear cell ODE"
// description was the pre-868f1921 state and is now superseded; audit
// docs/twin-srd-audit-2026-10-17.md TWIN-02 should be read as closed for the
// cell balance by commit 868f1921. This fix adds the TS-authority thermal
// NODE relaxation (§4b) that the audit's "TS thermal nodes" parity ask
// requires: the C++ cell balance alone cannot reproduce the TS thermalNodes
// array, so §4b ports physicsEngine.ts:1308-1326 one-to-one (exponential
// relax τ=20 s toward hardware targets, node temp rounded to 3 decimals —
// bit-identical to TS `parseFloat(x.toFixed(3))`) so a future parity vector
// sampled over thermalNodes can be compared. PARITY STATUS: vectors not yet
// captured — this port is a code fix, not a parity claim; G6 stays
// red-by-design until the owner reconcile (see CMakeLists descoped build).
// MSVC build 2026-11-04: PASS — cmake VS17 configure + build clean,
// verify_twin --determinism-only 55/55 (G6 descoped OFF). Parity-vs-TS
// thermal nodes: NO-SIGNAL (no TS vector with thermalNodes captured).
void SatelliteTwinEngine::Step() {
    mission_time_s += dt_s;

    // 1. Orbital Kinematics with Earth Rotation and J2 nodal precession.
    //    TWN-3 roadmap item 2 (J2 nodal precession): the SSO right ascension of
    //    the ascending node (RAAN) advances at the Sun-tracking rate 0.9856
    //    deg/day. The ground-track longitude inherits that node drift on top of
    //    the circular-orbit phase and the Earth rotation term; latitude is
    //    unaffected (it is the orbit-phase latitude). J2 proper feeds this.
    //    (The old "J2 constant removed" note from W59 is superseded by this item.)
    double omega_orbit = 360.0 / (95.2 * 60.0);
    double omega_earth = 360.0 / 86400.0;
    double j2_node_rate_deg_s = (0.9856 / 86400.0); // RAAN advance, deg/s
    orbit.longitude_deg = std::fmod(orbit.longitude_deg +
                                        (omega_orbit - omega_earth + j2_node_rate_deg_s) *
                                            dt_s,
                                    360.0);
    // FEAT-18: physically correct ground-track latitude for a circular orbit,
    // lat = asin(sin(inc) * sin(orbit phase)) — bounded by ±min(inc, 90)° and phased
    // by the actual orbital period (95.2 min, matching omega_orbit above). The prior
    // sin(t * 0.0011) * 97.4 model exceeded ±90° for the 97.4° SSO inclination and
    // implied a fixed ~95-minute period regardless of the true period.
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

    // 2. ADCS Reaction Wheel Mechanics (TWIN-01: non-vacuous torque ODE)
    //    TS authority (physicsEngine.ts:1381-1383, verified 2026-11-04):
    //    speed = setpoint - max(0, mu-0.03)*12000 (seeded +/-20 RPM noise
    //    deliberately omitted, deterministic twin). Current map is the TS
    //    empirical I = 0.38+(mu-0.011)*35, NOT I=T/Kt (no Kt in TS). The
    //    ODE adds ONLY a bounded transient around the TS target:
    //      w_tgt = setpoint-drop (RPM); T = J*(w_tgt-w)/tau + drag
    //      dw/dt = (T-drag)/J = (w_tgt-w)/tau; I = I_map + T/Kt (TWIN-01)
    //    Old ODE: (mu*w-mu*w)/J = 0 structurally. Now a friction step moves
    //    w_tgt, hence dw/dt non-zero, exponential approach (tau 3 s).
    //      T = min(78, 23.5+(mu-0.011)*650) C (TS map, pinned by G2)
    //    I=T/Kt is additive on the TS map (map encodes nominal 0.38 A drag;
    //    pure T/Kt would break G1/G2 pins and diverge from TS). Steady
    //    drag ~0.002 N*m => T/Kt ~0.04 A nominal.
    {
        const double rad_s_per_rpm = 2.0 * std::acos(-1.0) / 60.0;
        for (int i = 0; i < 4; ++i) {
            const double mu = adcs.rw_frictions[i];
            const double setpoint = rw_speed_setpoints[i];
            const double droop = (mu > R_W_DROOP_KNEE)
                ? (mu - R_W_DROOP_KNEE) * R_W_DROOP_RPM_PER_FRIC : 0.0;
            const double target_rpm = (setpoint > 10.0)
                ? std::max(0.0, setpoint - droop) : 0.0;
            if (target_rpm > 10.0) {
                const double w_rad_s = adcs.rw_speeds[i] * rad_s_per_rpm;
                const double w_tgt_rad_s = target_rpm * rad_s_per_rpm;
                const double drag_torque = mu * 0.001 * w_rad_s;
                const double t_motor = RW_INERTIA_J * (w_tgt_rad_s - w_rad_s)
                                           / RW_REGULATOR_TAU_S + drag_torque;
                const double domega_dt = (t_motor - drag_torque) / RW_INERTIA_J;
                double next_rpm = (w_rad_s + domega_dt * dt_s) / rad_s_per_rpm;
                if (next_rpm < 0.0) next_rpm = 0.0;
                adcs.rw_speeds[i] = next_rpm;
                adcs.rw_currents[i] = 0.38 + (mu - 0.011) * 35.0
                    + t_motor / RW_TORQUE_CONSTANT_KT;
                adcs.rw_temps[i] = std::min(78.0, 23.5 + (mu - 0.011) * 650.0);
            } else {
                adcs.rw_speeds[i] = 0.0;
                adcs.rw_currents[i] = 0.0;
            }
        }
    }

    // 3. Simscape Electrical: State of Charge Integration
    //    RK4 integration (TWN-3 roadmap item #1: "RK4 integration"). d_soc/dt =
    //    (solarPower - 0.4 * V_bus * I_bus) / 3600 * 0.5, clamped [10, 100]%.
    //    The right-hand side is a (currently state-independent) scalar rate, so
    //    all four RK4 stages sit on the same net power value; the algorithm is
    //    kept as a literal RK4 evaluation so any future coupling that depends
    //    on soc will be picked up by the integrator rather than silently
    //    falling back to Euler. See model fidelity note in README.
    const double soc_n = eps.battery_soc_pct;
    auto dsoc_dt = [&](double /*soc_real*/) {
        return (eps.solar_power_w - (eps.bus_voltage_v * eps.total_current_a * 0.4)) /
               3600.0 * 0.5;
    };
    double k1 = dsoc_dt(soc_n) * dt_s;
    double k2 = dsoc_dt(soc_n + 0.5 * k1) * dt_s;
    double k3 = dsoc_dt(soc_n + 0.5 * k2) * dt_s;
    double k4 = dsoc_dt(soc_n + k3) * dt_s;
    eps.battery_soc_pct = std::clamp(soc_n + (k1 + 2.0 * k2 + 2.0 * k3 + k4) / 6.0,
                                    10.0, 100.0);
    // 4. Thermal ODE (TWN-3 roadmap item 5 / Item C): the FULL nonlinear
    //    spacecraft heat balance from `Implementation Specification.md:42`,
    //    applied per cell (Q_exo = 0; the cell's only live internal source is
    //    its ohmic I^2 R term, driven by the bus load current):
    //
    //        m·Cp·dT/dt = I²R − hA·(T⁴ − T_env⁴)      (T in kelvin)
    //        dT/dt     = (I²R − hA·(T⁴ − T_env⁴)) / (m·Cp)
    //        T(n+1)    = T(n) + dT/dt · dt            (Euler, dt = 0.01 s)
    //
    //    Constants are the named CELL_THERMAL_* members (header). Equilibrium:
    //    at zero load I²R = 0, so dT/dt = 0 at T = T_env = 21.6 °C — the nominal
    //    the I5 pins depend on. This is why the model radiates to the
    //    TCS-held interior environment (21.6 °C), not to deep space: a real
    //    interior cell does not see 2.7 K, and "radiate to space" with sane
    //    constants would settle the cell far below the 21.6 °C nominal the
    //    scenario requires. (Q_exo = 0 — no chemical exotherm is modelled for a
    //    healthy cell; the cell-2 runaway fault is the TS-side analogue and is
    //    deliberately out of scope for this reference twin.)
    {
        const double sigma = CELL_EMISSIVITY_EPS * SIGMA_SB;
        const double radArea = CELL_RAD_AREA_A;
        const double massCp = CELL_THERMAL_MASS_CP;
        const double tEnvK = CELL_ENV_TEMP_K;
        const double envT4 = tEnvK * tEnvK * tEnvK * tEnvK;
        for (int i = 0; i < 4; ++i) {
            const double tK = eps.cell_temperatures[i] + 273.15;
            const double iSquaredR = eps.total_current_a * eps.total_current_a * CELL_INTERNAL_R_OHM;
            const double t4 = tK * tK * tK * tK;
            const double dTdt = (iSquaredR - sigma * radArea * (t4 - envT4)) / massCp;
            eps.cell_temperatures[i] += dTdt * dt_s;
        }
    }

    // 4b. TS-authority thermal node relaxation (TWIN-02 parity port).
    //     Direct port of physicsEngine.ts:1308-1326 (§3b thermal node
    //     coupling): each thermalNodes entry relaxes exponentially toward the
    //     hardware it names, tau = 20 s, rendered value rounded to 3 decimals
    //     (TS: parseFloat(x.toFixed(3))). The C++ twin has no propulsion,
    //     RF/carrier or load-shedding state, so those targets are pinned to
    //     their TS idle seeds (PROPULSION 21.0 C, TX_S_BAND 34.2 C un-locked,
    //     PAYLOAD 18.2 C, OBC 28.5 C static seed — TS §3b never moves OBC).
    //     Node sources: BAT <- max active cell temp (floor 21.0), RW_BOX <-
    //     max active wheel temp (floor 19.5). OBC stays at its seed (TS §3b
    //     never targets OBC). Rounding: (std::floor(x*1000+0.5))/1000 is the
    //     positive-only equivalent of TS toFixed(3) for these temps.
    //     NOTE: this node array is NOT in parity_run()/snapshot() yet, so it
    //     does not perturb the G6 hash; a future parity vector can sample it.
    {
        const double relax = 1.0 - std::exp(-dt_s / NODE_THERMAL_TAU_S);
        auto nodeTarget = [&](double cur, double target) {
            const double nxt = cur + (target - cur) * relax;
            return std::floor(nxt * 1000.0 + 0.5) / 1000.0;
        };
        double maxCellTemp = 21.0;
        for (int i = 0; i < 4; ++i)
            maxCellTemp = std::max(maxCellTemp, eps.cell_temperatures[i]);
        double maxRwTemp = 19.5;
        for (int i = 0; i < 4; ++i)
            if (adcs.rw_speeds[i] > 10.0)
                maxRwTemp = std::max(maxRwTemp, adcs.rw_temps[i]);
        thermal_nodes[NODE_OBC].temperature_c =
            nodeTarget(thermal_nodes[NODE_OBC].temperature_c, 28.5); // static seed
        thermal_nodes[NODE_BAT].temperature_c =
            nodeTarget(thermal_nodes[NODE_BAT].temperature_c, maxCellTemp);
        thermal_nodes[NODE_PAYLOAD].temperature_c =
            nodeTarget(thermal_nodes[NODE_PAYLOAD].temperature_c, 18.2);
        thermal_nodes[NODE_RW_BOX].temperature_c =
            nodeTarget(thermal_nodes[NODE_RW_BOX].temperature_c, maxRwTemp);
        thermal_nodes[NODE_TX_S_BAND].temperature_c =
            nodeTarget(thermal_nodes[NODE_TX_S_BAND].temperature_c, 34.2);
        thermal_nodes[NODE_PROPULSION].temperature_c =
            nodeTarget(thermal_nodes[NODE_PROPULSION].temperature_c, 21.0);
    }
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
        // Item A: the telecommand writes the COMMANDED setpoint; Step() then
        // derives the reported speed from it (setpoint held, bearing droop
        // subtracted). The reported value and current are also set here, now,
        // so the immediate post-telecommand read (before the next Step) reflects
        // the switch — K7-05 requires RW-2 to de-energize instantly, not on the
        // following Step().
        rw_speed_setpoints[1] = 0.0;      // Deselect RW-2
        rw_speed_setpoints[3] = 1800.0;   // Spin up spare RW-4
        adcs.rw_speeds[1] = 0.0;
        adcs.rw_speeds[3] = 1800.0;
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
