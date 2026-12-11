# tsconfig strict burn-down plan (measured, 2026-12-10)

Scope: `src/web/tsconfig*.json` only. **Update 2026-12-11:** steps 1–2 from §4 have
landed in the working tree — `"strict": true` at `tsconfig.node.json:8` and
`tsconfig.tests.json:14`. Step 3 (`tsconfig.app.json`) is **measured clean today
but not flipped**: parent-measured `npx tsc -p tsconfig.app.json` = 0 errors and
`--strict` = 0 errors (`--listFilesOnly`: 2,158 files incl. lib `.d.ts`). The app
flip is deferred to the quiet-tree parent gate in §3 (agents active); rollback
once flipped is delete one line (`"strict": true,`). The 2026-12-10 survey below
— measured error counts, blocking files, staged order — is unchanged.

Toolchain: TypeScript 6.0.3, Node v24.22.3 (`npx tsc --version`). At survey time
`strict` was absent from every committed config, so every `strict`-family flag
defaulted to **off** in all three leaf projects (effective options confirmed with
`tsc --showConfig`); as of 2026-12-11 the family is on in node+tests via the
landed `strict:true` (table above), and still off in app pending the deferred
flip.

## 1. Current strictness per config

| Flag | tsconfig.app.json (`tsc -b`, `include: ["src"]`) | tsconfig.tests.json (standalone) | tsconfig.node.json (in `tsc -b`) |
|---|---|---|---|
| `strict` | off (absent) — **measured clean 2026-12-11, flip deferred (see header)** | **true** (`tsconfig.tests.json:14`, landed) | **true** (`tsconfig.node.json:8`, landed) |
| `strictNullChecks` | off* | on (via `strict`) | on (via `strict`) |
| `noImplicitAny` | off* | on (via `strict`) | on (via `strict`) |
| `strictFunctionTypes` | off* | on (via `strict`) | on (via `strict`) |
| `strictBindCallApply` | off* | on (via `strict`) | on (via `strict`) |
| `strictPropertyInitialization` | off* | on (via `strict`) | on (via `strict`) |
| `noImplicitThis` | off* | on (via `strict`) | on (via `strict`) |
| `useUnknownInCatchVariables` | off* | on (via `strict`) | on (via `strict`) |
| `alwaysStrict` | off* | on (via `strict`) | on (via `strict`) |
| `noUnusedLocals` | **false** (explicit) | false (explicit) | **true** (explicit) |
| `noUnusedParameters` | **false** (explicit) | false (explicit) | **true** (explicit) |
| `noFallthroughCasesInSwitch` | **true** (explicit) | off (absent) | **true** (explicit) |
| `erasableSyntaxOnly` | false (explicit) | off (absent) | **true** (explicit) |
| `verbatimModuleSyntax` | false (explicit) | off (absent) | **true** (explicit) |
| `skipLibCheck` | true | true | true |
| `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature` | off (absent) | off (absent) | off (absent) |

* App family flags still off in the committed config; the 2026-12-11 `--strict`
probe measured 0 errors, so the flip is a config-line change gated on a quiet
tree (§3), not a code fix. Rollback after the flip: delete the one line.

Inheritance: `tsconfig.json` is solution-style (`"files": []`, references
`tsconfig.app.json` + `tsconfig.node.json`). `tsconfig.tests.json` is **not**
referenced by `tsc -b` — it is typechecked standalone (397 files: `tests/` +
`src/**/*.test.*` + `src/types/**/*.d.ts`). `tsconfig.app.json` covers 455
files (`include: ["src"]`, tests included). Program sizes from a diagnostics
run: 2,029 files, ~419k lines in the app program.

Note the asymmetry (at survey time): `tsconfig.node.json` (2 files) was the
strictest project (`noUnusedLocals/Parameters`, `erasableSyntaxOnly`,
`verbatimModuleSyntax` all on) yet still had the entire `strict` family off —
now on via its `strict:true`.

## 2. Measured error counts per flag (2026-12-10, final matrix)

Method: one fresh `tsc -p` run per (project × flag-set), `--pretty false`,
output to `.strict-scratch/final-*.txt`. Flag sets: baseline, `strictNullChecks`
alone, `noImplicitAny` alone, both, and full `--strict` (all 9 family flags).
Counts below are `grep -c 'error TS'` of those files (re-grepped at the end).

| Project | Baseline | +strictNullChecks | +noImplicitAny | +both | +full strict |
|---|---|---|---|---|---|
| tsconfig.app.json | **1** ⚠ | **1** ⚠ | **0** | **0** | **0** |
| tsconfig.tests.json | 0 | 0 | 0 | 0 | 0 |
| tsconfig.node.json | 0 | 0 | 0 | 0 | 0 |

⚠ The two app "1"s are **not strict errors** — see §3. `strictNullChecks`-attributable
errors = 0/0/0, `noImplicitAny`-attributable errors = 0/0/0, and full-`strict` delta
over baseline = **0 in all three projects**. `tsc -b` (committed configs,
build mode) exits 0 with 0 errors, confirmed after the matrix.

**Headline: `strict:true` is already clean on this tree.** The burn-down is
not a code-fix project; it is a one-line-per-config flip plus a clean-tree
re-measure (see caveat in §3).

### Top files by error count

