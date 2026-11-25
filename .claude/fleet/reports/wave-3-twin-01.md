# Wave 3 — TWIN-01 report (twin-division-lead)

Date: 2026-11-25 · Branch: `feat/twin-01` (unchanged) · HEAD: `11873abd`

## TL;DR — the briefing's premise did not match the tree

The brief says "the wheel-torque ODE numerator is STRUCTURALLY ZERO (vacuous)".
That was true at commit `362b04e6` (the state the 2026-10-17 audit describes),
but the fix had **already landed** in `ee81463a` (2026-11-06, an ancestor of
HEAD): a regulator ODE `dw/dt = (w_tgt − w)/τ` plus an additive `T_motor/Kt`
current term, with three presence-level G7(c) assertions.

What was genuinely missing and is delivered here:

1. **No pre-change failing evidence was ever captured** for the TWIN-01 pins,
   and the existing three G7(c) assertions are weak: two of them
   (`rw_speeds[0] != w0`, `< w0`) PASS on the droop-only predecessor
   (`2e2f9c74`) because the droop is also a speed change — they are vacuous
   against the nearest pre-change state. Only `|I − map| > 0.01` distinguishes.
2. **No quantitative pin** of the ODE law or of `I = T/Kt` existed: nothing
   checked the step size, the regulator law, the sign/magnitude of the torque
   current, or convergence.
3. README/header carried **stale claims and citations** (assertion counts
   51/49, pre-TWIN-01 hash row, "there is no `I = T/Kt` to port", TS line
   numbers that had drifted).

## Changed paths

| Path | What / why |
|---|---|
| `src/models/twin/verify_twin.cpp` | G7(c): five new quantitative TWIN-01 pins (below); G2 header/pin text aligned to map+total semantics; G7 gate description updated |
| `src/models/twin/orbitdeck_twin_model.h` | comment-only: TS citations corrected to `physicsEngine.ts:1183-1185`, `524-533`, `1315-1330`, `1319` (verified against the current TS file) |
| `src/models/twin/orbitdeck_twin_model.cpp` | comment-only: same TS citation corrections |
| `src/models/twin/README.md` | Model-Fidelity ADCS bullet rewritten to the actual (already-shipped) regulator ODE + `T/Kt` current; assertion count corrected 51→62; hash row re-measured; G2/G7 gate descriptions aligned |

No TypeScript, no golden, no tolerance, no `parity_golden*.txt` change.
`parity_golden_ts.txt` was already modified in the working tree before this
wave started (pre-existing, owned by parity lane — untouched).

## What the ODE / current now compute (and against which TS lines)

Model (`orbitdeck_twin_model.cpp` Step §2, unchanged this wave — verified against
the TS authority):

```
w_tgt   = setpoint − max(0, μ − 0.03)·12000          RPM   (physicsEngine.ts:1185)
T_motor = J·(w_tgt − w)/τ + μ·0.001·w               N·m   (J=0.002, τ=3.0)
dw/dt   = (T_motor − drag)/J = (w_tgt − w)/τ         rad/s² (TS approach(): physicsEngine.ts:650,793, τ=3.0)
I       = 0.38 + (μ−0.011)·35 + T_motor/Kt           A     (map: physicsEngine.ts:1183; Kt=0.05)
```

- The ODE is **non-vacuous**: `w_tgt` depends on μ, so a friction step sets a
  non-zero `dw/dt`; the old `(μω − μω)/J` was structurally zero.
- Motor current is now `map + T/Kt` — the additive torque-consistent term is
  real (braking ⇒ negative; holding a drooped wheel ⇒ positive), while the
  TS-authority friction map remains the base component (the TS twin has no Kt;
  pure `T/Kt` would contradict the TS map and break the I5 pins).

## New assertions (G7c) and non-vacuousness evidence

Scenario: reset, inject rate 4.0 once (μ = 0.011 + 4.0·0.01 = 0.051), one 0.01 s
step. Hand-derived: droop 252 RPM, `w_tgt` 2198 RPM, `w_next` = 2450 + (2198−2450)·(0.01/3)
= **2449.16 RPM**; `I_torque` = −0.090164 A; `I_total` = 1.689836 A.

