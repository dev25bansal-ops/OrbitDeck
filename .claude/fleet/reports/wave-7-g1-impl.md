# Wave 7 — G1 spacecraft-profile IMPLEMENTATION

**Branch:** `spike/g1-spacecraft-profile` (from commit `a5fcbc9c`, which contains
spike `22572062`). **Date:** 2026-11-25. **Owner:** platform division.
**Contract:** `docs/g1-spacecraft-profile-spec.md` (D1–D6) +
`src/web/tests/unit/g1SpacecraftProfile.test.ts` (acceptance suite) +
`.claude/fleet/reports/wave-6-g1-spike.md` §"What the first implementation wave
should build".

STATUS: IN PROGRESS — updated as each step gates the next.

## Step log

| Step | Deliverable | Status |
|---|---|---|
| 1 | `src/web/src/data/spacecraftProfile.ts` — compile/validate | in progress |
| 2 | `src/web/public/profiles/default.yaml` + equivalence test | pending |
| 3 | single resolver + boot fetch with Content-Type guard | pending |
| 4 | `faults.enabled` parse/validate (no engine change) | pending |
| 5 | `?profile=<name>` selector | pending |
| gates | tsc / spike suite / contract suite / full web suite / build | pending |

## Pre-implementation findings

1. **Case count:** the brief says 12 cases; the suite has **11** `it()` blocks
   (5 + 2 + 4). Measured with a `\bit\(` count against the file at `22572062`.
2. **Suspected test defect (not edited):** the "rejects a typo in the extractor
   name" case rewrites `extractor: gnc-roll` → `gnc-rlo` on channel `dd-roll`,
   then asserts `finding.channelId === 'dd-obc-temp'` — the *other*,
   deliberately dark channel. Spec §2c says the hard error names "the channel and
   the name"; the offending channel is `dd-roll`. Resolution in §"Spike suite"
   below once the gate output exists.

## Files (to be filled as they land)

## Evidence (to be filled)

## Not verified / risks

## Next step
