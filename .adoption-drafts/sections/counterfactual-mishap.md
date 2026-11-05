# Counterfactual debrief: what if the operator had done otherwise

## Why this matters to you

The hardest question in an after-action review is the counterfactual: *would the outcome have been different if they had acted sooner, or differently?* Usually it is unanswerable, because you cannot re-run the mission. OrbitDeck can answer it, because the physics engine is deterministic — the same starting state and the same inputs produce the same trajectory, so a branch is a genuine comparison rather than a guess.

## What you need

- `src/web/src/components/debrief/MissionDebriefModal.tsx` — the counterfactual debrief surface.
- A completed run with a replay timeline.
- The deterministic physics engine in `src/web/src/sim/physicsEngine.ts`, which makes the comparison meaningful.

## How it works

You fork a what-if from any replay frame. The branch inherits the state at that frame, you edit the branch timeline — faults, clears, telecommands, from the shared command vocabulary — and the branch is re-simulated against a re-simulated baseline. Because the engine is deterministic and the checkpoint/restore path is verified against the determinism suite, the only difference between the two runs is what you changed.

The branch timeline includes the mission's real journaled events, so an empty edit means "do nothing different" and the verdict compares what the operator changed — nothing else. That property is what makes the comparison honest.

## Step by step

1. **Pick the decision point, not the fault point.** The interesting fork is usually the moment the operator chose a course of action, which is after the fault, not when it fired.

2. **Fork from that frame.** The branch inherits everything that happened up to it, so the operator's earlier decisions are held constant.

3. **Change one thing.** A single different telecommand, or an earlier isolation. Changing several at once makes the verdict uninterpretable.

4. **Run the branch and compare.** The re-simulated baseline is the same interval with no edit, so the verdict isolates the effect of your change.

5. **Record the comparison in the debrief.** The value is in the write-up: what would have happened, and what that implies for the procedure.

## Honest limits

**The model is not your spacecraft.** A deterministic model answers "what would the *model* have done", which is a useful proxy and not a flight prediction. Presenting a counterfactual as evidence about the real vehicle would be overreach.

**A branch is only as meaningful as its fidelity.** If the model diverges from your bus in the interval you are branching — for example in the recovery tail — the comparison inherits that divergence.

**The JS engine is the authoritative runtime, and the C++ twin does not agree with it numerically.** If you are branching to compare against a C++-based tool, the two engines differ in exactly three fields per step (`rw_current[1]`, `rw_speed[1]`, `battery_soc_pct`), so a cross-engine comparison is not a controlled experiment. See [digital twin library](digital-twin-library).

**Determinism depends on the branch running in the same engine version.** A checkpoint taken before a code change will not restore identically after it.

**A counterfactual does not replace a procedure review.** It tells you what the model would do; whether the alternative decision was *better* is still a human judgement about risk, not a score.

## Worked example: the eleven-minute isolation

A team isolated a degraded wheel eleven minutes after the alarm. Fork from the frame where the alarm fired, and issue the isolation command at four minutes instead. Re-simulate. The verdict shows what the attitude and power state would have looked like with an earlier switch.

If the earlier branch recovers with margin to spare, the finding is that the delay cost margin — and the procedure review should ask why eleven minutes felt necessary. If the earlier branch recovers no better, the finding is that the delay was harmless, which is equally valuable: it tells you not to spend effort shortening a step that does not matter. Either answer is a real finding from a real run, and neither was available before the fork.