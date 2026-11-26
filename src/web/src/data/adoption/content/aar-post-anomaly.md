# After-action review for a real anomaly your team had

## Why this matters to you

Your team already has anomalies — the ones that woke someone at 3 a.m. and were resolved by a person making a decision under pressure. The after-action review turns one of those into a rehearsal: reconstruct the event as a scenario, have the team work it, and compare their decisions against what actually happened.

This is the highest-value thing most mission teams do with OrbitDeck, and it is also where the platform's limits bite hardest.

## What you need

- The anomaly's timeline: when it started, what the first observable was, what the team did, and what the outcome was.
- A mapping from the real event onto one of the seven supported faults, or an honest acknowledgement that it does not map.
- A scenario file — see [FMECA to scenario](fmeca-to-scenario) for the mechanics.

## Step by step

1. **Write the real timeline first, from records.** When did the first telemetry sign appear? When did someone notice? When was the first action? When was recovery confirmed? Do this before opening the platform; it is the baseline the rehearsal will be compared against.

2. **Map the event onto the supported vocabulary, honestly.** If your anomaly was a reaction-wheel friction rise, you are in luck. If it was a comms fade or a software watchdog, it is out of scope and the honest move is to say so and pick a different event for the rehearsal.

3. **Reconstruct the scenario.** Choose thresholds close to what the real telemetry showed, set `trigger_time_s` to match the real onset, and write `steps` that mirror the real recovery procedure. Where the real procedure used a command the engine does not accept, note the substitution rather than pretending the procedure is identical.

4. **Rehearse with people who were not there.** The point is to test whether the procedure and the console are enough for someone else to recover, not to retest the person who already knows.

5. **Compare the AAR against the real timeline.** Put the rehearsal's decision timestamps beside the real event's. The useful question is not "did they score well" but "would this procedure, followed by this person, have produced the real outcome or a better one".

## Honest limits

**Most real anomalies will not map onto seven faults.** This is the central limitation of reconstructing real events, and no amount of scenario-authoring skill avoids it. Marking an anomaly out of scope is the honest outcome, and it is a legitimate finding to report upward: "our two worst events from last year cannot be rehearsed in this platform".

**The model is not your spacecraft, so the physics diverges.** Even a well-mapped fault runs against the modelled bus, not yours. Thresholds and timings that matched the real event in scenario design may diverge in execution.

**A real procedure often contains commands the engine does not accept.** The scenario's `command_snippet` must name a command in the accepted set; where the real procedure differs, the rehearsal is testing an approximation.

**The AAR grades against the scenario's criteria, not against hindsight.** A team that made a defensible decision that turned out badly will score worse than one that got lucky. Read the timeline, not only the score.

**You cannot import your real telemetry to replay it.** There is no ingest path; the exercise is a reconstruction, not a replay.

## Worked example: a wheel degradation event

Suppose last year a wheel began to stall and the team took eleven minutes to isolate it, with recovery successful but later than the team would now like. Write that timeline down. Build an `ADCS-RW-001`-style scenario with the friction ramp set to match the observed rate, a `trigger_time_s` at the observed onset, and steps mirroring the real isolation-and-switch procedure.

Have three team members who were not on console that night fly it. Their AAR timelines show isolation times of four, seven and nine minutes. The comparison is not "they beat the old team" — it is that the current procedure, worked by current staff, produces a spread of four to nine minutes where the real event took eleven. That tells you the procedure improved, or the anomaly was harder than the drill, depending on what the old timeline shows. Either conclusion is useful; neither is available without the reconstruction.