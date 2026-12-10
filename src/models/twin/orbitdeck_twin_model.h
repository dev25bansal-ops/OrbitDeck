/**
 * OrbitDeck Aerospace Blockset Digital Twin — public API
 * (orbitdeck_twin.dll / liborbitdeck_twin.so)
 *
 * TWN-4 / W29-4: this header is the single source of shared declarations.
 * Consumers (verify_twin, Python ctypes, Node gRPC/FFI) include this header
 * and link the shared library; they no longer #include orbitdeck_twin_model.cpp
 * (that duplicated every definition into the consumer TU and fought the
 * shared-lib link target in CMakeLists.txt).
 *
 * Two consumption styles:
 *
 *  1. extern "C" facade (below) — stable C ABI for ctypes / Node bindings:
 *
 *       import ctypes
 *       lib = ctypes.CDLL("./orbitdeck_twin.dll")
 *       lib.orbitdeck_twin_init.restype = ctypes.c_void_p
 *       twin = lib.orbitdeck_twin_init(520.0, 97.4, 0.01)
 *       lib.orbitdeck_twin_step(twin)
 *       adcs = orbitdeck_adcs_state_t.from_address(
 *           lib.orbitdeck_twin_get_adcs(ctypes.c_void_p(twin)))
 *
 *  2. C++ class OrbitDeck::SatelliteTwinEngine — for C++ consumers linking
 *     the import library directly.
 *
 * The state structs are standard-layout PODs (static_asserted in the .cpp) and
 * every field carries a documented nominal default (TWN-2); the field layout is
 * the ABI contract for FFI consumers.
 */

#ifndef ORBITDECK_TWIN_MODEL_H
#define ORBITDECK_TWIN_MODEL_H

#ifndef __cplusplus
#error "orbitdeck_twin_model.h is a C++ header. C/FFI consumers should bind the extern \"C\" functions declared below via ctypes/Node FFI; all state structs are standard-layout PODs."
#endif

/*
 * Export facade (TWN-4):
 *  - building the shared library defines ORBITDECK_TWIN_EXPORTS -> dllexport
 *  - consumers get dllimport by default
 *  - ORBITDECK_TWIN_STATIC opts out entirely (static linking of both TUs)
 */
#if defined(_WIN32)
#  if defined(ORBITDECK_TWIN_STATIC)
#    define ORBITDECK_TWIN_API
#  elif defined(ORBITDECK_TWIN_EXPORTS)
#    define ORBITDECK_TWIN_API __declspec(dllexport)
#  else
#    define ORBITDECK_TWIN_API __declspec(dllimport)
#  endif
#else
#  define ORBITDECK_TWIN_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* --- State structs (standard-layout PODs; units in comments) ---------------
 * TWN-2: every field carries a documented nominal default, so a
 * default-constructed state can never hold indeterminate values. The engine
 * constructor re-asserts the same nominals explicitly.
 */

typedef struct orbitdeck_orbit_state {
    double altitude_km;    /* km, circular-orbit radius above mean Earth */
    double latitude_deg;   /* deg, bounded to +/-asin(sin(inc)) <= 90 (FEAT-18) */
    double longitude_deg;  /* deg, drifts with (omega_orbit - omega_earth) */
    double velocity_km_s;  /* km/s, sqrt(mu / r) */
    bool   in_eclipse;     /* eclipse flag — not modeled yet, fixed false */
} orbitdeck_orbit_state_t;

typedef struct orbitdeck_adcs_state {
    double roll_deg;                /* deg */
    double pitch_deg;               /* deg */
    double yaw_deg;                 /* deg */
    double body_rates[3];           /* wx, wy, wz in deg/s */
    double rw_speeds[4];            /* RPM — setpoint-held; a degrading bearing drags it below the
                                       commanded setpoint (friction droop, see Step / README) */
    double rw_currents[4];          /* Amps — friction->current mapping */
    double rw_temps[4];             /* deg C — friction->temp mapping */
    double rw_frictions[4];         /* bearing friction mu */
    bool   star_tracker_locked[2];  /* not modeled yet, fixed false */
} orbitdeck_adcs_state_t;

typedef struct orbitdeck_eps_state {
    double bus_voltage_v;        /* V */
    double total_current_a;      /* A — derived bus load; 0.0 = no loads commanded (TWN-2) */
    double battery_soc_pct;      /* %, integrated, clamped [10, 100] */
    double cell_voltages[4];     /* V */
    double cell_temperatures[4]; /* deg C — thermal ODE integrated in Step() (TWN-3 landed: cell balance + TS-authority node relaxation) */
    double solar_power_w;        /* W — panel model not implemented (TWN-2) */
} orbitdeck_eps_state_t;

/* Documented nominal defaults (TWN-2), declared out-of-line via a helper to
 * keep the layout block above a clean, unit-commented ABI contract. The engine
 * constructor initializes every member to these same values. */
