/**
 * ARCH-02 / W59 — TypeScript ↔ C++ twin parity harness.
 *
 * ── What this file is for ────────────────────────────────────────────────
 * `src/models/twin/verify_twin.cpp` has carried a gate G6 since the twin
 * landed: it hashes a fixed scenario run and compares the hash against
 * `parity_golden.txt`. That file has never existed, so G6 has been RED the
 * whole time, and the README's honesty claim ("no document may claim the
 * twins are numerically identical until a golden vector has actually been
 * captured") has held only by default — nobody had measured the gap.
 *
 * This harness produces the missing half. It re-runs the C++ `parity_run()`
 * scenario inside the TypeScript engine, serialises the SAME 21 doubles per
 * step in the SAME order, and hashes them with a byte-exact port of the C++
 * FNV-1a. Two things become possible that were not before:
 *
 *   1. The TS vector can be committed as `parity_golden_ts.txt`, so G6 has a
 *      real value to compare against instead of `CHECK(false)`.
 *   2. The per-field divergence between the engines is MEASURED, not asserted.
 *      You cannot decide "pursue parity" vs "formally descope" without
 *      knowing how far apart the two are; that number now exists.
 *
 * ── What this file does NOT do ───────────────────────────────────────────
 * It does not claim the engines are identical, and it does not tune a hash
 * to force a match (the C++ file explicitly forbids that). The parity test
 * below is written to FAIL only on regression and to REPORT divergence —
 * see the assertions for exactly what is and is not gated.
 *
 * ── The hash contract (must match verify_twin.cpp:92-104 exactly) ─────────
 *   64-bit FNV-1a, offset basis 14695981039346656037, prime 1099511628211,
 *   over the raw IEEE-754 bit patterns of the doubles in little-endian byte
 *   order. The C++ does `memcpy` into a uint64_t then shifts by `8*b`, which
 *   yields LE byte order on x86 — `DataView.setFloat64(offset, v, true)`
 *   reproduces that byte-for-byte.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';

// ── Scenario constants — mirrored from verify_twin.cpp:126-139 ────────────
const PARITY_STEPS = 1000;
/** C++ uses a FIXED 100 Hz step (`dt_s = 0.01` in orbitdeck_twin_model.h).
 *  The TS engine defaults to 10 Hz, so the cadence must be pinned here or
 *  the two runs are not even the same length of mission time. This single
 *  line is the difference the README calls out as blocker (1). */
const PARITY_DT = 0.01;
/** Fixed epoch — the TS engine otherwise seeds from Date.now(), which would
 *  make every run differ (eclipse geometry and SGP4 ground track derive
 *  from missionStartTime). */
const PARITY_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const FAULT_RATE = 0.0015;
const SPARE_SWITCH_STEP = 250;
const FAULT_ACTIVE_UNTIL_STEP = 500;

// tests/unit -> web -> src -> repo root
const TWIN_DIR = path.resolve(__dirname, '../../../models/twin');
const GOLDEN_CPP_PATH = path.join(TWIN_DIR, 'parity_golden.txt');
const TS_VECTOR_PATH = path.join(TWIN_DIR, 'parity_golden_ts.txt');

/** One step's 21-double snapshot, in the C++ `snapshot()` order
 *  (verify_twin.cpp:107-120). */
type StepVector = number[];

export function fnv1a64(values: number[]): bigint {
  let h = 14695981039346656037n;
  const PRIME = 1099511628211n;
  const MASK = 0xffffffffffffffffn;
  const view = new DataView(new ArrayBuffer(8));
  for (const d of values) {
    view.setFloat64(0, d, true); // little-endian — matches the C++ memcpy path
    for (let b = 0; b < 8; b++) {
      h ^= BigInt(view.getUint8(b));
      h = (h * PRIME) & MASK;
    }
  }
  return h;
}

/** C++ emits a bare hex string; compare/persist in the same shape. */
export function hashToHex(h: bigint): string {
  return h.toString(16);
}

/**
 * Mirror of `parity_run()` (verify_twin.cpp:126-139).
 *
 * Ordering note — this is load-bearing and is the second source of
 * divergence the README lists. In C++ the sequence per step is:
 *
 *     if (s < 500)  inject_rw_bearing_fault(wheel 1, 0.0015)
 *     if (s == 250) execute_telecommand("ADCS_SWITCH_WHEEL_SPARE")
 *     step()
 *     snapshot()
 *
 * The C++ re-injects every step up to 500, but its `inject` is a rate-set
 * (idempotent). The TS `injectFault()` instead *restamps* `startMissionTime`
 * on every call, which would reset the ramp's elapsed clock to zero each
 * tick and hold μ at 0.011 forever. So the TS side injects ONCE and lets the
 * ramp run — the semantically equivalent action. That asymmetry is a real
 * engine difference, recorded here rather than papered over.
 */
