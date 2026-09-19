# OrbitDeck MCC Fleet — Mission Control Transformation Ledger

> Goal: turn the OrbitDeck console into a full ISRO/NASA-class Mission Control
> Center experience: dark flight-console theme, MET/TET mission clocks with T-
> countdown, master alarm & annunciator panel, console positions (FLIGHT/GNC/
> EPS/TT&C/COMMS), GO/NO-GO poll, launch/LEOP sequencer, ground-station network
> wall with pass LUT, ECG-style telemetry strip charts, voice loop, and a
> video-wall big-screen mode.
>
> Orchestrator: main agent. Builders own disjoint file sets. Every wave ends
> with: web `npx tsc -b` + `npx vitest run` green, then a git commit.

## Shared contracts (all builders MUST obey)

### Theme tokens (Tailwind v4 `@theme`, defined by M01, usable by everyone)
```
--color-mcc-void    #05070d  app background
--color-mcc-panel   #0b1018  panel background
--color-mcc-panel2  #131c2a  elevated surfaces
--color-mcc-line    #1e2a3a  borders / gridlines
--color-mcc-text    #cfe3f5  primary text
--color-mcc-dim     #64748b  secondary text
--color-mcc-nominal #22c55e  GO / nominal
--color-mcc-caution #f59e0b  caution
--color-mcc-critical #ef4444 alarm / NO-GO
--color-mcc-info    #22d3ee  informational accents
--color-mcc-accent  #3b82f6  interactive accents
```
Tailwind utilities `bg-mcc-void`, `text-mcc-nominal`, `border-mcc-line` etc.
are generated automatically. Monospace telemetry font: `font-mono` (ui stack).

### File-ownership rules
- New MCC components live under `src/web/src/components/mcc/`.
- New MCC state lives under `src/web/src/state/` (own file per module).
- NEVER edit files outside your assigned package. Integration into
  App.tsx / MissionHeader / WorkspaceGrid / ModalLayer is done by the
  ORCHESTRATOR only (wave 3), except M01 which owns App.tsx root classes.