#if 0 /* reference nominals — see OrbitDeck::SatelliteTwinEngine ctor in
         orbitdeck_twin_model.cpp, which applies these explicitly:

        orbit : alt 520.0, lat 12.9716, lon 77.5946, vel mu/r, eclipse false
        adcs  : rpy 0; body_rates 0; rw_speeds {2450, 1800, 2100, 0} (RW-4 spare);
                rw_currents 0.38 A; rw_temps 23.5 C; rw_frictions 0.011;
                star_tracker_locked false
        eps   : bus 28.12 V; total_current_a 0.0 A; soc 91.25 %;
                cells 4.12 V / 21.6 C; solar_power_w 0.0 W
      */
#endif

/* --- extern "C" facade (TWN-4) -------------------------------------------- */

/* Opaque handle to the twin engine. */
typedef struct orbitdeck_twin_engine orbitdeck_twin_engine_t;

/* Lifecycle */
ORBITDECK_TWIN_API orbitdeck_twin_engine_t* orbitdeck_twin_init(double alt_km, double inc_deg, double dt_s);
ORBITDECK_TWIN_API void orbitdeck_twin_reset(orbitdeck_twin_engine_t* twin, double alt_km, double inc_deg, double dt_s);
ORBITDECK_TWIN_API void orbitdeck_twin_destroy(orbitdeck_twin_engine_t* twin);

/* Simulation */
ORBITDECK_TWIN_API void orbitdeck_twin_step(orbitdeck_twin_engine_t* twin); /* one 100 Hz Euler step */
ORBITDECK_TWIN_API void orbitdeck_twin_inject_rw_bearing_fault(orbitdeck_twin_engine_t* twin, int wheel_id, double friction_rate);
ORBITDECK_TWIN_API int  orbitdeck_twin_execute_telecommand(orbitdeck_twin_engine_t* twin, const char* cmd_name); /* 1 = accepted; "ADCS_SWITCH_WHEEL_SPARE" */

/* State accessors — returned pointers stay valid until destroy/reset.
 * May return NULL if twin is NULL. */
ORBITDECK_TWIN_API const orbitdeck_orbit_state_t* orbitdeck_twin_get_orbit(const orbitdeck_twin_engine_t* twin);
ORBITDECK_TWIN_API const orbitdeck_adcs_state_t*  orbitdeck_twin_get_adcs(const orbitdeck_twin_engine_t* twin);
ORBITDECK_TWIN_API const orbitdeck_eps_state_t*   orbitdeck_twin_get_eps(const orbitdeck_twin_engine_t* twin);
ORBITDECK_TWIN_API double orbitdeck_twin_get_mission_time_s(const orbitdeck_twin_engine_t* twin);

#ifdef __cplusplus
} /* extern "C" */
#endif

/* --- C++ API ---------------------------------------------------------------- */

namespace OrbitDeck {

using OrbitState = ::orbitdeck_orbit_state_t;
using ADCSState  = ::orbitdeck_adcs_state_t;
using EPSState   = ::orbitdeck_eps_state_t;

class ORBITDECK_TWIN_API SatelliteTwinEngine {
public:
    SatelliteTwinEngine(double alt_km = 520.0, double inc_deg = 97.4, double dt = 0.01);

    /* One 100 Hz fixed-step Runge-Kutta 4 (RK4) integration step. */
    void Step();

    /* Adds friction_rate * dt to the wheel's bearing friction each call. */
    void InjectReactionWheelBearingFault(int wheel_id, double friction_rate);

    /* "ADCS_SWITCH_WHEEL_SPARE": deselect RW-2, spin up RW-4. True if accepted. */
    bool ExecuteTelecommand(const char* cmd_name);

    const OrbitState& GetOrbit() const;
    const ADCSState&  GetADCS()  const;
    const EPSState&   GetEPS()   const;
    double GetMissionTimeS() const;

private:
    OrbitState orbit;
    ADCSState  adcs;
    EPSState   eps;
    double mission_time_s = 0.0;
    double dt_s = 0.01;
    /* Commanded wheel-speed setpoints (RPM), written by telecommand. Step()
     * holds each spinning wheel at its setpoint and applies the web-twin
     * bearing-fault friction droop against it — see Step, section 2. Kept
     * separate from the *reported* rw_speeds so a drooping (faulted) wheel is
     * distinguishable from one that was never commanded. */
    double rw_speed_setpoints[4] = {2450.0, 1800.0, 2100.0, 0.0};

    /* Thermal-node array (TWIN-02): mirror of TS thermalNodes
     * (physicsEngine.ts:524-534 seeds, 1440-1456 coupling). Node order
     * matches TS id order: OBC, BAT, PAYLOAD, RW_BOX, TX_S_BAND, PROPULSION.
     * Used by Step() §4b; kept POD for future parity sampling. */
    struct ThermalNode { double temperature_c; };
    enum ThermalNodeId {
        NODE_OBC = 0, NODE_BAT = 1, NODE_PAYLOAD = 2,
        NODE_RW_BOX = 3, NODE_TX_S_BAND = 4, NODE_PROPULSION = 5,
        NODE_COUNT = 6
    };
    ThermalNode thermal_nodes[NODE_COUNT] = {
        {28.5}, {21.6}, {18.2}, {23.5}, {34.2}, {21.0}};

