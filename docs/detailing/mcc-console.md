# MCC console & telemetry — deep audit (read-only)

Date: 2026-12-07 · Branch: `spike/g2-fault-contribution` · Audit type: WAVE 1, read-only (no code changed)

Scope audited:

| Area | Files |
|---|---|
| `src/web/src/components/console/` | TelemetryDashboard.tsx, ReactionWheelChart.tsx, ReactionWheelSparkline.tsx, OrbitGroundTrackMap.tsx (+ helpers & tests) |
| `src/web/src/components/mcc/` | CommandConsole.tsx + commandConsoleLogic.ts, ConsoleLayout.tsx, WindowManagerShell/WindowFrame + flyouts, MasterAlarmPanel, TrendRecorder, StripChart/StackedStripPanel, MissionTimeline, GroundTrackWall, VideoWall, PassLutTable, GoNoGoPoll, LaunchSequencer, TeletypeWindow, VoiceLoop, seat/panel math (+ tests) |
| `src/web/src/components/fdir/` | FDIRChecklistPanel.tsx, subsystemHealth.ts (+ tests) |
| Tokens | `src/web/src/index.css` `--color-mcc-*` (`@theme`), Tailwind v4 utility mapping |

## Evidence gates (run, not fixed)

| Gate | Command (from `src/web`) | Result |
|---|---|---|
| Console tests | `npx vitest run src/components/console` | **exit 0** — 7 files, **95/95 passed**, 0 skipped |
| MCC + FDIR tests | `npx vitest run src/components/mcc src/components/fdir` | **exit 0** — 55 files, **1686/1686 passed**, 0 skipped |
| TypeScript build | `npx tsc -b` | **exit 0**, no diagnostics |
| Skip scan | `.skip` / `.todo` / `.only` in the three folders | **none found** |

Note: the `src/components/mcc` filter also matches sibling `src/components/mccPaletteContract.test.ts` (outside the folder) — that is the 55th suite; it is green.

### Token contrast (WCAG 2.x, computed)

Backgrounds: `mcc-void #0c1621`, `mcc-panel #142230`, `mcc-panel2 #1c2c3c` (index.css:34-47).

| Token | on void | on panel | on panel2 | AA (4.5:1) |
|---|---|---|---|---|
| mcc-text `#eef3f9` | 16.33 | 14.47 | 12.76 | pass |
| mcc-dim `#b6c4d2` | 10.25 | 9.08 | 8.01 | pass |
| mcc-faint `#9aafc2` | 8.06 | 7.14 | **6.30** | pass |
| mcc-nominal `#80d2a9` | 10.16 | 9.00 | 7.94 | pass |
| mcc-caution `#f0bd75` | 10.62 | 9.41 | 8.30 | pass |
| mcc-critical `#ffa398` | 9.50 | 8.41 | 7.42 | pass |
| mcc-info `#8abaff` | 9.15 | 8.11 | 7.15 | pass |
| mcc-crew `#85ced7` | 10.25 | 9.07 | 8.01 | pass |
| mcc-line `#314559` | 1.84 | 1.63 | 1.44 | n/a (border) |
| mcc-line-strong `#456079` | 2.78 | 2.46 | 2.17 | n/a (border) |

**Verdict: every mcc text token passes AA at every mcc background, worst case 6.30:1 (faint on panel2). The dim/faint tokens are NOT a contrast problem.** The `line`/`line-strong` tokens sit at 1.4–2.8:1, which is fine for decorative borders but fails 3:1 where a border is the only structure cue (see findings).

---

## Findings (ranked, most severe first)

**Severity index** (detail sections are grouped by area below; this table is the ranking):

| # | Sev | Area | Finding |
|---|---|---|---|
| 1 | P0 | Command console / engine | C0 — console teaches/accepts `cell=` but engine reads `cellId`, actuates default cell 2 |
| 2 | P0 | Telemetry dashboard | T1 — "ALL SUBSYSTEMS NOMINAL (GREEN)" from cold-seed empty feed, contradicts MasterAlarmPanel |
| 3 | P1 | Telemetry dashboard | T2 — observer seat can acknowledge/drop alarms from the dashboard tile |
| 4 | P1 | FDIR | T6 — stale in-flight completion after restart builds an AAR for the new run |
| 5 | P1 | Telemetry dashboard | T3 — only 2 active alarms rendered, no count, rest hidden |
| 6 | P1 | Telemetry dashboard | T4 — strip carries previous run's samples across restart (non-monotonic time axis) |
| 7 | P1 | Command console | C1 — ArrowUp/Down silently erase the typed draft |
| 8 | P1 | Window manager | W1 — SPLIT flyout Tab trap re-bases after one lap, focus escapes |
| 9 | P1 | Window manager | W2 — flyout Escape during editing yanks focus to taskbar |
| 10+ | P2 | — | see detail below (T5, T7–T16, C2–C7, W3–W9, F1) |

<!-- FINDINGS-DETAIL -->

### C0 — The console teaches, accepts, and acks a parameter key the engine ignores — the engine then actuates its DEFAULT cell — P0

