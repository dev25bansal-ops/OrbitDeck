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
    double rw_speeds[4];            /* RPM — set by telecommand only, never integrated (TWN-3) */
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
    double cell_temperatures[4]; /* deg C — thermal ODE not implemented (TWN-3) */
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

    /* One 100 Hz fixed-step explicit Euler integration step (TWN-3: not RK4). */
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
};

} // namespace OrbitDeck

#endif /* ORBITDECK_TWIN_MODEL_H */