- NEVER run git commands. Report changed files in your final message.
- twinStore / twinStoreHooks are READ-ONLY for builders (import, don't edit).

### Quality gates (per wave, orchestrator-run)
- `cd src/web && npx tsc -b` → exit 0
- `cd src/web && npx vitest run` → all green (baseline 346+)
- `npx vite build` → entry chunk < 700 KB budget

## Work packages

| ID | Package | Owner | Files (owned) | Status |
|---|---|---|---|---|
| M00 | Git repair + baseline commit `1b2daaa` | orchestrator | — | DONE |
| M01 | MCC dark theme token layer + App shell conversion | atlas | index.css, App.tsx (root classes only), theme note | DONE (4d11fd9) |
| M02 | Mission clock: MET/TET/UTC/IST + T- countdown + hold | chrono | state/missionClock.ts, hooks/useMissionClock.ts, missionClock.test.ts | DONE (4d11fd9) |
| M03 | Console positions + docking layout + video-wall mode | console | components/mcc/ConsoleLayout.tsx, consolePositions.ts, VideoWall.tsx, test | DONE (798f558) |
| M04 | Master alarm & annunciator (3-light, ACK, aural) | klaxon | components/mcc/MasterAlarmPanel.tsx, utils/mccTones.ts, tests | DONE (4d11fd9) |
| M05a | Ground-station network data + pass LUT math | survey | data/groundStations.ts, utils/passLut.ts, tests | DONE (4d11fd9) |
| M05b | Ground-track wall (coastlines, footprint, station cones) | radar | components/mcc/GroundTrackWall.tsx, PassLutTable.tsx, groundWallMath.ts + data, test | DONE (798f558) |
| M06 | GO/NO-GO poll round (per-console, sequenced) | poll | components/mcc/GoNoGoPoll.tsx, state/pollSequencer.ts, hooks, test | DONE (798f558) |
| M07 | Launch/LEOP sequencer (T- timeline, holds, GO nodes) | seq | components/mcc/LaunchSequencer.tsx, launchSequence.ts, test | DONE (798f558) |
| M08 | ECG-style telemetry strip charts w/ limit bands | strip | components/mcc/StripChart.tsx, StackedStripPanel.tsx, stripMath.ts, test | DONE (4d11fd9) |
| M09 | Voice loop / intercom w/ callsigns | voice | components/mcc/VoiceLoop.tsx, voiceLoopLogic.ts, test | DONE (25bf810) |
| M10 | Integration: header, layout, video wall wiring | orchestrator | MccWorkspace.tsx (new), App.tsx, MissionHeader.tsx, VoiceIOButton.tsx, ConsoleLayout MapTile, VideoWall live tiles, utils/mccTrack.ts | DONE (25bf810) — deep links ?view=mcc&console=eps, ?view=wall; MET/T- chip in header; MapTile → GroundTrackWall+PassLutTable |
| M10b | Legacy panel dark-theme pass | glazier | TelemetryDashboard, OrbitGroundTrackMap, FDIRChecklistPanel, TelemetryReplayBar | DONE (25bf810) |
| M11 | Review: full gates, spec-vs-build audit | marvel | — | DONE — 0 BLOCKER / 2 MAJOR / 3 MINOR / 6 NIT (all findings dispatched to sweep) |
| M11b | Audit findings fix sweep | sweep | VoiceLoop, LaunchSequencer, missionClock, VideoWall, ConsoleLayout, MasterAlarmPanel, launchSequence, GoNoGoPoll, mccTrack.test | DONE — 2 MAJOR + 3 MINOR + 6 NIT all fixed (+11 tests) |
| M12 | Ledger + README feature update | orchestrator | MCC_FLEET.md, README.md | DONE |
| M13 | Obsidian vault organization (OrbitDeckVault hub/index/session note) | librarian | OrbitDeckVault/*.md | DONE (798f558) — Home/Index rebuilt, 0 broken links; + moc: 5 MOCs, Archive Manifest (798f558) |
| M14 | 24/7 continuous-build automation (hourly gate sweep + checkpoint commits) | orchestrator | docs/continuous-build/ (runtime) | DONE — automation `orbitdeck-24-7-continuous-build`, FREQ=HOURLY, ACTIVE |
| W4A | Window-manager core (pure ops + store + persistence) | kernel | state/windowManager.ts + test (50 tests) | DONE |
| W4B | Window chrome + shell + taskbar + panel registry | frame | windowUiMath.ts(+test 29), panelRegistry.ts, WindowFrame.tsx, WindowManagerShell.tsx | DONE |
| W4C | TCC telecommand console (shared vocabulary, Tab completion) | cmd | commandConsoleLogic.ts(+test 28), CommandConsole.tsx | DONE |
| W4D | SGP4 ground-track path + source label | orbit | utils/mccTrack.ts + test (14) | DONE |
| W4E | Integration: DOCKED⇄WINDOWS toggle, live ground-wall window | orchestrator | MccWorkspace.tsx, panelRegistry.ts | DONE — gates: tsc 0, 653/653 (49 files), build 308.86 KB |
| W5A | Snap layouts (halves/quarters flyout) + tiling + keyboard WM + help | tiler | windowManager.ts(+test 67), windowUiMath(+test), WindowFrame, WindowManagerShell | DONE (integrator fixed tileLayout viewport-containment bug) |
| W5B | Seat occupancy: room members → console-seat badges | seats | seatOccupancy.ts(+test), hooks/useSeatOccupancy.ts, MccWorkspace tabs | DONE |
| W5C | Mission timeline Gantt (LAUNCH/LEOP/OPS/GS lanes, NOW line, zoom) | gantt | timelineMath.ts(+test), MissionTimeline.tsx, registry entry | DONE |
| W5D | Trend recorder: 9 channels × 30-min 1 Hz rings + stats window | trend | trendRecorder.ts(+test 17), useTrendRecorder, TrendRecorder.tsx | DONE |
| W5E | Integration: trend+timeline registered, START menu, docked Gantt strip | orchestrator | panelRegistry.ts, WindowManagerShell.tsx, MccWorkspace.tsx | DONE — gates: tsc 0, 730/730 (52 files), build 308.86 KB |
| W6A | Virtual desktops (MAIN/REDUNDANT/BACKUP, v2 persistence) | desk | windowManager.ts(+test 82), WindowManagerShell.tsx | DONE (16e769f) |
| W6B | Timeline click → replay seek (exact scrub API, OUT_OF_BUFFER honesty) | link | timelineMath.ts, MissionTimeline.tsx(+test 24) | DONE (16e769f) |
| W6C | TCC seat permission gate (fail-closed role map, READ-ONLY banner) | gate | commandConsoleLogic.ts(+test), CommandConsole.tsx | DONE (16e769f) |
| W6D | Teletype hardcopy log (HK + alarm deltas, 300-line paper) | typer | teletypeLog.ts(+test 24), TeletypeWindow.tsx, registry | DONE (16e769f) |
| W6E | Integration: TTY START chip, gates (799/799, build 308.86 KB) | orchestrator | WindowManagerShell.tsx | DONE (16e769f) |

## Wave plan
- Wave 1 (parallel): M01, M02, M04, M05a, M08 — foundations, disjoint files.
- Wave 2 (parallel): M03, M05b, M06, M07 — build on wave-1 modules.
- Wave 3: M09, then orchestrator integration (M10), review (M11), docs (M12).
- Wave 4 (parallel): W4A wm-core (kernel), W4B wm-ui (frame), W4C command
  console (cmd), W4D SGP4 track (orbit); then orchestrator integrates
  MccWorkspace v2 = OS-like floating/snap windows + taskbar.
- Wave 5 (parallel): W5A tiler, W5B seats, W5C gantt, W5D trend → W5E
  orchestrator integration. DONE ff76e8c (730 tests).
- Wave 6 (parallel): W6A virtual desktops (desk), W6B timeline→seek (link),
  W6C TCC seat permission (gate), W6D teletype hardcopy (typer); then W6E
  orchestrator integration + gates. DONE — 799/799 (54 files), build 308.86 KB.
  Known flake: branchSimulator eclipse test fails under fleet load, green
  isolated + on clean re-run (load-sensitive, not a regression).

### W4A contract — windowManager API (wm-ui MUST consume exactly this)
```ts
interface WinRect { x; y; w; h }                       // px within viewport
interface WindowState { id; panel; title; rect; z; minimized; maximized; restoreRect? }
interface WindowLayout { windows: WindowState[]; nextZ: number }
// pure ops (all return NEW layout, no mutation):
openWindow(l, {panel,title,rect}) · closeWindow(l,id) · focusWindow(l,id)
moveWindow(l,id,x,y) · resizeWindow(l,id,rect) · toggleMaximize(l,id,viewport)
toggleMinimize(l,id) · snapZoneFor(rect,viewport)→'left'|'right'|'top'|null
applySnap(l,id,zone,viewport) · cascadeRect(existing,viewport)
// singleton store (twinStore pattern): getSnapshot/subscribe, same actions,
// serialize/deserialize for localStorage persistence (key per console position)
```

## Log
- 2026-09-18 M00 DONE — .git object store was corrupt (all commits missing);
  repo re-initialized, fresh baseline `1b2daaa` (305 files), tree clean,
  web tsc -b: see wave log below.
- 2026-09-18 Wave 1 committed `4d11fd9` — 441/441 tests, entry 308 KB.
- 2026-09-18 Wave 2 committed `798f558` — 505/505 tests (+ vault M13).
- 2026-09-18 24/7 automation first sweep ran autonomously: all gates green
  (web 530 / server 173, entry 301.6 KB) → checkpoint `25bf810` (M09+M10+M10b),
  health.json written. `dd61e52` cleaned gate scratch files.
- 2026-09-18 M11 audit (marvel): 0 BLOCKER / 2 MAJOR / 3 MINOR / 6 NIT →
  sweep dispatched (M11b).
