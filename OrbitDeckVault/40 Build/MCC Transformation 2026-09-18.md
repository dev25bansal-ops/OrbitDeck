---
tags: [build, mcc, mission-control, session, ui]
date: 2026-09-18
status: complete (waves 1-7 closed; grand fleet wave 8 in flight)
updated: 2026-09-19
---

# MCC Transformation 2026-09-18 — Session Note

> **Live build board:** [`GRAND_FLEET.md`](../../GRAND_FLEET.md) in the repo (outside the vault) — the 200-mission grand fleet board, current source of truth for what is in flight.
> **Archived build ledger:** [`MCC_FLEET.md`](../../MCC_FLEET.md) — this transformation's original ledger (waves 1–6, M0x/Wxx packages); authoritative for package commits. This note captures the vault-side record of the session.

## What is happening

The OrbitDeck console was transformed from a satellite-ops demo UI into a **full ISRO/NASA-class Mission Control Center experience**. The goal: when a trainee opens the app they are at a flight console, not on a website.

Headline capabilities of the transformation:

- **Dark MCC theme** — a dedicated token layer (`--color-mcc-void` #05070d background, `mcc-panel`, `mcc-line`, `mcc-nominal` green for GO, `mcc-caution` amber, `mcc-critical` red for alarms, `mcc-info` cyan), applied to the whole app shell with monospace telemetry type.
- **Mission clocks** — MET / TET / UTC / IST running clocks with a T- countdown and hold state (`state/missionClock.ts`, `hooks/useMissionClock.ts`).
- **Master alarm & annunciator panel** — 3-light (nominal/caution/critical) annunciator with ACK and aural tones (`MasterAlarmPanel.tsx`, `utils/mccTones.ts`, `alarmLogic.ts`).
- **Ground-station network + pass LUT** — an ISTRAC/ISRO-style network (Bengaluru GS-1, Port Blair downrange, SDSC SHAR, ISTRAC HQ…) plus an NSGS/DSN-style deep-space trio, with a ground-track wall (coastlines, footprint, station visibility cones) and a pass lookahead table computed from real geometry (`data/groundStations.ts`, `utils/passLut.ts`, `GroundTrackWall.tsx`, `PassLutTable.tsx`).
- **ECG-style telemetry strip charts** — stacked strip panels with flight-rule limit bands, driven by the channel catalog (`StripChart.tsx`, `StackedStripPanel.tsx`, `stripMath.ts`).
- **Console positions** — dockable flight-console roster: **FLIGHT · GNC · EPS · TTC · COMMS · SCIENCE**, each pre-loaded with its subsystem strips (`ConsoleLayout.tsx`, `consolePositions.ts`); plus a **video-wall big-screen mode** (`VideoWall.tsx`).
- **GO/NO-GO poll round** — sequenced per-console poll with callsign responses (`GoNoGoPoll.tsx`, `state/pollSequencer.ts`).
- **Launch/LEOP sequencer** — T- timeline with holds and GO nodes (`LaunchSequencer.tsx`, `launchSequence.ts`).
- **Voice loop / intercom** — callsign-based intercom with push-to-talk (`VoiceLoop.tsx`, `voiceLoopLogic.ts`, `VoiceIOButton.tsx`).

## Fleet & procedure grounding (vault links)

- Station geometry and fleet orbits come from [[Constellation Fleet Specifications]].
- Space-weather channels on the FLIGHT console (Kp index) tie to [[Space Weather & SAA Environment]].
- Strip-chart warn/redline limits follow the procedures in [[FOD Malfunction Rulebook]].
- Telemetry plumbing is per [[CCSDS Telemetry Architecture]]; overall architecture in [[OrbitDeck Implementation Specification]] and [[Build Plan — Technical]].
- The transformation directly addresses the demo-defining tiers of [[Advanced Features Roadmap 2026-09-05]] and several findings in [[Issue Catalog 2026-09-05]]; entry point for that audit era is [[Comprehensive Analysis 2026-09-05]].

## Work-package status (waves 1–3 — all closed)

| ID | Package | Status |
|---|---|---|
| M00 | Git repair + baseline commit `1b2daaa` | DONE |
| M01 | MCC dark theme tokens + app shell | DONE (`4d11fd9`) |
| M02 | Mission clock MET/TET/UTC/IST + T- | DONE (`4d11fd9`) |
| M03 | Console positions + docking + video wall | DONE (`798f558`) |
| M04 | Master alarm & annunciator | DONE (`4d11fd9`) |
| M05a | Ground-station data + pass LUT math | DONE (`4d11fd9`) |
| M05b | Ground-track wall + pass LUT table | DONE (`798f558`) |
| M06 | GO/NO-GO poll round | DONE (`798f558`) |
| M07 | Launch/LEOP sequencer | DONE (`798f558`) |
| M08 | ECG-style strip charts w/ limit bands | DONE (`4d11fd9`) |
| M09 | Voice loop / intercom | DONE (`25bf810`) |
| M10 | Integration (MccWorkspace, header, video wall wiring) | DONE (`25bf810`) |
| M10b | Legacy panel dark-theme pass | DONE (`25bf810`) |
| M11 / M11b | Review audit + findings fix sweep | DONE (0 BLOCKER / 2 MAJOR / 3 MINOR / 6 NIT → all fixed, +11 tests) |
| M12 | Ledger + README feature update | DONE |

## Waves 4–7 — the console becomes an operating system

### Wave 4 — window manager + telecommand console (DONE, gates: tsc 0, 653/653 tests)

- **Window manager** (`state/windowManager.ts`, `windowUiMath.ts`, `WindowFrame.tsx`, `WindowManagerShell.tsx`): OS-like floating windows over the console grid — open/close/focus, drag-move, edge-resize, minimize/maximize with restore, drag-to-edge **snap** (left/right/top zones), z-order stacking, cascade placement, taskbar, and localStorage persistence per console seat. A **DOCKED ⇄ WINDOWS** toggle switches the whole MCC between the fixed console layout and the free windowing mode.
- **TCC telecommand console** (`CommandConsole.tsx`, `commandConsoleLogic.ts`, shared `src/shared/commandVocabulary.ts`): a flight-terminal command line with a shared client/server command vocabulary, Tab completion (fuzzy), and command echo.
- **SGP4 ground tracks** (`utils/mccTrack.ts`): the ground-wall window now plots a real SGP4-propagated ground-track path (with source label) instead of a synthetic sine.

### Wave 5 — tiling, seats, timeline, trends (DONE `ff76e8c`, gates: tsc 0, 730/730 tests)

- **Snap layouts + tiling + keyboard WM** (W5A): halves/quarters snap flyout, auto-tiling of all open windows, full keyboard control (focus/close/move/resize), and an in-console WM help sheet.
- **Seat occupancy** (W5B): room members map to console-seat badges (`seatOccupancy.ts`, `hooks/useSeatOccupancy.ts`) — you can see who is flying which console.
- **Mission timeline Gantt** (W5C): `MissionTimeline.tsx` + `timelineMath.ts` — LAUNCH / LEOP / OPS / GS lanes on a shared MET axis, NOW line, zoom.
- **Trend recorder** (W5D): `state/trendRecorder.ts` — 9 channels × 30 min at 1 Hz in pre-allocated **Float64Array ring buffers** (t + value), with a stats window (`TrendRecorder.tsx`).

### Wave 6 — desks, seek, permissions, hardcopy (DONE `16e769f`, gates: tsc 0, 799/799 tests)

- **Virtual desks** (W6A): MAIN / REDUNDANT / BACKUP named window-sets per seat with stashed layouts and v2 persistence (`DESKS` in `windowManager.ts`).
- **Timeline click → replay seek** (W6B): clicking a Gantt segment seeks the telemetry replay to that MET (exact scrub API, honest OUT_OF_BUFFER message when the buffer lacks data).
- **TCC seat permission gate** (W6C): fail-closed role map — an OBSERVER seat locks the console READ-ONLY with an amber banner; unknown seat state shows SEAT PENDING, never a false uplink affordance.
- **Teletype hardcopy** (W6D): `teletypeLog.ts` + `TeletypeWindow.tsx` — a 300-line paper roll of health-check and alarm deltas, wired to the START menu as the TTY chip (W6E).

### Wave 7 — grand-fleet audit + polish tranche (CLOSED `b44a577`, 990 tests)

The MCC transformation rolled into the grand fleet program ([`GRAND_FLEET.md`](../../GRAND_FLEET.md)): eight read-only audits (A01–A08) over the MCC core, WM, timeline, TCC, voice, poll, sequencer, strips, wall and legacy console found 3 BLOCKERs and 20 MAJORs; polish missions B01–B10 fixed them all. Two wave-7 features landed:

- **C01 — TTY → PDF export** (`ttyExport.ts`): the teletype roll tears off as a real A4 PDF via lazy-imported jsPDF, download-named `orbitdeck-tty-<ISO>.pdf`.
- **C03 — multi-orbit REV lane** (`MissionTimeline.tsx`): a fifth **REV lane** renders one dim strip per orbital revolution (`buildRevSegments`) with a REVS count badge when a ground track is wired.
- **C04 — cross-desk window move** (wave 8, in flight): `moveWindowToDesk(id, targetDesk)` transfers a window between virtual desks without leaving the source desk.

TCC uplinks on connected non-host seats now **route through the gateway RBAC path** and only print OK on the gateway's `telecommand_executed` confirmation (A07 BLOCKER-1 fix) — no more fake-ACK on follower seats.

Quality gates per wave (orchestrator-run): `tsc -b` clean, `vitest run` green (346 → 990 across the program), `vite build` entry chunk under the 700 KB budget (steady at ~309 KB).

## Notes for future sessions

- The archived ledger [`MCC_FLEET.md`](../../MCC_FLEET.md) tracks owner/file-ownership rules (new MCC components live under `src/web/src/components/mcc/`; integration into App.tsx/MissionHeader is orchestrator-only). Wave 8+ status now lives on the live board [`GRAND_FLEET.md`](../../GRAND_FLEET.md).
- A read-only snapshot of parts of this vault is embedded in the app at `src/web/src/data/vault-snapshot/`; it is a build artifact, not a second source of truth.
