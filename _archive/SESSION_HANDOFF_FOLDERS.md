# Folder team sweep — 2026-10-05 (ALL GATES GREEN)

Eight teams, one per group of folders, each with a strict write boundary so no
two agents touch the same file. All are read-only outside their own folders.

| Team | Folders (exclusive) |
|------|---------------------|
| `team-3d` | `src/components/3d/` |
| `team-mcc` | `src/components/mcc/` |
| `team-shell` | `console/`, `layout/`, `ui/`, `ErrorBoundary/` |
| `team-modals` | `aar/`, `debrief/`, `theater/`, `vault/`, `scenarios/` (components) |
| `team-ai` | `ai/`, `ml/`, `campaign/`, `fdir/`, `instructor/`, `spaceweather/` |
| `team-misc` | `ccsds/`, `fleet/`, `fod/`, `live/`, `replay/`, `multiplayer/`, `mathworks/` |
| `team-data` | `services/`, `state/`, `hooks/`, `utils/`, `lib/` |
| `team-sim` | `src/sim/`, `src/scenarios/`, `src/data/`, `src/types/` |

Every folder under `src/web/src/` is assigned. `src/shared/` and the top-level
`tests/` are **unowned** — see "After the teams" below.

## Why: the blocker had to go first

`r3fHostConfig.ts` could not find a reconciler (proof in the previous section of
SESSION_HANDOFF.md), which blocked 30 tests and the whole `3d` folder. Resolved
by adding `react-reconciler@0.33.0` as a devDependency — the exact version R3F
9.7.0 pins, and its `react: ^19.2.0` peer matches this project's React 19.2.8.

Making it actually work took five real fixes, each found by running the suite
rather than by reading:

1. **Discovery** — replaced the export-probe with a direct import. Kept a
   non-vacuity check that *calls* the factory and verifies `createContainer` /
   `updateContainerSync` / `flushSyncWork`, so a version bump fails loudly.
2. **Missing host-config methods** — `resolveEventTimeStamp`,
   `resolveEventType`, `trackSchedulerEvent`, `shouldAttemptEagerTransition`,
   the `getCurrentUpdatePriority`/`set`/`resolve` trio, `prepareUpdate`, and
   ~20 always-read hooks. Each threw `X is not a function` on first mount.
3. **`attachChild` never matched** — it captured the element name with the
   suffix stripped (`sphere`) and indexed a map keyed by the full name
   (`sphereGeometry`), so **every** geometry silently degraded to a bare
   `BufferGeometry`. Now looks up the whole name and throws on an unknown one
   instead of degrading quietly.
4. **Geometry/materials never attached on mount** — the reconciler does not call
   `commitUpdate` for a newly created child, so the attaching now happens in
   `appendInitialChild`, the first hook that sees both child and parent.
5. **`commitUpdate` had the wrong arity** — it declared six parameters
   `(…, _newProps, newProps, internalHandle)`; React 19 passes five
   `(instance, type, oldProps, newProps, fiber)`. `newProps` was bound to a
   **Fiber**, so every re-render applied a Fiber's fields instead of the props.
   This failed *silently* — only the update assertion could see it.

Result: seam suite 6/6, `3d` failures 30 → 24, full suite 41 → 24, both
typechecks 0, build green.

## Progress (updated as teams report)

| Team | Status | Result |
|------|--------|--------|
| `team-mcc` | **done** | 1,569 tests. Found F1 drift at **3 surviving sites** (`panelSampling`, `panelRegistry`, `MissionTimeline`) — the earlier fix was per-file, and the guard test scanned only `ConsoleLayout.tsx`. Also fixed a harness helper reporting wrong line numbers. |
| `team-shell` | **done** | 127 tests (112 → 127). Found a TypeError that blanked the whole EPS console on a null cell reading, and a `\|\| 95.2` fabricating a ground track from a zero period. |
| `team-misc` | **done** | 125 tests (95 → 125). Four threshold/data defects incl. a battery tier on a reaction wheel and an invented `2.048 Mbps`. All constants now single-sourced from `@shared/fodThresholds`. |
| `team-ai` | **done** | 126 tests (112 → 126). Found a `//` comment in JSX children rendering as literal text to operators; an SSE loop with no abort on unmount; and `"Kp NaN · G0 (No Storm Activity)"` — a magnetic verdict printed beside a non-reading. |
| `team-sim` | **done** | 353 tests (330 → 353). Found a **physics** HIGH: the RW-2 FOD debounce counter was incremented but **never reset**, so the rule "N *consecutive* frames" silently became "N frames ever" — one above-band frame per run latched an amber ADCS annunciator, and after `clearAllFaults()` stale frames made a *fresh* fault latch on its first excursion. |
| `team-modals` | **done** | 113 tests (94 → 113). Three honesty-contract violations on the **qualification certificate** + one crash + a stale what-if verdict. |
| `team-3d` | **done** | 433/433. Migrated `OrbitalMotionRig.frame.test.tsx` off its broken inline host config onto the working seam; **no product defect** in the 3D components. |
| `team-data` | running | Triaging 9 findings from a read-only audit of its folders. |