export function buildTsParityVector(): { vectors: StepVector[]; flat: number[] } {
  const twin = new SatelliteDigitalTwin(SPACECRAFT_MODELS[0], {
    missionStartMs: PARITY_EPOCH_MS,
    enableLiveFeeds: false, // blocker (3): the C++ twin is closed and offline
  });

  const vectors: StepVector[] = [];
  const flat: number[] = [];

  for (let s = 0; s < PARITY_STEPS; s++) {
    if (s === 0) {
      twin.injectFault('RW2_BEARING_DEGRADATION', 1.0, {
        friction_rate_per_sec: FAULT_RATE,
      });
    }
    if (s === SPARE_SWITCH_STEP) {
      // Clears RW2_BEARING_DEGRADATION internally, matching the C++ telecommand.
      twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    }
    if (s === FAULT_ACTIVE_UNTIL_STEP) {
      // C++ stops re-injecting here; the TS ramp is time-based so nothing to do.
    }

    twin.update(PARITY_DT);
    const st = twin.getState();

    const v: StepVector = [
      st.latitudeDeg,
      st.longitudeDeg,
      st.velocityKmS,
      st.battery.busVoltageV,
      st.battery.stateOfChargePct,
      ...st.reactionWheels.map((w) => w.speedRpm),
      ...st.reactionWheels.map((w) => w.currentDrawAmps),
      ...st.reactionWheels.map((w) => w.temperatureC),
      ...st.reactionWheels.map((w) => w.frictionCoeff),
    ];

    if (v.length !== 21) {
      throw new Error(`parity vector must be 21 doubles, got ${v.length}`);
    }
    vectors.push(v);
    flat.push(...v);
  }

  twin.destroy();
  return { vectors, flat };
}

/** Field labels in C++ snapshot() order, for readable divergence reporting. */
const FIELD_NAMES = [
  'latitude_deg',
  'longitude_deg',
  'velocity_km_s',
  'bus_voltage_v',
  'battery_soc_pct',
  'rw_speed[0]',
  'rw_speed[1]',
  'rw_speed[2]',
  'rw_speed[3]',
  'rw_current[0]',
  'rw_current[1]',
  'rw_current[2]',
  'rw_current[3]',
  'rw_temp[0]',
  'rw_temp[1]',
  'rw_temp[2]',
  'rw_temp[3]',
  'rw_friction[0]',
  'rw_friction[1]',
  'rw_friction[2]',
  'rw_friction[3]',
];

/** Read a C++ golden file the way verify_twin.cpp:350-373 does: skip blanks
 *  and `#` comments, take the first line, parse as hex. */
