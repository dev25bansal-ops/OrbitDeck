/**
 * ARCH-02 / W59 — TypeScript ↔ C++ twin parity harness.
 *
 * ── What this file is for ────────────────────────────────────────────────
 * `src/models/twin/verify_twin.cpp` has carried a gate G6 since the twin
 * landed: it hashes a fixed scenario run and compares the hash against
 * `parity_golden.txt`.
 *
 * (Corrected 2026-11-06. This paragraph used to say that file "has never
 * existed", which is why CI descoped G6 as unrunnable. It DOES exist — it is
 * committed, a prose header plus exactly one value line (parseGoldenValueLines
 * below is what makes "exactly one" a checked property rather than a
 * description), and the value line is the TypeScript vector
 * `d9fc6b24cd4adac0`. So G6 is not "RED because there is nothing to compare
 * against"; it is RED BY VALUE MISMATCH, which is a stronger and honest state
 * — and it means the descope is a decision, not a workaround for a missing
 * artifact.)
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
 * Line numbers in the `verify_twin.cpp:N` citations below are re-pinned by
 * twinCitationDrift.test.ts, which resolves each citation against the current
 * harness source. verify_twin.cpp has no stable-number section markers, so a
 * comment-only edit upstream used to move every one of these citations by the
 * same amount and nothing in the repo noticed — the file would still run, the
 * pointers would just name a different construct.
 *
 * ── The hash contract (must match verify_twin.cpp:111-123#fnv1a exactly) ──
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

// ── Scenario constants — mirrored from verify_twin.cpp:141-158#parity_run ─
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

const TWIN_DIR = path.resolve(process.cwd(), '../models/twin');
const GOLDEN_CPP_PATH = path.join(TWIN_DIR, 'parity_golden.txt');
const TS_VECTOR_PATH = path.join(TWIN_DIR, 'parity_golden_ts.txt');

/** One step's 21-double snapshot, in the C++ `snapshot()` order
 *  (verify_twin.cpp:126-139#snapshot). */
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
 * Mirror of `parity_run()` (verify_twin.cpp:141-158#parity_run).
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

/**
 * The committed golden, parsed by the SAME rule the C++ uses (see
 * `parseGoldenValueLines` below — one rule, not two, so the TS and C++
 * readings of one file cannot drift). Null when absent or when it does not
 * carry exactly one value line.
 *
 * Replaced 2026-11-06: this used to be a separate loop that took the first
 * non-comment line and returned null on anything not hex-initial. It worked
 * only because this particular file happens to end with its value line, and it
 * disagreed with verify_twin.cpp:457-461#isxdigit about what a golden is.
 */
function readGoldenValue(): bigint | null {
  if (!existsSync(GOLDEN_CPP_PATH)) return null;
  const lines = parseGoldenValueLines(readFileSync(GOLDEN_CPP_PATH, 'utf8'));
  if (lines.length !== 1) return null;
  const value = /^[0-9a-fA-F]{1,16}$/.exec(lines[0]);
  if (value === null) return null;
  return BigInt('0x' + value[0]);
}

/**
 * Every line `verify_twin` would treat as THE value line: not blank, not a
 * `#` comment, and with a hex digit as its first non-space character
 * (verify_twin.cpp:457-461#isxdigit). Kept as a pure function of the text so the
 * scan can be proven against synthetic inputs — an unproven scan is how a
 * drift gate ends up asserting nothing.
 */
export function parseGoldenValueLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[ \t]+/, ''))
    .filter((line) => line.length > 0 && !line.startsWith('#') && /^[0-9a-fA-F]/.test(line));
}

/** One `# env:` row: an FP-environment id and the C++ hash MEASURED in it. */
export interface GoldenEnvRow {
  id: string;
  cpp: string;
}

/**
 * Mirror of `parse_env_row` (verify_twin.cpp:408-430#parse_env_row). A token
 * scan rather than a regex, for the reason the C++ gives: a line that matches
 * the `# env:` prefix but not the shape is a DEFECT, not a line to skip.
 * Skipping it is how a hand-edited registration quietly stops existing — and
 * an environment nobody can read is an environment where every G6 result is
 * NOT-EVALUATED, which under a non-strict invocation is a pass.
 *
 * The rows are comments on purpose. They are the ONLY place a measured C++
 * value may live, because the value-line rule above must keep seeing exactly
 * one value line: the TypeScript vector.
 */
