---
tags: [wave-53, sim, report]
agent: A4
date: 2026-09-24
scope: src/web/src/sim/spacecraftModels.ts, src/web/tests/unit/spacecraftTleIntegrity.test.ts
---

# Wave 53 A4 — TLE checksum and model-card coherence report

## Scope and result

- Added exported `validateTleChecksum(line: string): boolean` in
  `src/web/src/sim/spacecraftModels.ts`.
  It implements the requested NORAD rule directly: digits contribute their
  values, `-` contributes one, every other character contributes zero, and
  the final digit is compared with the sum modulo 10. A line without a final
  digit is rejected.
- Added exported `TLE_CHECKSUMS_OK: boolean`, evaluated when the module loads
  from every model and both TLE lines.
- Corrected exactly the final checksum digit on all ten registered TLE lines.
  No orbital element, identity, epoch, or model-card field was changed.
- Added additive regression coverage in
  `src/web/tests/unit/spacecraftTleIntegrity.test.ts` for a hand-verified
  public ISS TLE fixture, a modified fixture element, malformed input, all ten
  catalog lines, the module-load result, and per-model SGP4 altitude.

## Checksum math

The independent pre-edit calculation matched the audit ledger. The two
independent measures recorded here are the pre-edit declared digit and the
modulo-10 result after summing all pre-checksum characters. The post-edit table
shows the same computed values now declared. `satrec.error` remained `0`
before and after because satellite.js does not reject these checksum
mismatches; the checksum-only edits consequently preserve SGP4 output.

| Model | Line | Declared before | Computed (sum mod 10) | Declared after | Status |
|---|---:|---:|---:|---:|---|
| pixxel-firefly-01 | 1 | 1 | 9 (129 mod 10) | 9 | fixed |
| pixxel-firefly-01 | 2 | 5 | 8 (98 mod 10) | 8 | fixed |
| pixxel-firefly-02 | 1 | 2 | 0 (130 mod 10) | 0 | fixed |
| pixxel-firefly-02 | 2 | 0 | 6 (106 mod 10) | 6 | fixed |
| galaxeye-drishti-01 | 1 | 3 | 9 (99 mod 10) | 9 | fixed |
| galaxeye-drishti-01 | 2 | 1 | 2 (92 mod 10) | 2 | fixed |
| dhruva-p30-01 | 1 | 4 | 0 (100 mod 10) | 0 | fixed |
| dhruva-p30-01 | 2 | 2 | 3 (103 mod 10) | 3 | fixed |
| isro-ims1-01 | 1 | 5 | 2 (112 mod 10) | 2 | fixed |
| isro-ims1-01 | 2 | 3 | 1 (101 mod 10) | 1 | fixed |

All ten lines remain 69 characters. A pre-edit Node + satellite.js probe
confirmed `satrec.error = 0` for every pair despite the invalid checksums.
After correction it is still `0`; the edits changed no parsed orbital
elements.

## Per-model coherence evidence

The additive test uses the existing `OrbitPropagator` and the common TLE
epoch `2025-08-26T12:00:00.000Z`. It documents a **50 km absolute
measurement tolerance**: an eccentric LEO orbit changes altitude through
roughly 34–40 km between perigee and apogee, so a single declared card value
must allow normal along-track variation while still exposing the current
75–111 km mean-motion mismatch. A future TLE-or-card alignment should use the
same test or a reviewed tighter policy.

The final run is intentionally red on the coherence assertion: the existing
element sets still disagree with the declared cards. This wave was constrained
to checksum digits only, so the observed values are evidence for follow-up,
not values to “fix” by guessing elements.

| Model | SGP4 altitude at epoch | Declared `orbitAltitudeKm` | Difference | Derived mean-motion period | Declared `orbitalPeriodMin` | Difference |
|---|---:|---:|---:|---:|---:|---:|
| pixxel-firefly-01 | 616.673 km | 520 km | +96.673 km | 96.907 min | 95.2 min | +1.707 min |
| pixxel-firefly-02 | 623.220 km | 524 km | +99.220 km | 97.038 min | 95.4 min | +1.638 min |
| galaxeye-drishti-01 | 645.797 km | 535 km | +110.797 km | 97.633 min | 95.8 min | +1.833 min |
| dhruva-p30-01 | 584.664 km | 505 km | +79.664 km | 96.259 min | 94.6 min | +1.659 min |
| isro-ims1-01 | 712.875 km | 630 km | +82.875 km | 98.908 min | 97.2 min | +1.708 min |

The altitude and period disagreements are the audit's pre-existing orbital
inconsistency, not a checksum-digit effect. They also mean the declared card
values may themselves require a separate data-regeneration decision. No TLE
element other than the final checksum was altered, and no card value was
changed.

## Commands and real exit codes

Run in `D:\OrbitDeck\src\web`:

| Command | Result |
|---|---|
| `npx tsc -b; echo "REAL-EXIT $?"` | `REAL-EXIT 0` |
| `npx tsc --noEmit -p tsconfig.tests.json; echo "REAL-EXIT $?"` | `REAL-EXIT 0` |
| `npx vitest run tests/unit/spacecraftTleIntegrity.test.ts --no-file-parallelism; echo "REAL-EXIT $?"` | `REAL-EXIT 1` — 4 passed, 1 failed: the per-model 50 km altitude-coherence assertion; all checksum tests pass |

Vitest also emitted the pre-existing Vite `configLoader: 'native'` future
warning about `__dirname`; it was not caused by these files.

## Not done

- No orbital elements were regenerated, and no `orbitAltitudeKm` or
  `orbitalPeriodMin` value was changed. Doing so requires a separately
  approved data decision, not a checksum repair.
- The per-model coherence test was not weakened to make the suite green. The
  test remains a failing regression detector with the measured deltas in the
  assertion message; it documents the tolerance and follow-up evidence.
- No commit was created, and no npm install was performed.
