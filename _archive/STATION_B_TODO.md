# Station B — remaining work (updated 2026-10-14, post-merge of PR #1)

## Status update (2026-10-14)

- **Task 3 (C++ fidelity roadmap) is DONE** — all 5 roadmap items are merged
  to master and verified with a real compiler (clang 22.1.5): RK4
  battery-SoC, wheel torque ODE, J2 nodal precession, geometric eclipse
  entry/exit, thermal cell ODE. `verify_twin` runs 40/40 assertions (G6
  TS/C++ parity red-by-design, intentional); C++ hash 8834ee2acbb4375e. Only
  four small sub-items remain, all **in progress**: make the wheel torque ODE
  non-vacuous (its numerator is currently structurally zero), `I = T/Kt`
  motor current, the full nonlinear thermal model, and an honest G6
  re-baseline.
- **Task 5.1 (REVIEW.md resolution) is done.**
- **Station B has stopped working.** Tasks 1, 2, and 4 (and the open C++
  sub-items above) are now Station A's. The task text below is unchanged and
  is still the spec for the in-progress work.

---

Your PR #1 ("All four COLLABORATION.md lanes") is **merged** at `6e62b49e`.
Verified: all four lanes correct, no cross-lane conflicts, and the red CI is
**inherited from master, not yours** (the same 5 jobs fail identically on
master's own runs — master has been red for 3 consecutive pushes, including a
docs-only commit). Station A is fixing the baseline separately.

`git pull` (or a fresh clone) puts you at the merge. Read this file top to
bottom — it is your queue.

---

## Task 1 — Run the REAL Unity compile gate (Lane 1, unblocked now)

Your Lane-1 commit said "a Unity editor will not run unlicensed" — that is no
longer the blocker, and on Station A the project has now been **actually
compiled for the first time**. The runtime assembly (`Assets/Scripts/OrbitDeck/`)
compiles with **zero errors**. The Editor menu files (scene builder, GLB
importer, test suite) are being fixed by Station A and will land in a follow-up
commit **today** — wait for that commit before running this gate, or you will
see editor-assembly errors that are already being fixed.

When Station A's Unity commit lands:

1. Free **Unity 6 Personal** via Unity Hub (any 6000.x; 6000.6.5f1 matches what
   was compile-verified). Personal license = free, no payment.
2. Open `unity-srd-viewer/` in Hub, let it import.
3. **Confirm 0 compile errors** in the Console. (This is the gate your review
   commit asked for. Station A's commit message will state the verified state;
   if you see errors, they are new — report them, do not silently patch
   Station A's files.)
4. Run the EditMode suite:

   ```
   "<UnityHubEditorPath>/6000.6.5f1/Editor/Unity.exe" -batchmode -quit -runTests -testPlatform EditMode -projectPath <path-to>/unity-srd-viewer
   ```

   Results land in `unity-srd-viewer/Temp/Results/` (XML). Report totals.
5. Download the Sony plugin (portal link in COLLABORATION.md), import it, and
   build to an `.exe` (File → Build Settings, Intel 64-bit). Note for you:
   **the Sony plugin is NOT needed for steps 3–4** — the asmdef references are
   `[]` and the C# compiles without it (you already identified this in your
   review). It is only needed for runtime stereo/volumetric output.

## Task 2 — Re-verify Lane 4 on the fixed baseline

Station A will push a fix for master's red CI (`TrendRecorder.test.tsx` tsc
errors, the `perf.spec.ts` software-GL runner gate, 3 server tests). Your
`src/server/src/server.ts` change is on the shared file, so after that lands:

1. Rebase any open Lane-4 work onto the fixed master (split rule 2).
2. Re-run the web suite + server suite locally and confirm your Lane-4 tests
   (physicsEngine, telemetryStore, HUD, `spaceweatherFreshness.test.ts`) still
   pass. Nothing is wrong with the lane itself — this is a formality, but it
   is the one place the baseline fix and your change can interact.