    /* Physical constants actually used by the model.
     *
     * W59/ISS-17: J2 was previously DECLARED here and never referenced by any
     * line of the .cpp — a reader scanning the header would reasonably assume
     * J2 nodal precession was modelled. It is not: the orbit is a circular
     * two-body integration with Earth rotation, and precession is a documented
     * roadmap item (see README "Model Fidelity" and orbitdeck_twin_model.cpp
     * step 1). A named constant for an unimplemented term is a claim the code
     * does not back, so the declaration is removed rather than commented. If
     * J2 precession is ever implemented, restore it together with the
     * integration step that uses it — not before. */
    static constexpr double MU_EARTH = 398600.4418; /* km^3/s^2 */
    static constexpr double R_EARTH  = 6378.137;    /* km */
    /*
     * ADCS wheel bearing-fault droop (Item A). The web twin holds a spinning
     * wheel at its setpoint and lets a degrading bearing drag the reported
     * speed below it:  speed = setpoint - max(0, mu - R_W_DROOP_KNEE)
     * * R_W_DROOP_RPM_PER_FRIC  (src/web/src/sim/physicsEngine.ts:1241, with
     * the seeded noise term deliberately omitted — see Step, section 2). Both
     * constants are used by Step(), so (unlike the removed J2) each one is a
     * claim the code backs.
     */
    static constexpr double R_W_DROOP_KNEE        = 0.03;  /* friction mu below which speed holds setpoint */
    static constexpr double R_W_DROOP_RPM_PER_FRIC = 12000.0; /* RPM lost per unit mu above the knee */
    /*
     * Wheel torque ODE (TWIN-01): T = J*dw/dt + c*mu*w (drag torque), so
     * dw/dt = (T_motor - drag)/J. TS authority (physicsEngine.ts:1239-1241
     * still reports speed as setpoint-minus-droop and derives current from
     * the empirical friction map I = 0.38+(mu-0.011)*35, NOT from I=T/Kt
     * (no Kt exists in TS to port). The ODE is an AUXILIARY bounded
     * exponential transient around that TS target (tau = RW_REGULATOR_TAU_S,
     * the TS rw4 spin-up tau) plus a torque-consistent additive current
     * I_torque = T_motor/Kt. The old ODE computed (mu*w-mu*w)/J = 0
     * structurally. J, Kt, tau are USED in Step() (W59 rule: backed claims).
     */
    static constexpr double RW_INERTIA_J          = 0.002;   /* kg*m^2, wheel rotor inertia */
    static constexpr double RW_TORQUE_CONSTANT_KT = 0.05;    /* N*m/A, motor torque constant */
    static constexpr double RW_REGULATOR_TAU_S    = 3.0;     /* s, spin-up regulator tau (TS rw4) */
    /*
     * Battery-cell thermal balance (Item C) — the full nonlinear form from
     * `Implementation Specification.md:42`:
     *
     *     m·Cp·dT/dt = I²R + Q_exo − hA·(T⁴ − T_env⁴)      (T in kelvin)
     *
     * Every constant below is USED by Step(), so each is a claim the code backs
     * (the W59/ISS-17 rule: no named constant for an unimplemented term).
     *
     *  - T_env is the spacecraft thermal-control-setpoint INTERIOR the cell
     *    exchanges heat with (21.6 °C = 294.75 K). An interior battery cell does
     *    not radiate to deep space; its equilibrium temperature is the TCS-held
     *    environment, which is exactly why the cell nominal is 21.6 °C. At zero
     *    electrical load (I²R = 0, Q_exo = 0) the balance therefore settles at
     *    T = T_env = 21.6 °C — the nominal the I5 pins depend on.
     *  - hA = ε·σ·A is the lumped radiative/conductive conductance to that
     *    environment (Stefan-Boltzmann radiation + conduction, lumped).
     *  - m·Cp is the lumped cell heat capacity; I²R uses the bus load current
     *    (zero in the parity/nominal scenarios, so the cell sits at T_env).
     */
    static constexpr double CELL_THERMAL_MASS_CP = 45.0;        /* J/K, one cell (~0.05 kg x 900 J/kgK) */
    static constexpr double CELL_EMISSIVITY_EPS  = 0.8;          /* TCS-coating surface emissivity */
    static constexpr double SIGMA_SB             = 5.670373e-8;  /* W/m^2/K^4, Stefan-Boltzmann */
    static constexpr double CELL_RAD_AREA_A      = 0.01;         /* m^2, effective heat-exchange area/cell */
    static constexpr double CELL_INTERNAL_R_OHM  = 0.002;        /* ohm, cell ohmic (I^2 R) resistance */
    static constexpr double CELL_ENV_TEMP_K      = 21.6 + 273.15;/* K, TCS-held interior = 21.6 C nominal */
    /* Thermal-node relaxation tau (physicsEngine.ts:1441, 20 s). Used by §4b. */
    static constexpr double NODE_THERMAL_TAU_S   = 20.0;
};

} // namespace OrbitDeck

#endif /* ORBITDECK_TWIN_MODEL_H */
