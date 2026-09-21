---
tags: [codebase-map, ui, mission-control, product]
updated: 2026-09-21
---

# Codebase Map — Console UI

> 108 components across `src/web/src/components/`: the MCC operator console, the 3D twin shell, and a registry-driven modal layer. Verified 2026-09-21.

## 1 · The organising idea

**Every non-trivial decision is extracted into a DOM-free module and the `.tsx` is projection only.** Eight pure-logic modules carry the actual behaviour: `alarmLogic.ts:89`, `alarmHistory.ts:82`, `groundWallMath.ts:148/254/425`, `seatOccupancy.ts:91`, `commandConsoleLogic.ts:82/254/326/404`, `timelineMath.ts`, `windowUiMath.ts`, `voiceLoopLogic.ts`, `stripMath.ts`, `teletypeLog.ts`, `consolePositions.ts`. Each has a header doccomment naming the audit ticket it closes (`A06 MAJOR-1`, `A07 BLOCKER-1`). Components are the only exports of `.tsx` files so Vite fast-refresh boundaries hold (`modalRegistry.tsx:12-14`).

## 2 · Modal layer — three files, one contract

```
modalRegistry.tsx:124   MODAL_DEFS — 18 declarations (id, title, routeName,
                      escapeOrder, nav, render) + 18 React.lazy chunks
        ↓
ModalLayer.tsx:22        loops defs, centralises Escape (§33-44)
        ↓
ModalChrome.tsx:65 ModalSlot — Suspense → Modal → RouteErrorBoundary → render
        ↓
Modal.tsx:50            the ONLY source of a11y semantics: role=dialog,
                      aria-modal, labelledby, focus trap, focus restore
```

`openModalId` state lives in `modalStore.ts:54` (17 flags). A crash fence sits at the `MccWorkspace` level, **not** per component — grep finds zero `ErrorBoundary` inside `components/mcc/*` fifteen files; it is mounted once at `MccWorkspace.tsx:247,282`.

**Adding a dialog:** append one `ModalDef`, add the `ModalId` to `modalStore.ts`, `React.lazy` it into the chunk list, and export a component taking `{...ctx, onClose}`. Suspense, dialog semantics, per-slot error isolation and Escape all come free. **Do not** render `<Modal>` inside the component — `MissionDebriefModal.tsx:169` and `MissionTheaterModal.tsx:132` do exactly that and get two nested `role="dialog"` with competing autofocus.

> [!warning] Historical defect, now fixed — do not regress it
> A single shared `Suspense` in `ModalLayer` used to unmount the entire modal stack whenever any lazy modal first loaded. The per-slot `ModalSlot` boundary is the fix. See [`GRAND_FLEET.md`](../../GRAND_FLEET.md) Wave 9–12.

## 3 · Component register

| component | file:line | role |
|---|---|---|
| `MccWorkspace` | MccWorkspace.tsx:68 | 6-tab console bar, docked⇄windows switch, crew badges, FD rail |
| `WindowManagerShell` | WindowManagerShell.tsx:163 | window canvas + taskbar, desks, START menu, tile/snap |
| `WindowFrame` | WindowFrame.tsx:133 | draggable frame, 8 resize rails, snap preview, SPLIT flyout |
| `ConsoleLayout` | ConsoleLayout.tsx:422 | 12-col console: strip/alarms/map/clock/telemetry/checklist/spacewx tiles |
| `CommandConsole` | CommandConsole.tsx:104 | TCC> scrollback, ARIA combobox input, seat + uplink LEDs |
| `MasterAlarmPanel` | MasterAlarmPanel.tsx:125 | 3 lamps, MASTER ALARM / ACK / mute, alarm log, sr-only announcer |
| `LaunchSequencer` | LaunchSequencer.tsx:134 | hero T−/T+, phase chip, milestone board, hold banner |
| `GoNoGoPoll` | GoNoGoPoll.tsx:71 | roster rows with GO/NOGO/STANDBY, progress, hold |
| `VoiceLoop` | VoiceLoop.tsx:86 | channel radiogroup, transcript, TX bar, PTT deck |
| `StripChart` / `TrendRecorder` | StripChart.tsx:80 / TrendRecorder.tsx:377 | canvas sweep strip / multi-trace analysis |
| `TeletypeWindow` | TeletypeWindow.tsx:37 | TTY paper, pause/clear/print, jsPDF hardcopy |
| `GroundTrackWall` | GroundTrackWall.tsx:116 | 360×180 SVG: ocean, graticule, footprint, antimeridian-split track, Kp |
| `MissionTimeline` | MissionTimeline.tsx:303 | 2/4/5-lane Gantt, NOW line, hold diamonds, REV band, seek |
| `PassLutTable`, `VideoWall`, `AlarmHistoryModal`, `StackedStripPanel` | :69 / :159 / :69 / :34 | LUT grid / big-screen wall / alarm lifecycle / subsystem strips |
| `TelemetryDashboard` | console/TelemetryDashboard.tsx:61 | 5-tab telemetry + uplink terminal |
| 14 domain modals | `components/{aar,ai,ccsds,campaign,debrief,fleet,fod,instructor,live,mathworks,ml,multiplayer,scenarios,spaceweather,theater,vault}/` | registry-loaded |