## Task 3 — C++ fidelity roadmap (Lane 3, the real remaining C++ work)

Your parity re-measurement is done and correct (hash unchanged across two
toolchains — the strongest possible evidence). The remaining work is the five
"not implemented" items in `src/models/twin/README.md`, in this order:

1. **RK4 integration** (currently Euler) — biggest accuracy win per line.
2. **J2 nodal precession** — the perigee/node drift a real SSO orbit shows.
3. **Eclipse entry/exit** — geometric umbra test; the web twin already
   publishes `inEclipse`, so parity is checkable directly.
4. **ADCS torque ODE** (`T = J·dω/dt + μ·ω`).
5. **Thermal ODE** — the slowest one; the web thermal model is the reference.

Rules (already in COLLABORATION.md, restated because they matter here):
- Each item = self-contained change to `orbitdeck_twin_model.cpp` + a
  `verify_twin` assertion.
- **The TypeScript engine stays authoritative** — you are bringing the C++
  fallback up to it, not the other way around.
- G6 parity stays **red-by-design** (recovery-tail + noise-band divergences are
  a deliberate owner decision). You are extending the fallback, not closing G6.
- One PR per item (split rule 1: `lane/cpp-twin-rk4`, etc.).

## Task 4 — LOD1 detailing pass (Lane 2, optional)

Your LOD1 is 178 KiB against the 300 KiB CI asset budget — ~120 KiB of headroom.
The optional detailing pass (radiators, dish trusses, boom detail) fits if the
post-`optimize-satellite-glb.mjs` file stays under budget. Gating: web vitest
(glTF pipeline + W104 node contract), CI asset budget. Skip it if you'd rather
bank the C++ roadmap — it is genuinely optional and it fights the budget.

## Task 5 — Housekeeping (15 minutes)

1. **Update `unity-srd-viewer/REVIEW.md`.** It describes the C# as it was at
   commit time. All four of its findings are now resolved — add a short
   "Resolution (2026-10-14)" section:
   - `EnqueueMain` arity — fixed by the `SrdConnection.cs` rewrite
     (two-arg `EnqueueMain(Action<string>, string)` overload).
   - `40` heartbeat — confirmed fatal (server closes at t+25.0s), fixed; a
     second fatal bug found and fixed along the way (socket.io EVENT parse
     offset `Substring(2)` → `Substring(1)` — it was dropping **every**
     `mirror_state`). Proof: `tools/srd-protocol-check/harness.mjs` (red→green,
     both `--legacy` and fixed mode, exit 0).
   - `ST_1`/`ST_2` never match — correct finding; the renderer now binds
     `ST_1_LENS`/`ST_2_LENS` (matching the web's `/ST_1_LENS/` predicate).
   - `EndOfMessage` — fixed in the same `SrdConnection.cs` rewrite.
2. **PR hygiene:** split rule 1 says one PR per lane; your one PR bundled four.
   It was acceptable (red baseline), but keep them separate next time — it is
   what made the "which failure is whose" CI triage take an extra step.

---

## What is NOT yours (Station A's scope, for reference)

- Master's red CI baseline (TrendRecorder tsc / perf.spec runner / 3 server
  tests / Docker + compiled-twin jobs) — same repo-root + runner-GL root cause
  on master, pre-dating your PR.
- The rest of `unity-srd-viewer/` C# (viewer, connection, palette, tests) —
  Station A owns it after the merge; your Lane-1 contribution was the review,
  which was correct.
- `src/web`, `src/server`, `src/shared` feature work — Station A's home turf.

## Quick status check (run this after cloning)

```
git log --oneline -3            # top line should be 6e62b49e (the merge) or newer
ls tools/srd-mock-host tools/srd-protocol-check   # Station A's protocol tools
ls src/web/public/models/satellite/satellite-lod1.glb   # your LOD1
```
