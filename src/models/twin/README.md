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

- `ctest --test-dir build` — 7 registered tests. Two of them
  (`verify_twin_parity`, `verify_twin_parity_strict`) pass `parity_golden.txt`,
  so G6 is **enforced**; the file exists (committed) and holds the TypeScript
  vector, so both fail by **parity mismatch** while the other five pass. That is
  the intended, honest state — the build is not broken.
- `./build/verify_twin` (no argument) — with default flags the missing golden
  argument hard-fails the gate (it never silently skips) → exit 1.
- `./build/verify_twin <path to parity_golden.txt>` — the G6-enforced run:
  prints `G6 RESULT: FAIL — reproducibility PROVEN, parity NOT proven.` with
  this build's FP-environment key beside it, exit 1. ctest does exactly this.
- `./build/verify_twin --fp-env` — prints this build's FP-environment key and
  exits 0. This is what a new platform runs in order to register a golden row.
- `./build/verify_twin --check-golden <path to parity_golden.txt>` — validates
  the golden **as an artifact** (one value line, well-formed unique `# env:`
  rows, current key scheme). Runs no engine, hashes nothing, so its verdict is
  the same on every machine — which is what makes a NOT-EVALUATED readable
  instead of merely printed.
- I5 gate demo — the friction-ramp readout (0.011 → 0.085 ⇒ steady-state
  `I = 2.97035 A`, `T = 71.6065 °C`, hand-derived from the model maps; see
  the G2 comment in `verify_twin.cpp`) prints under `[G2]` in every run.

`--require-registered-env` is the flag that keeps the stamp honest: it turns
G6's NOT-EVALUATED (this build's FP environment has no registered row) into a
FAIL. It cannot be combined with `--determinism-only`, and it needs a golden
path — both illegal shapes exit 2 rather than quietly running something else.

The **supported green build** for a lane that only wants the determinism gates:

```bash
cmake -S . -B build -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF
cmake --build build --config Release
./build/verify_twin --determinism-only   # every gate except the G6 comparison; exit 0
ctest --test-dir build -LE parity        # five tests, not zero (see below)
```

`-DORBITDECK_REQUIRE_TS_CPP_PARITY` (exactly as declared in CMakeLists.txt;
default ON) compiled OFF defines `ORBITDECK_DESCOPE_TS_CPP_PARITY` in the
harness, which suppresses **only** the missing-golden hard fail: passing the
golden path still enforces G6 — and still fails by mismatch — in any build,
descope or not.

`ctest -LE parity` needs a word about its own history, because it is the
clearest example in this repo of a gate that cannot fail. Until 2026-11-06
`verify_twin` was the ONLY registered test and it carried BOTH labels
(`LABELS "determinism;parity"`), so `-LE parity` deselected the only test,
ctest printed "No tests were found", and the step exited 0 — the CI job
`verify-compiled-twin` reported green for the compiled twin while asserting
nothing about it. The prose above said the filter "exists so the exclusion
stays meaningful as more tests are added", which was true of the intent and
false of the effect. `src/models/twin/CMakeLists.txt` now registers seven
entries — `verify_twin_determinism` (`--determinism-only`, LABEL determinism),
`verify_twin_parity` (`<golden>`, LABEL parity, red by design),
`verify_twin_rejects_flags_as_paths` (`WILL_FAIL TRUE`),
`verify_twin_fp_env_key` (`--fp-env`, asserted against a
`PASS_REGULAR_EXPRESSION` for the key shape), `verify_twin_golden_artifact`
(`--check-golden <golden>`, LABEL determinism), `verify_twin_parity_strict`
(`<golden> --require-registered-env`, LABEL parity, red by design) and
`verify_twin_rejects_registered_env_without_golden` (`WILL_FAIL TRUE`) — so
`-LE parity` selects five tests. Four of them execute assertions
(`verify_twin` runs 55 in the determinism entry; the artifact check, the key
shape and the two argument-contract guards each have their own way to fail),
and the fifth, `verify_twin_rejects_registered_env_without_golden`, executes
nothing on purpose — it exists to prove the harness refuses an illegal flag
combination instead of running the gates anyway. (Before the parser, that flag
silently became "golden vector not found", which in a descope build is a pass.)

