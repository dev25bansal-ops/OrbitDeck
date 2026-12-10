# Sim engine, scenarios, campaign & AAR — deep audit (2026-12-07)

Branch `spike/g2-fault-contribution` at commit `99d59f76`. **Read-only audit**: no product
code changed. All findings carry a verified `file:line` and a concrete
input/state → wrong-output scenario; anything that could not state one was dropped.

Scope: `src/web/src/sim/` (orbit, thermal, ADCS, power — the TS engine is the authority),
the bundled scenario library (`src/web/src/scenarios/` incl. `library/*.yaml`),
`components/campaign/`, `components/aar/`, and the relation to the C++ twin under
`src/models/twin/` (measured, not modified).

> **DRAFT — findings sections pending fleet reports.** Gate evidence below is final.

## Gate evidence (run, not fixed)

| Gate | Command (from `src/web`) | Result |
|---|---|---|
| Sim suite | `npx vitest run src/sim --pool=threads --maxWorkers=1` | **Exit 1** — 1 file failed / 19 passed; 5 tests failed / 190 passed (195). All 5 failures are the known T2-B1 pin (`attitudeModes.test.ts`), see K-1. |
| Campaign + AAR | `npx vitest run src/components/campaign src/components/aar --pool=threads --maxWorkers=1` | **4 files passed; 93 tests passed.** Exit 0. |
| TypeScript | `npx tsc -b` | **Clean.** Exit 0. |

Environment note: the default vitest fork pool cannot start workers on this machine
("Timeout waiting for worker to respond"; the same failure hit the sibling 3D-audit
session). Every vitest result above was produced with `--pool=threads --maxWorkers=1`;
unconstrained runs report `no tests` with 4–27 worker errors. This is the machine's known
low-free-RAM constraint, not a product defect.

## Known items (documented, not re-litigated)

- **K-1 — T2-B1 (intentionally red pin).** `SET_ATTITUDE_MODE` accepts six mode names
  (`physicsEngine.ts:1066`) but the loop models only nadir-hold; unmodelled modes
  (SunPointing, TargetTracking) fly the nadir law while the ACK reports success, and an
  unknown string silently maps to `NadirPointing` with `success: true`
  (`physicsEngine.ts:1065-1072`). The red-first pin `attitudeModes.test.ts` is
  intentionally untracked/red (5 failing tests: two trajectories, the nadir golden, the
  unknown-mode refusal, the non-string refusal). Status: IN FLIGHT per
  `docs/senior-engineer-review-2026-12-01.md`. **Not counted as a new finding.**
- **K-2 — T2-1..T2-6** from the 2026-12-02 twin sweep were recorded FIXED
  (`2f3ff432`, `b6e9cfe9`, `c5b19a4a`). This audit verifies the fixes hold where touched;
  re-findings of already-fixed items are excluded.
- **K-3 — T2-B2/T2-B3** (dormant room-seed restore path; no RW saturation model by
  construction) remain open design gaps per the same doc.

## Findings

### Parity (TS ↔ C++ twin)

Framing fact first: the C++ twin is **not a product fallback**. Static search of
`src/web/src`, `src/server/src`, `src/shared` and `scripts` finds zero runtime references
to `orbitdeck_twin`/`models/twin`/`verify_twin`; its own UI copy says so
(`SimulinkModelViewerModal.tsx:168`). It is a reference library + parity harness. A
divergence here is a documentation/evidence defect, not a user-facing physics split —
which caps all parity findings below P0.