| # | Assertion | State A `2e2f9c74` (droop-only) | State B `362b04e6` (vacuous ODE) | Current |
|---|---|---|---|---|
| i | `\|w_next − 2449.16\| ≤ 0.01` | **FAIL** (2198.0) | **FAIL** (2450.0) | PASS |
| ii | `\|w_next − (w0 + (w_tgt−w0)·dt/τ)\| ≤ 1e-5` | **FAIL** | **FAIL** | PASS |
| iii | `\|w_next − w_tgt\| ≥ 0.5` (anti-snap) | **FAIL** (snapped) | pass (trivial — never moves) | PASS |
| iv | `\|(I − map) − T_motor/Kt\| ≤ 1e-4` | **FAIL** (0 vs −0.090164) | **FAIL** | PASS |
| v | 5000-step hold settles on `w_tgt` ±0.01 | pass (already there) | **FAIL** (stays 2450) | PASS |

Retained pre-existing (now shown failing pre-change too):
`|I − map| > 0.01` — **FAIL** in both states (0.00000 vs expected 0.09016).

Proof method: the new `verify_twin.cpp` compiled unchanged against the two
historical model snapshots (`git show <rev>:src/models/twin/…` into
`tmp-unity/prefix-state{A,B}/`), same flags as the production build.

### Pre-change failing output (verbatim excerpts)

State A (`2e2f9c74`) — `verify_twin summary: 55 assertions passed, 6 failed`:
```
  FAIL: std::fabs(a2->rw_currents[0] - i_map_now) > 0.01 (verify_twin.cpp:534)
  FAIL: std::fabs(w_next - 2449.16) <= 0.01 (verify_twin.cpp:551)
  FAIL: std::fabs(w_next - w_next_expect) <= 1e-5 (verify_twin.cpp:555)
  FAIL: std::fabs(w_next - w_tgt) >= 0.5 (verify_twin.cpp:558)
  FAIL: std::fabs((a2->rw_currents[0] - i_map_now) - i_torque_expect) <= 1e-4 (verify_twin.cpp:569)
  FAIL: hc == golden (verify_twin.cpp:685)
  TWIN-01 transient: w 2450.0 -> 2198.0000 RPM (pinned 2449.16, w_tgt 2198.0); I 1.7800 vs map 1.7800, I_torque 0.00000 (pinned -0.090164); settled 2198.000 RPM
```

State B (`362b04e6`) — `verify_twin summary: 50 assertions passed, 11 failed`:
```
  FAIL: a->rw_speeds[0] < setpoint1 (verify_twin.cpp:467)
  FAIL: std::fabs(a->rw_speeds[0] - expected_reported) <= 1.0 (verify_twin.cpp:468)
  FAIL: std::fabs(a->rw_speeds[0] - 2210.0) <= 1.0 (verify_twin.cpp:469)
  FAIL: a2->rw_speeds[0] != w0 (verify_twin.cpp:527)
  FAIL: a2->rw_speeds[0] < w0 (verify_twin.cpp:528)
  FAIL: std::fabs(a2->rw_currents[0] - i_map_now) > 0.01 (verify_twin.cpp:534)
  FAIL: std::fabs(w_next - 2449.16) <= 0.01 (verify_twin.cpp:551)
  FAIL: std::fabs(w_next - w_next_expect) <= 1e-5 (verify_twin.cpp:555)
  FAIL: std::fabs((a2->rw_currents[0] - i_map_now) - i_torque_expect) <= 1e-4 (verify_twin.cpp:569)
  FAIL: std::fabs(a3->rw_speeds[0] - w_tgt) <= 0.01 (verify_twin.cpp:582)
  FAIL: hc == golden (verify_twin.cpp:685)
  TWIN-01 transient: w 2450.0 -> 2450.0000 RPM (pinned 2449.16, w_tgt 2198.0); I 1.7800 vs map 1.7800, I_torque 0.00000 (pinned -0.090164); settled 2450.000 RPM
```

Both runs were produced with the golden path passed; the `hc == golden` FAIL in
each is G6 (red by design) and is not part of the TWIN-01 evidence.

## Post-change passing output

Build command (exact, this session):