CI uses this shape (`.github/workflows/ci.yml`): a `verify-compiled-twin` job on
a **64- and a 32-bit matrix** (`fail-fast: false`), in a container pinned by
digest. The pin is load-bearing, not hygiene theatre: the golden's rows are
keyed on a `libm` fingerprint, so a base-image refresh moves the key and every
leg starts printing NOT-EVALUATED. Pinning makes that refresh a deliberate
measure-and-register step instead of a silent one. The job builds with the CMake
**default** (parity enforced, no descope flag), asserts the leg really is the
bitness its name claims (the `--fp-env` key must begin `env-2:width=$BITS,`),
runs `--determinism-only` for G1-G5 and G7, runs `ctest -LE parity`, runs
`--check-golden` as a platform-independent artifact gate, and then runs the G6
comparison with `--require-registered-env` **on every leg**. There is no "at
least one leg evaluated" escape — that weaker shape was the original design and
it lets one registered platform carry the whole matrix. Each leg must print a
named verdict, and every one of these is red: NOT-EVALUATED, MATCH, build drift,
no verdict at all, a golden whose value line is not the generated TypeScript
vector, two parsers disagreeing about that value line, a verdict key that
disagrees with `--fp-env`, zero registered rows, FAIL with exit 0, and FAIL with
anything other than exactly one failed assertion. The single green path is
FAIL-by-parity-mismatch with exit 1 and one failed assertion — green because the
mismatch is *reported*, not because parity holds. Those step bodies are graded
against 21 disarm shapes by `src/models/twin/ci/step_battery.sh`, which extracts
them from the workflow rather than testing a hand copy (measured 2026-11-07 in
the pinned image: both honest legs green, every attack red at its named step, 0
mismatches). No document may claim the twins are numerically identical while G6
stays red.
(Binary location: `build/verify_twin` on single-config generators,
`build/Release/verify_twin(.exe)` on multi-config ones such as MSVC.)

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
7. **TypeScript/C++ parity (G6):** the same run hashed and looked up in the
   golden vector `parity_golden.txt`, which **exists (committed)**, holds the
   TypeScript value as its one value line, and carries one `# env:` row per FP
   environment whose C++ value has been MEASURED. G6 is a three-way lookup on
   this build's own key (`verify_twin --fp-env`), not a single-number
   comparison: the key matches and the value reproduces → parity is decided
   against the TypeScript line (red today, by **value mismatch**); the key
   matches but the value does not → **build drift**, a FAIL, because something
   moved the hash without anyone re-registering it; the key is absent →
   **NOT-EVALUATED**, which is a FAIL under `--require-registered-env` and is
   how every CI job runs it. The engines are not step-identical by construction
   (recovery-tail semantics after the spare switch; a seeded ±0.04 A RW-2 noise
   band on the TS side), so the enforced verdict on a registered platform is RED
   and `verify_twin` exits non-zero in every run that enforces it (the golden
   path is passed — the `verify_twin_parity` and `verify_twin_parity_strict`
   ctest entries do this; `--determinism-only` is the invocation that skips only
   this comparison).
   `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF` (exactly as declared in
   CMakeLists.txt; default ON) still *formally descopes* the parity claim, but
   the owner ruling of 2026-11-06 chose the environment stamp instead and no CI
   job builds with it. No document may claim the twins are numerically identical
   until a real TS/C++ bit-identity exists — do not fabricate the vector, do not
   hand-tune the value line to a measured C++ hash, and do not register a row
   from the run that is being graded. Since 2026-11-06 that is no longer a
   request: the hand-tune (golden edited to the measured C++ value), the
   disarm-by-append (a second value line makes the golden malformed, and
   malformed means exit 0 under the descope), the disarm-by-deletion (the value
   line commented out), the disarm-by-stale-scheme (a row under `env-1:`) and
   the disarm-by-skip (NOT-EVALUATED on every platform) are each caught, by a
   pin in `src/web/tests/unit/tsCppParity.test.ts`, by `--check-golden`, and by
   an executable branch in the CI job's parity gate. Use `ctest -LE parity` to
   exclude the parity-labeled tests while this stays red.

**Assertion count (re-counted on the present tree, 2026-11-06, and pinned by a
test):** 57 `CHECK` invocation sites in the harness source — G1: 5, G2: 13,
G3: 4, G4: 3, G5: 17, G7: 13, G6: 2. G6's two sit in mutually exclusive
branches (`CHECK(false)` for the no-golden / unreadable-golden case, which
`#if defined(ORBITDECK_DESCOPE_TS_CPP_PARITY)` compiles out of descope builds,
and `CHECK(gate_ok)` for the environment lookup + comparison), and
`--determinism-only` skips both, so the arithmetic is (every row measured on
this box, 32-bit winlibs GCC 15.2.0, against a golden holding an `env-2:` row
for this build or a deliberately unmatched key):