export function parseGoldenEnvRows(raw: string): { rows: GoldenEnvRow[]; defects: string[] } {
  const rows: GoldenEnvRow[] = [];
  const defects: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const p = line.replace(/^[ \t]+/, '');
    if (!p.startsWith('# env:')) continue;
    const rest = p.slice(6);

    const idAt = rest.indexOf('id=');
    if (idAt < 0) {
      defects.push('row has no id= field');
      continue;
    }
    const idFrom = idAt + 3;
    // C++ stops the id at space, tab, CR or LF. The split above removed LF and
    // the CR of a CRLF pair, but a bare CR still terminates a token.
    const idLen = /^[^ \t\r\n]*/.exec(rest.slice(idFrom))![0].length;
    if (idLen === 0) {
      defects.push('id= is empty');
      continue;
    }
    const id = rest.slice(idFrom, idFrom + idLen);

    const afterId = rest.slice(idFrom + idLen);
    const cppAt = afterId.indexOf('cpp=');
    if (cppAt < 0) {
      defects.push('row has no cpp= field');
      continue;
    }
    const cppFrom = afterId.slice(cppAt + 4);
    // is_hex_token (verify_twin.cpp:396-401#is_hex_token): at most 32 digits are
    // scanned, and the character after them must terminate the token. So 33 hex
    // digits is "not a hex token", while 17 is "more than 16" — two different
    // defects, and the scan has to tell them apart or a malformed row reads as
    // a well-formed one.
    const digits = /^[0-9a-fA-F]{0,32}/.exec(cppFrom)![0];
    const next = cppFrom.charAt(digits.length);
    if (digits.length === 0 || (next !== '' && next !== ' ' && next !== '\t' && next !== '\r' && next !== '\n')) {
      defects.push('cpp= is not a hex token');
      continue;
    }
    if (digits.length > 16) {
      defects.push('cpp= has more than 16 hex digits');
      continue;
    }
    rows.push({ id, cpp: digits });
  }
  return { rows, defects };
}

/**
 * The row half of `check_golden` (verify_twin.cpp:487-514#check_golden), kept
 * pure over the scan so it can be proven against synthetic goldens. The
 * value-line half is already pinned by the anti-hand-tune test below.
 */
export function checkGoldenEnvRows(scan: { rows: GoldenEnvRow[]; defects: string[] }, scheme: string): string[] {
  const bad = [...scan.defects];
  if (scan.rows.length === 0) {
    bad.push(
      'no `# env:` rows — every G6 result on every machine would be NOT-EVALUATED, which is a gate that cannot fail',
    );
  }
  scan.rows.forEach((row, i) => {
    if (!row.id.startsWith(scheme)) {
      bad.push(`env row id is not under the current scheme \`${scheme}\`: ${row.id}`);
    }
    for (let j = i + 1; j < scan.rows.length; j++) {
      if (scan.rows[j].id === row.id) bad.push(`duplicate env row id: ${row.id}`);
    }
  });
  return bad;
}

/**
 * Read the scheme out of the harness instead of restating `env-2:` here. A
 * scheme bump is a deliberate migration: the golden's rows have to move with
 * it, and this is what makes an unmigrated golden red rather than silently
 * NOT-EVALUATED on every platform.
 */
export function readHarnessEnvScheme(src: string): string | null {
  const m = /constexpr char kEnvScheme\[\]\s*=\s*"([^"]+)"/.exec(src);
  return m === null ? null : m[1];
}

const HARNESS_PATH = path.join(TWIN_DIR, 'verify_twin.cpp');
const README_PATH = path.join(TWIN_DIR, 'README.md');

/**
 * Count `CHECK` INVOCATION SITES per gate by assigning every line to the most
 * recent `[Gn]` banner and skipping the macro definition itself.
 *
 * This is the mechanical half of the README's assertion-count paragraph. The
 * version this replaces (dated 2026-10-14, "51 CHECK invocations … G2: 11 …
 * G7: 9 … every run in a default build executes 50 assertions") committed two
 * errors at once. First, it presented a count of INVOCATION SITES and a count
 * of EXECUTED assertions as the same series of numbers; those legitimately
 * differ — G6 has two sites in mutually exclusive branches — but nothing
 * re-derived either from the source. Second, its per-gate breakdown no longer
 * matched the source it described: scanning today's verify_twin.cpp gives G2 13
 * and G7 13, not 11 and 9, so the site total was 57, not 51. The paragraph had
 * simply stopped being checked. The per-gate split below is what a
 * compiler-free test CAN verify; the executed totals are arithmetic on it,
 * checked in diffAssertionClaims.
 */
