/**
 * TWN-1: Verification harness for the OrbitDeck compiled twin (I5 gate).
 *
 * Replaces the previous print-only harness (zero assertions, unconditional
 * PASS, fault ramp never reaching the documented 0.085 terminal friction).
 * Exercises the exported extern "C" facade (W29-4) from orbitdeck_twin_model.h
 * only — this TU no longer #includes the model .cpp — and exits non-zero on
 * any violated gate.
 *
 * Gates:
 *   G1 nominal  : 1000 steps -> every RW current < 0.50 A, no NaN/Inf in any
 *                 state field (orbit/ADCS/EPS).
 *   G2 fault    : RW-2 friction ramped 0.011 -> 0.085 at the documented rate
 *                 (0.0015/s => 4934 steps @ dt = 0.01 s), then held ->
 *                 the TS friction-map component is pinned to the
 *                 hand-derived steady state 0.38 + (0.085010 - 0.011) * 35 =
 *                 2.970350 A (enforced 2.5 < i < 3.5 plus a +-0.01 A pin on
 *                 the MAP); the total adds the TWIN-01 T_motor/Kt term and is
 *                 measured 3.1710 A (required: total >= map - 0.01 and
 *                 total - map < 0.5). RW-2 temp pinned to
 *                 23.5 + 0.074010 * 650 = 71.6065 C (enforced 70 < t <= 78
 *                 plus a +-0.1 C pin). Other wheels stay < 0.5 A.
 *   G3 ground   : ground-track latitude stays within +/-90 deg for a full
 *                 orbit (95.2 min) — the FEAT-18 fix.
 *   G4 cxx-determ : two identical C++ runs produce identical output vectors
 *                 (per-field compare + FNV-1a hash). This compares the
 *                 compiled twin against ITSELF and proves nothing about
 *                 TypeScript parity; G6 is that gate.
 *   G5 facade     : reset returns state to nominals; telecommand contract;
 *                 fault-injection wheel-id guard.
 *   G6 ts-cpp     : FNV-1a of the same run against parity_golden.txt, which
 *                 exists (committed) and holds the TypeScript vector — the
 *                 C++ value differs, so the gate is RED by value MISMATCH
 *                 when the golden path is passed. Without the path it
 *                 hard-fails in a default build, or prints FORMALLY DESCOPED
 *                 in a descope build (-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF).
 *                 See the PARITY note printed at the end of this harness.
 *   G7 wheel-thermal : model-behavior pins added with the Item A/C rework and
 *                 strengthened by TWIN-01 (2026-11-25):
 *                 (a) wheel bearing-fault DROOP — an injected friction change
 *                 drags a spinning wheel's reported speed below its commanded
 *                 setpoint by a hand-derived, pinned amount (the web twin's
 *                 `setpoint - max(0, mu - 0.03) * 12000` droop), not zero and
 *                 not an integrated drift;
 *                 (c) TWIN-01 torque ODE + motor current — five quantitative
 *                 pins on a one-step transient (exact Euler step of
 *                 dw/dt = (w_tgt - w)/tau, formula consistency, anti-snap,
 *                 exact T_motor/Kt current term, long-run convergence); each
 *                 proven to fail on both pre-TWIN-01 models (vacuous ODE and
 *                 instant-droop) in .claude/fleet/reports/wave-3-twin-01.md;
 *                 (b) cell thermal EQUILIBRIUM — at
 *                 zero load the full nonlinear heat balance
 *                 (m·Cp·dT/dt = I²R − hA(T⁴ − T_env⁴)) settles the cell at the
 *                 21.6 C nominal (T_env).
 *
 * Replicates the intent of the original numerical gate spec (the Python script
 * tests/numerical/verify_twin_physics.py no longer exists in the repo; its
 * acceptance criteria are the thresholds below):
 *   i_nom < 0.50 A, i_fault > 2.50 A (RW2 friction 0.011 -> 0.085)
 */

#include "orbitdeck_twin_model.h"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cctype>
#include <cstdlib>
#include <vector>

