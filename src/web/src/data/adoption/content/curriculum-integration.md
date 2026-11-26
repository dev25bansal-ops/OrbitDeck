# Fitting OrbitDeck into a space systems engineering curriculum

## Why this matters to you

A spacecraft operations module has a structural problem: the interesting decisions only happen when something goes wrong, and a student cannot make a wrong decision on hardware that is already in orbit. Most courses solve this with a slide deck of famous anomalies and a discussion. OrbitDeck lets you replace the discussion with a run: the student sits at a console, the fault happens on a schedule, and the after-action review shows exactly what they did.

This section is a twelve-week plan a lecturer can lift into a syllabus. Each week is one two-hour session. It assumes roughly twenty students, a lab machine each or a pair to a machine, and no prior exposure to the platform.

## What you need

- The built web app on the lab machines, or one server the cohort reaches over the network. If your lab has no server and no GPU, [a classroom with no server](workstation-classroom) is the deployment path, and it works on software rasterisation.
- An account seat per student if you intend to grade across weeks. The anonymous trial seat is not durable across a reload — see [assessment and grading](assessment-grading) — so grading a twelve-week module requires named seats.
- The ten bundled scenarios in `src/web/src/scenarios/library/` and the PSLV-C59 campaign at `src/campaigns/pslv-c59.yaml`.

## The twelve weeks

| Week | Topic | Format | Scenario |
|---|---|---|---|
| 1 | The operations problem | Lecture + demo | instructor runs `ADCS-RW-001` live |
| 2 | Reading a console under pressure | Lab | `ADCS-RW-001` |
| 3 | Attitude control failure modes | Lecture + lab | `ADCS-RW-001`, `ADCS-ST-003` |
| 4 | Electrical power and battery thermal | Lecture + lab | `EPS-BAT-002` |
| 5 | Fault detection, isolation and recovery | Lab | `ADCS-ST-003` |
| 6 | Propulsion and pressurisation | Lecture + lab | `PROP-VALVE-004` |
| 7 | Redundancy and cold spares | Lab | `ADCS-RW-001` with the spare already failed |
| 8 | Time-critical recovery | Assessment | unseen library scenario |
| 9 | Launch and early orbit | Lecture + lab | PSLV-C59 campaign, first three phases |
| 10 | Team operations | Lab | campaign, instructor + trainee + observer seats |
| 11 | After-action review and procedure writing | Seminar | students write a procedure from their own AAR |
| 12 | Capstone rehearsal | Assessment | student-authored scenario, peer-assessed |

## Step by step

1. **Week 1 is the only pure lecture.** Show the console, run one fault end to end in front of the room, and read the AAR aloud. Students need to see the shape of the exercise before they are put in the seat.

2. **Weeks 2 to 7 follow a fixed rhythm.** Fifteen minutes of briefing on the subsystem, then a supervised run, then a structured debrief using the AAR. Insist that students write down what they *thought* was happening at the moment the alarm fired, before they read the score.

3. **Weeks 8 and 12 are assessed.** Week 8 uses a library scenario the cohort has not seen; week 12 uses a scenario a different team authored, which forces the authoring teams to write unambiguous procedures and the operating teams to read them.

4. **Weeks 9 and 10 change the social shape.** The campaign at `src/campaigns/pslv-c59.yaml` chains ten scenarios across a mission timeline, and the multiplayer room lets an instructor, a trainee and an observer work the same run from three seats. Week 10 is where students learn that operations is a team activity, not a solo one.

5. **Week 11 is where the module earns its keep.** A student who can write a procedure from their own after-action review has demonstrated the thing the module exists to teach. Use [instructor authoring](instructor-authoring) as the reference.

## Honest limits

**The platform models seven faults, not a curriculum's worth.** The supported vocabulary is exactly `RW2_BEARING_DEGRADATION`, `BATTERY_CELL2_THERMAL_RUNAWAY`, `STAR_TRACKER_LOCK_LOSS`, `PROPULSION_OVERPRESSURE`, `COMMS_LINK_LOSS`, `POWER_RAIL_FAILURE` and `SENSOR_RAIL_DROPOUT`, plus a set of accepted aliases documented in `src/shared/faultNames.ts`. A module that needs a different failure mode — a gyro drift, a software watchdog reset — has to either extend the engine or teach that topic another way.

**The scenario library is small, and the twelve-week plan reuses it deliberately.** Weeks 3, 5 and 7 reuse `ADCS-RW-001` with different constraints rather than pretending ten drills are twelve. A lecturer who wants twelve distinct faults will be authoring.

**Nothing here substitutes for a real operations course's content.** OrbitDeck provides the rehearsal surface; the subsystem lectures, the maths and the standards are yours. The platform assumes the student is being taught the underlying engineering elsewhere.

**Assessment grading depends on seat durability.** If your institution provisions anonymous trial seats, AAR history disappears on reload and a twelve-week gradebook is impossible. Confirm named seats before promising a graded module.

## Worked example: week 4, battery thermal runaway

Run `EPS-BAT-002`. The fault drives cell 2 into an exothermic thermal runaway: its temperature climbs past the warning threshold, the pack voltage begins to sag, and the bus voltage follows as the array tries to hold the load. The FDIR checklist asks for load shedding before the cell reaches its terminal temperature.

Students reliably do one of two things: shed load immediately, or wait to confirm the diagnosis before acting. Both are defensible and both produce a different AAR score. The debrief writes itself — the question is not *what* they did but whether they can justify it against the time limits the scenario declares. That is the conversation you cannot have with a slide deck.