```
cmd /c tmp-unity\msvc-build.bat
# = vcvars64 (VS 2022 BuildTools, MSVC 14.44) + cl /nologo /c /W4 /EHsc /O2 /std:c++17
#   /DORBITDECK_TWIN_EXPORTS orbitdeck_twin_model.cpp ; link /DLL ; then
#   cl /nologo /W4 /EHsc /O2 /std:c++17 /I. verify_twin.cpp /link orbitdeck_twin.lib
```

Verify command:

```
tmp-unity\cppbuild\verify_twin.exe src\models\twin\parity_golden.txt
```

```
[G1] nominal 1000-step run ... max RW current 0.4364 A (gate < 0.5), SoC 91.25%
[G2] terminal mu 0.085010 at step 4934 ... measured i_total 3.1710 A,
     i_map pinned 2.970350 +/- 0.01; RW-2 temp 71.61 C (pinned 71.6065 +/- 0.1)
[G3] latitude range [-82.600, 82.600] deg over 571200 steps
[G4] 21000 samples per run, FNV-1a 00fff8b8c443fbd3 vs 00fff8b8c443fbd3 -> identical
[G5] facade contracts: PASS
[G7] TWIN-01 transient: w 2450.0 -> 2449.1600 RPM (pinned 2449.16, w_tgt 2198.0);
     I 1.6898 vs map 1.7800, I_torque -0.09016 (pinned -0.090164); settled 2198.000 RPM
[G6] FNV-1a c++ 00fff8b8c443fbd3 vs golden d9fc6b24cd4adac0 -> MISMATCH   (RED BY DESIGN)
verify_twin summary: 60 assertions passed, 1 failed
```

`EXIT=1` — caused solely by G6. G1–G5 and G7 all pass.

TS side (untouched, confirms goldens/gates intact):
`cd src/web && npx vitest run tests/unit/tsCppParity.test.ts` → **5/5 passed** (19.5 s).

## Assertion counts

- `CHECK` invocations in source: **62** (was 57 at `ee81463a`; 52 at `2e2f9c74`;
  README's "51" was stale). Per gate: G1 5 · G2 13 · G3 4 · G4 3 · G5 17 · G7 18 · G6 2.
- Executed per default-build run: **61** (G6's `CHECK(false)` branch is compiled
  out when a golden path is supplied) → 60 pass + 1 G6 fail.
- New this wave: **+5** (G7c pins i–v).
- Before this wave on this tree: 55 passed + 1 G6 fail = 56 executed (measured).

## Hashes

- New C++ FNV-1a (MSVC 14.44, this tree): **`00fff8b8c443fbd3`**
- Pre-TWIN-01 value (`2e2f9c74`, re-measured this session): `8834ee2acbb4375e` — matches the README's old row exactly, which proves that row was a pre-TWIN-01 measurement (now superseded in the README).
- Audit-era vacuous-ODE value (`362b04e6`, re-measured): `24a84f74c1490bb3` — matches `parity_golden.txt`'s historical "pre-J2" note.
- TS golden (unchanged): `d9fc6b24cd4adac0`. G6 stays RED by value MISMATCH, as required.

## Not verified / risks

- G6 untouched and still red by design (owner decision; not this lane's call).
- The ODE's steady-state current (3.1710 A at terminal μ) is **higher** than the
  pre-TWIN-01 map-only 2.9704 A; the I5-friction-ramp README line that quoted
  "I = 2.97035 A" as the steady-state readout now refers to the map component —
  README updated, but any external doc quoting the total should be checked by
  the docs-truth lane.
- The regulator transient is a C++-side model choice (τ = 3.0 s borrowed from
  the TS rw4 spin-up `approach()`); TS itself snaps wheel speed per step for
  RW-2. This is a documented deliberate divergence class (G6 remains red), not
  a parity claim.
- No changes to TS, goldens, tolerances, or `parity_golden*.txt`.

## Next step

Dispatcher: verify with the two commands above, then commit `src/models/twin/**`
(exclude `tmp-unity/` scratch). TWIN-01 can be marked closed in the ledger —
with the note that the model fix had shipped in `ee81463a`; this wave supplies
the quantitative pins + the missing non-vacuousness evidence.