- Files: [CommandConsole.tsx:691](../../src/web/src/components/mcc/CommandConsole.tsx) (placeholder `EPS_ISOLATE_BATTERY_CELL cell=2`), [commandConsoleLogic.ts:262-276](../../src/web/src/components/mcc/commandConsoleLogic.ts) (`parseCommand` accepts any `k=v` key), [physicsEngine.ts:946-947](../../src/web/src/sim/physicsEngine.ts) (`const cellId = params.cellId || 2;`), pinned-as-valid by [commandConsoleLogic.test.ts:65](../../src/web/src/components/mcc/commandConsoleLogic.test.ts).
- Concrete scenario: operator reads the console's own placeholder and types `EPS_ISOLATE_BATTERY_CELL cell=1` to isolate cell 1. The key is `cell`, the engine reads `cellId`, gets `undefined`, falls back to `|| 2`, isolates **cell 2**, and returns `CMD ACK: Battery Cell #2 bypassed` — a state-changing actuation on the wrong hardware component, delivered as a green OK. `cellId=0` hits the same `||` fallback. The test suite pins `cell=2` as the valid form, so the wrong key is enshrined.
- Fix direction: per-command allowed-parameter map checked in `parseCommand` (reject unknown keys), correct the placeholder to `cellId=2`, and make the engine default only on an ABSENT `cellId` (`params.cellId === undefined ? 2 : params.cellId`) so a present-but-malformed key can never silently target hardware.
- Coverage: no test cross-checks a console-accepted parameter against the engine's reader; `commandConsoleLogic.test.ts:65` asserts the opposite of the truth.

### T1 — TelemetryDashboard's annunciator prints "ALL SUBSYSTEMS NOMINAL (GREEN)" on the twin's cold-seed empty feed, while MasterAlarmPanel on the same console prints "NO DOWNLINK" — P0

- Files: [TelemetryDashboard.tsx:318-352](../../src/web/src/components/console/TelemetryDashboard.tsx), [MasterAlarmPanel.tsx:63-174](../../src/web/src/components/mcc/MasterAlarmPanel.tsx), [ConsoleLayout.tsx:418-431](../../src/web/src/components/mcc/ConsoleLayout.tsx).
- The dashboard's gate is `feedPresent = Array.isArray(alarms)` and then green if `globalHealth >= 70`. But `useTwinAlarms()` returns the store's cold-seed `[]` (a real array) on the first frames, and `globalHealth` starts at 100 in the twin. So at cold boot, before any telemetry frame commits, the dashboard annunciator reads **ALL SUBSYSTEMS NOMINAL (GREEN)**. MasterAlarmPanel, reading the *same* store, uses the feed-provenance gate (`version > FEED_COLD_SEED_VERSION`) and correctly prints **NO DOWNLINK — ALARM FEED UNAVAILABLE**. Two panels on one console (ConsoleLayout docks both: alarms tile from `MasterAlarmPanel`, telemetry tile from `TelemetryDashboard`) assert opposite states of the same feed.
- Concrete scenario: operator opens the console. Before the first twin tick the telemetry tile says GREEN; the alarm tile says feed unavailable. The dashboard's "present feed" test (`Array.isArray`) cannot distinguish the cold seed from a live nominal board — the exact "green all-clear from absent data" class the MasterAlarmPanel audit fixed, left unfixed one panel over.
- Fix direction: adopt the same feed-provenance signal (`version > FEED_COLD_SEED_VERSION`) the sibling panel uses, or take feed liveness as a prop; do not infer "feed present" from `Array.isArray`.
- Coverage: the dashboard suite never renders against the cold-seed store — all fixtures pass `NO_ALARMS` plus a fully-populated `BASE` state; the cross-panel contradiction is untested.

### T2 — An observer seat can acknowledge (drop) alarms from the telemetry dashboard tile — P1