---

## ⚠ UNVERIFIABLE FILE — needs a human decision

`src/web/tests/helpers/r3fHarness.ts` is **untracked** (no git baseline, no backup
anywhere on disk). `team-3d` edited it, its scripted revert corrupted it, and it
repaired the damage by deduplicating. It states plainly that it **cannot prove the
file is byte-identical to the original.**

What I verified myself:
- 282 lines; braces/parens/brackets all balance; each of the three expected
  exports (`createR3FHarness`, `makeR3FState`, `makeR3FMock`) appears **exactly
  once** — no duplication residue.
- Clean under both `tsc -b` and `tsconfig.tests.json`.
- **433/433 pass across all six of its consumers** (`CommandEchoLayer`,
  `GroundStationCones`, `GuidanceVectors`, `OrbitalMotionRig.frame`, and the seam
  itself), so it is functionally sound.

What cannot be established: whether the repair altered behaviour in a way no test
exercises. The honest options are (a) accept it — the evidence is strong and the
file is test-only, or (b) rewrite it deliberately rather than keep an
unverifiable repair. **I did not rewrite it**; that is a judgment call for the owner.

### A separate, known inaccuracy in that file

Its `useFrame` records the **raw** callback, not R3F's ref semantics. R3F wraps
`useFrame` in `useMutableCallback`, so the loop runs the LATEST render's closure —
meaning any suite using the harness is blind to prop-driven frame behaviour. The
rig suite works around this with a local `useFrame` override. Worth fixing at the
source rather than per-suite.

### The honesty-contract cluster — six teams, one pattern

By this point five independent teams had found the same shape of defect in five
unrelated folders: **a UI rendering a confident value that no measurement
supported.**

- `team-ai` — `"Kp NaN · G0 (No Storm Activity)"`: a magnetic verdict beside a non-reading.
- `team-modals` — three at once on the qualification certificate:
  - `SUBSYSTEM INTEGRITY 0.0%` when **nothing** was readable. A previous fix
    dropped non-finite readings from the mean but fell back to `0`, commented as
    "a number the operator can read as 'nothing was reported'". It is not: `0.0%`
    reads as *every subsystem measured and destroyed*. Now `—` with an explicit note.
  - `EVALUATION SCORE NaN / 100`, rendered raw in JSX **and again** in the PDF grid.
  - `MissionTheaterModal` reported an **intact** journal as "has been altered":
    the `reason` string was branch-aware but the sentence wrapped around it was
    not, so `gateway-key-unavailable` — chain confirmed intact, only the key
    missing — got the tamper accusation the shared verifier's own K6-04 comment
    forbids.
- `team-ai` also found a bare `//` in JSX children rendering a developer note as
  visible operator text, and an SSE loop with no abort on unmount.
- `team-sim` found the physics twin of the same idea: a debounce that latched an
  annunciator on **one** above-band frame per run because "consecutive" had been
  dropped from the implementation.

**Standing rule for any future wave: a displayed number must be traceable to a
measurement, or it must render as absent.** "0" is almost never the right
substitute for "no reading" on an operator surface.

Also from `team-modals`: a **crash** where `score: NaN` made `render()` itself
throw — the hash input builder throws synchronously by fail-closed design, so
the `.catch()` attached to nothing and the certificate never mounted. And a
**stale what-if**: moving the fork or horizon left the old debrief result mounted
under its own stamped header, so a *different* scenario was presented as the one
being asked about.

Verified green so far: mcc + console/layout/ui/ErrorBoundary = **1,696**;
ccsds/fleet/fod/live/replay/multiplayer/mathworks = **125**;
ai/ml/campaign/fdir/instructor/spaceweather = **126**;
sim/scenarios/data/types = **353**.

### The physics defect, in detail

`rw2CurrentWarningFrames` had five sites and none was a reset. `isFodAdcsWarning`
was already correct — the defect was purely in what the engine *counted*. Fixed by
resetting on the `else` of the warn/crit test, placed **outside** the
`if (rw2 && rw2.isActive)` guard: a reset under that guard cannot see frames where
the wheel is inactive or the fault is absent, which is precisely what must break a
consecutive run. Plus re-arm on `clearFault` / `clearAllFaults` / `setSpacecraftModel`.

A companion test proves the fix is not satisfiable by never warning — a *sustained*
excursion must still latch.

### Known-limit, deliberately not "fixed"

`orbitalPeriodMin = 0` still divides by zero (`physicsEngine.ts:773/780/803/867`),
unlike the 3D layer's `safeOrbitalPeriodSec`. Not reachable today: the only producer
emits five finite hard-coded periods. The team **pinned the limit in a test that
documents rather than endorses it**, so it goes red the day someone adds a guard —
deliberately not changing behaviour outside the brief's scope.

