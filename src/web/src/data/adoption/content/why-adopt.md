# Why rehearse on OrbitDeck at all

## Why this matters to you

You cannot fault flying hardware on demand. A reaction wheel that will eventually seize, a battery cell that will eventually run hot, a star tracker that will eventually lose lock — those are exactly the failures you most need your team to have seen before they see them for real, and they are exactly the ones you cannot schedule a rehearsal around. The classical alternative is a long classroom process followed by hoping the first real anomaly arrives when someone experienced is on console.

OrbitDeck closes that gap in a browser. You load a scenario, the twin injects a declared fault at a declared time, the operator works the problem at a mission-control console in front of a 3D spacecraft, and the run is scored and reviewed afterwards against the scenario's own checklist. Nothing is flown. Nothing is commanded on a real spacecraft. The whole exercise is software.

For a university the value is that a lab session becomes reproducible: every student sees the same fault, at the same second, and is graded on the same rubric. For a mission team the value is that a FMECA row becomes a rehearsal you can run on a Tuesday afternoon, and the after-action record is evidence you can put in front of a review board.

## What you need

- A browser. The console is a React 19 application; the 3D twin is React Three Fiber and three.js with a GPU capability probe that degrades to software rasterisation on machines without a usable GPU.
- A scenario. Four drill scenarios ship in `src/web/src/scenarios/library/`, and a ten-scenario PSLV-C59 LEOP campaign ships at `src/campaigns/pslv-c59.yaml`. You do not have to author anything to run your first session.
- Nothing else, if you are evaluating. A single workstation serves the built app with no server; multiplayer rooms and persisted after-action records need the two-service deployment described in [lab deployment](lab-deployment).

## Step by step

1. **Run a bundled drill first.** Open the console and load one of the library scenarios — for example `01_ADCS-RW-001.yaml`, which ramps reaction-wheel friction until the wheel stalls. Watch what the console does before you read any documentation: the telemetry strips, the alarm annunciator and the FDIR checklist are the whole product.

2. **Watch what the twin does to the vehicle.** The fault is injected by the physics engine into the 3D model, so the wheel's material state, the motor current trace and the attitude rates move together. That coupling is the point — an operator learns to recognise a fault from several instruments at once, not from a single number.

3. **Take the instructor seat and inject a fault yourself.** The instructor control panel injects and clears faults independently of the scenario timeline, so you can deviate, pause, or re-run a moment the trainee got wrong.

4. **Read the after-action review.** When the run ends, the AAR scores the attempt against the scenario's success criteria and shows the decision timeline. This is the artefact a lecturer grades and a team files.

5. **Then decide what you want to rehearse that is not in the box.** Most adopters get value from the library first and author their own scenarios second; [instructor authoring](instructor-authoring) covers the YAML DSL when you get there.

## Honest limits

**OrbitDeck is a rehearsal and training platform, not a mission control system.** It does not connect to your spacecraft, it does not command anything, and no telemetry you see comes from orbit unless you explicitly load a recorded dataset. Every number in the console is produced by a model.

**The model is a generic small-satellite bus, not yours.** It models reaction wheels, a battery, solar arrays, a star tracker, thermal nodes and a propulsion tank with the dynamics in `src/web/src/sim/physicsEngine.ts`. If your spacecraft has a failure mode the engine does not model, you cannot rehearse it here until the engine is extended — see [fault taxonomy mapping](fault-taxonomy-mapping) for exactly which seven faults exist today.

**The scenario library is small on purpose.** Four drills and one campaign is enough to evaluate and to teach with, and it is not a catalogue. Teams should expect to author.

**A trial seat's history is not durable; a completed run against a gateway is.** The anonymous identity a browser gets by default is minted per request, so after-action history does not follow you across a reload — but on a deployment with a reachable gateway each completed run now writes its AAR to the server store, and the debrief panel shows the stored id or "Not stored (offline)" (`src/web/src/state/twinStore.ts:1220`, `src/web/src/components/aar/AfterActionReviewModal.tsx:232-240`). A named account seat is what makes that history accumulate against a stable identity. If you are grading a cohort, read [assessment and grading](assessment-grading) before your first session.

## Worked example: your first twenty minutes

```bash
npm --prefix src/web install
npm --prefix src/web run dev
```

Open the console, select the ADCS reaction-wheel scenario, and start the run. At T+5 s the fault begins. Within roughly thirty seconds the motor current on RW-2 climbs past its warning threshold, the wheel speed drops, and the attitude rates leave their nominal envelope. The trainee's job is to isolate the wheel and move to the cold spare; the scenario's FDIR checklist names the steps, and the AAR scores whether they were taken in time.

That single run is the whole proposition: a fault you could never schedule on flight hardware, injected safely, worked under time pressure, and scored. If that reads as useful to your programme, the rest of this guide is about doing it with your own scenarios, your own students and your own failure modes.