- Files: [ConsoleLayout.tsx:426](../../src/web/src/components/mcc/ConsoleLayout.tsx) (`onAcknowledgeAlarm={(id) => twinStore.acknowledgeAlarm(id)}`), [twinStore.ts:891-893](../../src/web/src/state/twinStore.ts) (no gate), [MasterAlarmPanel.tsx:321-369](../../src/web/src/components/mcc/MasterAlarmPanel.tsx) (`permitAck` refuses non-uplink seats).
- MasterAlarmPanel deliberately blocks observers from acknowledging (an observer's ack drops the alarm on their local twin while the host still carries it — the two room consoles then disagree about the spacecraft). But the dashboard's annunciator rows are `<button onClick={() => onAcknowledgeAlarm(alarm.id)}>` wired by ConsoleLayout straight to `twinStore.acknowledgeAlarm`, which has no seat check. In a room, an observer can silence an alarm from the telemetry tile that the master-alarm tile refuses them.
- Concrete scenario: observer opens the telemetry dashboard tile in a live room, clicks an alarm row; the alarm is marked Acknowledged on their console while the host's board still annunciates. The rule "ack is seat-gated" holds on one tile and not the other.
- Fix direction: route the dashboard's ack through the same `consoleAccess`/`permitAck` policy as MasterAlarmPanel (pass a gated handler from ConsoleLayout, or import the policy).
- Coverage: TelemetryDashboard tests stub `onAcknowledgeAlarm` with `() => undefined` in all 30+ render sites and never exercise a seat role — the ack path is untested for authorization.

### T3 — The dashboard annunciator renders at most 2 alarms and hides the rest with no count — P1

- File: [TelemetryDashboard.tsx:355](../../src/web/src/components/console/TelemetryDashboard.tsx) (`feed.slice(0, 2).map(...)`).
- With 3+ active alarms, only the first two are shown; there is no "+N more" affordance, count, or scroll. During a cascading fault the operator sees two critical alarms and has no on-tile indication that others exist. The master-alarm tile lists all, but on a dashboard-only view (the dashboard tile is docked independently in ConsoleLayout and in WorkspaceGrid) the cap silently understates the alarm board.
- Concrete scenario: three simultaneous criticals; dashboard shows 2. The operator clears/acks those two and believes the board is clean — the third is invisible on this surface.
- Fix direction: show `feed.length` and the first N with a "+N more" line (or list all under the existing scroll container).
- Coverage: no test asserts behaviour with >2 alarms; the single "real active alarm" control test uses one.

### T4 — The strip chart carries the previous run's samples across a scenario restart (x-axis time runs backwards) — P1

- Files: [TelemetryDashboard.tsx:124, 199-246](../../src/web/src/components/console/TelemetryDashboard.tsx) (local `history` state, never reset), [twinStore.ts:760-791](../../src/web/src/state/twinStore.ts) (scenario select commits `{alarms: [], history: []}` and mission time resets, but the dashboard's local accumulator is not a store reader), [ConsoleLayout.tsx:443](../../src/web/src/components/mcc/ConsoleLayout.tsx) / [WorkspaceGrid.tsx:220](../../src/web/src/components/layout/WorkspaceGrid.tsx) (the FDIR panel is re-keyed by `scenarioRunId`; the TelemetryDashboard tile is not).
- `TelemetryDashboard` accumulates its own 30-point `history` from props and never clears it on a scenario change. On restart, mission time resets to T+0 and the x-axis is `formatMissionClock(state.missionTimeSeconds)`, so the strip appends new T+00:00:0x points after old T+02:xx points — the time axis is non-monotonic and the plot's last 30 samples mix two runs. The accumulator's `lastSampleSecondRef` also stays at the pre-restart second, so the first post-restart second can be skipped.
- Concrete scenario: operator runs a scenario to T+2:00, hits Reset (ConsoleLayout restart → `handleRestartScenario`), mission time returns to 0; the strip still holds the old run's tail and starts appending from T+0 at the end — a sawtooth the operator cannot read, and the FDIR/telemetry autos disagree about which run is showing.
- Fix direction: key the dashboard's local history on `scenarioRunId` (reset when it changes), or derive history from the twin's own `history` so the store's reset governs it.
- Coverage: no test renders the dashboard across a scenario/run-id change.

### T5 — `healthAtCompletion` is computed, stored, and never read — the "badge frozen at completion" contract is dead code — P2

- Files: [FDIRChecklistPanel.tsx:56, 169](../../src/web/src/components/fdir/FDIRChecklistPanel.tsx); the only occurrences in the folder are the write site and its own doc comment (grep across `fdir/` returns `:52`, `:56`, `:169` only).
- The A07 NIT-5 comment states a completed row's badge shows the health band frozen at completion instead of a hardcoded nominal. The field is written into `updated[stepIndex]` but no renderer reads it — completed rows render a static `Complete` + `T+Ns` and a green check. So a step verified while the subsystem was `degraded` renders identically to one verified at `nominal`; the frozen band the code labours to capture is discarded.
- Concrete scenario: operator completes a recovery step while `getSubsystemHealth` returns `degraded` (e.g. RW-2 still warning); the finished row shows the neutral green check with no indication the verify happened in a degraded band — the audit trail the field was added to provide does not reach the screen.
- Fix direction: render the frozen band on the completed row (and label it when not `nominal`), or delete the field and its comment so the code stops claiming a behaviour it does not have.
- Coverage: `FDIRChecklistPanel.w59.test.tsx` never references `healthAtCompletion` or a completed-row badge band (grep confirms).

### T6 — A scenario restart during an in-flight FDIR step lets the stale completion overwrite the new run's AAR — P1

- Files: [FDIRChecklistPanel.tsx:110-200](../../src/web/src/components/fdir/FDIRChecklistPanel.tsx) (`handleStepComplete` awaits the RPC then applies stale-closure writes and calls `onCompleteScenario`), [ConsoleLayout.tsx:443-456](../../src/web/src/components/mcc/ConsoleLayout.tsx) (keyed remount, `onCompleteScenario={(timing) => twinStore.handleScenarioComplete(timing)}`), [twinStore.ts:1084-1141, 1232-1245](../../src/web/src/state/twinStore.ts).
- The keyed remount (`key={`${activeScenario.id}:${scenarioRunId}`}`) protects the *component*, but the old instance's pending `onExecuteCommand` promise is never aborted. When it resolves after the restart it calls the old closure's `onCompleteScenario(timing)` with the old run's timing, which lands in `twinStore.handleScenarioComplete`. That method builds a full AAR record from `this.activeScenario` (the NEW run) and the live state, then `setAarRecord(record)` — and the `persistGeneration` guard only drops the late *persist result*, not the record itself. So the freshly restarted run is stamped complete with the previous run's elapsed/step timings against the new run's telemetry, and `audioManager.playRecoverySuccess()` fires.
- Concrete scenario: operator uplinks a slow recovery command, hits Reset before the ACK; the ACK lands and the new run instantly gets an AAR/debrief/certificate record for a run that did nothing.
- Fix direction: pass the `scenarioRunId`/a run token through `onCompleteScenario` and have `handleScenarioComplete` drop completions whose token does not match the current run (or abort the panel's pending promise on unmount and ignore its result).
- Coverage: no test covers a restart/remount racing an in-flight `onExecuteCommand`.

### T7 — CommandConsole drops keyboard focus to `<body>` on every submit, and keeps it disabled through the ACK wait — P2

- Files: [CommandConsole.tsx:186-216, 273-275, 670](../../src/web/src/components/mcc/CommandConsole.tsx).
- `submit()` does not refocus the input, and `disabled={!uplinkAvailable || busy || readOnly}` disables the very element that has focus the moment a command is sent. In browsers this blurs the input; the operator's next keystroke (e.g. recalling history with ↑ to fix a typo) goes nowhere until they click back in. The command console is a high-tempo surface where chained uplinks are the norm.
- Concrete scenario: operator types `EPS_ISOLATE_BATTERY_CELL cell=2`, presses Enter, immediately presses ↑ to recall and correct — the arrow does nothing and the character is lost because focus is on `<body>` while `busy` is true.
- Fix direction: refocus `inputRef` after submit (and on `busy`→false), or keep the input focusable and gate with `aria-disabled` rather than `disabled`.
- Coverage: no test asserts focus after submit; the busy-disable path is tested only for disabled-ness, not focus.

### T8 — CommandConsole's Enter handler ignores IME composition, so confirming a composed (e.g. Japanese/Chinese) input submits the command mid-composition — P2

- File: [CommandConsole.tsx:441-444](../../src/web/src/components/mcc/CommandConsole.tsx) (`if (e.key === 'Enter') { e.preventDefault(); void submit(); }`) and [TelemetryDashboard.tsx:692-694](../../src/web/src/components/console/TelemetryDashboard.tsx) (form `onSubmit`).
- There is no `isComposing`/`keyCode === 229` guard. An IME user pressing Enter to commit a composition string fires `submit()` on the partial composition, sending a half-formed command (which then rejects or, worse, matches a real prefix). MCC operators in CJK locales hit this on every command.
- Concrete scenario: operator composing a parameter value with a CJK IME presses Enter to accept the candidate; the console uplinks the pre-composition text.
- Fix direction: bail out of the Enter path when `e.nativeEvent.isComposing` (or `keyCode === 229`).
- Coverage: no composition tests in `CommandConsole.test.tsx`.

### T9 — TelemetryDashboard's ADCS tiles throw on a partially-present state (unguarded `.mode`/`.ratesDegS`/`.starTrackers`/`.propulsion.valveState`) — P2

- Files: [TelemetryDashboard.tsx:415-416](../../src/web/src/components/console/TelemetryDashboard.tsx) (`state.attitude.mode`, `state.attitude.ratesDegS.map`), [:455-457](../../src/web/src/components/console/TelemetryDashboard.tsx) (`state.starTrackers[0/1]`), [:638](../../src/web/src/components/console/TelemetryDashboard.tsx) (`state.propulsion.valveState`), [:514, :526](../../src/web/src/components/console/TelemetryDashboard.tsx) (`state.battery.cells.find`).
- The file's own HIGH/CELL2-UNBOUNDED history routed every *numeric* read through `readTelemetry`, but the structural reads remain bare: `state.attitude.mode` and `state.propulsion.valveState` are dereferenced without optional chaining, `ratesDegS.map` throws if the array is absent, and `state.starTrackers[0]?.locked` is guarded on the element but `state.starTrackers` itself is not. The `SatelliteState` *type* declares these non-optional, but the file's documented reality (twin telemetry models nodes as nullable; a not-yet-connected frame can omit fields) is exactly why the numeric reads were hardened — the same partial frame still throws here and escapes to the root ErrorBoundary, blanking the console.
- Concrete scenario: a frame that carries the satellite without `attitude`/`propulsion` (or with `ratesDegS: undefined`) reaches the ADCS/propulsion tab and throws; the whole dashboard tile unmounts to the ErrorBoundary.
- Fix direction: apply the same `?.`/`?? 'NO DATA'` discipline the numeric tiles use to the structural reads (and `?.map(...) ?? []`).
- Coverage: the suite's fixtures always supply complete `attitude`/`starTrackers`/`propulsion`; there is no partial-frame render test for these fields (the RW-2/cell-2 absence tests cover only the numeric paths).

### T10 — Annunciator alarm rows are colour-only for severity — P2 (a11y)

- File: [TelemetryDashboard.tsx:363-370](../../src/web/src/components/console/TelemetryDashboard.tsx).
- The alarm icon colour is `text-mcc-critical` for emergency/critical and `text-mcc-caution` otherwise; the severity *word* is rendered (`capitalize`) so the text carries it too — but the icon is the pre-attentive cue and there is no non-colour shape difference between a critical and a caution row. Low-vision/colour-blind operators scanning the tile see identical rows. (MasterAlarmPanel's SeverityChip already solves this with a text chip; the dashboard's inline rows do not use it.)
- Fix direction: reuse `SeverityChip` or vary the icon per severity so shape, not just hue, encodes it.

### T11 — Structural borders (`mcc-line`, 1.4–1.8:1) are the only separator in several dense tables — P2 (a11y)

- Files: [TelemetryDashboard.tsx:412, 473, 537](../../src/web/src/components/console/TelemetryDashboard.tsx) (`bg-mcc-line` used as the 1px gap grid), [index.css:37-38](../../src/web/src/index.css).
- The tile grids are built as a `bg-mcc-line` container with `gap-px` cells, so the *only* thing separating two telemetry cells is a 1px line at 1.44–1.84:1 against the panel — below the 3:1 WCAG 1.4.11 non-text-contrast threshold for a meaningful boundary. For normally-sighted operators this is fine (the cells are solid colour blocks); for low-vision operators on a dim console the grid can read as one continuous block. Not a text-contrast failure (all text passes AA).
- Fix direction: raise the separator token used for grid gaps, or add a second cue (alternating cell tone) so the grid survives without the hairline.

### T12 — The ReactionWheelChart's Brush travellers (8px) are pointer-only, and the "keyboard path" is an sr-only table the chart itself never references — P2 (a11y)

- Files: [ReactionWheelChart.tsx:99-113](../../src/web/src/components/console/ReactionWheelChart.tsx).
- The comment acknowledges the 8px travellers are below the 24px target and says keyboard users use the table "above" — but the table is `className="sr-only"` *below* the chart and is not linked from the chart (no `aria-describedby`). Sighted keyboard users get no way to scrub the window; the table is invisible to them. The control is honest about being pointer-only in a comment, but there is no visible alternative for a sighted keyboard user.
- Fix direction: either widen the travellers to ≥24px (or add keyboard-expandable brush handles), or document the pointer-only brush as a deliberate limitation with a visible hint.

### T13 — `feedPresent`/`FEED_HEALTHY_WARN_LOW` is a private copy of the channel catalog's warnLow — P2 (drift risk)

- File: [TelemetryDashboard.tsx:54-60](../../src/web/src/components/console/TelemetryDashboard.tsx).
- The comment says the green band "pins the same value" as `src/data/channelCatalog.ts:66`'s `warnLow: 70`. It is a hardcoded literal, not imported — so the two can drift silently (the very class the file's RW2/CELL2 comments repeatedly fixed by importing). If the catalog's warnLow moves, the annunciator green threshold stays behind.
- Fix direction: import the catalog's `warnLow` (as the file already imports the FOD thresholds) rather than restating `70`.

### T14 — `formatMissionClock` stamps the strip x-axis with whole seconds, so two samples inside one mission second get identical tick labels — P2

- File: [TelemetryDashboard.tsx:229-230](../../src/web/src/components/console/TelemetryDashboard.tsx) (x `time` is `formatMissionClock(missionTimeSeconds, CLOCK_3H)`).
- On the alarm path the sampler allows up to 4 Hz (`ALARM_SAMPLE_MIN_INTERVAL_MS = 250`), so several points share one whole-second T+ label. The x-axis is categorical (`dataKey="time"`), so duplicate labels collapse into one category — points taken 250ms apart render stacked on a single tick, and the Brush scrubs by category, not time. The strip understates time resolution precisely during the alarm window it exists to resolve.
- Fix direction: carry a ms-precision time key for the domain (and a formatted label for the tick), or include sub-second digits in the alarm-path stamps.

### T15 — FDIR auto-verify counts a saturating sample as one observation per distinct `satelliteState` identity, but the panel is throttled to ~1 Hz by ConsoleLayout while `satelliteState` changes at 10 Hz — P2

- Files: [FDIRChecklistPanel.tsx:271-302](../../src/web/src/components/fdir/FDIRChecklistPanel.tsx), [ConsoleLayout.tsx:436-445](../../src/web/src/components/mcc/ConsoleLayout.tsx) (ChecklistTile uses `useTwinState()` — every 10 Hz frame).
- The debounce is correct in spirit ("two genuine twin samples"), but the ChecklistTile subscribes to the *full* 10 Hz state, so two "twin ticks" can be 100 ms apart — the "2 consecutive nominal ticks" guard is 0.2 s, not the ~2 s the 1 Hz twin-cadence language implies. A single 0.2 s blip to nominal between two faulted frames auto-ticks a verify step. The comment's intent ("a single transient flap cannot complete a step") is only satisfied if the samples are ~1 s apart.
- Fix direction: debounce on wall-clock time (≥1 s) or sample the state at the dashboard's 1 Hz slice, not every frame.
- Coverage: `w59.test.tsx` drives "twin samples" by re-rendering with fresh `satelliteState` objects in immediate succession — which is exactly the 0 ms case, so the test would pass even if the intent were 1 s debounce.

### C1 — ArrowUp/ArrowDown silently erase the in-progress draft; ArrowUp on a fresh console wipes what was typed — P1

- Files: [CommandConsole.tsx:464-466](../../src/web/src/components/mcc/CommandConsole.tsx) (`setDraft(nav.value)` unconditionally), [commandConsoleLogic.ts:328-340](../../src/web/src/components/mcc/commandConsoleLogic.ts) (empty history → `{cursor:-1, value:''}`; down-at-live → `{cursor:-1, value:''}`).
- `historyNav` documents "down past the newest returns to live with an empty draft", but the component keeps no stash of the live draft. So typing `EPS_ISOLATE_BATTERY_CELL cellId=` then pressing ArrowDown (or ArrowUp with no history) replaces the draft with `''` — the typed line is gone, with no undo.
- Fix direction: stash the live draft in a ref on leaving cursor −1 and restore it when `nav.cursor === -1`; do not overwrite the draft when the cursor did not move.
- Coverage: no test covers draft preservation across history navigation.

### C2 — Voice-path uplinks never appear in the CommandConsole scrollback — P2

- Files: [voiceUplink.tsx:73-184](../../src/web/src/components/mcc/voiceUplink.tsx) (shared `parseCommand`/`consoleAccess`/`decideUplinkRoute` path), [CommandConsole.tsx:121, 182-184](../../src/web/src/components/mcc/CommandConsole.tsx) (log is component-local state).
- A voice-recovered command flies through the same uplink path but is absent from the terminal's scrollback, which the console presents as "the record of the shift". During a debrief the operator reading the terminal sees an incomplete command history.
- Fix direction: mirror voice uplink outcomes into the console's log (or move the log to a shared store the console subscribes to).

### C3 — TeletypeWindow's pause/resume stamps backlogged alarm and HK lines with the RESUME time — P2 (honesty)

- Files: [TeletypeWindow.tsx:82-97](../../src/web/src/components/mcc/TeletypeWindow.tsx), [teletypeLog.ts:159-195](../../src/web/src/components/mcc/teletypeLog.ts) (`buildFeed` stamps every delta with the newest frame's `timeSec`).
- Pause at T+100; a fault raises at T+150; resume at T+400 → the paper prints `ALM T+400 … RAISED`, misstating fault onset by 250 s on the hardcopy the operator signs.
- Fix direction: stamp CLEAR/RAISE from the alarm's own `timestamp` bridged to MET, or print an explicit "PAUSED T+a–T+b" gap marker.

### C4 — CommandConsole has no input length bound, and the scrollback renders raw control/bidi characters — P2

- Files: [CommandConsole.tsx:658-696](../../src/web/src/components/mcc/CommandConsole.tsx) (no `maxLength`), [:572](../../src/web/src/components/mcc/CommandConsole.tsx) (`e.raw` rendered verbatim).
- A very large pasted line is kept in history and re-rendered across the 200-entry scrollback (`break-all`) — visible jank; a rejected line containing U+202E reorders the displayed scrollback so the record reads differently from what was sent.
- Fix direction: `maxLength` (e.g. 256) plus an explicit over-length reject; strip C0/C1 and bidi controls on render.

### C5 — False-confidence tests in CommandConsole.test.tsx / commandConsoleLogic.test.ts — P2 (test quality)

- [CommandConsole.test.tsx:804-813](../../src/web/src/components/mcc/CommandConsole.test.tsx) — "scrollback follows the newest line" asserts only `log.not.toBe(null)`; passes if the auto-scroll effect is deleted.
- [CommandConsole.test.tsx:761-772](../../src/web/src/components/mcc/CommandConsole.test.tsx) — the dedupe test only checks ArrowUp recall; two identical history entries satisfy it (the test's own comment admits this), so the dedupe is unobservable.
- [commandConsoleLogic.test.ts:557-576](../../src/web/src/components/mcc/commandConsoleLogic.test.ts) — the "K3R-01 behavioural" window test re-implements the window predicate inside the test; `isCommandEffect` carries no time term, so the test cannot detect a change in how production enforces the 5 s window (which lives only in the ad-hoc `setTimeout` at CommandConsole.tsx:340-347).
- Also untested directly: `matchUplinkAck`, `classifyRoomError`, `seatIdForRole`, `coerceParamValue` are only exercised indirectly.

<!-- WMFINDINGS -->

### W1 — The SPLIT flyout's Tab trap re-bases after one lap, so focus silently escapes the flyout — P1 (a11y)

- File: [WindowFrame.tsx:201-220](../../src/web/src/components/mcc/WindowFrame.tsx), helper [flyoutFocus.ts](../../src/web/src/components/mcc/flyoutFocus.ts).
- The flyout's capture-phase Tab handler calls `nextFlyoutFocus` on every Tab and focuses the result — including when focus is on the trigger, which sits outside `splitFlyoutRef`. After a full lap the handler's notion of "current" is the item it itself focused last, so the next Tab lands one item further than the visible focus. A keyboard user tabbing through SPLIT zones silently loses the focus ring mid-list. `stopImmediatePropagation()` means no document fallback can correct it.
- Fix direction: only engage the trap when `container.contains(document.activeElement)`; otherwise let the browser move focus naturally, and compute wrap at first/last in the direction of travel.

### W2 — An open flyout's Escape handler runs during editing and yanks focus to the taskbar trigger — P1 (a11y)

- File: [WindowManagerShell.tsx:378-406](../../src/web/src/components/mcc/WindowManagerShell.tsx) (`flyoutTriggerRef.current?.focus()` on Escape).
- The START/HELP/MOVE flyouts claim Escape globally; if an operator is typing in a console input with a flyout still open behind, Escape closes the flyout and moves focus to the taskbar trigger — the caret jumps out of the command console mid-edit. The shell already owns `isEditableTarget` (used for chords); the flyout Escape branch does not consult it.
- Fix direction: return early from the flyout Escape branch when `isEditableTarget(e.target)`; close only the topmost flyout.

### W3 — `aria-controls` on the taskbar flyout triggers points at ids that do not exist while the flyout is closed — P2 (a11y)

- Files: [WindowManagerShell.tsx:678-679, 845-846](../../src/web/src/components/mcc/WindowManagerShell.tsx), [WindowFrame.tsx:541-542](../../src/web/src/components/mcc/WindowFrame.tsx).
- `aria-controls="wm-start-menu"` / `"wm-help-flyout"` / `flyoutId` are unconditional, but the referenced elements only render when open. The docked tab bar already solved this (`aria-controls={wmMode ? undefined : …}`, MccWorkspace.tsx:220); the flyout triggers did not adopt it.
- Fix direction: render `aria-controls` only when the flyout is open.

### W4 — `role="slider"` on the window title bar is an invalid slider (no value triple) — P2 (a11y)

- File: [WindowFrame.tsx:495-499](../../src/web/src/components/mcc/WindowFrame.tsx).
- A 2-D drag handle is exposed as `role="slider"` with only `aria-valuetext` and no `aria-valuemin`/`max`/`now`. AT users in forms mode hear "slider", try Home/End/PageUp, and get nothing; the control has no value model to announce.
- Fix direction: drop `role="slider"` in favour of a focusable header with `aria-roledescription="window title bar"` (the `aria-keyshortcuts` are already present), or supply the full value triple.

### W5 — Dismissing a flyout by clicking elsewhere never restores focus — P2 (a11y)

- Files: [WindowManagerShell.tsx:401-419, 431-435](../../src/web/src/components/mcc/WindowManagerShell.tsx).
- The Escape path restores focus to the trigger, but the outside-pointerdown and auto-close paths do not. Opening the MOVE popover (`aria-haspopup="menu"`) with the keyboard and then clicking anywhere leaves focus on `<body>`; the next Tab restarts from the top of the page. The ARIA menu-button pattern expects focus return on dismiss.
- Fix direction: restore focus to the owning trigger in every close branch, not just Escape.

### W6 — A raise that happens while MasterAlarmPanel is unmounted is announced never (and rings no bell) — P2 (a11y/honesty)

- File: [MasterAlarmPanel.tsx:276-309](../../src/web/src/components/mcc/MasterAlarmPanel.tsx) (first-commit seed is silent), tone ownership same file.
- The panel seeds `announcedRef` silently on mount and owns the aural tones. Close the master-alarm window; a fault raises; reopen — the new mount seeds that alarm as "already seen": it is painted but **never spoken**, and because no panel was mounted during the interval, no tone rang either. The "announced once or repeatedly" answer is: at most once, and zero times across an unmount gap.
- Fix direction: move the seen-set and tone ownership to a module singleton (like `mccTones` already is) or the shell, so they survive unmount; on mount, announce the unacked backlog once.

### W7 — An open modal does not make the MCC shell inert for the pointer: the taskbar's `z-[9999]` is a live sibling of the modal layer — P2 (a11y/honesty)

- Files: [WindowManagerShell.tsx:654](../../src/web/src/components/mcc/WindowManagerShell.tsx) (`relative z-[9999]`), [Modal.tsx:60-84](../../src/components/layout/Modal.tsx) (`fixed inset-0 z-50`, not portaled), [App.tsx:449, 504](../../src/App.tsx) (`MccWorkspace` and `ModalLayer` are siblings; DOM order keeps the modal on top).
- The modal paints above the taskbar (later sibling at equal z-index), so this is not a paint bug. But the taskbar is not made `inert` while a dialog is open, and its `z-[9999]` is a latent trap: any future portal or z-context change flips it above the modal backdrop. Today the real gap is that `aria-modal="true"` claims the rest of the page is inert while taskbar buttons remain reachable by scripted focus and by any pointer route the browser still delivers to a covered sibling.
- Fix direction: do not advertise "inert" via aria-modal unless the shell actually sets `inert` on the background; and drop `z-[9999]` to a value below 50 so the stacking intent is explicit rather than relying on sibling DOM order.

### W8 — GoNoGoPoll runs two racing live regions (a `role="status"` counter and a polite phase chip) plus an assertive NOGO alert — P2 (a11y)

- File: [GoNoGoPoll.tsx:231-245](../../src/web/src/components/mcc/GoNoGoPoll.tsx).
- Each console answer updates the `role="status"` count ("N of 6 consoles responded") while the phase chip is separately `aria-live="polite"`, and a NOGO banner is `role="alert"`. During a poll the operator hears interleaved polite counts and an assertive NOGO mid-utterance.
- Fix direction: one live channel — keep the phase/NOGO announcements, make the numeric progress static (or `aria-live="off"`).

### W9 — AlarmHistoryModal's Tab trap does not check whether it is the topmost dialog — P2 (a11y)

- File: [AlarmHistoryModal.tsx:98-131](../../src/web/src/components/mcc/AlarmHistoryModal.tsx).
- Standalone (not hosted by ModalLayer) the modal captures Tab at document level and pulls focus into its own container, without the "is another modal above me" check its Escape path learned (R-ESC-3). With a higher-priority registry dialog open above it, Tab is stolen into the buried history dialog.
- Fix direction: gate the Tab branch on the same topmost-dialog predicate the Escape branch uses, or on `document.activeElement` being inside this dialog.

### C6 — The command HISTORY list is unbounded (the log is a 200-entry ring; history is not) — P2

- File: [CommandConsole.tsx:214](../../src/web/src/components/mcc/CommandConsole.tsx) (`setHistory((h) => (h[h.length-1] === raw ? h : [...h, raw]))`), contrast [commandConsoleLogic.ts:298](../../src/web/src/components/mcc/commandConsoleLogic.ts) (`LOG_CAP` 200 for the log).
- The scrollback is capped at 200 with a monotonic-id ring, but history grows forever — an A-B-A pattern (dedupe only compares the last line) keeps appending. On a long shift, ↑ walking history and re-renders touch an ever-growing array; it survives the whole mount. Cosmetic-to-slow, not a safety issue.
- Fix direction: cap history (e.g. 200, mirroring the log) with the same slice discipline.

### C7 — The dashboard's uplink input has no draft-preserving history recall and no completion — deliberate divergence worth noting

- File: [TelemetryDashboard.tsx:700-712](../../src/web/src/components/console/TelemetryDashboard.tsx) vs [CommandConsole.tsx:411-468](../../src/web/src/components/mcc/CommandConsole.tsx).
- The dashboard's free-text terminal and the TCC console are the same uplink surface (same `parseCommand`, same seat gate) but only the console offers Tab completion and ↑/↓ recall; the dashboard field offers neither. Not a defect in either alone, but the two "command uplink" surfaces behave differently for the same vocabulary — operators will expect parity.
- Fix direction: share the completion/history hook between the two surfaces, or document the dashboard input as the "quick" path.

### T16 — The subsystem strip is five independent buttons claiming `aria-pressed`, with no roving focus or arrow-key navigation — P2 (a11y)

- File: [TelemetryDashboard.tsx:377-405](../../src/web/src/components/console/TelemetryDashboard.tsx).
- The W59 comment on the strip is honest about this ("role=tab/aria-selected would be the fuller pattern, but this strip does not implement arrow-key tab navigation yet"), so `aria-pressed` is a defensible middle ground — but a five-button strip that visually reads as a tab bar costs a keyboard user five Tab stops where a tablist costs one, and AT users who hear "pressed" will not look for Panel content the way they would for a tabpanel. Consistency note: the sibling `MccWorkspace` tab bar *does* implement a proper roving tablist ([MccWorkspace.tsx:188-256](../../src/web/src/components/mcc/MccWorkspace.tsx)); the dashboard strip is the odd one out.
- Fix direction: adopt the same roving-tablist pattern (and the `aria-controls`→tabpanel wiring) the console position bar already uses, or keep `aria-pressed` and accept the five-tab-stop cost explicitly.

<!-- ALARMFINDINGS -->

### F1 — `aria-current="step"` on a plain non-focusable `<div>` conveys nothing to assistive tech — P2 (a11y)

- File: [FDIRChecklistPanel.tsx:344-345](../../src/web/src/components/fdir/FDIRChecklistPanel.tsx).
- `aria-current` is honoured on focusable/semantic elements (list items, links, tabs); on a generic `<div>` with no role it is exposed inconsistently or not at all, so the "which step is current" cue the code intends is not reliably announced. The panel already carries a visible "Current step" text, so this is polish, not a blocker.
- Fix direction: move `aria-current` onto an `<li>` in the checklist list (or give the current-step block `aria-labelledby` tying it to the visible "Current step" heading).

## Top 5

1. **C0 (P0)** — the console teaches and accepts `cell=2` while the engine reads `cellId` and defaults to cell 2; a typed `cell=1` isolates the wrong battery cell and prints OK. [CommandConsole.tsx:691](../../src/web/src/components/mcc/CommandConsole.tsx), [physicsEngine.ts:946](../../src/web/src/sim/physicsEngine.ts).
2. **T1 (P0)** — the telemetry annunciator prints "ALL SUBSYSTEMS NOMINAL (GREEN)" from the cold-seed empty feed while the master-alarm panel on the same console prints "NO DOWNLINK — ALARM FEED UNAVAILABLE"; green is claimed from absent data. [TelemetryDashboard.tsx:318-352](../../src/web/src/components/console/TelemetryDashboard.tsx) vs [MasterAlarmPanel.tsx:144-174](../../src/web/src/components/mcc/MasterAlarmPanel.tsx).
3. **T2 (P1)** — an observer seat can acknowledge/drop alarms from the dashboard tile; the master panel's seat gate is bypassed by the dashboard's direct `twinStore.acknowledgeAlarm` wiring. [ConsoleLayout.tsx:426](../../src/web/src/components/mcc/ConsoleLayout.tsx), [twinStore.ts:891](../../src/web/src/state/twinStore.ts).
4. **T6 (P1)** — a scenario restart during an in-flight FDIR uplink lets the stale completion build an AAR for the new run (record overwritten before the generation guard). [FDIRChecklistPanel.tsx:110-200](../../src/web/src/components/fdir/FDIRChecklistPanel.tsx), [twinStore.ts:1084-1141](../../src/web/src/state/twinStore.ts).
5. **T3 (P1)** — the dashboard annunciator renders at most 2 active alarms with no count; a third critical is invisible on that surface. [TelemetryDashboard.tsx:355](../../src/web/src/components/console/TelemetryDashboard.tsx).

## Deliberately left out

- **Files outside the console/mcc/fdir folders** — `TelemetryReplayBar`, `WorkspaceGrid` layout, `3D viewer` (already audited by a sibling session), `VoiceLoop` grammar beyond the command path. Cross-area roots found from inside scope (the engine's `cellId` default, `twinStore` ack/AAR writers) are cited as roots but not audited in depth.
- **Windows/IME behaviour on the real host** — the composition-Enter defect (T8) is from spec-conformant browser semantics, not a live CJK repro; no browser run was done in this wave.
- **Performance/load** — frame budgets beyond the documented throttle paths (M-3/K4-19), recharts chunk size, and profiling of the 10 Hz → 1 Hz slices were not measured; only code-level lifecycle review.
- **Visual/contrast beyond tokens** — contrast was computed for the `--color-mcc-*` tokens against the three mcc backgrounds only; arbitrary alpha combos (`bg-mcc-critical/15` etc.), focus-ring contrast, and real display colour profiles were not evaluated.
- **The alarm/trend/timeline/wall panels' internals** (MasterAlarmPanel partially excepted, GoNoGoPoll, TrendRecorder, StripChart/StackedStripPanel, MissionTimeline, GroundTrackWall, VideoWall, seatOccupancy) — the residual auditor's report had not landed when this document was written; see the addendum below if present.
- **Fixing anything** — WAVE 1 is read-only; every finding above is reported, none applied. No test was weakened, skipped, or deleted; no new dependency was added; nothing was committed or pushed.
- **The twin SRD / docs/audits / src/models/twin/shared** — untouched by instruction.