### Boundary crossing — reviewed and accepted

`team-ai` added `FOD_THRESHOLDS.adcs.rw2Friction` to `src/shared/fodThresholds.ts`,
outside its stated six folders. Reviewed rather than accepted on trust:

- purely additive (new key on a deep-frozen object); no existing value changed;
- the constants were verified against the engine — `physicsEngine.ts:967` reads
  `Math.min(0.085, 0.011 + elapsedSec * frictionRate * intensity)` with a
  `0.0015` default, exactly as added;
- 118 downstream consumer tests pass.

The alternative was retyping the engine constants into the panel, which is the
defect being fixed. Recorded here so the next session knows it was deliberate.

### The single most important cross-team lesson

Both `team-mcc` and `team-shell` found the SAME class independently: the F1
falsy-vs-absent fix had been applied **per-file instead of single-sourced**, and
in both cases the guard test scanned only the one file that had been fixed. Three
sibling sites expressing the identical defect survived. `team-misc` found the
same thing a third time in `ccsds/` and `mathworks/` — a battery threshold on a
reaction wheel, a private copy of the trip constant.

**If a future wave finds one instance of a defect class, it must sweep for the
whole class, not just the reported site.** Three teams hitting this independently
is strong evidence the pattern is systematic rather than incidental.

## After the teams

The sweep is parallel and folder-isolated, so the merge risk is not edit
conflicts — it is that each team ran `tsc`/tests against a tree the others were
actively mutating. **Do not trust any per-team gate number.** Re-run the real
gates on a quiet tree afterwards:

```bash
cd D:/OrbitDeck/src/web
npx tsc -b                                    # expect 0
npx tsc --noEmit -p tsconfig.tests.json       # expect 0
npm run build                                 # expect exit 0
npm run lint                                  # expect exit 0
npx vitest run                                # expect 0 failures
```

The repo's own W59 note records this exact hazard biting twice: a gate run
mid-flight measures other people's half-finished edits, and a phantom 75 → 43
"error drop" was traced to teams still writing files.

## Unowned territory — handle after the sweep

- `src/shared/` — `fodThresholds.ts` (the enforced single source), `aarCanonicalization.ts`,
  `roomEvents.ts`, `tleRegistry.ts`. A contract test enforces the FOD numbers;
  I fixed one violation this session (a scenario's prose said `>55°C`, the twin
  says 45).
- `src/web/tests/` (top level, ~90 files) — including
  `scenarioThresholdConsistency.test.ts`, which I fixed this session.
- `src/web/scripts/`, `vite.config.ts`, `public/`.
---

## FINAL GATES (run on the quiet tree, all teams done)

| Gate | Result |
|------|--------|
| `npx tsc -b` (app) | **0 errors** |
| `tsc --noEmit -p tsconfig.tests.json` | **0 errors** |
| `npm run build` | **exit 0** (14.61 s) |
| `npm run lint` | **exit 0, ZERO warnings** |
| web `vitest run` | **4,953 passed / 0 failed / 1 skipped, 266 files** |
| server `tsc --noEmit` | **0 errors** |
| server `vitest run` | **632 passed / 0 failed, 57 files** |

Compared to the start of the sweep: web tests 4,777/41-fail → **4,953/0**;
server 625 → **632**; lint 4 warnings → **0**.

### Still open, deliberately (owner decisions, not defects to fix blind)

1. **`src/web/tests/helpers/r3fHarness.ts`** is untracked with no backup; a scripted
   revert corrupted it and `team-3d` repaired it but cannot prove byte-identity.
   Verified: balanced, no duplicate blocks, clean typecheck, 433/433 pass across
   all six consumers. Accept or rewrite — see the ⚠ section above.
2. **`src/web/src/sim/physicsEngine.ts` divides by zero for `orbitalPeriodMin = 0`**
   at 773/780/803/867, but every producer emits finite hard-coded periods. Pinned
   in a documenting test, not guarded.
3. **`src/services/audioManager.ts`** never `disconnect()`s finished oscillator
   nodes. Bounded (each is followed by `osc.stop()` and GC-eligible) but real.
4. **No `/api/checkpoints/*` route exists** on the server although the client
   calls it (with the right scoped token after this sweep). Dead surface: build
   it or remove the client calls.

### Honest notes

- `team-3d` reports R3F wraps `useFrame` in `useMutableCallback`, so the raw
  callback a harness records is the latest render's closure — any suite using
  `r3fHarness` is blind to prop-driven frame behaviour. One local override exists.
- The 3d rig's `VehicleGrid...` unit test was flagged by `team-3d` as possibly
  needing `act` wrapping; all tests pass as-is.
- 377 uncommitted files remain across the repo (baseline was 344 before the
  sweep — the sweep added ~33 new test/data files and modified ~30).

### Total new tests this sweep: 4,953−4,777 = 176 (web) + 7 (server, the tamper
### suite). Every team worked to a write-boundary with no reported conflicts.