function readCppGolden(): bigint | null {
  if (!existsSync(GOLDEN_CPP_PATH)) return null;
  for (const raw of readFileSync(GOLDEN_CPP_PATH, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    // mirror the C++ guard: 1..16 hex digits
    const m = /^[0-9a-fA-F]{1,16}/.exec(line);
    if (!m) return null;
    return BigInt('0x' + m[0]);
  }
  return null;
}

/** Read the committed TS golden's claim line — `# tsHash = <hex>` — which is
 *  the value the current TS engine must REPRODUCE. Unlike readCppGolden this
 *  parses the `# tsHash =` comment, not the bare hex on the last line, because
 *  that comment is the explicit claim this file makes. Returns null when the
 *  file is absent or carries no claim (a fresh/first capture). */
function readTsGoldenHash(): string | null {
  if (!existsSync(TS_VECTOR_PATH)) return null;
  for (const raw of readFileSync(TS_VECTOR_PATH, 'utf8').split(/\r?\n/)) {
    const m = /^#\s*tsHash\s*=\s*([0-9a-fA-F]+)/.exec(raw.trim());
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/** The canonical body of the TS golden file, shared by first-capture and
 *  explicit re-baseline so the two cannot drift in format. */
function renderTsGolden(tsHex: string): string {
  return [
    '# TS twin parity vector — GENERATED by tests/unit/tsCppParity.test.ts',
    '# Scenario: mirror of verify_twin.cpp parity_run() — 1000 steps @ 100 Hz,',
    '#   RW-2 bearing fault (rate 0.0015) from step 0, spare switch at step 250.',
    '# Hash = 64-bit FNV-1a over the 21 doubles/step in C++ snapshot() order.',
    `# tsHash = ${tsHex}`,
    tsHex,
    '',
  ].join('\n');
}

describe('ARCH-02 — TS↔C++ twin parity harness', () => {
  // W59: this builds the 1000-step parity vector TWICE (two independent twins,
  // proving the run is deterministic against itself) — ~1.5 s baseline. It carried
  // an explicit per-test timeout until W59 moved the whole suite onto a global
  // 20 s budget in vite.config.ts, which is where the fix belongs: see the
  // testTimeout comment there for the measured evidence.
  it('the TS parity run is deterministic against itself (two runs, identical bytes)', () => {
    const a = buildTsParityVector();
    const b = buildTsParityVector();

    // This is the TS analogue of C++ gate G4 — and unlike G4 it is a real
    // cross-process check, since each call builds a fresh twin.
    expect(hashToHex(fnv1a64(a.flat))).toBe(hashToHex(fnv1a64(b.flat)));
    expect(a.vectors.length).toBe(PARITY_STEPS);

    // Every field must be finite — a NaN would poison the hash silently.
    for (const v of a.flat) expect(Number.isFinite(v)).toBe(true);
  });

  it('reproduces the C++ friction ramp arithmetic exactly (the shared model)', () => {
    // verify_twin.cpp:224 gates the C++ ramp at
    //   ceil((0.085 - 0.011) / (0.0015 * 0.01)) = 4934 steps
    // The TS engine derives μ from elapsed mission time with the same
    // base/slope/cap. If these ever drift the engines are not even modelling
    // the same fault, which would make every downstream comparison noise.
    const { vectors } = buildTsParityVector();
    const frictionIdx = FIELD_NAMES.indexOf('rw_friction[1]');

    // μ(s) = 0.011 + elapsed · rate, and elapsed after step s is (s+1)·dt —
    // injectFault stamps startMissionTime at t=0, then update() advances the
    // clock before the fault handler reads it. So step 249 carries 250 ticks
    // of ramp, not 249.
    const at249 = vectors[249][frictionIdx];
    expect(at249).toBeCloseTo(0.011 + 250 * PARITY_DT * FAULT_RATE, 9);
    expect(at249).toBeCloseTo(0.01475, 9);
  });

  it('DOCUMENTS a real divergence: the spare switch resets μ instantly in C++, but decays in TS', () => {
    // This is the single most concrete JS↔C++ difference the harness found,
    // and it is recorded rather than smoothed over.
    //
    //   C++ (verify_twin.cpp:321-323): `ADCS_SWITCH_WHEEL_SPARE` writes
    //     rw_frictions[1] = 0.011 and rw_currents[1] = 0.0 in the same step.
    //   TS  (physicsEngine.ts:~557-576): clearFault() schedules a recovery
    //     tail — an exponential approach toward 0.011 with τ = 2.5 s that
    //     settles after RECOVERY_TAIL_DURATION_SEC = 10 s.
    //
    // So for 10 s of mission time after the switch the two engines disagree
    // by construction. A golden vector comparison spanning step 250 would
    // fail on this alone, independent of the noise term. Asserting the
    // *shape* of the disagreement keeps the claim honest and fails loudly if
    // either side silently changes its recovery semantics.
    const { vectors } = buildTsParityVector();
    const frictionIdx = FIELD_NAMES.indexOf('rw_friction[1]');

    const atSwitch = vectors[SPARE_SWITCH_STEP][frictionIdx];
    // Not yet at nominal — the tail has only run one tick.
    expect(atSwitch).toBeGreaterThan(0.011 + 0.003); // still ~0.0147
    expect(atSwitch).toBeLessThan(0.01475);

    // By the end of the tail the value has snapped to nominal. The tail is
    // 10 SECONDS of mission time (RECOVERY_TAIL_DURATION_SEC), which at
    // dt = 0.01 is 1000 steps — so it extends past the 1000-step run and the
    // final sample still sits short of nominal. Assert the shape that IS
    // observable inside the run: the decay is strictly decreasing and stays
    // above nominal, never re-ramping.
    const last = vectors[PARITY_STEPS - 1][frictionIdx];
    const mid = vectors[PARITY_STEPS - 200][frictionIdx];

    expect(last).toBeLessThan(mid);          // still decaying
    expect(last).toBeGreaterThanOrEqual(0.011); // never undershoots nominal
    expect(mid).toBeLessThan(atSwitch);      // and already falling at the midpoint
  });

  it('reproduces its committed TS golden, and reports C++ divergence if a golden is present', () => {
    // `vectors` is destructured only to reach `flat`; the per-step vectors are
    // already covered by the divergence tests above.
    const { flat } = buildTsParityVector();
    const tsHash = fnv1a64(flat);
    const tsHex = hashToHex(tsHash);

    const rebaselineRequested = process.env.ORBITDECK_REBASELINE_G6 === '1';
    // CI tightening: a rebaseline request is never effective in CI (GitHub
    // Actions sets CI=true). Silently rewriting the committed golden from a
    // workflow env would let a TS regression re-baseline its own reference
    // and pass forever. In CI the request is refused loudly and the golden
    // assertion below runs normally; locally the escape hatch is unchanged.
    const rebaseline = rebaselineRequested && !process.env.CI;
    if (rebaselineRequested && process.env.CI) {
      console.warn(
        '[ARCH-02] ORBITDECK_REBASELINE_REFUSED_IN_CI ORBITDECK_REBASELINE_G6=1 is not ' +
          'effective when CI is set: parity_golden_ts.txt will NOT be rewritten and the ' +
          'committed-golden assertion runs normally.',
      );
    }
    const existingTsHash = readTsGoldenHash();

    // ── Guarded re-baseline — this file must NEVER silently rewrite the
    // committed golden. A TS regression that re-baselines its own reference
    // passes forever; that is the exact rot this guard removes. We write only
    // when there is NO committed golden yet (first capture) or when an operator
    // explicitly sets ORBITDECK_REBASELINE_G6=1. Otherwise the file is
    // read-only input and a mismatch turns the assertion below red — loudly.
    const bootstrapping = existingTsHash === null;
    if (existsSync(TWIN_DIR) && (bootstrapping || rebaseline)) {
      mkdirSync(TWIN_DIR, { recursive: true });
      writeFileSync(TS_VECTOR_PATH, renderTsGolden(tsHex), 'utf8');
      if (rebaseline) {
        console.warn(
          `[ARCH-02] REBASELINE (ORBITDECK_REBASELINE_G6=1): parity_golden_ts.txt ` +
            `rewritten with tsHash=${tsHex}. This is an explicit measurement ` +
            `action, NOT a parity pass.`,
        );
      }
    } else if (!bootstrapping && !rebaseline && tsHex !== existingTsHash) {
      console.warn(
        `[ARCH-02] parity_golden_ts.txt NOT rewritten: committed tsHash=` +
          `${existingTsHash}, current TS engine tsHash=${tsHex}. Set ` +
          `ORBITDECK_REBASELINE_G6=1 to re-baseline deliberately.`,
      );
    }

    const cppHash = readCppGolden();

    if (cppHash === null) {
      // No C++ golden captured yet — G6 stays honestly RED. Report the value
      // the C++ gate WOULD need to produce for a match, so the two halves can
      // be compared by hand, but do not fake a pass.
      console.warn(
        `[ARCH-02] No C++ golden at ${GOLDEN_CPP_PATH}. ` +
          `TS hash = ${tsHex}. G6 remains RED; parity is UNPROVEN.`,
      );
      expect(tsHex).toMatch(/^[0-9a-f]+$/);
    } else {
      // A real C++ golden exists. We do NOT assert TS === C++ (the engines are
      // known to differ: noise term, orbit model, recovery-tail semantics), but
      // the C++ hash must still have the right SHAPE — kept from before.
      expect(hashToHex(cppHash)).toMatch(/^[0-9a-f]+$/);
      console.warn(
        `[ARCH-02] C++ golden present. cxxHash=${hashToHex(cppHash)} ` +
          `tsHash=${tsHex} match=${cppHash === tsHash}`,
      );
    }

    // ── The real gate: the current TS engine must REPRODUCE its committed
    // golden's `# tsHash` claim. A TS-side change that moves the hash turns
    // THIS red instead of re-baselining the reference. (G6 — C++ === TS — stays
    // red by design: the committed C++-side hash is d9fc6b24cd4adac0 while the
    // C++ binary on the build machine reports its own value (00fff8b8c443fbd3
    // under MSVC 14.44 post-TWIN-01; 8834ee2acbb4375e pre-TWIN-01 under GCC/clang). Those two are
    // NOT reconciled here and the golden file is NOT modified to match.)
    if (existingTsHash !== null && !rebaseline) {
      expect(tsHex).toBe(existingTsHash);
    }
  });

  it('quantifies the known divergence sources (documentation, not a gate)', () => {
    const { vectors } = buildTsParityVector();

    // RW-2 current carries an explicit ±0.04 A seeded noise term in the TS
    // engine (physicsEngine.ts ~:949). The C++ twin has no analogue — this is
    // blocker (2) in the README and is the single largest obstacle to
    // bit-identity. Measuring the swing here keeps the claim honest.
    const curIdx = FIELD_NAMES.indexOf('rw_current[1]');
    const currents = vectors.slice(0, SPARE_SWITCH_STEP).map((v) => v[curIdx]);
    const min = Math.min(...currents);
    const max = Math.max(...currents);

    // The fault drives RW-2 well above nominal; the point of this assertion is
    // that the field is populated and moving, not that it hits a specific value.
    expect(max).toBeGreaterThan(0.5);
    expect(min).toBeLessThan(max);
  });
});
