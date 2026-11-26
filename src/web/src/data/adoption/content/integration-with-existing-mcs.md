# Where rehearsal sits next to your existing mission control system

## Why this matters to you

OrbitDeck does not replace your mission control system and is not designed to. Your MCS flies the spacecraft; OrbitDeck rehearses the decisions your team makes about it, offline, before and after the fact. Getting that boundary right is the difference between a useful training tool and a shadow system that people start trusting for the wrong thing.

## What you need

- Your existing MCS, unchanged.
- A policy for what crosses the boundary: what data may go in, what findings may come out, and what must never mix.
- The AAR and telemetry export paths in OrbitDeck.

## The boundary

**Going in:** scenarios you author, based on your FMECA and your real procedures. Optionally, recorded telemetry that informs scenario design — but there is no ingest path, so it is transcribed into thresholds and timings, not loaded.

**Coming out:** after-action records, downloaded telemetry CSVs, counterfactual comparisons, and — if you run a multiplayer session — a hash-chained session journal you captured at close.

**Never crossing:** commands. OrbitDeck has no connection to your spacecraft and issues commands only to its own model. A procedure rehearsed in OrbitDeck is a procedure *draft*; it becomes a real procedure only when your own change control says so.

## Step by step

1. **Write the boundary policy down.** One page: what goes in, what comes out, who owns each artifact, and where a rehearsed procedure stops being a rehearsal.

2. **Have operations staff, not only trainers, review scenario design.** A scenario that encodes a procedure nobody checked will teach the wrong procedure well.

3. **Feed findings back through your own change control.** An AAR that suggests a procedure could be faster is a finding, not a change. Route it through the same channel as any other operational recommendation.

4. **Keep the rehearsal record separate from the flight record.** For review-board purposes it is useful to be able to say "this AAR came from a rehearsal on date X against scenario Y", unambiguously.

5. **Do not let rehearsal telemetry be mistaken for flight telemetry.** OrbitDeck's telemetry comes from a model. When you export it, label it.

## Honest limits

**There is no integration path to your MCS.** No telemetry ingest, no command relay, no shared database. Everything crossing the boundary is manual: files, exports, and people.

**CSV exports are session telemetry, not flight data.** They are useful for analysis and for a research appendix; they are not a substitute for your own MCS archive and should not be treated as one.

**A rehearsed procedure is not a flight procedure.** The model is not your spacecraft, the seven-fault vocabulary is not your FMEA, and a procedure that works against the model may not work on the vehicle. Change control exists for exactly this reason.

**The counterfactual is a model answer, not a prediction.** Using a branch result to justify a real operational change would be overreach; the right use is to inform a discussion.

**A hash-chained journal captured at close is evidence of the rehearsal, not of the mission.** Keep the two sets of records distinct in any review board submission.

## Worked example: a change-control loop that respects the boundary

A team rehearses their wheel-isolation procedure against `ADCS-RW-001` and finds that an earlier switch reduces attitude error at the end of the run. They capture the AAR, the counterfactual comparison and, if they ran in a room, the verified journal. They write a one-page recommendation: "isolate at the first current-threshold crossing rather than after confirming wheel speed decay". It goes to the ops lead, who routes it through the standard procedure-change process.

No command was issued to the spacecraft, no telemetry was loaded, and the MCS never knew the rehearsal happened. What changed is a procedure, through the process that is supposed to change procedures — which is precisely how a rehearsal tool should influence operations.