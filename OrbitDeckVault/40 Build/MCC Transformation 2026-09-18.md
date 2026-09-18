---
tags: [build, mcc, mission-control, session, ui]
date: 2026-09-18
status: in-progress (wave 2)
updated: 2026-09-18
---

# MCC Transformation 2026-09-18 — Session Note

> **Live build ledger:** [`MCC_FLEET.md`](../MCC_FLEET.md) in the repo (outside the vault). This note captures the vault-side record of the session; the ledger is authoritative for package status.

## What is happening

The OrbitDeck console is being transformed from a satellite-ops demo UI into a **full ISRO/NASA-class Mission Control Center experience**. The goal: when a trainee opens the app they are at a flight console, not on a website.

Headline capabilities of the transformation:

- **Dark MCC theme** — a dedicated token layer (`--color-mcc-void` #05070d background, `mcc-panel`, `mcc-line`, `mcc-nominal` green for GO, `mcc-caution` amber, `mcc-critical` red for alarms, `mcc-info` cyan), applied to the whole app shell with monospace telemetry type.
- **Mission clocks** — MET / TET / UTC / IST running clocks with a T- countdown and hold state (`state/missionClock.ts`, `hooks/useMissionClock.ts`).
- **Master alarm & annunciator panel** — 3-light (nominal/caution/critical) annunciator with ACK and aural tones (`MasterAlarmPanel.tsx`, `utils/mccTones.ts`, `alarmLogic.ts`).
- **Ground-station network + pass LUT** — an ISTRAC/ISRO-style network (Bengaluru GS-1, Port Blair downrange, SDSC SHAR, ISTRAC HQ…) plus an NSGS/DSN-style deep-space trio, with a ground-track wall (coastlines, footprint, station visibility cones) and a pass lookahead table computed from real geometry (`data/groundStations.ts`, `utils/passLut.ts`, `GroundTrackWall.tsx`, `PassLutTable.tsx`).
- **ECG-style telemetry strip charts** — stacked strip panels with flight-rule limit bands, driven by the channel catalog (`StripChart.tsx`, `StackedStripPanel.tsx`, `stripMath.ts`).
- **Console positions** — dockable flight-console roster: **FLIGHT · GNC · EPS · TTC · COMMS · SCIENCE**, each pre-loaded with its subsystem strips (`ConsoleLayout.tsx`, `consolePositions.ts`); plus a **video-wall big-screen mode** (`VideoWall.tsx`).
- **GO/NO-GO poll round** — sequenced per-console poll with callsign responses (`GoNoGoPoll.tsx`, `state/pollSequencer.ts`).
- **Launch/LEOP sequencer** — T- timeline with holds and GO nodes (`LaunchSequencer.tsx`, `launchSequence.ts`).
- **Voice loop / intercom** — callsign-based intercom, planned (M09, pending).

## Fleet & procedure grounding (vault links)

- Station geometry and fleet orbits come from [[Constellation Fleet Specifications]].
- Space-weather channels on the FLIGHT console (Kp index) tie to [[Space Weather & SAA Environment]].
- Strip-chart warn/redline limits follow the procedures in [[FOD Malfunction Rulebook]].
- Telemetry plumbing is per [[CCSDS Telemetry Architecture]]; overall architecture in [[OrbitDeck Implementation Specification]] and [[Build Plan — Technical]].
- The transformation directly addresses the demo-defining tiers of [[Advanced Features Roadmap 2026-09-05]] and several findings in [[Issue Catalog 2026-09-05]]; entry point for that audit era is [[Comprehensive Analysis 2026-09-05]].

## Work-package status (as of 2026-09-18, wave 2)

| ID | Package | Status |
|---|---|---|
| M00 | Git repair + baseline commit `1b2daaa` | DONE |
| M01 | MCC dark theme tokens + app shell | DONE (`4d11fd9`) |
| M02 | Mission clock MET/TET/UTC/IST + T- | DONE (`4d11fd9`) |
| M03 | Console positions + docking + video wall | IN PROGRESS |
| M04 | Master alarm & annunciator | DONE (`4d11fd9`) |
| M05a | Ground-station data + pass LUT math | DONE (`4d11fd9`) |
| M05b | Ground-track wall + pass LUT table | IN PROGRESS |
| M06 | GO/NO-GO poll round | IN PROGRESS |
| M07 | Launch/LEOP sequencer | IN PROGRESS |
| M08 | ECG-style strip charts w/ limit bands | DONE (`4d11fd9`) |
| M09 | Voice loop / intercom | PENDING |
| M10–M12 | Integration, review, docs | PENDING |

Quality gates per wave (orchestrator-run): `tsc -b` clean, `vitest run` green (baseline 346+), `vite build` entry chunk under the 700 KB budget.

## Notes for future sessions

- The repo ledger [`MCC_FLEET.md`](../MCC_FLEET.md) tracks owner/file-ownership rules (new MCC components live under `src/web/src/components/mcc/`; integration into App.tsx/MissionHeader is orchestrator-only). Update this vault note when waves 2–3 land.
- A read-only snapshot of parts of this vault is embedded in the app at `src/web/src/data/vault-snapshot/`; it is a build artifact, not a second source of truth.