Because strict-attributable errors measure **zero**, there is no strict top-10
to report — every flag run above is empty. The only non-empty outputs in the
whole survey were transient in-flight states of other agents' files (§3), e.g.
the early `npx tsc -b --force` snapshot caught 12 baseline errors in
`src/components/3d/GuidanceVectors.test.tsx` (11× TS2304 `Cannot find name 'rec'/'line'`)
and `src/components/3d/GuidanceVectors.tsx` (1× TS2540), plus a transient
TS17008 unclosed-`div` in `src/components/3d/Satellite3DViewerR3F.tsx` — all
since fixed by their owners; the final `tsc -b` is green. None of these is a
strict-family error.

## 3. Contamination caveat (why app baseline/snc show 1)

Two other agents were editing `src/` throughout the survey (80 dirty entries
in `git status` at peak). The final app baseline and `strictNullChecks` runs
each report exactly one error:

```
src/components/theater/MissionTheaterModal.load.test.tsx(82,27): error TS2591:
  Cannot find name 'node:crypto'. Do you need to install type definitions for node?
```

That file is in-flight (`M` in git status; line 83 today:
`import { webcrypto } from 'node:crypto'`). TS2591 is a missing-`node`-types
error (app config has `"types": ["vite/client"]` only), **independent of every
strict flag** — it appears identically in baseline and `strictNullChecks`, and
vanished by the later `noImplicitAny` runs once the owner moved on. It is the
only error in either file, it is not attributable to strictness, and it does
not block `strict:true` (when it existed, `--strict` still measured 0 *new*
errors; the error itself was already gone by then).

Therefore: treat “strict delta = 0 in all three projects” as the measured
result, but **re-run `npx tsc -b` (and the tests project) on a quiet tree
immediately before flipping** — if another agent's half-landed edit is red
that day, land the flip after they finish, not on top of their WIP.

## 4. Staged enablement order (safest first, with measured counts)

All counts are the measured deltas from §2 (strict-attributable errors).

| Step | Change | Measured cost | Files |
|---|---|---|---|
| 1 | `tsconfig.node.json`: add `"strict": true` (keep its existing `noUnused*`/`erasableSyntaxOnly`/`verbatimModuleSyntax`) | 0 errors (node-strict run) | 2 |
| 2 | `tsconfig.tests.json`: add `"strict": true` | 0 errors (tests-strict run) | 397 |
| 3 | `tsconfig.app.json`: add `"strict": true` | 0 errors (app-strict run; sole baseline error was the non-strict TS2591 above) | 455 |
| — | Optional hardening after `strict` (not measured here, each needs its own probe): `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `noUnusedLocals/noUnusedParameters` in app+tests | unknown — measure before enabling | — |

Rationale if a project prefers single-flag steps over `strict:true` in one go:
`strictNullChecks` alone measured 0 and `noImplicitAny` alone measured 0 in
every project, so `strictNullChecks` → `noImplicitAny` → remaining six family
flags (`strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`,
`noImplicitThis`, `useUnknownInCatchVariables`, `alwaysStrict` — jointly
covered by the `--strict` runs above) is also a zero-error path. The one-shot
`strict:true` per project is simpler and is what was measured.

Per-step verification (each step independently): `npx tsc -b --force` for
app+node; `npx tsc -p tsconfig.tests.json` for tests. Expect exit 0 / 0 errors
on a quiet tree. Do **not** enable the optional hardening row without a fresh
probe — those flags were not in this survey's scope.

## 5. Files blocking `strict:true`

**None.** No file in any project produces a strict-attributable error under
baseline, `strictNullChecks`, `noImplicitAny`, both, or full `--strict`
(§2). The single error observed in the final matrix
(`MissionTheaterModal.load.test.tsx(82,27)` TS2591, missing `node` types in
the app project) is owned by the in-flight theater-modal work, is unrelated
to strictness, and was already resolved when the `--strict` app run executed.

## 6. Scratch cleanup

`src/web/.strict-scratch/` (142K, untracked) holds only throwaway survey
artifacts: `final-*.txt` / intermediate `*.txt` tsc outputs, `--showConfig`
JSON snapshots, `analyze.cjs` (the counting script used for §2), an empty
`probe.txt`, and empty `out/` + `tsbuildinfo/` dirs. There are **no tsconfig
copies** in it (flags were passed on the CLI, never written to a config) and
nothing in it is needed by the build. **Safe to delete wholesale**
(`rm -rf src/web/.strict-scratch`); the numbers in §2 are reproducible from
the commands in §4's verification row. Parent to clean up.

## 7. Reproduction commands

```bash
cd src/web
npx tsc -b --pretty false                                   # committed configs: exit 0
npx tsc -p tsconfig.app.json --pretty false                 # app baseline
npx tsc -p tsconfig.app.json --strictNullChecks --pretty false
npx tsc -p tsconfig.app.json --noImplicitAny --pretty false
npx tsc -p tsconfig.app.json --strictNullChecks --noImplicitAny --pretty false
npx tsc -p tsconfig.app.json --strict --pretty false
npx tsc -p tsconfig.tests.json --strict --pretty false      # repeat set per project
npx tsc -p tsconfig.node.json --strict --pretty false
```

(Caveat from §3: run on a quiet tree — in-flight `src/` edits by other agents
will surface as baseline errors in every variant equally.)