export function countCheckSitesByGate(src: string): Record<string, number> {
  const counts: Record<string, number> = {};
  let gate: string | null = null;
  for (const line of src.split(/\r?\n/)) {
    const banner = /\[G([1-7])\]/.exec(line);
    if (banner !== null && line.includes('std::printf')) {
      gate = 'G' + banner[1];
      counts[gate] ??= 0;
      continue;
    }
    if (gate === null) continue;
    if (/^\s*#\s*define\s+CHECK\(/.test(line)) continue;
    if (/\bCHECK\(/.test(line)) counts[gate] += 1;
  }
  return counts;
}

/** Read back the numbers the README asserts, with no knowledge of the source. */
export function parseReadmeAssertionClaims(readme: string): {
  total: number;
  perGate: Record<string, number>;
  arithmetic: Array<{ from: number; minus: number; equals: number }>;
} | null {
  const head = /(\d+) `CHECK` invocation sites in the harness source/.exec(readme);
  if (head === null) return null;
  // Confine both parses to the assertion-count SECTION (this paragraph plus the
  // table that follows it, up to the next `##` heading). Scanning the whole
  // document would let an unrelated "G3: 4" — or any future "a − b = **c**" —
  // satisfy a pin for a number this section never claimed, and with matchAll the
  // last match wins, so the wrong one would be the one checked.
  const section = readme.slice(head.index).split('\n## ')[0];
  const paragraph = section.split('\n\n')[0];
  const perGate: Record<string, number> = {};
  for (const m of paragraph.matchAll(/G([1-7]): (\d+)/g)) perGate['G' + m[1]] = Number(m[2]);
  const arithmetic: Array<{ from: number; minus: number; equals: number }> = [];
  for (const m of section.matchAll(/(\d+) − (\d+) = \*\*(\d+)\*\*/g)) {
    arithmetic.push({ from: Number(m[1]), minus: Number(m[2]), equals: Number(m[3]) });
  }
  return { total: Number(head[1]), perGate, arithmetic };
}

/** Every disagreement between what the harness DOES and what the README
 *  CLAIMS, as strings. Pure over both texts so it can be proven against
 *  synthetic pairs — a doc pin that has never been shown to fire is a
 *  paragraph that agrees with itself. */
export function diffAssertionClaims(
  sites: Record<string, number>,
  claims: ReturnType<typeof parseReadmeAssertionClaims>,
): string[] {
  if (claims === null) return ['README has no parseable assertion-count paragraph'];
  const defects: string[] = [];
  const measuredTotal = Object.values(sites).reduce((a, b) => a + b, 0);
  if (claims.total !== measuredTotal) {
    defects.push(`README says ${claims.total} CHECK invocation sites; the source has ${measuredTotal}`);
  }
  for (const gate of Object.keys(sites).sort()) {
    if (claims.perGate[gate] !== sites[gate]) {
      defects.push(`README says ${gate}: ${claims.perGate[gate] ?? 'nothing'}; the source has ${sites[gate]}`);
    }
  }
  for (const gate of Object.keys(claims.perGate).sort()) {
    if (!(gate in sites)) defects.push(`README claims ${gate}: ${claims.perGate[gate]} but the source has no such gate banner`);
  }
  // The two arithmetic rows: determinism skips BOTH G6 sites, the enforced run
  // executes exactly one of them. Derived from the scan, never from the prose.
  const g6Sites = sites.G6 ?? 0;
  const expected = [
    { from: measuredTotal, minus: g6Sites, label: '--determinism-only' },
    { from: measuredTotal, minus: 1, label: 'enforced / golden passed' },
  ];
  if (claims.arithmetic.length !== expected.length) {
    defects.push(`README has ${claims.arithmetic.length} arithmetic rows, expected ${expected.length}`);
  } else {
    for (const [i, row] of claims.arithmetic.entries()) {
      const want = expected[i];
      if (!want) break;
      if (row.from !== want.from || row.minus !== want.minus || row.equals !== want.from - want.minus) {
        defects.push(
          `README row "${row.from} − ${row.minus} = ${row.equals}" (${want.label}) does not follow from the scan: ` +
            `expected ${want.from} − ${want.minus} = ${want.from - want.minus}`,
        );
      }
    }
  }
  return defects;
}

/** Read at MODULE scope, before any test in this file runs. `it('records the
 *  TS vector beside the C++ golden…')` below REWRITES `parity_golden_ts.txt`,
 *  so a test that read the file at assertion time would be comparing the
 *  generator's own output against itself — a tautology that can never fail. */
const COMMITTED_TS_VALUE_LINES = existsSync(TS_VECTOR_PATH)
  ? parseGoldenValueLines(readFileSync(TS_VECTOR_PATH, 'utf8'))
  : [];
const COMMITTED_GOLDEN_VALUE_LINES = existsSync(GOLDEN_CPP_PATH)
  ? parseGoldenValueLines(readFileSync(GOLDEN_CPP_PATH, 'utf8'))
  : [];
const COMMITTED_GOLDEN_ENV_SCAN = existsSync(GOLDEN_CPP_PATH)
  ? parseGoldenEnvRows(readFileSync(GOLDEN_CPP_PATH, 'utf8'))
  : { rows: [], defects: [] };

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
    // verify_twin.cpp:726-731#ramp_steps gates the C++ ramp at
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
    //   C++ (orbitdeck_twin_model.cpp:322-336#ADCS_SWITCH_WHEEL_SPARE) writes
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

  it('records the TS vector beside the committed golden, and reports the comparison honestly', () => {
    // `vectors` is destructured only to reach `flat`; the per-step vectors are
    // already covered by the divergence tests above.
    const { flat } = buildTsParityVector();
    const tsHash = fnv1a64(flat);

    // Persist the TS vector so it can be committed as the reference the C++
    // gate consumes. Written only when the directory exists — in CI the twin
    // sources are checked out, so this is a no-op write on a fresh checkout
    // rather than a failure.
    if (existsSync(TWIN_DIR)) {
      mkdirSync(TWIN_DIR, { recursive: true });
      writeFileSync(
        TS_VECTOR_PATH,
        [
          '# TS twin parity vector — GENERATED by tests/unit/tsCppParity.test.ts',
          '# Scenario: mirror of verify_twin.cpp parity_run() — 1000 steps @ 100 Hz,',
          '#   RW-2 bearing fault (rate 0.0015) from step 0, spare switch at step 250.',
          '# Hash = 64-bit FNV-1a over the 21 doubles/step in C++ snapshot() order.',
          `# tsHash = ${hashToHex(tsHash)}`,
          hashToHex(tsHash),
          '',
        ].join('\n'),
        'utf8',
      );
    }

    const goldenValue = readGoldenValue();

    if (goldenValue === null) {
      // Two different states reach here, and only one of them is legitimate:
      //   absent  — a checkout without the twin data; G6 stays honestly RED.
      //   present-but-unparsed — zero or several value lines. verify_twin's own
      //     parser also rejects that (verify_twin.cpp:1084-1091#blockers), and
      //     under ORBITDECK_DESCOPE_TS_CPP_PARITY the rejection path prints
      //     "FORMALLY DESCOPED" and exits 0: an unparseable golden is a GREEN
      //     gate. So this branch must be loud, not a warning and a return.
      const absent = !existsSync(GOLDEN_CPP_PATH);
      console.warn(
        `[ARCH-02] ${absent ? 'no golden file at ' + GOLDEN_CPP_PATH : 'golden carries no single value line'}. ` +
          `TS hash = ${hashToHex(tsHash)}. G6 remains RED; parity is UNPROVEN.`,
      );
      expect(
        absent,
        `parity_golden.txt is committed but parses to ${COMMITTED_GOLDEN_VALUE_LINES.length} value line(s); ` +
          `verify_twin would call it malformed and exit 0 under the descope flag.`,
      ).toBe(true);
      expect(hashToHex(tsHash)).toMatch(/^[0-9a-f]+$/);
      return;
    }

    // A golden value exists. We do NOT assert TS↔C++ equality here — and we
    // COULD not, even if we wanted to: the committed golden holds the
    // TypeScript vector by design (parity_golden.txt's first line says so), so
    // this comparison is the TS hash against a copy of itself. It would print
    // "match=true" forever and would still be true after the engines diverged
    // by a kilometre. The only real comparison is the C++ harness reading the
    // same file — `verify_twin parity_golden.txt` — which prints MISMATCH and
    // exits 1. So this line reports the SHAPE of the artifact, not parity.
    expect(hashToHex(goldenValue)).toMatch(/^[0-9a-f]+$/);
    console.warn(
      `[ARCH-02] committed golden = ${hashToHex(goldenValue)} (the TypeScript vector); ` +
        `tsHash = ${hashToHex(tsHash)}; identical-to-itself = ${goldenValue === tsHash}. ` +
        `NOT a parity claim: the C++ half is only comparable by running verify_twin.`,
    );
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

  it('the committed golden holds the TypeScript vector — the anti-hand-tune pin', () => {
    // parity_golden.txt's own header calls this "the trap this file exists to
    // avoid": G6 compares the C++ hash against WHATEVER sits in the file, so
    // writing the C++ value there makes the gate pass trivially — the engine
    // matching itself. The header forbids it, README.md:185 repeats the
    // warning, and until this test NOTHING in the repo could detect it.
    const { flat } = buildTsParityVector();
    const tsHex = hashToHex(fnv1a64(flat));

    // Both files are committed, so an absent value line is drift, not a
    // skipped test — asserting presence first keeps the checks below from
    // passing on an empty list.
    expect(COMMITTED_GOLDEN_VALUE_LINES.length, 'parity_golden.txt is tracked; no value line found').toBe(1);

    // ONE value line, exactly. Two is not "the later one wins": see the
    // synthetic attack in the next test — with a second hash present,
    // verify_twin.cpp:1084-1091#blockers pushes a blocker naming the count, and under
    // descope
    // that branch prints "FORMALLY DESCOPED" and EXITS 0. Appending a line to
    // a data file would then turn an enforced-red gate green without touching
    // a line of engine code.
    expect(COMMITTED_GOLDEN_VALUE_LINES).toHaveLength(1);
    expect(COMMITTED_GOLDEN_VALUE_LINES[0]).toBe(tsHex);

    // The generated half must agree with the engine that generates it. This is
    // the assertion the file's own docstring claims already happens ("The TS
    // value … is re-verified on every web test run") — the run REGENERATED the
    // file, which is writing, not verifying.
    expect(COMMITTED_TS_VALUE_LINES, 'parity_golden_ts.txt is tracked; no value line found').toHaveLength(1);
    expect(
      COMMITTED_TS_VALUE_LINES[0],
      `the TS engine's parity output changed (now ${tsHex}). Commit the regenerated ` +
        `parity_golden_ts.txt AND mirror the same value into parity_golden.txt — the two ` +
        `must stay equal, because the golden is TypeScript by design.`,
    ).toBe(tsHex);
  });

  it('proves the golden value-line scan can see the attack it polices', () => {
    // Anti-vacuity: without these, the assertions above could be passing
    // because the scan matches nothing at all.
    //
    // The hand-tune attack — the C++ value appended under the TS value.
    expect(parseGoldenValueLines(['# prose', 'd9fc6b24cd4adac0', '8834ee2acbb4375e'].join('\n'))).toHaveLength(2);
    // The W59 false-negative: a box-drawing separator has no hex digits and
    // must be SKIPPED, not parsed as a malformed value.
    expect(parseGoldenValueLines('# ── heading ──\n \ndeadbeef\n')).toEqual(['deadbeef']);
    // A hash inside a comment is prose, not a value — this is what makes the
    // header's `# tsHash = …` line and the value line different things.
    expect(parseGoldenValueLines('# tsHash = d9fc6b24cd4adac0\nd9fc6b24cd4adac0\n')).toEqual([
      'd9fc6b24cd4adac0',
    ]);
    // Indentation, uppercase hex, and CRLF are all still value lines.
    expect(parseGoldenValueLines('  D9FC6B24CD4ADAC0\r\n')).toEqual(['D9FC6B24CD4ADAC0']);
    // And prose that merely CONTAINS a hash is not one.
    expect(parseGoldenValueLines('the value d9fc6b24cd4adac0 is the TS vector\n')).toEqual([]);
  });

  it('the committed golden registers readable FP environments under the scheme the harness looks up', () => {
    // G6 is a three-way lookup on this build's own key, so the rows ARE the
    // gate: with none, every platform reports NOT-EVALUATED; under a stale
    // scheme, the same. `--check-golden` enforces this in C++ and CI step
    // "Golden artifact gate" runs it, but that job needs a compiler and a
    // container. This is the same invariant from the side that runs everywhere.
    const scheme = readHarnessEnvScheme(readFileSync(HARNESS_PATH, 'utf8'));
    expect(scheme, 'kEnvScheme not found in verify_twin.cpp — the scan has nothing to check rows against').not.toBeNull();

    // Inherently anti-vacuous: an empty scan yields the "no `# env:` rows"
    // defect, so this cannot pass by matching nothing at all.
    expect(
      checkGoldenEnvRows(COMMITTED_GOLDEN_ENV_SCAN, scheme!),
      'parity_golden.txt env rows are malformed, stale-scheme or duplicated — G6 would be NOT-EVALUATED or ambiguous',
    ).toEqual([]);
    expect(COMMITTED_GOLDEN_ENV_SCAN.rows.length).toBeGreaterThanOrEqual(1);

    // The rows are comments, so registering a C++ measurement must not disturb
    // the one-value-line rule the anti-hand-tune pin above depends on.
    expect(COMMITTED_GOLDEN_VALUE_LINES).toHaveLength(1);
  });

  it('proves the env-row scan can see the attacks it polices', () => {
    const scheme = 'env-2:';
    const row = '# env: id=env-2:width=64,math=sse2,eval=0,contract=off,libc=glibc,libm=a15eef43 cpp=00fff8b8c443fbd3';
    const check = (raw: string) => checkGoldenEnvRows(parseGoldenEnvRows(raw), scheme);

    // The honest row: CRLF, leading indentation and uppercase hex all parse.
    expect(parseGoldenEnvRows('  ' + row + '\r\n').rows).toEqual([
      {
        id: 'env-2:width=64,math=sse2,eval=0,contract=off,libc=glibc,libm=a15eef43',
        cpp: '00fff8b8c443fbd3',
      },
    ]);
    expect(parseGoldenEnvRows(row.replace('00fff8b8c443fbd3', '00FFF8B8C443FBD3') + '\n').rows[0].cpp).toBe(
      '00FFF8B8C443FBD3',
    );
    expect(check(row + '\n')).toEqual([]);

    // Disarm-by-deletion: no rows at all.
    expect(check('# prose only\nd9fc6b24cd4adac0\n')).toEqual([
      'no `# env:` rows — every G6 result on every machine would be NOT-EVALUATED, which is a gate that cannot fail',
    ]);

    // A row that matches the prefix but not the shape is a DEFECT, never a
    // silently skipped line — skipping is how a registration stops existing.
    expect(parseGoldenEnvRows('# env: cpp=deadbeef\n').defects).toEqual(['row has no id= field']);
    expect(parseGoldenEnvRows('# env: id= cpp=deadbeef\n').defects).toEqual(['id= is empty']);
    expect(parseGoldenEnvRows('# env: id=env-2:width=64\n').defects).toEqual(['row has no cpp= field']);
    expect(parseGoldenEnvRows('# env: id=env-2:width=64 cpp=zzzz\n').defects).toEqual(['cpp= is not a hex token']);
    expect(parseGoldenEnvRows('# env: id=env-2:width=64 cpp=deadbeefprose\n').defects).toEqual([
      'cpp= is not a hex token',
    ]);
    // 17 digits and 33 digits are DIFFERENT defects: is_hex_token scans at most
    // 32 and then demands a terminator, so the longer token never gets as far
    // as the length rule. Collapsing them would hide a truncated measurement.
    expect(parseGoldenEnvRows('# env: id=env-2:width=64 cpp=' + 'a'.repeat(17) + '\n').defects).toEqual([
      'cpp= has more than 16 hex digits',
    ]);
    expect(parseGoldenEnvRows('# env: id=env-2:width=64 cpp=' + 'a'.repeat(33) + '\n').defects).toEqual([
      'cpp= is not a hex token',
    ]);
    // A defect is reported even when other rows are fine.
    expect(check(row + '\n# env: id=env-2:width=32 cpp=nothex\n')).toEqual(['cpp= is not a hex token']);

    // Disarm-by-stale-scheme: the retired key format parses, but no build will
    // ever look it up, so every verdict becomes NOT-EVALUATED.
    expect(check(row.replace('env-2:', 'env-1:') + '\n')).toEqual([
      'env row id is not under the current scheme `env-2:`: env-1:width=64,math=sse2,eval=0,contract=off,libc=glibc,libm=a15eef43',
    ]);

    // Disarm-by-ambiguity: two rows for one key, and the lookup picks whichever
    // it reaches first — so the value the gate grades against is not the value
    // anyone registered deliberately.
    expect(check(row + '\n' + row.replace('00fff8b8c443fbd3', '165f6848cbd8cc06') + '\n')).toEqual([
      'duplicate env row id: env-2:width=64,math=sse2,eval=0,contract=off,libc=glibc,libm=a15eef43',
    ]);

    // The interaction that makes the whole design work: a row is a comment, so
    // adding one cannot create a second value line and trip the count rule.
    expect(parseGoldenValueLines(row + '\nd9fc6b24cd4adac0\n')).toEqual(['d9fc6b24cd4adac0']);
    // And a line that merely mentions `# env:` in prose is not a row.
    expect(parseGoldenEnvRows('the `# env:` rows hold measured values\n').rows).toEqual([]);
  });

  // Nothing in this suite writes verify_twin.cpp or README.md, so reading them
  // here rather than at module scope cannot make an assertion self-referential.
  // The golden files above are the exception precisely BECAUSE a test rewrites
  // one of them.
  it("pins the README assertion-count paragraph to a scan of the harness source", () => {
    const sites = countCheckSitesByGate(readFileSync(HARNESS_PATH, 'utf8'));
    const claims = parseReadmeAssertionClaims(readFileSync(README_PATH, 'utf8'));
    const measuredTotal = Object.values(sites).reduce((a, b) => a + b, 0);

    // The scan is not silently empty, and the seven gate banners are all found.
    expect(Object.keys(sites).sort(), 'no [Gn] banner found — the scan matched nothing').toHaveLength(7);
    expect(measuredTotal).toBeGreaterThan(40);

    expect(
      diffAssertionClaims(sites, claims),
      'src/models/twin/README.md states assertion counts that the harness source does not support',
    ).toEqual([]);
  });

  it('proves the doc↔code count pin fires on the exact drift it polices', () => {
    // Synthetic pair: a source with 3 checks under G1 and 1 under G6, and a
    // README that over-reports G1 by one and gets the arithmetic wrong.
    const src = [
      'std::printf("[G1] gate one\\n");',
      '  CHECK(a);',
      '  CHECK(b);',
      '  CHECK(c);',
      'std::printf("[G6] parity\\n");',
      '  CHECK(hc == golden);',
    ].join('\n');
    const sites = countCheckSitesByGate(src);
    expect(sites).toEqual({ G1: 3, G6: 1 });

    const lyingReadme = [
      '3 `CHECK` invocation sites in the harness source — G1: 4, G6: 1.',
      '| run | 3 − 1 = **2** |',
      '| run | 3 − 1 = **2** |',
    ].join('\n');
    const defects = diffAssertionClaims(sites, parseReadmeAssertionClaims(lyingReadme));
    expect(defects).toContain('README says 3 CHECK invocation sites; the source has 4');
    expect(defects).toContain('README says G1: 4; the source has 3');
    expect(defects).toContain(
      'README row "3 − 1 = 2" (--determinism-only) does not follow from the scan: expected 4 − 1 = 3',
    );

    // The honest twin of the above: same source, correct numbers, no defect.
    const honestReadme = [
      '4 `CHECK` invocation sites in the harness source — G1: 3, G6: 1.',
      '| --determinism-only | 4 − 1 = **3** |',
      '| enforced | 4 − 1 = **3** |',
    ].join('\n');
    expect(diffAssertionClaims(sites, parseReadmeAssertionClaims(honestReadme))).toEqual([]);

    // A README with the paragraph deleted is a failure, not a silent pass.
    expect(diffAssertionClaims(sites, parseReadmeAssertionClaims('# README with no counts')))
      .toEqual(['README has no parseable assertion-count paragraph']);

    // The macro definition must not be counted as an invocation: measured here
    // because counting it would inflate every total by one and the real scan
    // would then disagree with README by exactly that amount.
    expect(countCheckSitesByGate('#define CHECK(cond) \\\n    ++g_checks;\nstd::printf("[G1] x\\n");\n  CHECK(q);\n')).toEqual({ G1: 1 });
    // And a CHECK before the first banner belongs to no gate.
    expect(countCheckSitesByGate('  CHECK(orphan);\nstd::printf("[G2] y\\n");\n  CHECK(real);')).toEqual({ G2: 1 });
  });
});
