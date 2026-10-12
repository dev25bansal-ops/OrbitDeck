
---

## ISS-25 — Three bugs in `src/sim/` found by the W59 web quality teams

**Severity: High** (NaN poisoning) / **High** (failover fault resurrection) / **Medium** (non-terminating loop) | **Status: FIXED**

Found by the `src/sim/` audit subagent during the W59 web quality pass, each with
a regression test verified red-on-revert.

### 1. A corrupt TLE NaN-poisons the ground track, look angles and RF link budget
`OrbitPropagator` — satellite.js **never throws** on a malformed element pair.
`twoline2satrec` returns a record with non-finite fields, and `propagate()` on it
yields `null` coordinates. The old guards (`typeof positionEci === 'boolean'`,
`!positionEci`) all passed, so `propagate()` returned
`{latitudeDeg: null, longitudeDeg: NaN, altitudeKm: null, velocityKmS: null}`
**while its declared return type promised four `number`s**.

`physicsEngine.update()` branches on `if (sgp4)` — and a non-null object *is*
truthy — so those values were written straight into `state`. They then flow into
`groundTrackLatitudeDeg`, the SAA band test, and `lookAngles`
(`Math.cos(NaN)` → NaN slant range). **Ground track, ground-station look angles
and the RF link budget all went NaN for any craft carrying a corrupt element
set** — with no error anywhere, since nothing threw.

This is the same failure family as ISS-01 (the checksum-invalid TLE table), one
layer up: even with valid tables, a single malformed pair reached from anywhere
silently destroyed the orbital picture.

Fixed by latching unusable element pairs at construction (both entry points now
route through one `setTle`) and a final finiteness gate, so `propagate()` returns
the documented `null` that callers already handle by falling back to the sine
model. Detection note: the library's `error` field is numeric `0` even when
parsing fails — the real signal is `inclo`/`jdsatepoch` being NaN.

### 2. Failover silently resurrected a fault the operator had cleared
`twinTransport.ts` gated its replay on the *seed's* fault set
(`if (live.size > 0)`). Sequence: inject → clear → worker pushes a post-clear
snapshot → worker dies. The seed is empty, so the clear was dropped and the
fallback twin resumed with the fault **re-ramping**.

Measured: RW-2 friction climbed 0.011 → 0.0137, `adcs_rw2_warn` and
`adcs_rw2_critical` re-latched, and `globalHealth` pinned at 65 — on a vehicle
the operator had explicitly recovered. A second related defect: `live` was never
updated for a *replayed* injection, so `inject` + `clear` in one window replayed
the injection and dropped its own clear.

This is the failover counterpart to ISS-19 (journal appends resurrecting GC'd
rooms): both are "a captured reference acted on after the thing it referenced was
superseded", and both were found by the same class of scrutiny.

### 3. A non-terminating loop in the pack flight test
`config.tickSeconds` crossed the worker boundary unvalidated. With `0`:
`Math.ceil(600/0)` → `Infinity`, and nothing could break out — `t` stayed 0 so
the onset never fired, `injected` stayed false, and the progress watchdog is
gated on `&& injected`. The loop is **synchronous**, so even a test timeout
cannot fire; verification required killing the run (exit 143). In production this
pins a worker, or freezes the tab on the fallback path.

Fixed by clamping at the boundary with a `console.warn`, per the repo's
no-silent-failure rule. The deeper fix — schema validation of `tickSeconds` at
the authoring boundary — is listed as needed outside this folder.

### Determinism contracts confirmed intact
`determinismRun` + `tsCppParity` + `physicsGolden` + `physics.worker`:
**115 tests passing**. All three fixes sit in the non-hashed boundary: the
propagator's return value is consumed outside the hash, the failover planner runs
after a worker death, and the tick clamp only triggers on invalid config the
golden vectors never use.

### Also delivered
`physics.worker.ts` went from **0% to 100% statement coverage** (19 tests) using
the repo's existing but never-called `tests/helpers/workerHarness.ts`. Folder
totals: 84.2% → **94.4%** statements, 74.5% → **85.2%** branches.

---

## ISS-26 — `host_command` intent: no vocabulary check at any layer that could enforce one

**Severity: Medium** | **Priority: P2** | **Status: OPEN — confirmed gap, deliberately not patched**

Found while triaging a stale test in the W59 web quality pass. Recorded here
because it is a real gap in the live multi-seat command path, and because the
*reason* it is still open matters.

### The gap
`src/state/twinStore.ts:289-328` handles a `host_command` intent relayed from a
peer seat. It gates on **role**:

- `trainee` → rejected unless `commandName` is in `TRAINEE_ALLOWED_COMMANDS`
- `observer` / unknown / missing role → fail-closed
- `instructor` → full authority

For `kind === 'command'` the only further guard is `if (!cmd.commandName) return;`
— an **empty** name. There is **no allowlist check** on a non-empty, unrecognised
`commandName` before `this.executeCommand(...)`.

Refusal therefore happens only at the physics engine's default branch
(`CMD REJ: Unknown command '<name>'`), inside `src/sim/` — one layer below the
last place that could reasonably validate. Nothing verifies that rejection ever
reaches the operator: no toast, no log assertion, no test covering the path
end-to-end.

### Why it is not simply patched
The obvious fix — allowlist `commandName` in the store — is a **behaviour
change**, not a test fix. It would alter what an instructor seat may relay
(possibly legitimately beyond `TRAINEE_ALLOWED_COMMANDS`), and the correct
vocabulary for a relayed intent is a product decision, not a refactor. The team
found it under instruction to surface rather than patch, and added a regression
test that pins the CURRENT behaviour so the gap is visible and the decision is
forced.

A second, related finding from the same path: the handler used to be `async`,
and `socketService.notify()` — which fans out to listeners — catches only
**synchronous** throws. An `async` listener converts every rejection after its
first `await` into an **unhandled rejection that `notify`'s catch never sees and
never logs**. That was on the one path a live multi-seat session actually takes.
It is now fixed (handler kept synchronous, promise owned explicitly with a
`.catch`); this is recorded because the class is easy to reintroduce and silent
when it does.

### What a decision here needs
1. Should a relayed instructor command be validated against a vocabulary at all?
2. If so, which — the shared `TRAINEE_ALLOWED_COMMANDS`, a broader flight-command
   set, or the scenario step vocabulary?
3. Where does the refusal surface — store toast, journal event (so the after-action
   record shows the attempt), or both? A rejected command that is not journalled
   is invisible to the instructor reviewing the run.