- **P1 — F1: the buyer-facing claim "exactly three fields differ" is false; at least 7 of
  21 hashed fields diverge per step.** `__limits__.md:55,99,129,341,348,364`,
  `what-orbitdeck-is-not.md:37`, `capstone-cubesat.md:63` all claim divergence is limited
  to `rw_current[1]`, `rw_speed[1]`, `battery_soc_pct` and that fault physics is
  bit-identical. The captured vectors (`.tmp-models-build/dump/parity_cpp.csv` vs
  `parity_ts.csv`) show latitude/longitude/velocity (1000/1000 steps; SGP4 vs analytic
  J2 — `physicsEngine.ts:1125-1146` vs `orbitdeck_twin_model.cpp:126-129`), battery SoC
  (1000/1000; TS integrates `netPowerWatts` at `physicsEngine.ts:1708-1709` vs C++ zero
  load/solar at `.cpp:218-236`), `rw_speed[3]` (750/1000), all four `rw_current`, three
  `rw_temp`, and all four `rw_friction` (seeds 0.012/0.011/0.013/0.010 at
  `physicsEngine.ts:503-506` vs 0.011×4 at `orbitdeck_twin_model.cpp:69`). Scenario: a
  buyer embeds the C++ library expecting browser telemetry to match on wheel
  current/temperature; it matches on one of four wheel speeds and no currents. (Counts
  are an upper bound post-TWIN-01 — that CSV predates the additive current term — but
  the divergence is structural.)
- **P1 — F2: every stated C++ hash except the README is stale.** Committed prose says C++
  = `8834ee2acbb4375e` (`src/models/twin/parity_golden.txt:10-12`, `COLLABORATION.md:35`,
  `__limits__.md:364`, `what-orbitdeck-is-not.md:37`), but the current source's binary
  produces `00fff8b8c443fbd3` — verified twice by running
  `tmp-unity/cppbuild/verify_twin.exe` (60 passed / 1 failed, exit 1) and recorded at
  `src/models/twin/README.md:122`. The stale value comes from the TWIN-01 additive
  `t_motor/Kt` current term (`orbitdeck_twin_model.cpp:208-209`). Scenario: an auditor
  comparing goldens to source concludes the committed value is right and README wrong —
  the reverse is true.
- **P2 — F6: the TS parity test logs a self-comparison as "C++ golden present …
  match=true".** `tsCppParity.test.ts:60,181-192,347-350` reads `parity_golden.txt`
  (which by design holds the *TS* vector, per its own header lines 62-66) and prints
  `cxxHash=d9fc6b24cd4adac0 … match=true`. Verified: I reproduced this output twice. No
  TS test ever asserts TS-hash == C++-hash; the real comparison lives only in
  `verify_twin.cpp:696` (exact equality, no epsilon). Scenario: anyone running the TS
  suite reports "parity green"; the measured truth is MISMATCH.
- **P2 — F4: the parity harness tolerates silent widening of the gap.** It never compares
  fields C++-vs-TS; it prints a boolean over self-reproduced hashes. If a maintainer
  changes TS wheel-μ seeds (`physicsEngine.ts:503-506`), the suite stays 5/5 green while
  the C++ divergence grows. No gate reddens.
- **P2 — F5: a third structural divergence (RW-4 spin-up) is documented nowhere.**
  `parity_golden.txt:47-60` lists two known causes (recovery tail, noise); TS also spins
  RW-4 up with τ=3.0 s (`physicsEngine.ts:886`) where C++ jumps to 1800 RPM immediately
  (`orbitdeck_twin_model.cpp:332`). Scenario: a future parity effort fixes the two
  documented causes and still gets a red hash with no in-repo explanation.
- **P2 — F9: the committed `verify_twin.exe` binaries predate TWIN-01.** The tracked
  binaries (`src/models/twin/verify_twin.exe`, `build/verify_twin.exe`, Oct 17/20)
  report `8834ee2acbb4375e`; the faithful binary lives in gitignored `tmp-unity/cppbuild`
  (Nov 26). Following README's committed-binary command measures an obsolete engine.
- **P2 — F7/F8/F3 (hygiene):** `parity_golden.txt:5-9` status block stale (2026-11-04,
  pre-TWIN-01, wrong assertion count 50 vs 61); `parityHashTruth.test.ts:55-74` checks
  only that cited hash *tokens* exist in a golden — it green-lights F1/F2's false
  statements; C++ "authority" citations (`orbitdeck_twin_model.h:206`, `.cpp:176-179`)
  point at `physicsEngine.ts:1241` (now ground-station code; real sites `:1341,:1343`,
  SoC `:1708-1709`).

## Top 5

_Pending._

## Deliberately left out

_Pending._