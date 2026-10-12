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
 *                 i_fault > 2.5 A (README threshold; measured ~2.97 A).
 *                 Other wheels stay < 0.5 A.
 *   G3 ground   : ground-track latitude stays within +/-90 deg for a full
 *                 orbit (95.2 min) — the FEAT-18 fix.
 *   G4 cxx-determ : two identical C++ runs produce identical output vectors
 *                 (per-field compare + FNV-1a hash). This compares the
 *                 compiled twin against ITSELF and proves nothing about
 *                 TypeScript parity; G6 is that gate.
 *   G5 facade     : reset returns state to nominals; telecommand contract;
 *                 fault-injection wheel-id guard.
 *   G6 ts-cpp     : FNV-1a of the same run against a golden vector captured
 *                 from physicsEngine.ts. RED unless that vector exists — see
 *                 the PARITY note printed at the end of this harness.
 *
 * Replicates the intent of tests/numerical/verify_twin_physics.py:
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
            /* TWN-2 nominals: zero load / zero panel => SoC exactly conserved. */
            CHECK(std::fabs(e->battery_soc_pct - 91.25) < 1e-9);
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
    std::printf("[G2] fault run: RW-2 friction ramp 0.011 -> 0.085 (gate: i_fault > 2.5 A)\n");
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
            /* Ramp-progress gate (K7-31): replaced the redundant `i_fault > 2.0`,
             * which the stricter `> 2.5` below already subsumed. This one is a
             * DIFFERENT claim: friction must actually climb at the documented
             * 0.0015/s rate and reach terminal mu within the computed window --
             * it fails if the ramp is skipped, jumped, or applied at the wrong rate. */
            CHECK(reached_step >= ramp_steps - 2 && reached_step <= ramp_steps + 2);
            CHECK(i_fault > 2.5);  // README-documented threshold (reachable: mapping 35.0 A/unit)
            CHECK(i_fault < 3.5);  // sanity: no runaway
            CHECK(others_ok);
            CHECK(finite);
            CHECK(a->rw_temps[1] > 70.0 && a->rw_temps[1] <= 78.0);
            std::printf("  terminal mu %.6f at step %d (ramp %d, total %d); "
                        "measured i_fault %.4f A (gate > 2.5, ramp-rate gate +-%d steps); "
                        "RW-2 temp %.2f C\n",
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
            std::printf("        purpose. See the PARITY note below for what must be\n");
            std::printf("        closed before a vector can be captured.\n");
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
    std::printf("  compiled twin are NOT currently comparable step-for-step:\n");
    std::printf("    1. cadence — the TS step is update(dtSeconds = 0.1), a caller-\n");
    std::printf("       supplied 10 Hz tick; this engine is fixed 100 Hz (dt 0.01).\n");
    std::printf("    2. noise  — TS advances a seeded noise cursor once per tick,\n");
    std::printf("       keyed to the tick index; this engine has no such term.\n");
    std::printf("    3. inputs — TS pulls live space-weather feeds and a spacecraft\n");
    std::printf("       registry at runtime; this engine is closed and offline.\n");
    std::printf("  A golden vector therefore cannot be captured honestly yet. Close\n");
    std::printf("  the three gaps above (pin dt, stub feeds, align the noise term),\n");
    std::printf("  capture one, and this gate goes green. Until then no document\n");
    std::printf("  may claim the twins are numerically identical.\n");
    std::printf("  OWNER DECISION REQUIRED: G6 is RED on purpose and verify_twin exits\n");
    std::printf("  non-zero until parity_golden.txt exists. The only supported way to\n");
    std::printf("  build green is -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF, which formally\n");
    std::printf("  descopes the parity claim -- it is not a build convenience. Do not\n");
    std::printf("  fabricate the vector and do not hand-tune a hash to force a MATCH.\n");
    std::printf("\nverify_twin summary: %d assertions passed, %d failed\n",
                g_checks - g_failures, g_failures);
    if (g_failures == 0) {
        std::printf("verify_twin: ALL GATES PASS\n");
        return 0;
    }
    std::printf("verify_twin: GATE VIOLATIONS DETECTED\n");
    return 1;
}