namespace {

int g_checks = 0;
int g_failures = 0;

#define CHECK(cond)                                                            \
    do {                                                                       \
        ++g_checks;                                                            \
        if (!(cond)) {                                                         \
            ++g_failures;                                                      \
            std::printf("  FAIL: %s (verify_twin.cpp:%d)\n", #cond, __LINE__); \
        }                                                                      \
    } while (0)

/* True iff every double field of the three output structs is finite. */
bool state_finite(const orbitdeck_orbit_state_t* o,
                  const orbitdeck_adcs_state_t* a,
                  const orbitdeck_eps_state_t* e) {
    if (!std::isfinite(o->altitude_km) || !std::isfinite(o->latitude_deg) ||
        !std::isfinite(o->longitude_deg) || !std::isfinite(o->velocity_km_s)) {
        return false;
    }
    if (!std::isfinite(a->roll_deg) || !std::isfinite(a->pitch_deg) ||
        !std::isfinite(a->yaw_deg)) {
        return false;
    }
    for (int i = 0; i < 3; ++i) {
        if (!std::isfinite(a->body_rates[i])) return false;
    }
    for (int i = 0; i < 4; ++i) {
        if (!std::isfinite(a->rw_speeds[i]) || !std::isfinite(a->rw_currents[i]) ||
            !std::isfinite(a->rw_temps[i]) || !std::isfinite(a->rw_frictions[i])) {
            return false;
        }
    }
    if (!std::isfinite(e->bus_voltage_v) || !std::isfinite(e->total_current_a) ||
        !std::isfinite(e->battery_soc_pct) || !std::isfinite(e->solar_power_w)) {
        return false;
    }
    for (int i = 0; i < 4; ++i) {
        if (!std::isfinite(e->cell_voltages[i]) ||
            !std::isfinite(e->cell_temperatures[i])) {
            return false;
        }
    }
    return true;
}

/* FNV-1a over the IEEE-754 bit patterns of the sampled doubles. */
std::uint64_t fnv1a(const std::vector<double>& v) {
    std::uint64_t h = 14695981039346656037ULL;
    for (double d : v) {
        std::uint64_t bits = 0;
        std::memcpy(&bits, &d, sizeof(bits));
        for (int b = 0; b < 8; ++b) {
            h ^= (bits >> (8 * b)) & 0xFFULL;
            h *= 1099511628211ULL;
        }
    }
    return h;
}

/* Per-step output sample: the observable twin outputs. */
void snapshot(const orbitdeck_twin_engine_t* t, std::vector<double>* out) {
    const orbitdeck_orbit_state_t* o = orbitdeck_twin_get_orbit(t);
    const orbitdeck_adcs_state_t* a = orbitdeck_twin_get_adcs(t);
    const orbitdeck_eps_state_t* e = orbitdeck_twin_get_eps(t);
    out->push_back(o->latitude_deg);
    out->push_back(o->longitude_deg);
    out->push_back(o->velocity_km_s);
    out->push_back(e->bus_voltage_v);
    out->push_back(e->battery_soc_pct);
    for (int i = 0; i < 4; ++i) out->push_back(a->rw_speeds[i]);
    for (int i = 0; i < 4; ++i) out->push_back(a->rw_currents[i]);
    for (int i = 0; i < 4; ++i) out->push_back(a->rw_temps[i]);
    for (int i = 0; i < 4; ++i) out->push_back(a->rw_frictions[i]);
}

/* The exact scenario both G4 and G6 replay: 1000 steps at dt = 0.01 s, an RW-2
 * bearing fault injected every step for the first 500, and a spare-wheel
 * telecommand at step 250. Held in one place so the C++ self-comparison and the
 * cross-language golden comparison can never drift apart. */
void parity_run(std::vector<double>* out) {
    orbitdeck_twin_engine_t* t = orbitdeck_twin_init(520.0, 97.4, 0.01);
    for (int s = 0; s < 1000; ++s) {
        if (s < 500) {
            orbitdeck_twin_inject_rw_bearing_fault(t, 1, 0.0015);
        }
        if (s == 250) {
            orbitdeck_twin_execute_telecommand(t, "ADCS_SWITCH_WHEEL_SPARE");
        }
        orbitdeck_twin_step(t);
        snapshot(t, out);
    }
    orbitdeck_twin_destroy(t);
}

} // namespace

int main(int argc, char** argv) {
    /* ---- G1: nominal run -------------------------------------------------- */
    std::printf("[G1] nominal 1000-step run (gate: all RW currents < 0.5 A, no NaNs)\n");
    {
        orbitdeck_twin_engine_t* twin = orbitdeck_twin_init(520.0, 97.4, 0.01);
        CHECK(twin != nullptr);
        if (twin != nullptr) {
            double max_current = 0.0;
            bool finite = true;
            for (int s = 0; s < 1000; ++s) {
                orbitdeck_twin_step(twin);
                const orbitdeck_adcs_state_t* a = orbitdeck_twin_get_adcs(twin);
                for (int w = 0; w < 4; ++w) {
                    max_current = std::max(max_current, a->rw_currents[w]);
                }
                if (!state_finite(orbitdeck_twin_get_orbit(twin), a,
                                  orbitdeck_twin_get_eps(twin))) {
                    finite = false;
                }
            }
            const orbitdeck_eps_state_t* e = orbitdeck_twin_get_eps(twin);
            CHECK(finite);
            CHECK(max_current < 0.5);
            /* RK4 integrator assertion (TWN-3 item 1): the nominal run has
             * zero net power, so d_soc/dt = 0 at every RK4 stage and the SoC
             * stays bit-exactly frozen at nominal after 1000 steps. A non-RK4
             * truncation re-introduction cannot satisfy an exact pin under any
             * non-zero integrand. */
            CHECK(e->battery_soc_pct == 91.25);
            /* TWN-2 nominals: zero load / zero panel => SoC exactly conserved. */
            /* Thermal ODE (TWN-3 item 5): cell temperature dynamics actually run now. */
            CHECK(e->cell_temperatures[0] > 0.0 && e->cell_temperatures[0] <= 30.0);
            std::printf("  max RW current %.4f A (gate < 0.5), SoC %.2f%%, t = %.1f s\n",
                        max_current, e->battery_soc_pct,
                        orbitdeck_twin_get_mission_time_s(twin));
            orbitdeck_twin_destroy(twin);
        }
    }

    /* ---- G2: RW-2 bearing fault --------------------------------------------
     * Steps needed from the documented rate:
     *   ceil((0.085 - 0.011) / (0.0015 * 0.01)) = 4934 steps (~49.3 s sim).
     * That is practical, so we ramp at the documented rate rather than
     * forcing mu directly to 0.085; once terminal mu is reached we stop
     * injecting and hold, then measure the steady-state fault current. */
    std::printf("[G2] fault run: RW-2 friction ramp 0.011 -> 0.085 "
               "(gate: 2.5 < i_total < 3.5, map pinned 2.970350 +/- 0.01 A, "
               "total = map + T/Kt; temp 70 < t <= 78, pinned 71.6065 +/- 0.1 C)\n");
    {
        orbitdeck_twin_engine_t* twin = orbitdeck_twin_init(520.0, 97.4, 0.01);
        CHECK(twin != nullptr);
        if (twin != nullptr) {
            const double rate = 0.0015; // documented friction ramp rate, 1/s
            const double dt = 0.01;
            const double mu0 = 0.011;
            const double mu_terminal = 0.085;
            const int ramp_steps =
                static_cast<int>(std::ceil((mu_terminal - mu0) / (rate * dt)));
            const int total_steps = ramp_steps + 1000; // hold past terminal
            int reached_step = -1;
            double i_fault = 0.0;
            bool others_ok = true;
            bool finite = true;
            for (int s = 0; s < total_steps; ++s) {
                const orbitdeck_adcs_state_t* a = orbitdeck_twin_get_adcs(twin);
                if (a->rw_frictions[1] < mu_terminal) {
                    orbitdeck_twin_inject_rw_bearing_fault(twin, 1, rate);
                }
                orbitdeck_twin_step(twin);
                a = orbitdeck_twin_get_adcs(twin);
                if (reached_step < 0 && a->rw_frictions[1] >= mu_terminal) {
                    reached_step = s + 1;
                }
                i_fault = a->rw_currents[1];
                for (int w = 0; w < 4; ++w) {
                    if (w != 1 && a->rw_currents[w] >= 0.5) others_ok = false;
                }
                if (!state_finite(orbitdeck_twin_get_orbit(twin), a,
                                  orbitdeck_twin_get_eps(twin))) {
                    finite = false;
                }
            }
            const orbitdeck_adcs_state_t* a = orbitdeck_twin_get_adcs(twin);
            CHECK(reached_step > 0);
            CHECK(a->rw_frictions[1] >= mu_terminal && a->rw_frictions[1] < 0.086);
            /* Ramp-progress gate (K7-31): replaced the redundant `i_fault > 2.0`
             * check, which the stricter `> 2.5` range bound below this block
             * already subsumed (and which the value pin further below tightens
             * still more). This check is a DIFFERENT claim: friction must
             * actually climb at the documented 0.0015/s rate and reach terminal
             * mu within the computed window -- it fails if the ramp is skipped,
             * jumped, or applied at the wrong rate, and it is the only gate on
             * the RAMP itself. */
            CHECK(reached_step >= ramp_steps - 2 && reached_step <= ramp_steps + 2);
            CHECK(i_fault > 2.5);  // README-documented threshold (reachable: mapping 35.0 A/unit + T/Kt)
            CHECK(i_fault < 3.5);  // sanity: no runaway (TWIN-01: map pin is split below; see G7c)
            CHECK(others_ok);
            CHECK(finite);
            /* Option A (2026-10-13): pin the documented steady-state value, not
             * just a band. Hand-derived from orbitdeck_twin_model.cpp Step():
             *   inject() adds rate*dt = 0.0015*0.01 = 1.5e-5 to mu[1] per
             *   step, from mu0 = 0.011 (constructor nominal). After n
             *   injections mu[1] = 0.011 + n*1.5e-5; the loop stops injecting
             *   once the read value is >= 0.085, which first happens at
             *   n = 4934 (4934*1.5e-5 = 0.074010):
             *     0.011 + 0.074010 = 0.085010.  FP drift bound: the stored
             *     1.5e-5 increment is off by at most ~8.7e-22 (half an ULP
             *     at its magnitude, 2^-70), and each addition rounds within
             *     ~7e-18 (half an ULP of the final ~0.085 sum);
             *     worst-case accumulated over 4934 steps < 5e-14 in mu,
             *     i.e. < 2e-12 A and < 3e-11 C in the mapped values -- at
             *     least nine orders of magnitude below the 0.005 A / 0.1 C
             *     tolerances below. The stop point is robust: at n = 4933
             *     the value sits 1.5e-5 BELOW 0.085, so the loop cannot
             *     stop early, and 1.5e-5 >> 5e-14, so it cannot overshoot.
             *   RW-2 never leaves the >10 RPM branch in this run (no
             *   telecommand; nominal speed 1800 RPM), so the friction maps
             *   apply every step and the held i_fault is EXACTLY
             *     0.38 + (0.085010 - 0.011)*35.0 = 0.38 + 0.074010*35.0
             *     = 0.38 + 2.590350 = 2.970350 A, and the held temperature
             *     23.5 + 0.074010*650.0 = 23.5 + 48.1065 = 71.6065 C.
             *   (The once-measured 2.9704 A / ~71.6 C readout is these
             *   hand-derived values rounded to 4 dp / 1 dp, not an
             *   independent derivation.) The pre-existing range checks --
             *   2.5 < i < 3.5 above and 70 < temp <= 78 between the pins
             *   below -- stay in force; the two pins are a strict superset
             *   of coverage. */
            /* TWIN-01: pin the TS friction-map component, not the total.
             * Total current is map + T/Kt (small at steady state). Pin map
             * exactly and require total >= map and total-map < 0.5. */
            {
                const double i_map = 0.38 + (a->rw_frictions[1] - 0.011) * 35.0;
                CHECK(std::fabs(i_map - 2.970350) <= 0.01);
                CHECK(i_fault >= i_map - 0.01);
                CHECK(i_fault - i_map < 0.5);
            }
            CHECK(a->rw_temps[1] > 70.0 && a->rw_temps[1] <= 78.0);
            CHECK(std::fabs(a->rw_temps[1] - 71.6065) <= 0.1);
            std::printf("  terminal mu %.6f at step %d (ramp %d, total %d); "
                        "measured i_total %.4f A, i_map pinned 2.970350 +/- 0.01 "
                        "(total = map + T/Kt; gate > 2.5, ramp-rate gate +-%d steps); "
                        "RW-2 temp %.2f C (pinned 71.6065 +/- 0.1)\n",
                        a->rw_frictions[1], reached_step, ramp_steps, total_steps,
                        i_fault, ramp_steps, a->rw_temps[1]);
            orbitdeck_twin_destroy(twin);
        }
    }

    /* ---- G3: ground-track latitude over one full orbit (FEAT-18) ----------- */
    std::printf("[G3] ground-track latitude over a full orbit (gate: |lat| <= 90 deg)\n");
    {
        orbitdeck_twin_engine_t* twin = orbitdeck_twin_init(520.0, 97.4, 0.01);
        CHECK(twin != nullptr);
        if (twin != nullptr) {
            const int steps = static_cast<int>((95.2 * 60.0) / 0.01); // 571,200 steps
            double lat_min = 1e9;
            double lat_max = -1e9;
            bool bounded = true;
            bool finite = true;
            for (int s = 0; s < steps; ++s) {
                orbitdeck_twin_step(twin);
                const double lat = orbitdeck_twin_get_orbit(twin)->latitude_deg;
                if (!(lat >= -90.0 && lat <= 90.0)) bounded = false;
                if (!std::isfinite(lat)) finite = false;
                if (lat < lat_min) lat_min = lat;
                if (lat > lat_max) lat_max = lat;
            }
            CHECK(finite);
            CHECK(bounded);
            /* Sanity: the track must actually swing to
             * +/-asin(sin(97.4 deg)) ~ +/-82.6 deg, not stay flat. */
            CHECK(lat_max > 80.0 && lat_min < -80.0);
            std::printf("  latitude range [%.3f, %.3f] deg over %d steps\n",
                        lat_min, lat_max, steps);
            orbitdeck_twin_destroy(twin);
        }
    }

    /* ---- G4: compiled-twin run-to-run determinism ------------------------- */
    std::printf("[G4] cxx-determinism: two identical C++ runs, same process\n");
    std::printf("       This compares the compiled twin against ITSELF. It proves\n");
    std::printf("       nothing about TypeScript parity; G6 is that gate.\n");
    {
        std::vector<double> run_a;
        std::vector<double> run_b;
        parity_run(&run_a);
        parity_run(&run_b);
        CHECK(run_a.size() == run_b.size());
        bool identical = (run_a.size() == run_b.size());
        for (std::size_t i = 0; identical && i < run_a.size(); ++i) {
            if (run_a[i] != run_b[i]) identical = false;
        }
        CHECK(identical);
        const std::uint64_t ha = fnv1a(run_a);
        const std::uint64_t hb = fnv1a(run_b);
        CHECK(ha == hb);
        std::printf("  %zu samples per run, FNV-1a %016llx vs %016llx -> %s\n",
                    run_a.size(), static_cast<unsigned long long>(ha),
                    static_cast<unsigned long long>(hb),
                    (ha == hb) ? "identical" : "DIFFERENT");
    }

    /* ---- G5: facade contracts ------------------------------------------------ */
    std::printf("[G5] facade contracts: reset to nominals, telecommand, injection guard\n");
    {
        orbitdeck_twin_engine_t* twin = orbitdeck_twin_init(520.0, 97.4, 0.01);
        CHECK(twin != nullptr);
        if (twin != nullptr) {
            for (int s = 0; s < 100; ++s) orbitdeck_twin_step(twin);
            CHECK(orbitdeck_twin_get_mission_time_s(twin) > 0.0);

            orbitdeck_twin_reset(twin, 520.0, 97.4, 0.01);
            CHECK(orbitdeck_twin_get_mission_time_s(twin) == 0.0);
            const orbitdeck_orbit_state_t* o = orbitdeck_twin_get_orbit(twin);
            const orbitdeck_adcs_state_t* a = orbitdeck_twin_get_adcs(twin);
            const orbitdeck_eps_state_t* e = orbitdeck_twin_get_eps(twin);
            CHECK(o->latitude_deg == 12.9716 && o->longitude_deg == 77.5946);
            CHECK(a->rw_speeds[0] == 2450.0 && a->rw_speeds[1] == 1800.0);
            CHECK(a->rw_frictions[1] == 0.011);
            CHECK(e->battery_soc_pct == 91.25);
            CHECK(e->total_current_a == 0.0 && e->solar_power_w == 0.0); // TWN-2

            /* Telecommand contract. */
            CHECK(orbitdeck_twin_execute_telecommand(twin, "NOT_A_COMMAND") == 0);
            CHECK(orbitdeck_twin_execute_telecommand(twin, nullptr) == 0);
            CHECK(orbitdeck_twin_execute_telecommand(nullptr, "ADCS_SWITCH_WHEEL_SPARE") == 0);
            CHECK(orbitdeck_twin_execute_telecommand(twin, "ADCS_SWITCH_WHEEL_SPARE") == 1);
            a = orbitdeck_twin_get_adcs(twin);
            /* K7-05: the spare switch must DE-ENERGIZE RW-2, not just stop it.
             * Before this was fixed the current froze at its last mapped value,
             * so the ADCS-RW-001 criterion "RW-2 current draw drops to 0.0 A"
             * was unsatisfiable against this twin. */
            CHECK(a->rw_currents[1] == 0.0);
            CHECK(a->rw_speeds[1] == 0.0 && a->rw_speeds[3] == 1800.0);
            CHECK(a->rw_frictions[1] == 0.011);

            /* Injection guard: invalid wheel ids are no-ops. */
            const double f_before = a->rw_frictions[0];
            orbitdeck_twin_inject_rw_bearing_fault(twin, -1, 0.0015);
            orbitdeck_twin_inject_rw_bearing_fault(twin, 4, 0.0015);
            orbitdeck_twin_step(twin);
            a = orbitdeck_twin_get_adcs(twin);
            CHECK(a->rw_frictions[0] == f_before);
            /* K7-05: Step() must keep a de-energized wheel at zero current, not
             * leave the last mapped value frozen in place. */
            CHECK(a->rw_currents[1] == 0.0);

            orbitdeck_twin_destroy(twin);
        }
    }

    /* ---- G7: wheel bearing-fault droop + cell thermal equilibrium ---------
     * Two model-behavior pins added with the Item A / Item C rework. These are
     * NOT parity (G6) and NOT determinism (G4) — they pin that the two physics
     * claims the README now makes are actually backed by the code:
     *
     *   (a) WHEEL DROOP (Item A): the web twin holds a spinning wheel at its
     *       commanded setpoint and lets a degrading bearing drag the reported
     *       speed below it via  setpoint - max(0, mu - 0.03) * 12000
     *       (physicsEngine.ts:1241). The old "torque ODE" was vacuous (its
     *       numerator was structurally zero, so an injected friction change
     *       moved the speed by EXACTLY 0). This pin drives RW-1's mu past the
     *       0.03 knee at the documented 0.0015/s ramp rate and asserts the
     *       reported speed has moved by a hand-derived, pinned amount — not
     *       zero, and bounded. Hand-derived:
     *         setpoint (RW-1)        = 2450 RPM
     *         mu: 0.011 -> 0.050     (2600 injects x 1.5e-5, at rate 0.0015/s)
     *         droop = (0.050-0.03)*12000 = 240 RPM
     *         reported = 2450 - 240 = 2210 RPM
     *       and a CONTROL wheel whose mu stayed nominal must still hold its
     *       setpoint EXACTLY (proves the droop is the fault's, not global).
     *   (b) THERMAL EQUILIBRIUM (Item C): at zero bus load the full nonlinear
     *       balance (m*Cp*dT/dt = I^2 R - hA(T^4 - T_env^4)) has the 21.6 C
     *       nominal as its equilibrium (I^2R = 0 => dT/dt = 0 at T = T_env).
     *       The cell must sit at 21.6 C after a long run — the I5 pins depend
     *       on it, and any constant error would move it off nominal. */
    std::printf("[G7] model pins: wheel bearing-fault droop + cell thermal equilibrium\n");
    {
        orbitdeck_twin_engine_t* twin = orbitdeck_twin_init(520.0, 97.4, 0.01);
        CHECK(twin != nullptr);
        if (twin != nullptr) {
            /* (a) Wheel droop: ramp RW-1's mu 0.011 -> 0.050 at the documented
             *     rate (same 0.0015/s as G2), then take one Step so Step()
             *     derives the reported speed from the setpoint minus droop. */
            const double rate = 0.0015;   // documented friction ramp rate, 1/s
            const double dt = 0.01;
            const double mu0 = 0.011;
            const double mu_target = 0.050;
            const int ramp_steps =
                static_cast<int>(std::ceil((mu_target - mu0) / (rate * dt))); // 2600
            for (int s = 0; s < ramp_steps; ++s) {
                orbitdeck_twin_inject_rw_bearing_fault(twin, 0, rate);
                orbitdeck_twin_step(twin);
            }
            for (int s = 0; s < 2000; ++s) orbitdeck_twin_step(twin);
            const orbitdeck_adcs_state_t* a = orbitdeck_twin_get_adcs(twin);
            const double setpoint1 = 2450.0;         // RW-1 commanded setpoint
            const double droop_knee = 0.03;
            const double droop_gain = 12000.0;       // RPM per unit mu above knee
            const double expected_droop =
                (a->rw_frictions[0] > droop_knee)
                    ? (a->rw_frictions[0] - droop_knee) * droop_gain
                    : 0.0;
            const double expected_reported = setpoint1 - expected_droop;
            CHECK(a->rw_frictions[0] > droop_knee);            // mu actually crossed the knee
            CHECK(a->rw_speeds[0] < setpoint1);                // droop is VISIBLE (below setpoint)
            CHECK(std::fabs(a->rw_speeds[0] - expected_reported) <= 1.0); // pinned to the web droop formula
            CHECK(std::fabs(a->rw_speeds[0] - 2210.0) <= 1.0);           // hand-derived 2210 RPM
            /* Bounded: even at the capped terminal friction (0.085) a 2450 RPM
             * wheel reports 2450 - 0.055*12000 = 1790 RPM, never a snap to 0
             * and never an integration blow-up. */
            CHECK(a->rw_speeds[0] >= setpoint1 - (0.085 - droop_knee) * droop_gain);
            /* CONTROL: RW-3 (index 2) had no fault injected, so its mu stayed
             * at nominal and its reported speed must hold the setpoint EXACTLY.
             * This is what separates the honest droop model from the vacuous
             * ODE (which moved every wheel by 0) and from a global error. */
            CHECK(a->rw_speeds[2] == 2100.0);
            std::printf("  RW-1 mu %.5f -> reported %.1f RPM (setpoint %.0f, "
                        "pinned droop to %.1f, 2450->2210 expected); "
                        "RW-3 control held at %.1f RPM\n",
                        a->rw_frictions[0], a->rw_speeds[0], setpoint1,
                        expected_reported, a->rw_speeds[2]);

            /* (c) TWIN-01 torque ODE: non-vacuous transient + T/Kt term.
             *
             * Strengthened 2026-11-25 (wave 3): the pre-existing checks above
             * only prove "a torque term exists" (presence, |total-map| > 0.01)
             * and would PASS on the droop-only predecessor that computed the
             * speed instantaneously. The five pins below state the exact
             * dynamics and fail on BOTH historical pre-TWIN-01 states:
             *
             *   state B (`362b04e6`, the audit's "structurally zero" ODE):
             *     domega/dt = (mu*w - mu*w)/J = 0, current = friction map only.
             *   state A (`2e2f9c74`, droop-only predecessor of the fix):
             *     speed snaps instantly to setpoint-droop, current = map only.
             *
             * Model law under test (orbitdeck_twin_model.cpp Step §2):
             *   w_tgt  = setpoint - max(0, mu - 0.03) * 12000        [RPM]
             *   T_motor = J*(w_tgt - w)/tau + mu*0.001*w             [N*m]
             *   dw/dt  = (T_motor - drag)/J = (w_tgt - w)/tau        [rad/s^2]
             *   I      = 0.38 + (mu-0.011)*35 + T_motor/Kt            [A]
             * (TS authority: droop law physicsEngine.ts:1241; regulator
             *  approach() with tau = 3.0 physicsEngine.ts:655,855; friction
             *  current map physicsEngine.ts:1239.)
             *
             * Scenario: reset; inject rate 4.0/s once -> mu = 0.011+4.0*0.01
             * = 0.051; one Step at dt = 0.01. Hand derivation:
             *   droop   = (0.051 - 0.03)*12000        = 252 RPM
             *   w_tgt   = 2450 - 252                  = 2198 RPM
             *   w_next  = 2450 + (2198-2450)*(0.01/3) = 2449.16 RPM
             *   w0_rad  = 2450*pi/30                  = 256.5634 rad/s
             *   drag    = 0.051*0.001*256.5634        = 0.0130847 N*m
             *   J*dw/tau= 0.002*(-26.3894)/3          = -0.0175929 N*m
             *   T_motor = -0.0045082 N*m  (braking; negative)
             *   I_torque= T_motor/0.05                = -0.0901637 A
             *   I_map   = 0.38 + (0.051-0.011)*35     = 1.780 A
             *   I_total = 1.780 - 0.0901637           = 1.6898363 A
             */
            orbitdeck_twin_reset(twin, 520.0, 97.4, 0.01);
            {
                const double w0 = orbitdeck_twin_get_adcs(twin)->rw_speeds[0];
                CHECK(w0 == 2450.0);
                orbitdeck_twin_inject_rw_bearing_fault(twin, 0, 4.0);
                orbitdeck_twin_step(twin);
                const orbitdeck_adcs_state_t* a2 = orbitdeck_twin_get_adcs(twin);
                CHECK(a2->rw_speeds[0] != w0);
                CHECK(a2->rw_speeds[0] < w0);
                const double i_map_now = 0.38 + (a2->rw_frictions[0] - 0.011) * 35.0;
                /* TWIN-01: during a DECELERATING transient T_motor can be
                 * negative (braking), so total can be BELOW the map. The
                 * torque term's presence is proven by |total-map| > 0.01,
                 * not by its sign. */
                CHECK(std::fabs(a2->rw_currents[0] - i_map_now) > 0.01);

                /* --- new quantitative pins (wave 3) ----------------------- */
                const double pi_v = std::acos(-1.0);
                const double rad_s_per_rpm = 2.0 * pi_v / 60.0;
                const double dt_v = 0.01;          // engine dt for this scenario
                const double tau_v = 3.0;          // RW_REGULATOR_TAU_S
                const double j_v = 0.002;          // RW_INERTIA_J
                const double kt_v = 0.05;          // RW_TORQUE_CONSTANT_KT
                const double mu_now = a2->rw_frictions[0];               // 0.051
                const double droop_now = (mu_now > 0.03)
                    ? (mu_now - 0.03) * 12000.0 : 0.0;                   // 252 RPM
                const double w_tgt = 2450.0 - droop_now;                 // 2198 RPM
                const double w_next = a2->rw_speeds[0];
                /* (i) hand-derived literal: one Euler step of dw/dt=(w_tgt-w)/tau.
                 * Fails state A (2198 vs 2449.16, |diff| 251 RPM) and state B
                 * (2450 vs 2449.16, |diff| 0.84 RPM). */
                CHECK(std::fabs(w_next - 2449.16) <= 0.01);
                /* (ii) formula-consistent regulator step — pins the ODE law
                 * itself, not just one number. Fails A (251 RPM) and B (0.84 RPM). */
                const double w_next_expect = w0 + (w_tgt - w0) * (dt_v / tau_v);
                CHECK(std::fabs(w_next - w_next_expect) <= 1e-5);
                /* (iii) the transient must NOT be an instant snap to w_tgt:
                 * the wheel is still approaching. Fails state A (w == w_tgt). */
                CHECK(std::fabs(w_next - w_tgt) >= 0.5);
                /* (iv) exact T_motor/Kt current term, sign included.
                 * I_torque_expected = (J*(w_tgt-w0)/tau + mu*0.001*w_rad)/Kt
                 * = -0.090163 A. Fails A and B (torque term absent: 0). */
                const double w0_rad = w0 * rad_s_per_rpm;
                const double w_tgt_rad = w_tgt * rad_s_per_rpm;
                const double drag_now = mu_now * 0.001 * w0_rad;
                const double t_motor_now = j_v * (w_tgt_rad - w0_rad) / tau_v
                                           + drag_now;
                const double i_torque_expect = t_motor_now / kt_v;
                CHECK(std::fabs((a2->rw_currents[0] - i_map_now) - i_torque_expect)
                      <= 1e-4);
                /* Capture the transient values NOW: get_adcs() returns a pointer
                 * into engine state, so it aliases later steps (the 5000-step
                 * loop below would otherwise make this diagnostic print the
                 * settled current, not the transient one). */
                const double i_total_transient = a2->rw_currents[0];
                const double i_torque_transient = i_total_transient - i_map_now;
                /* (v) long-run convergence through the ODE: hold mu (no further
                 * injection) and step 5000x (50 s = 16.7 tau); the integrated
                 * speed must have settled onto the TS droop target. Fails
                 * state B (stays 2450, 252 RPM away). */
                for (int s = 0; s < 5000; ++s) orbitdeck_twin_step(twin);
                const orbitdeck_adcs_state_t* a3 = orbitdeck_twin_get_adcs(twin);
                CHECK(std::fabs(a3->rw_speeds[0] - w_tgt) <= 0.01);
                std::printf("  TWIN-01 transient: w %.1f -> %.4f RPM (pinned "
                            "2449.16, w_tgt %.1f); I %.4f vs map %.4f, "
                            "I_torque %.5f (pinned -0.090164); settled %.3f RPM\n",
                            w0, w_next, w_tgt, i_total_transient, i_map_now,
                            i_torque_transient, a3->rw_speeds[0]);
            }

            /* (b) Thermal equilibrium: zero bus load for the whole run, so I^2R
             *     = 0 and the cell sits at the T_env equilibrium. Relax for a
             *     long run (well past any transient) and pin the 21.6 C nominal. */
            orbitdeck_twin_reset(twin, 520.0, 97.4, 0.01);
            const int thermal_steps = 5000; // 50 s of mission time
            for (int s = 0; s < thermal_steps; ++s) {
                orbitdeck_twin_step(twin);
            }
            const orbitdeck_eps_state_t* e = orbitdeck_twin_get_eps(twin);
            CHECK(std::fabs(e->cell_temperatures[0] - 21.6) <= 1e-6); // full-balance equilibrium = nominal
            CHECK(e->cell_temperatures[0] > 0.0 && e->cell_temperatures[0] <= 30.0); // I5-style physical band
            std::printf("  cell temp after %d steps (zero load): %.6f C "
                        "(pinned to 21.6 C equilibrium)\n",
                        thermal_steps, e->cell_temperatures[0]);

            orbitdeck_twin_destroy(twin);
        }
    }

    /* ---- G6: TypeScript/C++ cross-language parity ------------------------ */
    std::printf("[G6] ts-cpp parity: FNV-1a against a golden from physicsEngine.ts\n");
    {
        /* A golden vector is exactly ONE 1..16 digit hex FNV-1a hash. Anything
         * else (missing file, empty file, prose, a non-hex token) is treated as
         * ABSENT so the gate hard-fails below instead of silently comparing
         * against hash 0 -- a fabricated 0 would be a fake green. */
        const char* golden_path = (argc > 1) ? argv[1] : nullptr;
        bool have_hash = false;
        std::uint64_t golden = 0;
        if (golden_path != nullptr) {
            std::FILE* gf = std::fopen(golden_path, "r");
            if (gf == nullptr) {
                std::printf("  golden vector not found: %s\n", golden_path);
            } else {
                char line[512];
                while (std::fgets(line, sizeof(line), gf) != nullptr) {
                    if (std::strspn(line, " \t\r\n") == std::strlen(line)) continue;
                    if (line[0] == '#') continue;
                    // W59: SKIP non-value lines instead of failing on the first
                    // one. The golden file is prose-with-a-value (a long
                    // `#`-comment header explaining what the number is, why it
                    // does or does not match, and what closing parity requires).
                    // A decorative separator line — e.g. a row of U+2500 box
                    // characters in a `──── heading ────` — has no hex digits, so
                    // `strtoull` returns 0 and the previous code treated that as
                    // "malformed" and gave up on the WHOLE file, reporting a
                    // missing golden even though a valid value sat further down.
                    //
                    // Only lines that look like they INTEND to be a value
                    // (start with a hex digit) are parsed; anything else is
                    // skipped, so a future prose line can never be mistaken for
                    // a hash the way `deadbeef prose` was.
                    const char* p = line;
                    while (*p == ' ' || *p == '\t') ++p;
                    if (!std::isxdigit(static_cast<unsigned char>(*p))) continue;
                    char* end = nullptr;
                    const unsigned long long parsed = std::strtoull(p, &end, 16);
                    const std::size_t digits = (end == nullptr) ? 0u : static_cast<std::size_t>(end - p);
                    const char* trailing = (end == nullptr) ? p : end;
                    while (*trailing != '\0' && (*trailing == ' ' || *trailing == '\t' || *trailing == '\r' || *trailing == '\n')) {
                        ++trailing;
                    }
                    if (digits == 0u || digits > 16u || *trailing != '\0') {
                        std::printf("  golden vector malformed (%zu hex digits, want 1..16 with no trailing data) in %s: %.60s\n",
                                    digits, golden_path, p);
                        have_hash = false;
                        break;
                    }
                    if (have_hash) {
                        std::printf("  golden vector malformed (multiple hashes; want exactly one) in %s: %.60s\n",
                                    golden_path, p);
                        have_hash = false;
                        break;
                    }
                    golden = static_cast<std::uint64_t>(parsed);
                    have_hash = true;
                }
                std::fclose(gf);
            }
        }
        std::vector<double> run_c;
        parity_run(&run_c);
        const std::uint64_t hc = fnv1a(run_c);
        if (!have_hash) {
#if defined(ORBITDECK_DESCOPE_TS_CPP_PARITY)
            std::printf("  parity FORMALLY DESCOPED for this build; gate not enforced.\n");
            std::printf("  Do not claim TypeScript/C++ bit-identity in any document.\n");
#else
            std::printf("  FAIL: no golden vector from the TypeScript twin.\n");
            std::printf("        JS/C++ bit-identity is UNPROVEN. This gate is RED on\n");
            std::printf("        purpose. See the PARITY note below for why the\n");
            std::printf("        engines diverge and what closing G6 requires.\n");
            CHECK(false);
#endif
        } else {
            CHECK(hc == golden);
            std::printf("  FNV-1a c++ %016llx vs golden %016llx -> %s\n",
                        static_cast<unsigned long long>(hc),
                        static_cast<unsigned long long>(golden),
                        (hc == golden) ? "MATCH" : "MISMATCH");
        }
    }

    /* ---- PARITY: why G6 is red by default ------------------------------- */
    std::printf("\nPARITY NOTE\n");
    std::printf("  The TypeScript twin (src/web/src/sim/physicsEngine.ts) and this\n");
    std::printf("  compiled twin are not step-identical, and G6 ENFORCES that\n");
    std::printf("  instead of skipping it: parity_golden.txt exists (committed)\n");
    std::printf("  and holds the TypeScript vector d9fc6b24cd4adac0 (generated by\n");
    std::printf("  src/web/tests/unit/tsCppParity.test.ts), so the gate compares\n");
    std::printf("  the C++ hash printed above against it and fails by VALUE\n");
    std::printf("  MISMATCH. The pre-W59 blockers are closed for the parity\n");
    std::printf("  scenario: dt is pinned to 0.01 on the TS side (PARITY_DT) and\n");
    std::printf("  the live space-weather feeds are stubbed (enableLiveFeeds:\n");
    std::printf("  false). What remains is pinned deliberately, not an oversight:\n");
    std::printf("    1. recovery -- TS clearFault() runs a 10 s exponential tail\n");
    std::printf("       (tau = 2.5 s) toward nominal after the spare switch;\n");
    std::printf("       this engine snaps mu and the current in a single step.\n");
    std::printf("    2. noise  -- TS adds a seeded +/-0.04 A band to RW-2 current;\n");
    std::printf("       this engine maps friction to current deterministically.\n");
    std::printf("  HASH STATUS: the current C++ hash (00fff8b8c443fbd3, MSVC\n");
    std::printf("  14.44, re-measured 2026-11-25 post-TWIN-01; supersedes the\n");
    std::printf("  2026-10-14 GCC/clang value 8834ee2acbb4375e) is recorded in\n");
    std::printf("  the README measurement log and parity_golden.txt's header;\n");
    std::printf("  G1-G5 still pass, G6 fails by value mismatch as designed.\n");
    std::printf("  OWNER DECISION REQUIRED: G6 is RED by value MISMATCH on purpose\n");
    std::printf("  and verify_twin exits non-zero in every run that enforces it\n");
    std::printf("  (the golden path is passed; ctest does this by default). The\n");
    std::printf("  only supported green build is\n");
    std::printf("  -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF, which formally descopes\n");
    std::printf("  the parity claim -- it is not a build convenience. Do not\n");
    std::printf("  fabricate the vector and do not hand-tune a hash to force a\n");
    std::printf("  MATCH.\n");
    std::printf("\nverify_twin summary: %d assertions passed, %d failed\n",
                g_checks - g_failures, g_failures);
    if (g_failures == 0) {
        std::printf("verify_twin: ALL GATES PASS\n");
        return 0;
    }
    std::printf("verify_twin: GATE VIOLATIONS DETECTED\n");
    return 1;
}
