# Six ready lab exercises from the bundled scenario library

## Why this matters to you

You do not need to author anything for your first semester. Ten drill scenarios and one ten-scenario campaign ship with the platform, and they cover the three subsystems a first operations course cares about — ADCS, EPS and propulsion. What follows is six exercises built only from what is in the box, each with an objective, the exact scenario to load, and what a correct after-action review should show.

## What you need

- The ten library scenarios in `src/web/src/scenarios/library/`: `01_ADCS-RW-001.yaml` through `10_ADCS-FOD-010.yaml` (the first four — `01_ADCS-RW-001`, `02_EPS-BAT-002`, `03_ADCS-ST-003`, `04_PROP-VALVE-004` — are the ones these exercises load).
- A console per student or pair, and the instructor panel for injection.
- A way to record the AAR — export or screenshot — so the exercise can be assessed.

## The six labs

**Lab 1 — First contact with a degrading wheel** (`ADCS-RW-001`). Objective: recognise a fault from coupled evidence rather than a single trace. Students watch RW-2 motor current climb past its warning threshold while wheel speed falls and attitude rates leave their envelope. A correct AAR shows isolation of the wheel and a switch to the cold spare inside the scenario's time limit; a common wrong answer is to chase the attitude error without ever looking at the wheel.

**Lab 2 — Battery thermal runaway** (`EPS-BAT-002`). Objective: act on a thermal signature under a hard time limit. Cell 2 heats into runaway and the bus voltage sags as the array follows. A correct AAR shows load shedding before the terminal temperature is reached. Worth grading explicitly on *when* the student acted, not only on what they chose.

**Lab 3 — Star tracker lock loss** (`ADCS-ST-003`). Objective: distinguish a sensor failure from an attitude failure. The tracker's lock drops and the attitude solution degrades. A correct AAR shows the student recognising that the vehicle attitude may be fine and the *measurement* is not, then recovering the attitude estimate from the remaining sensors rather than firing thrusters needlessly.

**Lab 4 — Propulsion overpressure** (`PROP-VALVE-004`). Objective: work a pressure ramp with an irreversible failure mode. Tank pressure ramps toward the burst threshold. A correct AAR shows an isolation and vent before the threshold; a wrong answer that students find attractive is to close the valve and wait, which stops the ramp but leaves the tank over its limit.

**Lab 5 — Redundancy with the spare already gone** (`ADCS-RW-001`, instructor injects RW-4 as failed first). Objective: discover that the procedure assumes a working spare. This uses the instructor panel to clear the easy path before the run starts. A correct AAR shows the student inventing a degraded-mode attitude strategy instead of following the checklist blindly.

**Lab 6 — A campaign, not a drill** (`src/campaigns/pslv-c59.yaml`). Objective: operate across a mission timeline rather than a single fault. The ten-scenario PSLV-C59 campaign runs from launch through early orbit, with a recorded expert baseline for comparison. A correct AAR shows the student finishing the campaign with a score near the recorded average-operator baseline; the expert baseline is the stretch target.

## Step by step

1. **Assign each lab a written pre-brief of no more than one paragraph.** The student should know the subsystem and nothing about the fault. Surprise is the pedagogy.

2. **Run the scenario from the console** with the instructor seat able to pause and inject. Do not narrate during the run; the console is the only source of truth, which is the actual skill being taught.

3. **Debrief from the AAR, not from memory.** Ask the student to mark, on the AAR timeline, the moment they formed their diagnosis. The gap between that moment and the moment they acted is the most useful number in the exercise.

## Honest limits

**Only seven faults exist, and some labs reuse a scenario deliberately.** Labs 1 and 5 use the same scenario file with a different pre-injection; that is honest reuse, not padding. If you need eight *distinct* faults you will be authoring.

**The "correct answer" is the scenario's checklist, not ground truth about your spacecraft.** The library scenarios encode a defensible procedure against the modelled bus. A student who does something else and can justify it is not necessarily wrong — a lecturer should grade the reasoning the AAR exposes, not just the score.

**Labs 2 and 4 depend on time limits declared inside the YAML.** If you shorten a lab's wall-clock time by pausing, the AAR's time-limit judgement still reflects the scenario's declared limits, not your pause.

**None of these labs teach telecommand syntax beyond the modelled command set.** The console accepts the commands the engine implements; a real procedure will have commands OrbitDeck does not model.

## Worked example: grading lab 3

Open the AAR for a star-tracker run and look at two timestamps: when the lock dropped, and when the student's first recovery action was issued. A strong student acts after confirming the attitude rates are still sane — the measurement failed, not the vehicle. A weak student fires an attitude correction immediately, which is the behaviour the exercise exists to correct. Score the gap, not the outcome: a student who acts late but for the right reason is closer to competence than one who acts fast for the wrong one.