| invocation | assertions executed | verdict |
|---|---|---|
| `verify_twin --determinism-only` | 57 − 2 = **55** | 55 passed, 0 failed, exit 0 |
| `verify_twin parity_golden.txt` (registered key) | 57 − 1 = **56** | 55 passed, 1 failed, exit 1 |
| `verify_twin <golden, key not registered>` | **56** | 56 passed, 0 failed, exit 0 |
| … same, with `--require-registered-env` | **56** | 55 passed, 1 failed, exit 1 |
| `verify_twin` with no golden, descope build | **55** | 55 passed, exit 0 (parity disarmed by absence) |
| `verify_twin` with no golden, default build | **56** | 55 passed, 1 failed, exit 1 |
| `verify_twin --check-golden <golden>` / `--fp-env` | **0** | returns before `[G1]`; exit 0/1 (artifact) or 0 (key) |

Row three is the one to distrust: it is **green without evidence** — 56
assertions pass, none of them about parity, because a gate that skipped is not
a gate that passed. That state is exactly what `--require-registered-env` (row
four) converts into a failure, and it is why CI runs the strict shape.

Every figure in that table was measured on this tree with GCC 15.2.0 (32-bit
winlibs, `-O2`, SSE2 math pinned — see FP-ENV below), not derived from the
count. The prior "51" (2026-10-14) and "41" (2026-10-13) figures counted
invocation sites but then asserted "every run executes 50" / "42", which was
already wrong for the descope path; `tsCppParity.test.ts` now pins the
per-gate site counts against a scan of the harness source so this paragraph
cannot silently outlive the code it describes.

## Parity measurement status (W59/ARCH-02) — MEASURED, NOT ASSUMED

Both halves of the comparison now exist, so the gap is a measurement rather than
an assumption. **Parity is NOT established, and G6 enforces that per FP
environment.**

| Engine | FP environment key (`--fp-env`) | build configuration | FNV-1a of the fixed `parity_run()` scenario |
|---|---|---|---|
| TypeScript (`physicsEngine.ts`, dt pinned to 0.01) | n/a — platform-neutral `DataView.setFloat64(…, true)` | vitest | `d9fc6b24cd4adac0` |
| C++ winlibs i686 GCC 15.2.0, msvcrt | `env-2:width=32,math=sse2,eval=0,contract=off,libc=msvcrt,libm=01d0eb0f` | CMake Release; **shared and static agree**, `-O0/-O2/-O3` agree | `165f6848cbd8cc06` |
| C++ Ubuntu 24.04 x86_64 GCC 13.3.0, glibc | `env-2:width=64,math=sse2,eval=0,contract=off,libc=glibc,libm=a15eef43` | same flags; `-O0/-O2/-O3` and a static two-TU build all agree | `00fff8b8c443fbd3` |
| C++ Ubuntu 24.04 GCC 13.3.0 `-m32`, glibc | `env-2:width=32,math=sse2,eval=0,contract=off,libc=glibc,libm=a15eef43` | as above | `00fff8b8c443fbd3` |
| C++ 32-bit GCC 15.2.0, default math, shared | (pre-pin — no key existed) | `-O2`, no FP flags | `9b83876768baa1ba` |
| C++ 32-bit GCC 15.2.0, default math, static | (pre-pin) | `-O2`, no FP flags | `44e324f70c1d39c7` |
| C++ x86_64 GCC 16.2.0 / clang 22.1.5 / MSVC 14.44, 2026-10-14 | (pre-pin, contraction allowed, toolchain no longer on this box) | SSE2 by ABI | `8834ee2acbb4375e` — **REFUTED** as a current value |

**The cross-toolchain argument this table used to make was ABI luck, and it is
withdrawn.** The three 2026-10-14 rows agreed, and the paragraph that
congratulated itself on "two compilers, two stdlibs, the same value" was cited
as evidence that the hash is a property of the *model* rather than of the
*build*. Re-measuring on this machine — one compiler, 32-bit winlibs GCC
15.2.0, `-O2` throughout — produced **three** different values whose only
difference was build topology. `-O0`, `-O2` and `-O3` each matched within a
topology, so the optimisation level was not the variable; the x87 register
stack was. On 32-bit x86, GCC may hold intermediate doubles in 80-bit
registers, so anything that moves a store/reload point (`dllimport` blocking
inlining across the facade, a different libm supplying `exp`/`sin`) changes the
rounded result, and a bit-exact hash changes with it. x86_64 mandates SSE2,
where every double is a true IEEE-64 value — which is exactly why three
different 64-bit compilers produced one value. That agreement was evidence
about the ABI, not about the twin.

`ORBITDECK_FP_CONTRACT` / `ORBITDECK_FP_BACKEND` in `CMakeLists.txt` now pin
`-ffp-contract=off` on every non-MSVC build and `-msse2 -mfpmath=sse` (MSVC:
`/arch:SSE2`) on every 32-bit build, which is why the shared and static
configurations above now report the same value. Consequences every future edit
must respect:

1. `8834ee2acbb4375e` is **refuted, not merely unreproducible**. 64-bit became
   reachable through Docker (`ubuntu:24.04`, GCC 13.3.0, glibc) and measures
   `00fff8b8c443fbd3` under the pinned flags. Never quote it as *the* C++ hash.
2. `165f6848cbd8cc06` is this machine's value under its pinned FP environment,
   for both build topologies.
3. A hash claim without its FP environment is not a claim. `verify_twin` prints
   the key with every run (`verify_twin.cpp:171#print_fp_env`: target width,
   x87-vs-SSE2, `__FLT_EVAL_METHOD__`, the CMake-declared FMA-contract axis,
   libc family and a libm fingerprint), `--fp-env` prints the key alone so a new
   platform can register itself, and the golden carries one measured value per
   key — so a value cannot travel without the conditions that make it true.
4. The fingerprint is a **proxy**, not a proof of libm behaviour. It exists
   because the first version (small arguments only, no libc axis) gave this
   box's msvcrt-i686 build and Ubuntu's glibc-i386 build the *same* key and
   *different* hashes. A 198-sample probe localised every difference to
   `sin`/`cos`/`tan` at large arguments — which is exactly what the propagator
   evaluates — so `env-2` added the `libc=` axis and a large-argument grid. A
   fingerprint that cannot witness the drift it exists to catch is worse than no
   fingerprint, because it lets a row be registered under a lie. The registered
   `cpp=` value is what closes the residual gap: the key makes a row
   meaningful, the measurement makes it checked.

None of this touches the parity verdict. Every registered configuration in the
table disagrees with the TypeScript vector `d9fc6b24cd4adac0`, so G6 is red by
parity mismatch wherever it is EVALUATED — which is why the fix is a measured
per-environment stamp plus strict CI evaluation, not a build flag.

The TS row is re-verified on every web test run by
`src/web/tests/unit/tsCppParity.test.ts`, which re-runs the same scenario,
ports this file's 64-bit FNV-1a byte-for-byte, regenerates
`parity_golden_ts.txt`, and pins that file's value line against both its own
computed hash and the committed `parity_golden.txt`. That last pin is new
(2026-11-06); before it, the sentence "re-verified on every web test run"
described a file that was rewritten but never compared against anything.

**Reproducing the measurement.** A C++17 compiler and CMake >= 3.16 are
prerequisites; the repo pins neither, and this machine has 32-bit winlibs GCC
15.2.0 at `/c/c compiler/mingw32/bin` (cmake, ctest and Ninja in the same
directory). Earlier notes here said the box had "no cmake/g++/clang" — that was
wrong, and it is why the harness went months without being run.

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
      -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF
cmake --build build
./build/verify_twin --determinism-only      # 55 assertions, exit 0
./build/verify_twin parity_golden.txt       # G6 enforced -> MISMATCH, exit 1
ctest --test-dir build -LE parity           # 2 tests selected, both pass
ctest --test-dir build                      # + verify_twin_parity ***Failed
```

Generator note: on a machine with MSVC absent, the CMake default is a Visual
Studio generator and configure fails with `CMAKE_CXX_COMPILER not set`; pass
`-G Ninja` (or `"MinGW Makefiles"`). This paragraph used to warn that "`build/`
is not in the repo's `.gitignore`, so the documented build path leaves
untracked noise". Measured 2026-11-06 that is false in both directions:
`src/models/twin/build/` is ignored at `.gitignore:59` (with `build-descope/`
and `build-*/` beside it) and a root `build/` at `.gitignore:116`. The actual
committed-binary problem in this directory is different and still open:
`src/models/twin/verify_twin.exe` is **tracked** (`git ls-files --error-unmatch`
succeeds), so a build artifact ships in the source tree while the directories it
is built in are correctly ignored.

`parity_golden.txt` holds the **TypeScript** vector — that is the value G6
exists to check the C++ engine against — so `verify_twin parity_golden.txt`
reports `MISMATCH` and exits non-zero. That is the correct state. Note the
distinction the build flag erases if you are not careful: CI compiles with
`ORBITDECK_REQUIRE_TS_CPP_PARITY=OFF`, and the comparison is nonetheless
**enforced**, because the descope define only disarms the golden-*absent*
branch — passing the path executes `CHECK(hc == golden)` in any build. The
parity drift gate in `.github/workflows/ci.yml` depends on that, and so does
the MATCH-detection branch, which is the only thing standing between a
hand-tuned data file and a green parity job.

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