## 4 · Design-system reality

One CSS file, `src/web/src/index.css`; Tailwind v4 with **no** `tailwind.config.*`. The entire token mechanism is a `@theme` block of **13 colour tokens** (`:6-26`) plus four hand-written classes (`.mcc-panel`, `.mcc-inset`, `.mcc-label`, `.mcc-readout`, `:59-85`).

There is **no** spacing, radius, shadow, type-scale or z-index token, so every modal hard-codes them: `max-w-5xl h-[88vh] rounded-2xl shadow-2xl` (`ai/AICoPilotModal.tsx:191`), and `text-[9px]`/`text-[10px]` appear throughout. `cn()` exists at `lib/cn.ts` but exactly two of the 34 general components import it; the rest hand-concatenate template literals.

**Two visual systems coexist and neither is authoritative.** The MCC shell is tokenised dark; 14 of 18 modals render an entirely untokenised light card system (`bg-white border-slate-300`, 13 occurrences). Raw palette leaks into dark panels at `console/TelemetryDashboard.tsx:221`, `fdir/FDIRChecklistPanel.tsx:324`, `layout/MissionHeader.tsx:33`. Stale hex "tokens" at `console/ReactionWheelChart.tsx:33-34` claim mcc values that `index.css:9-11` defines differently, and paint the wrong literals at `:48-51`.

Duplication is the direct consequence: the overlay root string `fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4` is copy-pasted **14 times**, and the white modal header is re-implemented in all 13 white modals. `ui/ConsoleButton.tsx` — the primitive that claims to replace these — has **zero importers** repo-wide.

## 5 · Accessibility

Strong where it was deliberately built: lamps `role="img"` with state-bearing names (`MasterAlarmPanel.tsx:60-88`), sr-only announcer (`:252-260`), a real ARIA 1.2 combobox with `aria-expanded/controls/activedescendant` (`CommandConsole.tsx:543-609`), hero clock explicitly `aria-live="off"` to stop it spamming (`LaunchSequencer.tsx:281`), a MOVE popover that is `role=menu` with Escape and outside-click (`WindowManagerShell.tsx:660-689`), global `:focus-visible` ring (`index.css:110-113`) and `prefers-reduced-motion` (`:95-104`), and a skip link to `#main-content` (`App.tsx:205`).

Concrete gaps, all verified: `MccWorkspace`'s tablist has ArrowLeft/Right and focus move (`:119-130`) but **no roving `tabIndex`**, so all six tabs stay in the Tab order and break the ARIA tablist pattern. `PassLutTable.tsx:38-46` conveys past/now/future by border colour and opacity only. `WindowFrame` resize rails are `aria-hidden`, non-focusable, 4 px (`:48-51`), and minimise/maximise/close (`:346-369`) never move focus, so it drops to `<body>`. `TelemetryDashboard.tsx:216-233` renders clickable alarm chips as `<div onClick>` with no role, tabindex or keydown. No focus fencing exists anywhere in the console slice, and no component there owns focus restoration on unmount.

## 6 · Conventions

Store access is always `useSyncExternalStore` on a module singleton, or the signature-cached `useTwinSlice` — never a raw `subscribe`. 10 Hz inputs go behind a ref written in `useLayoutEffect` (`TelemetryDashboard.tsx:109-140`, `ccsds:69`); writing that ref during render is a known regression (`ml/MLAnomalyMonitorModal.tsx:190` violates it). Degradation idiom is `React.lazy` + local `Suspense` + `RouteErrorBoundary` + an honest "MODULE OFFLINE" tile (`MccWorkspace.tsx:247-264`). `data-testid` on every interactive or assertable node. Known defects are pinned as *passing* `BUG-n` tests rather than fixed — see [[Codebase Map — Testing And Gates]] §6.

Related: [[Codebase Map — Data, Twin And ML]] §2 §3, [[Codebase Map — Defect Register]] D-21 … D-38.
