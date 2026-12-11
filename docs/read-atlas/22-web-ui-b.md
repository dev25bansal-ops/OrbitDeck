# Web UI-B — components adoption…ui (incl. landing redesign)

Slice: `src/web/src/components/{adoption,ai,campaign,ccsds,commercial,debrief,fleet,fod,instructor,landing,live,mathworks,ml,multiplayer,pilot,replay,scenarios,spaceweather,theater,ui}/**`
plus untracked redesign files. Read from the working tree, branch
`spike/g2-fault-contribution`, 2026-12-03.

- Enumerated files (git ls-files + git status --porcelain + find): **84** (81 tracked-of-which-53 modified, 3 untracked); Files documented below: **84** (original snapshot, 2026-12-03)
- Files documented below (2026-12-11 remeasure): **92** on disk (85 tracked-of-which-34 modified, 7 untracked), every one headed below; the slice list above omits `firstDrill/`, whose 2 files are headed below
- No CSS/assets live in these directories; `components/aar/evidence-report.css` belongs to reader 21.

---

### src/web/src/components/adoption/AdoptionWorkspace.tsx (323 lines) [modified]
- Purpose: the public "Adopt OrbitDeck" view (`?view=adopt`) — a buyer-facing guide with an audience-switched section rail, a lazy markdown article, and an evidence aside.
- Key exports/symbols: `AdoptionWorkspace` (+ default). Internal: lazy `AdoptionBody`/`LimitsBody` from `./adoptionContent`, `initialSlug()`, `selectSlug()`, `openLimits()`, `AudienceIcon`. Modal hook: `openModalId('fmeca')`. A11y ids: nav `aria-label="Adoption guide sections"`, article `aria-label="Guide section"` with `tabIndex=-1` (focus target), aside `aria-label="Section evidence"`.
- Contracts/invariants: deep-link contract ENH-02 — `?view=adopt&section=<slug>`; `?section=__limits__` opens the limits register; URL writes are `history.replaceState` only (back button untouched); `popstate` listener re-syncs a live-mounted view (N1/N4 suite). Section rail `aria-pressed` on audience buttons, `aria-current="true"` on active section. Heading level 1 = active section title (many tests assert this). The "Built around Indian operations" aside copy names Pixxel Firefly / GalaxEye Drishti / Dhruva / ISRO IMS-1 and cites `spacecraftModels.ts` + `groundStations.ts` (pinned by `adoptionProgramme.test.tsx`).
- Cross-refs: `data/adoption/adoptionRegistry` (ADOPTION_SECTIONS/GROUPS/AUDIENCES, `adoptionPathFor`), `./markdown`, `./adoptionContent`, `state/modalStore`, `ErrorBoundary/RouteErrorBoundary`. Pinned by `adoptionProgramme.test.tsx`, `adoptionSectionRouting.test.tsx`.
- Observations: `:73` `audience === 'both' ? 'universities' : audience` — audience state can never be `'both'` (ADOPTION_AUDIENCES only lists universities/teams), dead branch. `:81-82` comment says a "hashchange listener is a no-op safety net" but only `popstate` is registered at `:101` — stale comment. `:241` `<footer className="sr-only">Adoption guide</footer>` is an odd leftover landmark.

### src/web/src/components/adoption/FmecaMappingModal.tsx (223 lines) [modified]
- Purpose: pilot-scoping intake — visitor pastes failure-mode lines, the modal maps them against OrbitDeck's fault vocabulary and offers a downloadable coverage-notes file.
- Key exports/symbols: `FmecaMappingModal`, `FmecaMappingModalProps` (`onClose`, `onOpenAdoption?`). testid `fmeca-results`. Buttons: "Map my FMECA", "Load sample lines", "Clear and start over", "Download coverage notes", "Open the adoption guide". `downloadCoverageNotes()` builds a Blob named `orbitdeck-pilot-coverage.txt`.
- Contracts/invariants: `adoptionProgramme.test.tsx` and untracked `FmecaMappingModal.test.tsx` pin: sample-load disabled once input non-empty; results/testid and download button vanish on input change (no stale export); status region text `Candidate matches: N. No match found: N.`; the "not verified coverage" disclaimer; privacy line "Mapping stays in this tab…"; exact-vs-suggested wording (`Exact vocabulary match` / `Suggested from wording — confirm in the scenario`); "The seven fault models the twin implements today" (`SHIPPED_FAULTS` length 7 in `src/shared/faultNames.ts:26-33`).
- Cross-refs: `data/fmecaMapping` (`mapFmeca`, `formatFmecaCoverageNotes`, `SHIPPED_FAULTS`), modal registry `fmeca` def; `adoptionSectionRouting.test.tsx` drives the real ModalLayer path.
- Observations: `:95-99` "Load sample lines" has both `disabled={hasInput}` and an inner `if (hasInput) return;` — unreachable guard. `:35` `inputRef` is only used for focus; fine. Download revoke timeout (2 s) at `:29` is a browser-timing assumption but harmless.

### src/web/src/components/adoption/FmecaMappingModal.test.tsx (94 lines) [untracked]
- Purpose: new colocated suite for the FMECA mapper modal (mirrors the contract assertions that previously lived only in `adoptionProgramme.test.tsx`/routing suite).
- Key exports/symbols: describes "Pilot coverage mapper"; 4 its: sample load, exact/suggested/unmatched + stale-export hiding, both-empty-state legibility, export line ordering.
- Contracts/invariants: export notes open with `3 lines reviewed: 2 candidate matches, 1 with no match found.`; last three lines are each reviewed input line in input order with verdict (`→ no match found`, `[exact vocabulary]`, `[suggested; confirm in a scenario]`); sharing reminder `Share only approved, redacted copies.`
- Cross-refs: `data/fmecaMapping` directly (unit-level export test), RTL `within(getByTestId('fmeca-results'))`.
- Observations: overlaps heavily with adoptionProgramme.test.tsx assertions — duplication, not a defect.

### src/web/src/components/adoption/adoptionContent.ts (96 lines) [tracked]
- Purpose: build-time content loader — maps every adoption slug to its `?raw`-imported markdown body; generated by `scripts/build-adoption.mjs`.
- Key exports/symbols: `getAdoptionMarkdown(slug)`, `compiledSlugs()`, `missingBodies()`. `BODIES` record with 32 entries incl. reserved `__limits__`.
- Contracts/invariants: "Edit the markdown, not this module." Registry/content parity pinned by `adoptionProgramme.test.tsx` (`missingBodies() === []`; no orphan bodies except `__limits__`; every body > 400 chars and has a heading; limits register > 2000 chars).
- Cross-refs: imports all 32 `data/adoption/content/*.md?raw`; consumed lazily by AdoptionWorkspace; `ADOPTION_SECTIONS` from `data/adoption/adoptionRegistry`.
- Observations: none beyond the generator caveat (stale if markdown added without rebuild — parity tests catch it).

### src/web/src/components/adoption/adoptionProgramme.test.tsx (344 lines) [modified]
- Purpose: contract suite for the adoption programme — registry/content parity, evidence-path discipline, markdown renderer safety, workspace behaviour.
- Key exports/symbols: describes `adoption registry <-> compiled content parity`, `Markdown renderer`, `AdoptionWorkspace`. Imports `clearSectionParam` indirectly? no — that's the routing suite.
- Contracts/invariants: every registry entry has a compiled body; every section has ≥1 repo-relative evidence path (regex `^(src|docs|data|deploy|tools|datasets|research)\/|^[A-Za-z0-9]...`); group ids declared; audience path ordered & duplicate-free; `__limits__` > 2000 chars; cross-section link regex `/\]\(([a-z0-9][a-z0-9_-]*)(?:\.md)?\)/g` must resolve (the N2 fix brings `.md` links under check). Markdown: heading/list/code/table render; raw HTML escaped (no `dangerouslySetInnerHTML`); http links get `rel="noreferrer noopener"`, `javascript:` refused to plain text; bare-slug + `.md` links render as anchors with `href="?view=adopt&section=<slug>"` and call `onNavigateSection` (N2); external links unchanged; bare `<Markdown>` without callback emits no anchor; rendered workspace body link moves the active section. Workspace: first section heading; rail switch focuses article + `aria-current`; audience switch restricts rail; FMECA button opens `fmeca` modal via store; Indian-operations copy cites both registry files.
- Cross-refs: `adoptionRegistry`, `adoptionContent`, `markdown`, `markdownParse`, `AdoptionWorkspace`, `state/modalStore`.
- Observations: `:179-195` long N2 doc-comment is load-bearing history — keep. Reset uses `window.history.replaceState(null,'','/')` at `:35` to de-steer lazy default-slug resolution.

### src/web/src/components/adoption/adoptionSectionRouting.test.tsx (201 lines) [tracked]
- Purpose: pins N4 (`?section=` does not outlive the adopt view; `clearSectionParam` in App) and N1 (FMECA door writes `?view=adopt&section=fmeca-to-scenario` before switching views).
- Key exports/symbols: `setUrl()`, describes `N4 · ?section= does not outlive the adopt view`, `N1 · the FMECA door opens the guide at its FMECA entry…`. Mocks `twinStore`, `InstructorControlPanel`, `PricingModal`. Imports `clearSectionParam` from `../../App`, `FMECA_ADOPTION_SECTION`/`setAdoptionSectionForFmeca` from `../layout/modalRegistry`, `ModalLayer`.
- Contracts/invariants: `clearSectionParam()` removes only `section`, preserves `view`/`perf`, idempotent; fresh deep links (incl. `__limits__`) still open; live-mounted workspace follows the door through the dispatched `popstate`; the real `ModalLayer` run asserts modal closes after `onNavigateView('adopt')` and URL section is `fmeca-to-scenario`. Explicit 5 s find timeouts for lazy chunks.
- Cross-refs: App.tsx URL helpers, layout/modalRegistry, layout/ModalLayer, modalStore.
- Observations: `:179` comment and code are on the same line (`async () => {    // The integration shape:`) — formatting glitch.

### src/web/src/components/adoption/markdown.tsx (237 lines) [modified]
- Purpose: render half of the dependency-free adoption markdown renderer — React elements only, no `dangerouslySetInnerHTML`.
- Key exports/symbols: `Markdown` (props `source`, `className?`, `onNavigateSection?`), `NavigateSection` type. Internal: `SAFE_HREF = /^(https?:\/\/|#|\/(?!\/))/`, `INTERNAL_SECTION = /^([a-z0-9][a-z0-9_-]*?)(\.md)?$/`, `internalSectionSlug()`, `renderInline()`, `renderBlock()`, memoized `BlockRenderer`. `MAX_SOURCE_LENGTH = 100_000` cap.
- Contracts/invariants: unsafe hrefs render label as text span, never a dead anchor; in-guide slug links only become anchors when a navigation callback exists; heading levels are shifted +1 (`h${level+1}`, capped at 6) so `#` → `h2` inside a page that owns the `h1` (pinned: `container.querySelector('h2')?.textContent === 'Title'`); each `renderInline` call constructs its own regex instance to survive recursion (K4-26 OOM fix documented at `:53-60`).
- Cross-refs: `./markdownParse`; tests `adoptionProgramme.test.tsx` (Markdown renderer describe).
- Observations: table wrapper `tabIndex={0}` region at `:172` is a scrollable-region a11y affordance — keep. No `<caption>` for tables (minor a11y).

### src/web/src/components/adoption/markdownParse.ts (154 lines) [tracked]
- Purpose: the parse half — line-based markdown block parser (headings, paragraphs, fenced code, lists, quotes, rules, tables) for the adoption corpus.
- Key exports/symbols: `Block` union type, `parseMarkdown(src)`, `splitRow()`.
- Contracts/invariants: unrecognised lines become paragraph text (never dropped — a malformed section must not render blank); `\r\n` normalisation; heading levels 1-4.
- Cross-refs: only `markdown.tsx`; pinned via renderer tests in `adoptionProgramme.test.tsx`.
- Observations: table row splitting is naive about escaped pipes (`\|`) — corpus doesn't use them today. Blockquote joins lines with spaces (fine for corpus).

### src/web/src/components/adoption/markdownAnchors.test.tsx (128 lines) [untracked]
- Purpose: pins the heading-anchor/TOC contract AdoptionWorkspace's rendering relies on — stable unique slug ids, TOC ↔ DOM parity, parseMarkdown backward compatibility, responsive tables.
- Key exports/symbols: describes `extractToc`, `slugifyHeading`, `parseMarkdown heading blocks`, `Markdown heading anchors`, `responsive tables`; fixture SRC with duplicate "Install & Setup" headings and a fenced `# not a heading` line.
- Contracts/invariants: extractToc lists {depth, text, slug} in order with dedup suffixes (`install-setup-1`); fenced-code #-lines ignored; a natural "setup-1" heading never collides with a suffixed duplicate (registry skips to `setup-2`); heading-free input → []; slugifyHeading lowercases, drops punctuation, collapses whitespace, strips inline markdown, transliterates common accents, falls back to "section"; heading blocks gain `slug` with old fields intact; rendered heading ids equal the TOC slugs and in-page `#slug` hrefs resolve; tables wrap in a horizontally scrollable container.
- Cross-refs: `./markdownParse` (extractToc/parseMarkdown/slugifyHeading), `./markdown`; complements `adoptionProgramme.test.tsx`.
- Observations: none.

---

### src/web/src/components/ai/AICoPilotModal.tsx (633 lines) [modified]
- Purpose: the SARASWATI co-pilot modal — operator asks telemetry/fault questions or clicks Run Diagnostics; answers stream into a chat transcript with hazard grading and a one-click (seat-gated) uplink suggestion.
- Key exports/symbols: `AICoPilotModal` (`state: SatelliteState`, `onExecuteCommand`, `onClose`). Internal: `ReasoningSource` (`'unprobed'|'gateway'|'local'`), `REASONING_BADGE_CAPTION`, `SaraswatiMessage`, `isFlightCommand()`, `parseExecuteCommandResult()`, `handleRunDiagnostic`, `handleSendMessage`. DOM contracts: `data-hazard-level` on bubbles; header badge is a `role="status"` chip with class `rounded-full`; gateway-notice banner is a second `role="status"`; message list `aria-live="polite"` `aria-label="SARASWATI replies"`.
- Contracts/invariants (all pinned in `AICoPilotModal.test.tsx`, `AICoPilotModal.w68.test.tsx`):
  - RW-2 fault gate must be the shared `isRw2Fault` (incl. `frictionCoeff > 0.03`), never a local copy (NEW-AIC-1).
  - Battery fault uses `isFodBatteryWarning` (cell #2 by declared id; absent cell fails closed) — W68, NEW-POSCELL.
  - Engine badge captions are exact strings: `SpaceOps Reasoning Engine Unprobed` / `SpaceOps Gateway Tool-Use Stream Active` / `SpaceOps Local Simulator Active (no LLM call)`; must never contain "LLM" on gateway/local (K4-25) and each bubble carries its own caption once (NEW-AIC-BADGE-LAST: 2 occurrences when one answer: header + bubble).
  - Greeting interpolates `CHANNEL_CATALOG.length` ("catalog lists N telemetry channels"); the literal "128 telemetry parameters" is banned (NEW-AIC-128).
  - Gateway failure always surfaces a notice (`no cached session token`, `gateway request failed`, `HTTP N`, `without a text/event-stream body`, `gateway stream interrupted mid-answer`) — NEW-AIC-CATCH-SILENT.
  - SSE buffers bounded: `MAX_SSE_BUFFER` 64 KiB, `MAX_SSE_TEXT` 256 KiB (ADV-03); Accept header must be `text/event-stream`; unmount aborts fetch + cancels reader (NEW-AIC-UNMOUNT).
  - Suggested uplink requires: real fault AND closed `FLIGHT_COMMANDS` vocabulary AND `consoleAccess(getRoomRole(), isRoomConnected())` canUplink + allowedCommands — never bypass the seat gate (SECURITY comment `:542-554`).
  - Query input accessible name is the full `aria-label` (W59 A11Y-1); close button `aria-label="Close AI flight controller co-pilot"`.
- Cross-refs: `services/saraswatiToolUseService` (`isRw2Fault`, `streamSaraswatiResponse`, `executeTool`), `services/apiAuth.getApiToken`, `services/socketService` role/connected, `data/channelCatalog`, `@shared/commandVocabulary`, `@shared/fodThresholds`, `../mcc/commandConsoleLogic.consoleAccess`, `utils/toast`.
- Observations: `:383` comment "ADV-03: a trailing partial frame was silently dropped … Emit it." sits above the closing brace with no code — the flush it describes was never written; a trailing partial SSE frame is still dropped. `:466` heuristic suggestion only fires for wheel/ADCS queries — battery suggestion never attached on the send path (diagnostic path has it). `:437` comment "Throttle UI updates every ~40ms token" but no throttle exists — every text event calls setMessages. `:203` dynamic `import('../../services/saraswatiToolUseService')` despite a static import at `:10` — redundant round-trip.

### src/web/src/components/ai/AICoPilotModal.test.tsx (1025 lines) [modified]
- Purpose: the co-pilot's full contract suite — RW-2 gate, engine badge, silent-fallback notices, unmount streaming, greeting count, per-bubble badge, positional battery, a11y, W62 hazard parity.
- Key exports/symbols: fixtures `wheel()`, `cell()`, `array()`, `node()`, `station()`, `BASE` (complete SatelliteState); helpers `runDiagnostics()`, `gatewayStream()`, `rejectedGateway()`, `wrongTypeGateway()`, `throwingStream()`, `controllableStream()`, `mountCoPilot()`, `askCoPilot()`, `badgeCaption()`. Mocks `services/apiAuth` via `vi.hoisted`.
- Contracts/invariants: describes `SARASWATI co-pilot RW-2 gate (NEW-AIC-1)`, `engine badge (K4-25)`, `gateway-loss reason (NEW-AIC-CATCH-SILENT)`, `unmount during an in-flight answer (NEW-AIC-UNMOUNT)`, `greeting channel count (NEW-AIC-128)`, `per-bubble engine (NEW-AIC-BADGE-LAST)`, `bat-fault verdict honours cell identity (NEW-POSCELL)`, `W59 (A11Y-1)`, `W62 (AI-HAZARD-1)`, `robustness against missing telemetry objects`. House rule: ZERO jest-dom matchers. Fetch stub throws by default so accidental network fails loudly; `mockReset` re-asserted per describe because `mockClear` doesn't restore the throwing default.
- Cross-refs: `AICoPilotModal`, `CHANNEL_CATALOG`, `types/satellite`.
- Observations: `:265-268` comment says the CRITICAL bubble renders `bg-mcc-critical/15 border-mcc-critical/50`, but the component uses `border-l-mcc-critical` (`AICoPilotModal.tsx:529`) — stale citation (the attribute is what's asserted, so harmless). `:604` "RED against the current bytes on BOTH counts" — historical note, now green.

### src/web/src/components/ai/AICoPilotModal.w68.test.tsx (193 lines) [tracked]
- Purpose: W68 pin — the co-pilot battery gate must trip at the shared FOD warning tier (`FOD_THRESHOLDS.eps.batteryCell.warningTempC`, 35 °C), not a private `> 40`.
- Key exports/symbols: `BASE` (a *different* SatelliteState shape: `position`/`velocity`/`payload`/`comms`/`subsystemIntegrityPcts` — cast `as unknown as SatelliteState` at `:117`), `withCell2Temp()`, `ask()`, `criticalBubbleCount()`.
- Contracts/invariants: at `warningTempC + 1` the streamed answer must be fault-graded (≥1 critical bubble); at `warningTempC - 1` zero. Both read `[data-hazard-level="CRITICAL"].rounded-bl-none`.
- Cross-refs: `@shared/fodThresholds`, `AICoPilotModal`.
- Observations: this fixture's shape contradicts the real `SatelliteState` used by the sibling suite (fields like `position`, `payload`, `comms` don't exist on the type used in `AICoPilotModal.test.tsx`), and it casts with `as unknown as`, contradicting its own header comment "no `as unknown as`". In practice the component only reads `state.battery`, `state.reactionWheels`, `state.missionTimeSeconds`, `state.activeAlarmsCount`, so the test is valid but the fixture is drift-prone.

---
### src/web/src/components/campaign/CampaignRunner.tsx (337 lines) [modified]
- Purpose: the Campaign Runner modal — an operator starts/pauses a bundled 12-hour PSLV-C59 Proba-3 campaign (10 scenarios), watches the scenario list progress, requests the current AAR, and reads a run log.
- Key exports/symbols: `CampaignRunner` (`hostedByModal?`, `twinRef` proxy `{injectFault, clearAllFaults, getAlarms}`, `onAAR`, `onClose`). Internal: `isValidCampaign()`/`requireCampaign()` runtime shape guard over `data/pslv-c59.json`; controls "Start Campaign", "Pause", "Resume", "Complete Current (AAR)", close `aria-label="Close campaign runner"`; regions `aria-label="Campaign playback"`, `aria-label="Campaign log"`; `role="dialog"` + `aria-modal` only when NOT `hostedByModal`.
- Contracts/invariants (pinned in `CampaignRunner.test.tsx`): header reads `AAR expert Ns vs avg Ns` from `campaign.aar_baseline` + `(planning estimate)`; "AAR Senior Baseline" panel derives figures from the document, never says "ISRO flight controller", always qualifies with `(planning estimate — not measured)`; per-AAR line `Score N • Ns vs expert Ns (planning estimate — not measured)`; inject log line has exactly ONE `T+` prefix (`sc.at` already carries it) and shape `<offset> — <title> (<id>) inject <fault> @ <onset_s>s`; campaignComplete summary `avg score N.N` never `NaN`/`Infinity` (empty completed → `0.0`); controls drive orchestrator start/pause/resume; Start disabled after any completion; unmount destroys orchestrator; GroundPassPlanner failure is swallowed; zero compliance claims (`gdpr|hipaa|ISO \d|cat.ified|compliant|accredited`); no `//` comment text nodes may leak into JSX children.
- Cross-refs: `scenarios/campaignOrchestrator` (CampaignOrchestrator, `takeCampaignFDIRTiming`), `utils/groundPassPlanner.predictPasses`, `sim/spacecraftModels`, `aar/aarEvaluatorObservations.baselineQualifier`, `data/pslv-c59.json`, `types/satellite` (AARRecord, InjectParams).
- Observations: `:4` `clearAllFaults` is in the prop type but never called. `:20-21` `_CampaignCheck` compile-time type assertion through `null as unknown as typeof CAMPAIGN` — a `satisfies` on the real value would be simpler (works today). `:105` uses `sc.scenario_id ?? 'SCN'` but the inject line's own `${sc.at}` should be checked against `CAMPAIGN_AT_PATTERN` — not validated here beyond the JSON shape guard (which does not validate `at`). `:298` the hint says "see `utils/groundPassPlanner.ts`" rendered as backtick text inside JSX — literal backticks appear in the panel.

### src/web/src/components/campaign/CampaignRunner.test.tsx (559 lines) [modified]
- Purpose: contract suite for the campaign runner — baseline-surface honesty (ISS-14), orchestrator control wiring (RUN-1), single-T+-prefix (CENSUS-1), comment-leak prevention, numerical robustness, terminal states.
- Key exports/symbols: `orchestratorMock` (vi.hoisted; class mock returns it), `predictPassesMock`, `progress(n, total)`, `twinRef()`, `mountRunner()`, `mountRunnerRendered()`, `bodyText()`.
- Contracts/invariants: describes `W59 · renders the bundled campaign`, `ISS-14 · baseline surface qualifies the estimate`, `RUN-1 · controls drive the orchestrator`, `CENSUS-1 · one T+ prefix`, `no source-comment text leaks`, `AUDIT-1 falsy-vs-absent`, `AUDIT-2 unmounts`, `AUDIT-3 progression/terminal`, `AUDIT-4 AAR briefing`. The runner is expected to declare exactly ONE `[role="dialog"]` standalone. Zero jest-dom matchers.
- Cross-refs: real `campaignJson`, mocked `campaignOrchestrator` (importActual keeps `baselineQualifier` etc. real), mocked `groundPassPlanner`.
- Observations: `:549` `mountRunnerRendered` is declared after its first use at `:389`/`:407` — function declaration hoisting makes it work, but it sits at file bottom. `:77` status string `'Mission Impaired'` matches a value the test also asserts as a rendered badge text (`:525`) — coupled to orchestrator copy.

---
### src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx (488 lines) [modified]
- Purpose: the CCSDS Packet Inspector — generates synthetic CCSDS 133.0-B-2 TM/SPP frames from live state fields at a 400 ms cadence, shows a filterable packet stream with CRC/ANOMALY/VALID/UNVERIFIED statuses, and a detail pane with metadata, hex frame dump, and calibrated engineering values.
- Key exports/symbols: `CCSDSPacketInspectorModal` (`state`, `onClose`). Internal: `APIDS` (7 APID descriptors 0x101…0x501), `PacketRow` (memo; `tabIndex=0`, `aria-selected`, `aria-label="Inspect packet <name>, APID 0x…, sequence N[, anomaly][, CRC failed]"`, Enter/Space select), `formatFinite`/`isFiniteDisplayValue`, `packBcd` (throws on values that cannot be BCD), `buildParsedValues`, `nextSequenceCount`, `crc16Ccitt`. Regions: `aria-label="Packet stream"`, `aria-label="Selected packet details"`, `aria-label="CCSDS packet table"`; select named `aria-labelledby="ccsds-apid-filter-label"`; close `aria-label="Close CCSDS packet inspector"`.
- Contracts/invariants (pinned across 4 suites):
  - NEW-CCS-1: ADCS anomaly is `isRw2Fault` (friction clause included); EPS is `isFodBatteryWarning` (cell #2 by id; absent → `UNVERIFIED`, `hasAnomaly` null).
  - W59 (CCS-LEN): header length field = secHdr(6)+userData(14)-1 = 19; rendered "Frame Length" = 28 octets (6 primary + 6 secondary + 14 user + 2 CRC) from the same `frameLen`; label is "Frame Length", never "Packet Length:".
  - W59 (CCS-TIME): secondary-header time is packed BCD of UTC h/m/s, milliseconds in two octets, one octet per field; `packBcd` fail-closed.
  - W59 (CCS-HDR): packet-ID word version 0 / type 0 / secondary-header 1 / APID 11-bit; sequence word flags 3 (unsegmented), per-APID monotonic counter from 0.
  - W67 (CCS-CRC-NEG): transmitted CRC (last 2 octets) compared against CRC recomputed over the body; the synthetic 2 percent corruption flips the low CRC byte; a corrupted frame renders "CRC FAIL"/"FAILED", never VALID.
  - W60 (CCS-THRESH): RW-2 temp verdict uses `THRESHOLDS.rw2Temp.critC` (45), current uses `ADCS_FAULT_TRIP_CURRENT_AMPS`; Data Rate reads `Synthetic frame rate: 560 bps` and must NOT echo `state.rf.downlinkDataRateKbps`.
  - W59 (A11Y-4/A11Y-5) and D-43: zero `[role="dialog"]` in standalone render (host owns dialog semantics); packet rows keyboard selectable.
  - Interval must not depend on `state` (C-2: parent renders at 10 Hz); read via `stateRef` written in `useLayoutEffect`.
- Cross-refs: `services/saraswatiToolUseService.isRw2Fault`, `@shared/fodThresholds` (`ADCS_FAULT_TRIP_CURRENT_AMPS`, `isFodBatteryWarning`), `sim/physicsEngine.THRESHOLDS`, `./ccsdsFrameRules`, `../ErrorBoundary`. Suites: `.test.tsx`, `.frame.test.tsx`, `.crcfail.test.tsx`, `.thresholds.test.tsx`.
- Observations: `:145` the APID is randomly drawn every tick (a real MCS streams deterministic APIDs) — deliberate demo behaviour, but it makes every suite seed `Math.random`. `:244` "Simulate 2% corrupted frames for HIL testing" injects random corruption in a teaching surface with no off switch. `:281-285` the frame-dedupe key includes `seqCount`, which always advances, so the dedupe effectively never fires and the list churns at 2.5 Hz. `:97` `parsedValues: Record<string, any>` weakens typing.

### src/web/src/components/ccsds/ccsdsFrameRules.ts (35 lines) [tracked]
- Purpose: the pure CCSDS frame rules extracted from the modal so the component module stays component-only (Fast Refresh).
- Key exports/symbols: `crc16Ccitt(bytes)` (poly 0x1021, init 0xFFFF), `nextSequenceCount(counters, apid)` (14-bit wrap at 16384, per-APID map).
- Contracts/invariants: pinned by `tests/unit/ccsds.test.ts` and `tests/unit/ccsdsSequence.test.ts` per the header, and exercised through the modal suites.
- Cross-refs: imported by the modal; unit suites in `src/web/tests/unit/`.
- Observations: none.

### src/web/src/components/ccsds/CCSDSPacketInspectorModal.test.tsx (287 lines) [modified]
- Purpose: NEW-CCS-1 RW-2 gate pin (status cell after one deterministic tick) plus dark-palette/responsive/a11y layout assertions.
- Key exports/symbols: full SatelliteState fixture helpers (`wheel/cell/array/node/station`, `BASE`), `firstPacketRowText(reactionWheels)`; describes `CCSDS demo packet ADCS anomaly gate (NEW-CCS-1)` and `CCSDS inspector — dark MCC palette and responsive layout`.
- Contracts/invariants: friction-only RW-2 → ANOMALY; amps > 0.6 → ANOMALY; healthy → VALID; forbidden light-mode classes (`bg-white`, `bg-slate-50/100`, `text-slate-900`, `bg-sky-600`, `rounded-2xl`); APID select carries `focus-visible:ring-mcc-accent`; table region tabIndex 0 containing a `<table>`; responsive classes `.flex-col.lg:flex-row`, `.w-full.lg:w-7/12`, `.w-full.lg:w-5/12`.
- Cross-refs: `CCSDSPacketInspectorModal`, `types/satellite`.
- Observations: `:265-285` asserts Tailwind class strings — any redesign that renames utilities goes red even if semantics survive (brittle by design per suite).

### src/web/src/components/ccsds/CCSDSPacketInspectorModal.frame.test.tsx (601 lines) [modified]
- Purpose: W59 frame-decode suite — BCD time code, primary header fields, packet-data-length field, CRC verification, keyboard/APID-filter operability.
- Key exports/symbols: `unpackBcd()`, `captureFrame(state?, when?)` (pins clock and `Math.random`), `TICK_MS=400`; describes `W59 (CCS-TIME)…`, `W59 (CCS-HDR)…`, `W59 · the inspector is operable from the keyboard…`.
- Contracts/invariants: 28-octet layout `[6 primary][6 secondary][14 user][2 CRC]`; time octets decode to UTC h/m/s; simulated UTC+05:30 browser still shows UTC in the row (pinned cell `14:23:59.189`) and bytes; five BCD cases incl. midnight crossing; APID 0x101; seq flags 3, count 0; length field 19 with `lengthField+1+6+2 === octets.length`; `Frame Length: 28 Bytes` and `incl. 6-octet primary header`, no `Packet Length:`; CRC PASSED and no `CRC FAIL`; zero `[role="dialog"]`; close by name; filter 0x201 → 0 rows → ALL → 1 → 0x101 → 1; every `tbody tr` tabIndex 0, `aria-selected` present, label `Inspect packet` + `APID 0x[0-9A-F]{3}`; Enter/Space moves `aria-selected`; APID filter accessible name exactly `APID Filter:`; exactly one `<select>`.
- Cross-refs: `CCSDSPacketInspectorModal`, `ccsdsFrameRules.crc16Ccitt`.
- Observations: `:286` uses `toBeInTheDocument()`, a jest-dom matcher, contradicting the file's own "ZERO jest-dom matchers" house rule stated at `:34`.

### src/web/src/components/ccsds/CCSDSPacketInspectorModal.crcfail.test.tsx (340 lines) [modified]
- Purpose: W67 negative pin — the M-1 CRC rejection path must actually reject a corrupted frame.
- Key exports/symbols: `seedCorruptedFrame()` (call 1 = 0.6 → APID index 4 = 0x301 THERMAL; call 16 = 0.01 → corruption roll), `renderedOctets()`, `PINNED` clock.
- Contracts/invariants: corrupted frame → `CRC FAIL` in the row, `FAILED` in the detail pane; row not VALID/ANOMALY/UNVERIFIED (THERMAL has `hasAnomaly === null`); recomputed CRC differs from transmitted; control: same frame uncorrupted → no `CRC FAIL`, detail `PASSED`.
- Cross-refs: `CCSDSPacketInspectorModal`, `crc16Ccitt`.
- Observations: duplicates `renderedOctets` from the frame suite (scope forbids a shared fixture, noted in header).

### src/web/src/components/ccsds/CCSDSPacketInspectorModal.thresholds.test.tsx (380 lines) [modified]
- Purpose: W60 pin — engineering telemetry verdicts and the EPS anomaly gate read shared thresholds, plus honest synthetic-rate label and absent-cell handling.
- Key exports/symbols: `makeState(overrides)`, `probe(state, firstRoll)` returning `{rowText, valueClass(label)}`, rolls `ADCS_ROLL=0`, `EPS_ROLL=0.4`.
- Contracts/invariants: wheel at 36 °C (above battery tier, below wheel crit) → `text-mcc-nominal`; above `critC` → `text-mcc-critical`; current just over trip (and below `THRESHOLDS.rw2Current.critAmps`) → critical; nominal → green; cell-2 at 38 °C (above warn 35, below emergency, below old 40) → ANOMALY on 0x201; nominal → VALID; absent cell-2 → UNVERIFIED + "Telemetry unavailable or invalid — no health verdict."; Data Rate label `Synthetic frame rate: 560 bps`, never `9.600 Mbps`/`2.048 Mbps` even at `rf.downlinkDataRateKbps=9600`.
- Cross-refs: `@shared/fodThresholds`, `sim/physicsEngine.THRESHOLDS`, `types/satellite`.
- Observations: `:290` asserts the trip constant is below the engine critical band — the panel turns red at 0.6 A while the engine calls critical only at `rw2Current.critAmps`; deliberate "trip vs critical" semantics but two surfaces can disagree in the band between them.

### src/web/src/components/ccsds/CCSDSPacketInspectorModal.g2.test.tsx (693 lines) [untracked]
- Purpose: G2 profile packet table — with a profile active the inspector draws frames from the profile's APID map instead of the bundled fallback, which the colocated suites pin byte-identical (28-octet frames, type bit 0, secHdr flag 1) and which run unmodified.
- Key exports/symbols: fixture profile compiled through the REAL `compileSpacecraftProfile` + `setActiveProfile` (schema and inspector cannot silently disagree), complete SatelliteState literals (no `as unknown as`); describes `G2 inspector — profile packets: none…`, `ancillary arithmetic…`, `telecommand type bit + honesty label`, `prototype-named and bundled-name packets…`, `profile swap reconciles selection`, `synthetic frame rate…`, `filter options generated from the resolved table`.
- Contracts/invariants: `none` secondary header → secHdrFlag 0, 22-octet frame that decodes to itself; `both` = 6 timecode octets + ancillaryOctets (ancillary-only carries secHdrLen = ancillaryOctets); at-max ancillary frames at exactly 0xFFFF with no length-field mask (incl. ancillary-only 65522); TC type bit from the entry with honest SPP-only/telemetry-only labelling — never "telemetry-only" for a TC table (shown packet, empty detail text), suffix withheld when the shown packet is TM; prototype-named packets (`constructor`, `__proto__`, `toString`) render PAYLOAD/UNVERIFIED without crashing and a bundled-name reuse gets no borrowed verdict arm; profile swap resets a stranded filter APID, drops stale packets, clears the active packet; synthetic rate derives from the generated packet (440 bps for the 22-octet none frame, labelled latest-packet not mixed-stream); filter options are the profile names, falling back to the bundled seven with no packets block.
- Cross-refs: `CCSDSPacketInspectorModal`, `ccsdsFrameRules.crc16Ccitt`, `data/spacecraftProfile`, `data/channelResolver`. House rule: ZERO jest-dom matchers.
- Observations: Math.random call 1 selects the APID (pinned roll order) — deliberate coupling to the generator, brittle to generator changes.

---

### src/web/src/components/commercial/PlanBadge.tsx (136 lines) [modified]
- Purpose: a compact plan/trial pill for a header or console corner — shows the current seat's plan name (or "Trial") plus optional named-seat usage; optionally clickable to open pricing.
- Key exports/symbols: `PlanBadge`, `PlanBadgeProps` (`entitlements?`, `onClick?`, `appearance?: 'paper'|'console'`, `className?`). Labels resolved through `aria-label="Current plan: <label>"` (button form appends "Open pricing and plans."). Internal `planBadgeLabel()`, `seatUsage()`.
- Contracts/invariants (pinned in `planBadge.test.tsx`): trial reads exactly "Trial" and never matches `/limited|restricted|downgrade|free tier/i` and contains no digit; named plan shows `${used}/${total} named seats` or "seats by contract"; never a rooms or trainees count, never an "N of M" meter; non-active status renders the status word (e.g. `suspended`) with `title="Subscription status: …"`; passive `<span>` with no onClick, `<button>` with onClick. Passive by default — follows `subscribeEntitlements` unless an `entitlements` prop is supplied (then renders it and does not subscribe).
- Cross-refs: `@shared/commercial` (EntitlementSet), `services/commercialService` (`getCurrentEntitlements`, `subscribeEntitlements`).
- Observations: `:73` initial state `useState(() => entitlements ?? getCurrentEntitlements())` means an explicit `entitlements` prop change is applied via effect at `:76-79` — one render of stale data, harmless. `:94` title for a named plan duplicates the seat line ("Named seats by contract" vs "seats by contract" capitalisation differs from the visible text) — cosmetic drift.

### src/web/src/components/commercial/PricingModal.tsx (484 lines) [modified]
- Purpose: the pricing surface — renders the shared commercial catalogue (tiers, prices, bands, limits, feature sets) programmatically, plus "Your seat" status and the instructor-training SKU.
- Key exports/symbols: `PricingModal` (`onClose`). Internal: `FEATURE_LABELS` (exhaustive `Record<AnyFeatureKey,string>` — compile-time drift guard), `inr()/usd()` (`Intl.NumberFormat` en-IN / en-US), `priceView()` → `{figure, usdFigure, band, basisCaption}`, `seatAllowance()`, `visibilityWindow()`, `FeatureLine`, `FeatureGroup`, `PlanCard` (`data-plan-id={plan.id}`, "Your tier" chip). Close `aria-label="Close plans and pricing"`; sections headed "Your seat", "Trial — no organisation account", "Compare organisation tiers", "Services — instructor-led training".
- Contracts/invariants (pinned in `pricingSurface.test.tsx`): a card for every `PLANS` entry and only those (`[data-plan-id]` order equals PLANS order); no "N rooms"/"N trainees"/"N of M seats" anywhere, nor in any card; named-seat allowance sentence exact (`Named seats: N` / `Named seats: by contract`); visibility window exact (`N days`/`By contract`) with "planned — not enforced today"; indicative price renders `from ₹…/yr` + `Published band: ₹min – ₹max` and never the bare figure; basis words exactly `Free` / `per organisation per year` / `Talk to sales`; USD from `priceUsdYear` with `from ` prefix when indicative and `₹{USD_PLANNING_RATE_INR}/US$` planning-rate disclosure; baseline on EVERY tier card and trial section ("Included on every tier"); every `FEATURE_ENFORCEMENT_SITES` value appears; contract terms labelled "Contract terms (delivery-time, not request-time)"; trial section contains no `₹`, no "Talk to sales"/"Self-serve"/"Quote only"; training SKU `available === false` → "Not currently available" + "not purchasable", no buy/purchase/order/checkout button; N7 — no "Purchase"/"Buy now"/"Checkout"/"Add to cart", self-serve cards say "Self-serve onboarding" + "ask us for an account", others "Quote only"; D-43 — zero `[role="dialog"]`, no `aria-modal`, overlay root `.fixed.inset-0.z-50` present; a `priceInrYear: null` annual plan renders "Talk to sales", never `₹0`.
- Cross-refs: `@shared/commercial` (PLANS, BASELINE_FEATURES, CONTRACT_FEATURES, FEATURE_ENFORCEMENT_SITES, TRAINING_SKU, USD_PLANNING_RATE_INR), `services/commercialService` (`fetchPlans`, `getCurrentEntitlements`, `refreshEntitlements`, `subscribeEntitlements`, `trialEntitlements`), `./PlanBadge`.
- Observations: `:12` header says "THE TEN RULES THIS FILE EXISTS TO KEEP" but 12 numbered rules follow — stale count. `:285-288` title "Included on every tier" is repeated inside every tier card and the trial section; `pricingSurface.test.tsx:238` asserts `getAllByText('Included on every tier').length >= PLANS.length` — a redesign must keep that multiplicity. `:345-349` `seatSeatAllowance` branches duplicate `seatAllowance()` for the non-trial case (drift risk between the two strings; they are currently identical).

### src/web/src/components/commercial/planBadge.test.tsx (125 lines) [tracked]
- Purpose: PlanBadge contract suite — trial-not-a-downgrade, named-seat-only number, interactive/passive forms.
- Key exports/symbols: `seat(over)` factory from `getPlan(DEFAULT_PLAN_ID)`; describes `PlanBadge — the label`, `… the number it is allowed to show`, `… the interactive form`.
- Contracts/invariants: label lookups `Current plan: University` / `Current plan: Trial`; trial text contains no digit; `3/25 named seats`; negative regexes for rooms/trainees/"N of M"; `seats by contract`; button name `/Current plan: .*Open pricing and plans\./`.
- Cross-refs: `@shared/commercial`, `PlanBadge`.
- Observations: none.

### src/web/src/components/commercial/pricingSurface.test.tsx (413 lines) [modified]
- Purpose: PricingModal contract suite — catalogue rendered from contract, named-seat-only quantities, from-pricing, baseline on every tier, D-43 layering, N7 no-purchase-claim.
- Key exports/symbols: `stubFetch()` (plans 200, everything else 404), `renderSurface()`, `planCard(container, id)`, `FEATURE_LABELS` duplicate map; mocks `services/apiAuth`.
- Contracts/invariants: all listed in the PricingModal entry above; also `:310-338` quote-only-annual override via stub; `:340-379` signed-in seat resolves to "Named seats: 25 · 3 in use" and "365 days".
- Cross-refs: `@shared/commercial` constants, `PricingModal`.
- Observations: `:87-95` duplicates the component's `FEATURE_LABELS` map — the suite will pass only while the two spellings agree; no compile-time coupling. `:99` silences `console.warn` (the commercial service logs degradation).

---

### src/web/src/components/debrief/MissionDebriefModal.tsx (496 lines) [modified]
- Purpose: the ADV-01 "fork counterfactual" debrief — the operator picks a retained replay frame, authors a branch timeline of mutations (inject / clear / telecommand), runs both timelines headless through the branch simulator, and reads a verdict with a recharts timeline comparison.
- Key exports/symbols: `MissionDebriefModal` (`onClose`, `initialForkTimeSec?`). Internal: `BranchRow`, `HORIZON_OPTIONS_S=[60,120,300]`, `clampOffsetToHorizon()`, `offsetExceedsHorizon()`, `finiteOrGap()`, `fmtFig()`, `fmtForkSec()`, `fmtTPlusSec()`, `planInitialFork()` (pure), `onRun()`. Controls carry explicit `aria-label`s: `Fork mission time in seconds`, `Simulation horizon in seconds`, `Branch row N action/telecommand/fault to inject/fault intensity/offset in seconds`; close `aria-label="Close mission debrief"`. Result legend `3 · Verdict — fork at T+… s, horizon … s`.
- Contracts/invariants (pinned across 4 suites):
  - K4-29: fork pick is pure; out-of-window notice dispatched once from a ref-guarded mount effect, never from a render-phase initializer.
  - NEW-MDM-1: `initialForkTimeSec < history[0].timeSec` retargets to index 0 AND emits exactly one toast naming both requested and oldest retained times; a value exactly at history[0] is in-window and silent; ahead of newest → newest; empty history → index 0, readout `T+—`.
  - K4-52: row ids per-mount (`useRef`), never module-global.
  - W59 (DEBRIEF-1): any change to `forkIdx` or `horizonS` drops `result`; `showBaseline` toggle must NOT drop it.
  - W59 (clamp): offsets clamp to `[0, horizonS]` at authoring time; a stored offset beyond a shrunk horizon shows "outside the N s horizon — this row will not run"; non-numeric → 0; clamping is per-row.
  - MISSION-COMP (a): NaN series samples become `null` gaps (`finiteOrGap`, not `?? null`); NaN verdict figures print `—` (`— A`, `—%`), never the literal "NaN"; finite values untouched.
  - MISSION-COMP (c): fork stamps unsigned — negative preselect prints `T+0 s`, non-finite prints `T+—`/`T+— s` in toast, x-axis ticks, tooltip and verdict legend.
  - MISSION-COMP (b): empty history → RUN disabled, no chart, fork readout `T+—`.
  - D-43: no `role="dialog"` here; the shared `<Modal>` host owns it.
- Cross-refs: `state/twinStore` (`getHistory`, `getMissionEventJournal`, `getActiveScenario`), `sim/branchSimulator` (`runCounterfactualAsync`, BranchResult/BranchEvent), `@shared/faultNames.SUPPORTED_FAULT_TYPES`, `@shared/commandVocabulary.FLIGHT_COMMANDS`, `utils/toast`, `../aar/evidence-report.css` (imported for evidence-* classes — CSS is reader 21's file), recharts.
- Observations: `:477` `<ReferenceLine x={result.fromMissionTimeSeconds} …>` is placed inside a chart whose `XAxis dataKey` is also `t`, so the fork marker does render at the right x — fine. `:317` the modal uses `evidence-heading` CSS class imported from the aar slice, a cross-directory style dependency. `:34` horizons fixed at 60/120/300. `:440` button label contains a literal "▶" glyph — decorative character rather than an icon. `:299-305` `chartData` indexes `result.branch[i]` assuming identical lengths; `?? null` guards a short branch array.

### src/web/src/components/debrief/MissionDebriefModal.test.tsx (228 lines) [tracked]
- Purpose: K4-29 fork-pick purity/notice and K4-52 per-mount row identity.
- Key exports/symbols: hoisted `H` twinStore double (history 62–66), `toastNodes()`, `forkSlider()`, `forkStrong()`; describes `K4-29 …`, `K4-52 per-mount row identity`.
- Contracts/invariants: below-window fork (40) → exactly 1 toast under `reactStrictMode`, slider index 0, readout T+62; NEW-MDM-1 message exact `Fork frame T+40 s has scrolled out of the retained history window — starting from the oldest retained frame (T+62 s).`; at-history[0] → 0 toasts; in-window 63 → index 1; ahead (999) → index 4/T+66; empty history → T+—. K4-52: editing row 1 leaves row 2 at 0; remove targets one row; remount starts with 0 rows.
- Cross-refs: `MissionDebriefModal`, real `utils/toast` (asserts the real DOM toast root `#orbitdeck-toast-root`).
- Observations: none.

### src/web/src/components/debrief/MissionDebriefModal.debrief1.test.tsx (212 lines) [tracked]
- Purpose: W59 (DEBRIEF-1) pin — a verdict must not outlive the fork/horizon settings that produced it.
- Key exports/symbols: `resultFor(from, horizon)`, `verdictLegend()` (scans legends for `3 ·`), `runAndWait()`; describes `W59 (DEBRIEF-1) · a verdict cannot outlive the settings that produced it`.
- Contracts/invariants: moving the fork or horizon removes the verdict legend and its text; toggling "show baseline" keeps it; re-run after moving labels the new verdict with the new frame and old text is gone.
- Cross-refs: `MissionDebriefModal`, mocked `branchSimulator.runCounterfactualAsync`, mocked `twinStore`.
- Observations: `:135` mock computes `req.frameState.timestamp / 1000 - 1_700_000_000` = timeSec, which is correct for the fixture (timestamp = base + t\*1000).

### src/web/src/components/debrief/MissionDebriefModal.chartIntegrity.test.tsx (296 lines) [modified]
- Purpose: MISSION-COMP audit — NaN→gap for chart samples, `—` placeholders for non-finite verdict figures, unsigned `T+` stamps, and the clean zero-data path.
- Key exports/symbols: a full `recharts` module stand-in (LineChart/XAxis/Tooltip/Line/…; renders `baselineRw2|branchRw2|baselineRate|branchRate` per datum and drives real tick/tooltip formatters), `cleanPoint()`, `resultFor()`, `datumTexts()`, `verdictLegend()`, `runAndWait()`.
- Contracts/invariants: poisoned middle sample renders `null|null|null|null` and no `NaN` anywhere; NaN peak/SOC → `— A`, `—%`, baseline side finite untouched; negative preselect toast says `T+0 s` never `T+-5 s`; NaN `t` → `T+—` tick and `T+— s` tooltip; NaN result fork → legend `T+—`; empty history → no chart, readout `T+—`, RUN disabled.
- Cross-refs: `MissionDebriefModal`, mock `recharts`, mock `branchSimulator`, mock `twinStore`.
- Observations: the recharts stand-in must track the component's dataKey names (`baselineRw2`, `branchRw2`, `baselineRate`, `branchRate`) — a rename in the component silently weakens this suite. Noted in header as "data-fidel".

### src/web/src/components/debrief/MissionDebriefModal.w59.test.tsx (179 lines) [modified]
- Purpose: W59 pin — branch offsets clamped to the run horizon; controls carry accessible names.
- Key exports/symbols: `offsets()`, `horizonSelect()`, `addRow()`; describes `W59 — a branch offset is clamped…`, `W59 — the debrief controls carry accessible names`.
- Contracts/invariants: typing 900 clamps to ≤120; narrowing horizon to 60 after a 100 s row shows "outside the 60 s horizon" + "this row will not run"; 30 s row silent; negative → 0; "abc" → 0 and no "NaN" in DOM; clamping one row leaves the next at 0; slider and horizon select reachable by `getByLabelText`; per-row fault/command pickers named `Branch row 1 fault to inject` / `Branch row 2 telecommand`.
- Cross-refs: `MissionDebriefModal`.
- Observations: `:57` cites "MissionDebriefModal.tsx:91" for the default horizon — the actual `useState(120)` is at `:162`; stale line reference.

---

### src/web/src/components/fleet/ConstellationFleetView.tsx (400 lines) [modified]
- Purpose: the fleet / multi-satellite modal — a static six-spacecraft demo snapshot rendered as summary cards plus per-satellite cards with status, health, battery, solar, pass and conjunction cells, status filters, and an "Attach Console" action that binds a digital twin.
- Key exports/symbols: `ConstellationFleetView` (`onSelectSatellite(model)`, `onClose`, `fleet?`). `FLEET_SNAPSHOT` (Pixxel Firefly 01/02/03, GalaxEye Drishti-01, Dhruva P-30, ISRO IMS-1). Filter group `role="group" aria-label="Filter fleet by status"` with `aria-pressed`; close `aria-label="Close Constellation & Fleet Operations Overview"`; attach `aria-label="Attach Console to <name>"`; status pills (Anomaly Active critical, Safe Mode caution, Eclipse crew token, In Pass info, Nominal nominal).
- Contracts/invariants (pinned in `ConstellationFleetView.test.tsx`, `.nan.test.tsx`, `fleetSelectors.test.ts`):
  - FEAT-10: every summary card derived from the same helpers the rows use — integrity from `fleetIntegrityPct`, nominal/anomaly split from `isFaulted`, passes from `activePasses`, conjunctions from `conjunctionAlerts`; footer says "Static demo dataset — live fleet telemetry is on the roadmap".
  - W59/ISS-31: twin bound by registry ID (`resolveTwinModel`); no twin → control disabled with title "No digital twin is defined for this satellite" (pixxel-firefly-03 case).
  - Safe Mode badge must NOT carry `bg-mcc-nominal` or `bg-emerald-100`; Eclipse uses `text-mcc-crew`/`border-mcc-crew/50`, never `indigo`.
  - NaN/no-data: every numeric cell uses `Number.isFinite` and renders `—`/`—km`/`IN PASS NOW` logic; literal "NaN" never appears; finite 45% health still red-banded.
  - NEXTPASS-LABEL: future pass reads `In 14m` (minutes until), never `In -14m`.
  - Empty filter result renders `No satellites match the <filter> filter.` status paragraph.
  - Dark palette: forbidden light classes (`bg-white`, `bg-slate-50/100`, `text-slate-900`, `bg-sky-600`, `rounded-2xl`); filter button has `od-control-primary` + `focus-visible:ring-mcc-accent`; summary grid `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`.
- Cross-refs: `./fleetSelectors`, `sim/spacecraftModels` (via `resolveTwinModel`), `types/satellite.SpacecraftModel`.
- Observations: `:286` prints `${sat.altitudeKm}km` unrounded (e.g. "520.4km") while altitude NaN path prints "—km" — fine. `:181` `aria-label="Close Constellation &amp; Fleet Operations Overview"` — the JSX entity inside a string attribute works in JSX? In JSX, `aria-label="... &amp; ..."` is decoded to "&" at compile — fine. `:30` FLEET_SNAPSHOT is module-level fixture data hard-coded in the component, so the "fleet" prop exists only for tests/injection. `:167` `firstWatch` only ever names the FIRST conjunction though the card says "N Watches". `:388-393` footer claims "CCSDS Standard Space-Ground Telemetry Transport Protocol" for a static demo snapshot — marketing-ish but already qualified by the "Static demo dataset" line.

### src/web/src/components/fleet/fleetSelectors.ts (114 lines) [tracked]
- Purpose: React-free pure selectors for the fleet view — twin resolution by ID, fault predicate, integrity mean with divide-by-zero guard, pass/conjunction selectors, filter predicates.
- Key exports/symbols: `FleetStatus`, `ConjunctionRisk`, `FleetSatellite`, `FLEET_FILTERS=['ALL','NOMINAL','ALERT']`, `FleetFilter`, `resolveTwinModel(id)`, `isFaulted`, `fleetIntegrityPct` (null on empty/all-non-finite), `activePasses` (`nextPassInMin === 0`), `conjunctionAlerts` (`!== 'LOW'`), `matchesFilter` (NOMINAL includes Eclipse; ALERT anomaly OR alarm; NOT a partition), `filterFleet`.
- Contracts/invariants: every function pinned by `fleetSelectors.test.ts`; `resolveTwinModel` case-sensitive exact match, no index fallback, prefix ids rejected; `fleetIntegrityPct([]) === null`, single 0 → 0, mean 58.333; NOMINAL/ALERT overlap pinned deliberately.
- Cross-refs: `sim/spacecraftModels.SPACECRAFT_MODELS`, `types/satellite`.
- Observations: none — clean pure module.

### src/web/src/components/fleet/ConstellationFleetView.test.tsx (171 lines) [modified]
- Purpose: rendered fleet view contract — status-badge mapping, fallback values, watch pluralisation, future-pass label direction, dark theme/responsive/focus rings.
- Key exports/symbols: `sampleSat(over)`; no describes (flat top-level `it`s inside one describe `ConstellationFleetView — telemetry status mapping and fallback states`).
- Contracts/invariants: Safe Mode not green; Eclipse crew token; undefined fields → `UNKNOWN` badge + `—`; "2 Watches:"; `In 14m` and not `In -14`; `IN PASS NOW` at 0; forbidden light classes; filter button `aria-pressed="true"` + primary class; summary grid class present.
- Cross-refs: `ConstellationFleetView`, `FleetSatellite`.
- Observations: `:108-117` the NEXTPASS-LABEL doc-comment cites `ConstellationFleetView.tsx:364` — the actual pass cell is at `:344`; stale line number.

### src/web/src/components/fleet/ConstellationFleetView.nan.test.tsx (145 lines) [tracked]
- Purpose: NaN/no-data cell contract — a non-finite channel renders `—`, never a literal "NaN".
- Key exports/symbols: `nanSat(over)`; describe `ConstellationFleetView — a NaN channel renders "—", never a literal "NaN"`.
- Contracts/invariants: fully-NaN row → no "NaN" anywhere, `—` present; NaN health em-dash + neutral tone while finite 45% → `text-mcc-critical`; NaN `nextPassInMin` → no "In NaN"; NaN miss distance → no "NaNkm"; NaN altitude → `Alt: —km`, finite 512.7 → `Alt: 512.7km` (W5).
- Cross-refs: `ConstellationFleetView`, `FleetSatellite`.
- Observations: none.

### src/web/src/components/fleet/fleetSelectors.test.ts (192 lines) [tracked]
- Purpose: pure selector suite — ID binding, integrity guards, filter semantics incl. the non-partition note.
- Key exports/symbols: `base(over)`; four describes: `resolveTwinModel binds by ID, never by index`, `fleetIntegrityPct guards division by zero`, `filterFleet reaches the empty-result branch`, `isFaulted / activePasses / conjunctionAlerts`.
- Contracts/invariants: as listed in `fleetSelectors.ts`.
- Cross-refs: `fleetSelectors`, `SPACECRAFT_MODELS`.
- Observations: `:8` header references a misnamed test in `w59SmallFolders.test.tsx` — historical, that file may no longer exist here but the note is harmless.

---

### src/web/src/components/firstDrill/FirstDrillHint.tsx (71 lines) [tracked]
- Purpose: plain-language coach-mark for the first sample drill — "This is the injected fault", watch for the telemetry change, then open the alarm and work the checklist; console-gated so it never renders over the landing/adopt front door.
- Key exports/symbols: `FirstDrillHint` (`visible`, `onDismiss`), `FirstDrillHintProps`; section `aria-label="First-drill hint"` with `data-testid="first-drill-hint"`; dismiss button `aria-label="Dismiss first-drill hint"`.
- Contracts/invariants (header contract): CONTROLLED props — App owns `visible` (`isConsoleView(viewMode) && Boolean(activeScenario) && !dismissed`; truthiness alone would show it on landing because activeScenario defaults to the library's first scenario); the component also hides itself after a dismiss click so direct mounts (tests, previews) behave the same without a parent re-render; dismissal state lives here and in App only — never in twinStore, no persistence key invented (a reload may re-show it: honest session-scoped behaviour); copy carries NO numeric thresholds (the numbers live in the 01_ADCS-RW-001.yaml pack and would silently go stale here).
- Cross-refs: App visibility seam; pinned by `FirstDrillHint.test.tsx`.
- Observations: none.

### src/web/src/components/firstDrill/FirstDrillHint.test.tsx (114 lines) [tracked]
- Purpose: drill-entry + hint behaviour — one "Run a sample drill" action loads SCN-ADCS-01; the hint renders plain-language guidance naming the next action and dismisses honestly.
- Key exports/symbols: renders the real `LandingView` read-only for the entry contract plus `FirstDrillHint` directly; describes `drill entry loads SCN-ADCS-01 with fault injectable by one action`, `FirstDrillHint`.
- Contracts/invariants: the click calls `onStartSampleDrill` exactly once with `objectContaining({id: 'SCN-ADCS-01'})` (non-vacuous: landing corpus >200 chars asserted first and not-called before the click); SCN-ADCS-01 exists in SCENARIO_LIBRARY with code `ADCS-RW-001` and `resolveScenarioFault` returns no problem; hint names the checklist/alarm as the next action; dismiss click → `onDismiss` called and guidance gone; `visible=false` renders nothing (every "gone" paired with a "was present" control).
- Cross-refs: `landing/LandingView`, `scenarios/scenarioLibrary`, `scenarios/faultRouting`.
- Observations: asserted copy is written out as literal fixtures so a component copy change goes red here — deliberate duplication, per house test style.

---

### src/web/src/components/fod/FlightOpsRulebookModal.tsx (245 lines) [modified]
- Purpose: the FOD flight-operations rulebook — nine malfunction decision rules (ADCS/EPS/PROP/THERMAL/COMMS) with trigger conditions, FDIR actions and consequences, filterable by subsystem and searchable by title/ID/trigger.
- Key exports/symbols: `FlightOpsRulebookModal` (`onClose`). Internal `rules` array (FOD-ADCS-01/02, EPS-01/02, PROP-01, THERMAL-01/02, COMMS-01/02); `EPS_CELL = FOD_THRESHOLDS.eps.batteryCell`. Testids: `rulebook-provenance`, `rulebook-subtitle`, `rulebook-card`, `rulebook-disclaimer`, `rulebook-validation`. Filter group `aria-label="Filter by subsystem"` with `aria-label="Filter by <SUBSYS> subsystem"` + `aria-pressed`; search `aria-label="Search malfunction rules by title, ID, or trigger"`; close `aria-label="Close flight operations rulebook"`.
- Contracts/invariants (pinned in `.test.tsx` and `.w68.test.tsx`):
  - K4-21: EPS-01 trigger prose must match `T_cell > N°C AND V_cell < NV` with N from `FOD_THRESHOLDS.eps.batteryCell.emergencyTempC` and V from `.emergencyVoltageV`, and the printed values must satisfy `isFodBatteryEmergency` (hot+healthy → false; both → true).
  - W68: ADCS-01 prose uses `FOD_THRESHOLDS.adcs.rwCurrent.warningAmps` (0.55) and `.warningConsecutiveFrames` (3), explicitly NOT `ADCS_FAULT_TRIP_CURRENT_AMPS` (0.60); cross-checked against `isFodAdcsWarning`. EPS-02 uses `FOD_THRESHOLDS.eps.bus.criticalV`/`.persistenceSec`; PROP-01 uses `FOD_THRESHOLDS.propulsion.tankPressure.warningBar`/`.nominalMinBar`/`.nominalMaxBar`; cross-checked against `isFodPropulsionWarning`.
  - K4-14: provenance text "Training scenario pack"; subtitle "authored for this console"; no `official|standard|certified` in the badge; NASA/ISRO/ECSS may appear only in a leaf text node that also contains "not"; disclaimer matches `/not a certified/`; validation line matches `/machine-checked against the digital twin/` and never `compliant|compliance`.
  - Behaviour: EPS filter leaves only FOD-EPS-01 (and EPS-02); search `P_tank` matches PROP-01 only; empty state "No rules match the selected subsystem" + zero cards; close handler fires; dark-palette class negatives; ALL filter `aria-pressed="true"` + `od-control-primary` + `focus-visible:ring-mcc-accent`; trigger/action grid `.grid-cols-1.md:grid-cols-2`.
- Cross-refs: `@shared/fodThresholds` (FOD_THRESHOLDS + predicates), linted by `tests/unit/rulebookCommands.test.ts` and `scenarioThresholdConsistency.test.ts` per comments.
- Observations: `:186` in the suite says the close button "carries no accessible name (icon-only)" — the component now has `aria-label` at `:150`; comment stale but the structural locator still resolves the header button first. `:93` THERMAL-01 trigger prose ("T_payload > 45°C … beta angle < 20°") is still hard-coded, unlike the other rules' single-sourced thresholds — the W68 wave covered ADCS/EPS/PROP but not THERMAL/COMMS. `:104` THERMAL-02 references `TELEMETRY_QUERY_ADCS_SUBSYSTEM subsystem=EPS` — a read-only query against the ADCS-named command. `:103` claims "Lithium-plating … permanently reducing capacity" (plausible copy, unverified). `:29-125` the `rules` array is rebuilt on every render — small, acceptable.

### src/web/src/components/fod/FlightOpsRulebookModal.test.tsx (212 lines) [tracked]
- Purpose: K4-21 battery runaway threshold, K4-14 provenance honesty, and first behavioural coverage (filter/search/empty/close/palette).
- Key exports/symbols: `cardOf()`, `triggerOf()`, `renderedCardCount()`; describes `K4-21 · FOD-EPS-01 battery-cell runaway threshold`, `K4-14 · rulebook provenance copy`, `Rulebook behaviour (first coverage for an untested modal)`.
- Contracts/invariants: as in the component entry; the provenance test scans all leaf elements for `NASA|ISRO|ECSS` without a "not".
- Cross-refs: `@shared/fodThresholds`, `FlightOpsRulebookModal`.
- Observations: `:185-189` the close-button locator `container.querySelector('header button, div button')` would match any button if the header order changed; relies on close being first. Zero jest-dom matchers per house rule.

### src/web/src/components/fod/FlightOpsRulebookModal.w68.test.tsx (121 lines) [tracked]
- Purpose: W68 pin — ADCS-01, EPS-02 and PROP-01 thresholds rendered from shared FOD constants; drift guard with non-tautological cross-checks.
- Key exports/symbols: `cardOf()`, `triggerOf()`; describes `W68 · FOD-ADCS-01 …`, `W68 · FOD-EPS-02 …`, `W68 · FOD-PROP-01 …`.
- Contracts/invariants: `I_motor > 0.55 A for > 3 consecutive telemetry frames`, and `0.55 !== ADCS_FAULT_TRIP_CURRENT_AMPS`; `V_bus < 24.5V for > 1.5 seconds`; `P_tank > 21.0 Bar (Nominal operating envelope: 14.0 - 18.0 Bar)`; boundary checks via `isFodAdcsWarning`/`isFodPropulsionWarning`. Header openly notes the values are byte-identical today so the suite is a drift guard, not a red-on-revert flip.
- Cross-refs: `@shared/fodThresholds`, `FlightOpsRulebookModal`.
- Observations: none beyond the honest note about byte-identity.

---

### src/web/src/components/instructor/InstructorControlPanel.tsx (334 lines) [modified]
- Purpose: the instructor injection deck — pick a curated FDIR scenario, set a severity slider, and hand-inject any supported twin fault; also opens the YAML authoring studio and resets the sim.
- Key exports/symbols: `InstructorControlPanel` (`scenarios`, `activeScenario`, `onSelectScenario`, `onInjectManualFault`, `onClearAllFaults`, `onOpenAuthoringStudio?`). Constants `EPS_CELL`, `RW2_FRICTION`/`rw2FrictionCeiling`/`rw2FrictionSaturationSec`, `INTENSITY_MIN/MAX/STEP`. Region `aria-label="Instructor Injection Deck"`; scenario buttons `aria-pressed` + `aria-label="Select scenario <code>: <title>"`; slider `<label htmlFor="fault-intensity">Severity:</label>` + `<output htmlFor>`; reset `aria-label="Reset nominal telemetry and clear all faults"`; authoring `aria-label="Author YAML in scenario authoring studio"`. Seven injection buttons (RW2, BATTERY_CELL2, STAR_TRACKER, PROPULSION, COMMS, POWER_RAIL, SENSOR_RAIL), each wrapped in `admitsFault(...)`.
- Contracts/invariants (pinned in `InstructorControlPanel.test.tsx`):
  - NEW-FOD-ICP: EPS caption renders `Triggers battery short >{EPS_CELL.emergencyTempC}°C`; parsing that number must reproduce `isFodBatteryEmergency` boundary semantics; no `55 °C` anywhere.
  - G2: a manual-injection control exists for EVERY `SUPPORTED_FAULT_TYPES` entry (the test clicks every button and records forwarded fault strings); with an active profile only admitted faults show, with none all seven show.
  - ICP-FRICTION: ADCS caption `Ramps bearing friction to {max} (saturates ~{round((max−baseline)/ratePerSec)}s)` — must equal `FOD_THRESHOLDS.adcs.rw2Friction.max` (0.085) and the recomputed saturation time.
  - NEW-ICP-LITERALS: severity caption is exactly `0.2×–2.0×` (U+00D7, U+2013), derived from the slider's own min/max/step with one decimal; the forwarded intensity is the slider value verbatim (0.2 forwards 0.2, not 1.0).
  - FEAT-1: no payload-overcurrent button (the engine has no handler); no control that changes no physics.
  - A11y: region landmark; scenario buttons `type="button"` + `aria-pressed`; renders with undefined `activeScenario` or `scenarios` (counts as 0).
- Cross-refs: `@shared/fodThresholds`, `data/channelResolver.getActiveFaultSelection`, `types/satellite.FDIRScenario`, `@shared/faultNames` (indirectly through tests). Memo'd parent usage in the layout (imported by `adoptionSectionRouting.test.tsx` mock).
- Observations: JSX indentation is broken inside the grid (the `admitsFault(...)` blocks at `:207-323` are mis-indented by two spaces), but it compiles. `:304` POWER_RAIL copy says "below its 24 V redline" while `FOD_THRESHOLDS.eps.bus.criticalV` is 24.5 V in the rulebook — a second, hard-coded copy of a threshold this file otherwise single-sources. `:6` imports `Zap` despite the FEAT-1 comment saying Zap was removed — it is now reused by the POWER_RAIL button, so the header comment is confusing but not wrong. `:42-44` saturation seconds computed at intensity 1.0 and labelled "~Ns" — honest.

### src/web/src/components/instructor/InstructorControlPanel.test.tsx (517 lines) [modified]
- Purpose: first full spec for the deck — FOD gate copy, all-fault injectability, profile discoverability, severity caption byte-pinning, ADCS friction ceiling, a11y/resilience.
- Key exports/symbols: `scenario(overrides)`, `renderDeck()`, `advertisedTempC()`, `renderSeverityRow()`, `adcsCaption()`, `TIMES`/`EN_DASH` codepoint constants; describes `NEW-FOD-ICP · EPS injection button…`, `InstructorControlPanel · ordinary deck behaviour`, `NEW-ICP-LITERALS · severity caption…`, `ICP-FRICTION · ADCS caption…`, `InstructorControlPanel · accessibility and resilience`.
- Contracts/invariants: as in the component entry; plus the profile fixture `compileSpacecraftProfile({faults:{enabled:['SENSOR_RAIL_DROPOUT']}})` must compile (else the test throws a named diagnostic) and the deck then offers exactly that one fault.
- Cross-refs: `@shared/fodThresholds`, `data/channelResolver.setActiveProfile`, `data/spacecraftProfile.compileSpacecraftProfile`, `@shared/faultNames.SUPPORTED_FAULT_TYPES`.
- Observations: `:119` `await import('@shared/faultNames')` inside an `it` (dynamic import for isolation) — fine. The all-faults test clicks EVERY button including Reset/scenario/authoring, relying on `onInjectManualFault` never being called by them; if a future button also calls `onInjectManualFault` with a non-fault string the set could be polluted — considered acceptable here.

---

### src/web/src/components/landing/LandingView.tsx (225 lines) [modified]
- Purpose: the public front door — hero ("Rehearse satellite faults before launch."), embedded `SpacecraftFilm`, an interactive `FaultRehearsalPreview` section (`#rehearsal`), an evidence/flow section, the untracked `PilotSection`, an orbital-archive section with two NASA clips, and a footer.
- Key exports/symbols: `LandingView` (`onOpenConsole`, `onStartSampleDrill`, `onOpenAdoption`, `onOpenPricing`, `onOpenFmeca`), default export. Internal `LandingArchive` (both video cards), `prefersReducedMotion()`. testids: `landing-view`, `landing-clip-act1`, `landing-clip-act2`, `landing-act2-toggle`. Copy: "Scope a pilot" link to `#pilot` (`LANDING_PILOT_HASH`), "Open the console", hero CTA "Run a sample drill" (bundled `SCN-ADCS-01`).
- Contracts/invariants (pinned in `LandingView.test.tsx` + `LandingViewActTwoLazy.src.test.tsx`):
  - Counts are COMPUTED: `one of ${SUPPORTED_FAULT_TYPES.length} modelled fault types` and `one of ${SCENARIO_LIBRARY.length} bundled scenarios`; a mocked-length test proves no 7/10 literals.
  - NASA credited visibly for both clips (literal credit strings + exported constants); archive disclaimer contains "illustrate the class of problem", "not a recording of OrbitDeck", "not a recording of these missions using it", and is not `hidden`/`sr-only`/`aria-hidden`.
  - Copy carries NO `$` and NO `%` anywhere (measured against >200 chars).
  - RS256 claim conditional: text must match `/RS256-signed when a key pair is configured/i`, must not say "RS256 verifiable".
  - Each door callback fires exactly once; "Run a sample drill" calls `onStartSampleDrill` with `{id:'SCN-ADCS-01'}`; pilot CTA href === `#<pilot section id>`.
  - Act 1 (Dellingr): NO `src`, no `<source>`, no autoplay until "Play NASA footage" pressed; second press clears src; always no autoplay.
  - Act 2 (Orion): autoplay only when reducedMotion=false and not operator-paused; `preload="none"`, muted, loop, poster; I5 — no `<source>` until IntersectionObserver reports ≥10% visibility (or an explicit Play press, or no IO API → eager), latch stays loaded; reduced motion disables autoplay but src still sets on intersect; I6 — under reduced motion the toggle reads `Play background footage` (aria-label) and pressing it PLAYS.
  - Pilot email: `VITE_PILOT_CONTACT_EMAIL` must be a single valid mailbox; invalid/unset → "No pilot contact is configured on this deployment." and no email link; valid → `mailto:` draft with `subject` + `body` params and no coverage-note content.
- Cross-refs: `@shared/faultNames`, `scenarios/scenarioLibrary`, `./landingMedia`, `./FaultRehearsalPreview`, `./PilotSection`, `./SpacecraftFilm`, `./viewRouting.LANDING_PILOT_HASH`.
- Observations: `:31` only handles `#rehearsal` on mount; `PilotSection` separately handles `#pilot`. `:120` act 2 `actTwoSourceReady` initialized `typeof IntersectionObserver === 'undefined'` — fine. `:184` act1 `aria-label` names "Dellingr CubeSat deployment", act2 "Orion Mission Evaluation Room" — test doesn't pin those strings. `:52` "Open the console" is a plain text-link button, not an anchor, so the URL is not deep-linkable (App wires it). Landing header/footer contain no `<nav>`/skip links beyond `#main-content` on `<main>`.

### src/web/src/components/landing/landingMedia.ts (26 lines) [modified]
- Purpose: the two NASA public-domain media descriptors (src/poster/credit) split out for `react/only-export-components`.
- Key exports/symbols: `ACT_ONE_MEDIA` (GSFC Dellingr deployment, 2017, `~medium.mp4`, poster `brief/archive-dellingr.jpg`), `ACT_TWO_MEDIA` (JSC Orion MER B-roll 2025, poster `brief/archive-orion.jpg`), type `NasaMedia`.
- Contracts/invariants: credit strings are pinned verbatim in `LandingView.test.tsx`; posters resolved from `import.meta.env.BASE_URL + brief/`.
- Cross-refs: `LandingView.tsx`, `LandingViewActTwoLazy.src.test.tsx`, local `public/brief/` assets.
- Observations: `:8-12` says stills are `~large.jpg` variants of the same NASA assets, kept local to avoid CDN dependence — yet the videos themselves stream from `images-assets.nasa.gov`, so video display still depends on the external CDN (only the posters are local). The comment's "Keeping them local avoids relying on an external CDN to display the archive" is only true of the stills.

### src/web/src/components/landing/viewRouting.ts (138 lines) [modified]
- Purpose: pure query-string ↔ view-mode contract for App — `resolveInitialView`, `viewParamFor`, `isConsoleView`, `shouldShowColdEntryBanner`, `AppViewMode`, `LANDING_PILOT_HASH`.
- Key exports/symbols: as above. Rules in order: explicit allowlist (`landing|groundtrack|mcc|wall|adopt`) wins; any other `?view=` → `3d`; `?perf=1` → `3d`; non-empty `?profile=` → `mcc`; otherwise `landing`; malformed → `landing`.
- Contracts/invariants (pinned in `viewRouting.test.ts`): bare `/` → landing; utm/quality-only → landing (I1 contract change); `?perf=1` → 3d; `?profile=x` → mcc, survives utm tags, loses to explicit view and perf; empty profile → landing; `?view=landing` → landing; `view=wall` without leading `?` handled; `viewParamFor('landing')===''`, every other mode writes its name; round-trip for 3d/groundtrack/mcc/wall/adopt; `isConsoleView` true only for 3d/groundtrack/mcc; `shouldShowColdEntryBanner` true only when session started at landing AND current view is a console view AND not retired; never for deep links (incl. `?profile=`) or non-console views; stays retired.
- Cross-refs: App.tsx (URL sync, cold-entry latch), `modalRegistry`/`ColdEntryBanner` (per header comments), `viewRouting` unit suite.
- Observations: none — pure and well pinned.

### src/web/src/components/landing/PilotSection.tsx (85 lines) [untracked]
- Purpose: the new "Design-partner pilot" landing section — a pilot-fit pitch with "Check fault coverage" (opens FMECA), an optional configured email draft, and a three-step flow; also the anchor target `#pilot`.
- Key exports/symbols: `PilotSection` (`onOpenFmeca`, `onOpenAdoption`, `onOpenPricing`), `pilotEmailLink()` (validates `VITE_PILOT_CONTACT_EMAIL` against `/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/`, builds a `mailto:` with fixed subject/body). Section `id="pilot"`, `tabIndex=-1`, `aria-labelledby="pilot-heading"`; buttons "Check fault coverage", "How a team adopts it", "Plans & pricing"; link "Email about a pilot".
- Contracts/invariants (pinned from `LandingView.test.tsx`, which renders the whole page): invalid/unset/whitespace email → "No pilot contact is configured…" and no email link; valid ` pilot+lab@example.invalid ` → `mailto:` whose pathname is the trimmed mailbox, query keys exactly `['subject','body']`, body contains the call line and NOT `POWER_RAIL_FAILURE`; `#pilot` anchor scrolls on mount when hash matches `LANDING_PILOT_HASH`; copy "the coverage checker does not upload them".
- Cross-refs: `./viewRouting.LANDING_PILOT_HASH`, `lucide-react`.
- Observations: `:39` `className="... focus-visible:-outline-offset-2"` — `-outline-offset-2` without an `outline-*` utility; likely a visual no-op. `:18` `mailto:` string manually composed — no `encodeURIComponent` for the address itself (validated regex disallows most URL-unsafe chars; `+` is fine in mailto pathname). Section states "Simulation only. No live spacecraft connection or flight qualification." — good honesty copy.

### src/web/src/components/landing/SpacecraftFilm.tsx (171 lines) [modified]
- Purpose: the hero's decorative spacecraft film — a local 9-second loop (`brief/spacecraft-orbit.mp4`, webp poster + legacy still fallback) that autoplays only when visible, motion is allowed and Save-Data is off, with a Play/Pause control and an "unavailable" status.
- Key exports/symbols: `SpacecraftFilm`. testid `spacecraft-film`; control `aria-controls={filmId}` with visible "Play animation"/"Pause animation"; status "Preview unavailable — the animation could not load" (`role="status"`); poster `<img>` `fetchPriority="high"`, empty alt, width 1200/height 800, on error falls back to `spacecraft-plate.webp`; video `muted loop playsInline preload="none" aria-hidden="true"` with `data-has-frame`.
- Contracts/invariants: pinned in `SpacecraftFilm.test.tsx` (below) for the failure-honesty paths only — fatal `play()` rejection and `<video>` `error` latch unavailable and drop the control; transient `NotAllowedError`/`AbortError` rejections stay retryable; the happy-path label follows the element's real `play`/`pause`/`ended` events. Still unpinned: the autoplay gate itself (`posterReady && intent==='auto' && !unavailable`, IntersectionObserver threshold 0.1, `document.hidden`, `prefers-reduced-motion`, `navigator.connection.saveData`) — the suite stubs reduced-motion precisely to suppress autoplay (see its entry below); `LandingView.test.tsx` still never queries `spacecraft-film`. Unmount pauses and bumps `playAttempt` so a late rejection cannot setIntent (no suite pins the unmount path).
- Cross-refs: `public/brief/` assets (reader 23 owns public assets); `lucide-react`.
- Observations: partly tested since the original snapshot — the colocated `SpacecraftFilm.test.tsx` (below) now pins the failure-honesty paths, but autoplay/IO/Save-Data gating and the poster fallback chain remain unpinned, so a redesign could still break reduced-motion honouring silently; no mention in `LandingView.test.tsx` (still accurate). `:11-13` paths are hardcoded `brief/spacecraft-orbit.mp4` etc., which must exist in `public/brief/`. `:64-87` `play()` sets `video.src = FILM` only when no `src`; on `onError` the video is marked unavailable but the poster `<img>` remains visible — acceptable. `:167` "9-second loop" caption is a hardcoded claim about the asset's duration — drifts if the file is replaced.

### src/web/src/components/landing/SpacecraftFilm.test.tsx (197 lines) [untracked]
- Purpose: "must fail honestly" suite for the hero film — a fatal play() rejection or error event surfaces the unavailable state; transient rejections stay retryable; the happy-path label follows the element's real events.
- Key exports/symbols: `stubReducedMotion()`, `stubPlayRejects(name)`, `stubPlayResolves()`; describe `SpacecraftFilm failure honesty`.
- Contracts/invariants: NotSupportedError → "Preview unavailable" copy + status "could not load" and the live Play/Pause control is DROPPED (terminal for the instance — not merely relabelled); NotAllowedError/AbortError (it.each) → no unavailable latch, Play control retained, a later press succeeds (play called twice; the `play` event flips the label to "Pause animation"); video `error` event → unavailable + controls dropped; successful play → no unavailable state, label derives from play/pause element events (incl. the synthetic `ended` branch — inert under `loop`, unit-only pin); every negative is paired with a rendered-film/control non-vacuity control; autoplay kept out of the visitor-press cases by stubbing reduced-motion (autoplay requires `matches === false`).
- Cross-refs: `./SpacecraftFilm`; mirrors the LandingView.test.tsx house style (no jest-dom matchers, plain textContent/null assertions).
- Observations: jsdom lacks HTMLMediaElement.play()/pause() so per-test prototype stubs are required (the error-event case needs none); autoplay/IntersectionObserver/Save-Data gating itself stays unpinned — these tests stub reduced-motion precisely to suppress autoplay.

### src/web/src/components/landing/FaultRehearsalPreview.tsx (243 lines) [modified]
- Purpose: the landing's interactive drill preview — three fixed sample telemetry presets (RW-2, EPS bus, star tracker) walked through nominal → faulted → recovered via one button, plus a fixed worked AAR example below.
- Key exports/symbols: `FaultRehearsalPreview` (`onOpenConsole`), `PRESETS` (rw2/eps/st1 with points, limit labels, alarm text, step hints), `toPolyline()`, tab keyboard handler. testid `landing-interactive-preview` with `data-phase`. Full WAI-ARIA tabs: `role="tablist"` `aria-label="Interactive fault scenarios"`, each tab `role="tab"` `aria-selected` `aria-controls` roving `tabIndex`, panel `role="tabpanel"` `aria-labelledby`; SVG `role="img"` labelled "<channel> waveform showing <phase> state"; status `role="status"`.
- Contracts/invariants (pinned in `FaultRehearsalPreview.test.tsx`): starts nominal with `0.19 A`/NOMINAL; Inject → `0.84 A`/CRITICAL, focus moves to the Recover button; switching to another tab mid-fault preserves fault state for RW2 when returning; Recover → `0.18 A`/RECOVERED; Reset restores nominal, focus moves to Inject; "Launch full console" fires `onOpenConsole`; no `$`/`%`/"run live"/"uplink recovery" text. Each preset resets to nominal when selected (EPS `28.1 V` → `22.9 V` → `27.8 V`; ST1 `7 stars`). Worked example region "Worked example: reaction-wheel after-action report" states "Not a result of this walkthrough" and renders `71 / 100`… actually from `SAMPLE_AAR_RECORD`, pinned to differ from the walkthrough; N5 pins score/duration from the record (mocked 64/512) and "vs expert 95 s (planning estimate)".
- Cross-refs: `data/sampleAarRecord.SAMPLE_AAR_RECORD`, `aar/aarEvaluatorObservations.baselineQualifier`.
- Observations: `:33` preset code `ADCS-RW-001` matches a real curated scenario id but the preset traces are synthetic — the header says "not a console run", fine. `:193` `<circle cx="318" cy={pts[pts.length - 1]} ...>` plots the last point at the right edge — decorative. `:195` axis label shows "T+00:00"…"T+00:{durationS}" — `durationS` 44/38/31 renders as e.g. "T+00:44" — a seconds value in the seconds slot; for >59 s it would be malformed (all are <60). `:129` stroke colour uses `--color-mcc-*` CSS vars defined elsewhere.

### src/web/src/components/landing/LandingView.test.tsx (495 lines) [modified]
- Purpose: the landing front-door contract suite — computed counts, credits/disclaimer, no-$/%, door callbacks, pilot anchor/email config, RS256 honesty, act-1/act-2 media loading and autoplay/reduced-motion/lazy-viewport pins.
- Key exports/symbols: `renderLanding(overrides)`, `stubMatchMedia()`, `stubMediaPlayback()`, `stubIntersectionObserver()`; one describe `LandingView`.
- Contracts/invariants: as listed under LandingView above; also a mocked-length test with `vi.doMock('@shared/faultNames')`/`scenarioLibrary` proving counts follow imports.
- Cross-refs: `LandingView`, `landingMedia`, `@shared/faultNames`, `scenarios/scenarioLibrary`.
- Observations: `:256-264` the `it.each` env-var test values include an email with `?cc=` and newline — `vi.stubEnv` + component regex rejection; good negative coverage. `:461-494` I6 reduced-motion truth test relies on real media event stubs.

### src/web/src/components/landing/FaultRehearsalPreview.test.tsx (171 lines) [modified]
- Purpose: preview suite — nominal/faulted/recovered walkthrough, per-preset reset, full WAI-ARIA tabs pattern (I9), worked-example data honesty (N5).
- Key exports/symbols: describes `FaultRehearsalPreview`; uses `within(getByRole('tabpanel'))`, `vi.doMock('../../data/sampleAarRecord')`.
- Contracts/invariants: focus preservation across button swaps; tab arrow navigation wraps; `aria-controls`/`aria-labelledby` wiring; worked example uses the imported record (64/512 vs 71 real); baseline qualifier.
- Cross-refs: `FaultRehearsalPreview`, `types/satellite.AARRecord`.
- Observations: `:56-59` asserts "71 / 100" from the real `sampleAarRecord` — a fixture value hardcoded in the test (must update with the record).

### src/web/src/components/landing/viewRouting.test.ts (208 lines) [tracked]
- Purpose: pure unit suite for the view-routing contract.
- Key exports/symbols: describes `resolveInitialView`, `viewParamFor — the URL-shaping half of the round-trip`, `isConsoleView`, `shouldShowColdEntryBanner`.
- Contracts/invariants: as listed in `viewRouting.ts`.
- Cross-refs: `./viewRouting`.
- Observations: none.

### src/web/src/components/landing/LandingViewActTwoLazy.src.test.tsx (171 lines) [modified]
- Purpose: FRONTEND-I5 pin — act 2 must not fetch its ~17 MB B-roll until near the viewport; reduced-motion keeps autoplay off but still sets the source on intersect.
- Key exports/symbols: `installIntersectionObserver()`, `actTwoClip()`, `stubMatchMedia()`, `renderLanding()`; describe `FRONTEND-I5 — act 2 fetches its video only near the viewport`.
- Contracts/invariants: no `src`/`<source>`/`currentSrc` before intersect; on intersect source set + autoplay when motion allowed; reduced motion → source set, autoplay false; no IO → eager src.
- Cross-refs: `LandingView`, `landingMedia`.
- Observations: none.

---

### src/web/src/components/live/RealDataStreamingModal.tsx (890 lines) [modified]
- Purpose: the source monitor — one modal that shows live external observations (NOAA SWPC Kp/X-ray/solar wind/F10.7, CelesTrak fleet TLEs), the OPS-SAT archive replay inspector, ESA-ADB Mission-1 replay with ground-truth labels and a measured modelling-gap panel, a public data catalogue table, and dataset-presence/installation states.
- Key exports/symbols: `RealDataStreamingModal` (`onClose`). Internal pure helpers: `coveragePct()`, `liveHeaderBadge()` (four honest badge states + stale arm), `esaIngestState()` (`awaiting-first-frame|no-rows|request-failed|frame-received`), `ESA_INGEST_STATUS`, `esaStreamTint()`, `esaSyncTimestamp()`, `formatFeedFailure()`, `appendUniqueDiagnostic()`, `sameEsaFrame`/`sameAdbFrame`; components `EsaFrameCard`, `AdbCard`, `StreamCards`. Poll cadences `OPSSAT_POLL_MS=500` (self-scheduling timeout), `ESA_ADB_POLL_MS=700`, `STREAM_POLL_MS=30000`. Close label `Close real-time telemetry feeds`.
- Contracts/invariants (pinned in `.test.tsx`, `.w59.test.tsx`, `opssatDoiConvention.test.ts`):
  - K4-16: status derives from the service's in-band sentinels (`NODATA`/`ERROR`), never from `esaFeed` nullness; sentinel ticks must not count as frames, print a sync time, or show `Engineering Value: 0.000000`/`Nominal (0)`; a real frame still goes green (anti-false-negative).
  - K4-47: every request fault recorded per source in `feedDiagnostics` and rendered in a persistent `role="alert"` list; a null ESA-ADB catalog is reported AND the ESA-ADB section stays visible as "Dataset not installed on this deployment"; a rejected poll and a rejected mount probe both surface; `Connecting...` bounded by the mount metadata request.
  - W59: OPS-SAT/ADB polls self-schedule (max ONE outstanding request; re-arm after settle; zero timers after unmount); state writes guarded by `mounted`; header badge must not say "Live External Ingest Active" once `streamError` is set (must say "Ingest Stale"), must recover on success, must say "Connecting to Backend…" while the first poll is in flight, and must not hang on Connecting when the poll throws; OPS-SAT cache staleness (`opssatCacheIsFresh()`) takes the "Ingest Stale — last poll failed" arm.
  - Measured-zero honesty: Telemanom `totalChannels`/`totalAnomalySequences` of 0 print `0` (never `—`), `spacecrafts: []` prints `— (none reported)` (never a fabricated "SMAP, MSL"), absent summary still prints `— (not installed)`/`—`; a zero `totalRows` prints 0.
  - Footer: no "Compliant with Creative Commons"/"Open Data Mandate"; must say "No Synthetic Interpolation".
  - D-43: nested inside shared `<Modal>` → exactly one `[role="dialog"]`; the "Public data catalog table" region lives inside it and is tab-focusable.
  - `opssatDoiConvention.test.ts`: this file and the service must cite the CONCEPT DOI `10.5281/zenodo.12588358` and never the version DOI `10.5281/zenodo.15108715` in executable text (comments may record it).
- Cross-refs: `services/liveTelemetryService` (`liveTelemetryService.*`, `probeDatasetPresence`, `DatasetPresence`, `EsaAdbCatalog`, `EsaAdbTaxonomy`, `LiveStreamData`, `FleetTle`), `@shared/faultNames.SUPPORTED_FAULT_TYPES`, layout/Modal (test only).
- Observations: `:232` OPS-SAT DOI hardcoded in prose; `:264` ESA-ADB DOI hardcoded — both pinned by the DOI suite. `:185` `formatFeedFailure` prints raw error messages into an operator alert. `:390` StreamCards `value ?? '—'` — a `0` Kp/0 solar wind (legitimate values) would display; fine. `:378-382` F10.7/Kp nulls show `—`. `:629` `opssatCacheIsFresh()` is read during render (not state) so the badge does not re-evaluate on a timer between polls — staleness only refreshes on a re-render; acceptable because polls re-render every 500 ms. `:488` error copy hardcodes "port 4000". `:885` "No Synthetic Interpolation." capitalisation odd but pinned. This component wires the FIFTH INPUT test gap explicitly documented at w59 test `:250-256` (staleness pinned only at the service level).

### src/web/src/components/live/RealDataStreamingModal.test.tsx (332 lines) [modified]
- Purpose: K4-16/K4-47 suite — sentinel ingest states, no lost request faults, ESA-ADB labels/taxonomy/not-installed states, header states.
- Key exports/symbols: `feed` hoisted mock object (all 9 service methods + `opssatCacheIsFresh`), `REAL_FRAME`, `noRowsFrame()`, `failedFrame()`, `HEALTHY_PRESENCE`, `settle()`, `tick()`, `mountAndSettle()`.
- Contracts/invariants: describes `K4-16 — the OPS-SAT status line only claims what the feed can prove`, `K4-47 — no request fault is lost…`.
- Cross-refs: `RealDataStreamingModal`, mocked `liveTelemetryService`.
- Observations: `:57` the mock's `opssatCacheIsFresh: vi.fn().mockReturnValue(true)` is a **separate** fn from `feed.opssatCacheIsFresh` — a test changing `feed.opssatCacheIsFresh` would not affect the component in this file (the w59 file wires the same fn). No test here exercises staleness, so harmless but a latent fixture trap.

### src/web/src/components/live/RealDataStreamingModal.w59.test.tsx (482 lines) [modified]
- Purpose: W59 poll-loop integrity, header-honesty states, compliance-copy removal, close a11y, measured-zero honesty, and D-43 single-dialog nesting.
- Key exports/symbols: same `feed` hoisting as sibling; `ZERO_SUMMARY`, `telemanomStrip()`; describes `W59 — the OPS-SAT/ADB poll loops never stack up requests`, `W59 — the header badge reports a dead feed…`, `W59 — the footer makes no compliance claim…`, `W59 — the close control has an accessible name`, `W59 — a MEASURED ZERO is telemetry, not an absence`.
- Contracts/invariants: as listed in the component entry; plus `vi.getTimerCount() === 0` after unmount; no React unmounted-setState warning.
- Cross-refs: `RealDataStreamingModal`, `layout/Modal`, mocked service.
- Observations: `:250-256` explicit note that OPS-SAT staleness badge cases were removed from this file because the hoisted mock can't change implementations per test — coverage delegated to `liveTelemetryService.outage.test.ts`. `:471` a top-level `it(...)` outside any describe (the D-43 nesting test) — works but breaks describe grouping.

### src/web/src/components/live/opssatDoiConvention.test.ts (102 lines) [tracked]
- Purpose: FUNC-T1 source-contract suite — the OPS-SAT concept DOI must be cited and the version DOI never executed across the modal, the service, and both fixture files.
- Key exports/symbols: `CONCEPT_DOI`, `VERSION_DOI`, `stripComments()`, `read()`, `PRODUCTION`/`FIXTURES` arrays; imports four files via `?raw`.
- Contracts/invariants: positive anchor first (concept DOI present) then negative on comment-stripped source (no version DOI); the two DOIs differ typo-guard; `read()` throws if a file is <500 bytes (a moved/empty import cannot pass vacuously).
- Cross-refs: `./RealDataStreamingModal.tsx`, `../../services/liveTelemetryService.ts`, both test fixtures via Vite `?raw`.
- Observations: `:55-56` `stripComments` regex can mis-pair `/*` inside strings — the header documents this and only applies it to the negative scan.

---

### src/web/src/components/mathworks/SimulinkModelViewerModal.tsx (358 lines) [modified]
- Purpose: a four-tab reference viewer describing the Simulink/MATLAB architecture claim — block hierarchy, bus-parameter threshold table, governing equations, and a C++ codegen tab whose "SLX Bundle" download is explicitly unavailable.
- Key exports/symbols: `SimulinkModelViewerModal` (`onClose`), `SimulinkTab`, `SIMULINK_TABS` (architecture/parameters/equations/codegen). Full ARIA tabs: `role="tablist"` `aria-label="Simulink model sections"`, tabs with `aria-selected`/`aria-controls`/roving `tabIndex` + sr-only "(tab N of 4)", panel `role="tabpanel"` `aria-labelledby`. Close `aria-label="Close Simulink architecture viewer"`. Table region `aria-label="Bus parameter thresholds table"`. Codegen button disabled, `aria-disabled`, label `SLX Bundle (unavailable — no artifact in this build)`.
- Contracts/invariants (pinned in `.test.tsx`, `.download.test.tsx`):
  - W60 (SIMU-PARAM): rendered `I_RW_motor` anomalous threshold MUST equal `THRESHOLDS.rw2Current.critAmps` (0.85 — not 0.65, not warnAmps); `T_battery_cell` nominal band = `FOD_THRESHOLDS.eps.batteryCell.nominalMinC/nominalMaxC` (15–25); anomaly tier = `emergencyTempC` and must trip `isFodBatteryWarning` one degree above while `isFodBatteryEmergency` refuses at the tier; `V_bus` = `FOD_THRESHOLDS.eps.bus.criticalV`; friction and RF rows left literal with a named physics-block cell.
  - W60 (SIMU-ROADMAP): "Roadmap (not built)" text present; "in-browser physics engine" text present; the C++ twin "has no JavaScript consumer" and runs fixed-step explicit Euler.
  - W60 (SIMU-LIFECYCLE): shared `<Modal>` wrapper yields exactly ONE named dialog; exactly one tabbable tab; ArrowRight/Home/End roving with wrap; panel labelled by selected tab; close fires once; clean unmount after roving.
  - HONEST-DL/W62: the SLX button must not claim "queued for download"/"downloaded to/in"; disabled, title "No SLX artifact is generated…", label contains "unavailable"; `window.alert` must not be used (toast path).
- Cross-refs: `@shared/fodThresholds`, `sim/physicsEngine.THRESHOLDS`, `utils/toast.showToast`, `layout/Modal` (test).
- Observations: `:328` the disabled button still carries an `onClick` toast — dead handler (disabled buttons do not dispatch clicks), harmless. `:168` claims "The C++17 twin … has no JavaScript consumer" — good honesty. `:232` friction "> 0.050 (Stall)" contradicts the same component's own note that the engine ramps to 0.085 and stalls above 0.03. `:344` code comment says "NOT ODE4/Runge-Kutta" — consistent with `:168`. `:40` "MATLAB R2024b reference" while no MATLAB artifact exists in the repo — a citation claim without a backing file.

### src/web/src/components/mathworks/SimulinkModelViewerModal.test.tsx (271 lines) [tracked]
- Purpose: W60 Simulink viewer suite — parameter-table threshold honesty, roadmap labelling, tab lifecycle/a11y.
- Key exports/symbols: `paramRow()`, `anomalyCell()`, `nominalCell()`, `openParametersTab()`; describes `W60 (SIMU-PARAM)…`, `W60 (SIMU-ROADMAP)…`, `W60 (SIMU-LIFECYCLE)…`.
- Contracts/invariants: as in the component entry.
- Cross-refs: `@shared/fodThresholds`, `sim/physicsEngine`, `layout/Modal`, `SimulinkModelViewerModal`.
- Observations: none.

### src/web/src/components/mathworks/SimulinkModelViewerModal.download.test.tsx (69 lines) [tracked]
- Purpose: SLX-download honesty spec — the button must not claim a download when nothing downloads.
- Key exports/symbols: `toastStatusText()` (unused in the current tests), describe `mathworks — "SLX Bundle (unavailable)" does not claim a download that is not backed`.
- Contracts/invariants: button is disabled (`toBeDisabled`), label matches `/SLX Bundle \(unavailable/i`, title matches `/No SLX artifact is generated/i`, and no "queued for download" text.
- Cross-refs: `SimulinkModelViewerModal`.
- Observations: `:50` uses `toBeDisabled()` — a jest-dom matcher this cell's suites otherwise forbid (no `jest-dom` setup evidence needed since it apparently resolves). `:52` `const text = '';` then two negative `expect` calls on the empty string — both are **vacuous** (an empty string can never contain those substrings); the discriminating assertions are the disabled check and the label/title. `:35-41` `toastStatusText()` is dead code in this file.

---

### src/web/src/components/ml/MLAnomalyMonitorModal.tsx (837 lines) [modified]
- Purpose: the ML anomaly monitor — a 400 ms inference loop over three subsystem vectors (ADCS / EPS / THERMAL) against the ONNX IsolationForest worker (z-score fallback), with a monitor tab (verdict cards, threshold slider, model catalogue, federated local-training panel, mission-room round panel) and an Evaluation Evidence tab (per-subsystem operating points + per-channel metrics from shipped metadata).
- Key exports/symbols: `MLAnomalyMonitorModal` (`state`, `ringBufferRef`, `onClose`). Internal: `verdictFor`/`scoreTextFor`/`barWidthFor`/`confidenceFor` (NAN-3 absent-reading helpers), `totalTrainingSamples`, `baselineLabelFor`, `onnxOperatingPoints`, `evaluationDates`/`evaluationDays`/`sharedEvaluationDate` (via `models/ml/mlMetadataHonesty.distinctEvaluationDates`), `engineBadge`, handlers `handleFederatedTrain`, `handleRoundContribute`, `handleRoundClose`. Badges: `aria-label="Anomaly monitor views"` group with `aria-pressed`; engine badge `role="status"`; threshold `<label htmlFor="ml-anomaly-threshold">` + `<output htmlFor>`; close `aria-label="Close NASA ML anomaly monitor"` (error state: `… (error state)`).
- Contracts/invariants (pinned in `MLAnomalyMonitorModal.test.tsx`):
  - K4-17: per-row "RETRAINED ON REAL DATA · <date>" only when that model's own `evaluation.computedAt` exists; otherwise "UNVERIFIED" even if top-level `metadata.retrainedOn` is present.
  - K4-18: the federated training window ring is `TelemetryRingBuffer(cap≤200, 32)` — capacity first, channel width 32 second; channel 31 survives the copy; window reports its own count.
  - K4-46: the 400 ms tick reads `stateRef` mirrored in a `useLayoutEffect` (no deps); interval MUST NOT depend on `state` (parent renders at 10 Hz); tick skipped entirely when `solarArrays[0]` absent.
  - ENH-08: threshold slider drives `mlAnomalyDetectorService.setFallbackThreshold`; score colour follows `anomalyScore >= anomalyThreshold` in z-score mode while the verdict badge follows `isAnomaly` — they move independently; slider min 0.3/max 0.8/step 0.05; initial value from `getEffectiveFallbackThreshold('ADCS')`.
  - NAN-3: absent result renders `NOT EVALUATED` badge, `—` score/confidence, an EMPTY bar track with no fill child — never "NOMINAL"/"0.0%"/a green 0 % bar; paired positive control requires the fill to reappear at exactly 50 % for a 0.5 score.
  - W59 ML-LABEL-1: `FEDERATED_PRIVACY_DISCLAIMER` and `FEDERATED_ROUND_DISCLAIMER` must be RENDERED verbatim ("Privacy label: …"), no compliance words (gdpr/hipaa/ccpa/ISO N/certified/compliant) anywhere; with no room, "Not in a mission room" and NO contribute/close buttons.
  - W59 ML-EVAL-2: Evaluation tab renders subsystem-level `labeledEventsDetected/labeledEvents` (counts) and per-channel `labeledEventsDetected / labeledEvents.length` (windows, e.g. `G-7:3/3`); every per-channel ratio internally consistent, channel sections `<details>` open on summary click.
  - W60 ML-DATE-SPREAD: when models were evaluated on different days the caption names ALL dates and says "N different dates (…) — each row's date is its own"; never "Computed <ADCS date> against the test split" for a mixed table; uniform dates → single-date caption.
  - D-43: nested in shared `<Modal>` → exactly one dialog and the close button lives inside it.
- Cross-refs: `services/mlAnomalyDetectorService` (`mlAnomalyDetectorService`, `getTrainedChannelId`, `MLInferenceResult`), `services/federatedLearningService` (`federatedLearningService`, `FederatedAuthError`, `FEDERATED_PRIVACY_DISCLAIMER`, `FEDERATED_ROUND_DISCLAIMER`, `RoundError`), `services/socketService.getJoinedRoomId`, `utils/telemetryRingBuffer`, `data/mlTrainedModelsMetadata.json`, `src/models/ml/mlMetadataHonesty`, `../ErrorBoundary`.
- Observations: `:119` `useMemo(..., [])` for `modelCatalog` reads a live service method once — if the service catalog changes after mount the table freezes (comments acknowledge the status map is intentionally re-read at 1 Hz but the catalog is not). `:394` `getModelStatuses()` is called during render — mutating source read in render, acceptable but a React-purity smell. `:426` `initInFlight` read at render. `:641` round panel says "Mission room rounds"; `:681` uses `Date.now()` inside render for "Ns ago" — the value only refreshes when something else re-renders (the 1 Hz tick stops after 4 s via `:418`), so "T+…s ago" can freeze after the first four seconds. `:548` `onnxOperatingPoints` uses `p.threshold!` non-null assertion after filtering — safe. `:738-741` rows with no `evaluation` return `null` silently. `:808` per-channel denominator `(m.labeledEvents ?? []).length` assumes array shape — pinned by ML-EVAL-2.

### src/web/src/components/ml/MLAnomalyMonitorModal.test.tsx (1085 lines) [modified]
- Purpose: the full ML monitor contract suite — K4-17/18/46, ENH-08 threshold semantics, ML-LABEL-1 disclaimer rendering, ML-EVAL-2 metadata-shape honesty, engine badge truth, NAN-3 absent-reading rendering, ML-DATE-SPREAD caption.
- Key exports/symbols: hoisted `svc`/`fed`/`room` mocks (real `RoundError`/`FederatedAuthError` subclasses in the mock), complete `BASE` SatelliteState fixture, `CATALOG`, `result()`, `fallbackStatuses()`, `batchReturning()`, `ticks` recorder, `SCORE_BY_SUBSYSTEM`, `mountModal()`, `tick()`, `subsystemCard()`, `tracksOwnedBy()`, `captionText()`, `verificationCell()`.
- Contracts/invariants: every item in the component entry; house rule ZERO jest-dom matchers; `TelemetryRingBuffer` deliberately real (K4-18 constructs it).
- Cross-refs: `MLAnomalyMonitorModal`, `layout/Modal`, `utils/telemetryRingBuffer`, `data/mlTrainedModelsMetadata.json`.
- Observations: `:278` fixture `thermalNodes` repeats `node('OBC', 24)` three times — harmless for the vectors but a sloppy fixture (duplicate ids). `:601` another top-level `it` outside a describe (the D-43 pin). `:924-958` documents a previously-vacuous `every()` assertion and replaces it with `children.length === 0` — good pattern. `:659` dynamic mid-file `import mlTrainedModelsMetadata` — module-level import hoisted anyway, fine.

### src/web/src/components/ml/eventAwareScoring.ts (609 lines) [untracked]
- Purpose: event-aware scoring for the live ML anomaly monitor (display layer only) — per-event detection, the nominal false-alarm tax, chance-normalized coverage, and precision-weighted F0.5; adapted from ESA-ADB event concepts (Kotowski et al., arXiv:2406.17826; Huet affiliation/gaming critique, arXiv:2206.13167) and explicitly NOT the organizer formula or leaderboard-comparable.
- Key exports/symbols: `AlarmSample`, `ContiguousEvent`, `WATCH_HISTORY_CAP` = 9000 (~1 h at the 400 ms beat), `groupContiguousEvents`/`groupAlarmEvents` (gapMergeTicks default 3, measured in tick numbers), `rangesOverlap`, `FAULT_SUBSYSTEMS`/`faultCoversSubsystem`, `aggregateNormalizedScore`, `effectiveEventQualityF05`/`aggregateEventQualityF05`, `EventAwareScore`, `f05Score`, `chanceCoverage`, `normalizeCoverage`, `scoreAlarmHistory(samples, {gapMergeTicks?, tickPeriodSec?})`.
- Contracts/invariants: a true event counts detected only when an alarm tick falls INSIDE it (pre-event alarming and gap-merged span-crossing earn none); false alarms are alarm events with no actually-alarmed sample inside any true event, per nominal hour, with nominalAlarmRate alongside so dense spam fused into one event cannot hide; normalized = clamp((coverage − duty)/(1 − duty)) with duty 1 defined as 0, null (absent, never 0) until a true event is observed; coverage normalization alone honestly saturates at 1 for partial spammers — hence the headline eventQualityF05 (tickPrecision × distance-shaped affiliationRecall, β=0.5), always beside its tax; a faulted-but-silent subsystem contributes effective F0.5 = 0 to the headline mean while its per-subsystem score stays null; unknown tick discontinuities split events conservatively (skipped beats deliberately fuse — compensated by disclosure, pinned).
- Cross-refs: consumed by `MLAnomalyMonitorModal` (existing verdicts + caller-supplied `faultActive` ground truth; no model changes); pinned by `eventAwareScoring.test.ts`.
- Observations: scoreAlarmHistory rescans samples per event (fine at the 9,000 cap; would need indexing if the cap grows); the header's not-ESA-ADB-comparable framing is load-bearing copy for any UI labelling of these numbers.

### src/web/src/components/ml/eventAwareScoring.test.ts (433 lines) [untracked]
- Purpose: pins the anti-spam claim — the SAME synthetic fault run (ticks 40–49) built as precise / always-alarm / sparse+dense partial spam must score the spammers worse on the honest pair, never better.
- Key exports/symbols: `run(alarmed)` builder; precise/alwaysSpam/sparseSpam/denseSpam/silent/lateOnly/preEventOnly/nominalOnlyNoFault fixtures; imports grouping, normalization and score functions + `WATCH_HISTORY_CAP`.
- Contracts/invariants: grouping (contiguous true run 40–49 as one event; gap-merge ≤3 splits beyond it; absent tick and large tick-number jump split); detection-inside (alarmed@0 / fault-only@50 / alarmed@100 → missed + two false events; span-crossing earns no credit); silent-with-fault effective F0.5 = 0 and headline (1+0)/2 = 0.50 — absent only when NO subsystem has a true event; precise = 1 detected, normalized 1, F0.5 1, zero nominal tax vs always-alarm normalized 0 / F0.5 ≈0.12 / nominal rate 1, sparse-spam normalized 1 (pinned honest limit) taxed by F0.5 + false events, dense-spam fused count hidden but nominal rate exposes it, pairwise gate that spammers never outscore precise on F0.5; late-only partial credit with positive lead; pre-event-only no credit; no-true-event figures null not 0; empty history absent not perfect; cap exactly 9,000. House rule: ZERO jest-dom matchers.
- Cross-refs: `./eventAwareScoring`.
- Observations: the honest-limit test is a deliberate tripwire — if normalized coverage alone ever separates partial spammers it goes red and the module header must be revisited.

---

### src/web/src/components/multiplayer/MultiplayerRoomModal.tsx (708 lines) [modified]
- Purpose: the two-seat multiplayer training room — choose a seat (instructor/trainee/observer), connect to the gateway with a privileged registration secret when required, create/join a room, toggle host/follow physics ownership, and inject faults / uplink commands / clear faults against the host twin.
- Key exports/symbols: `MultiplayerRoomModal` (`hostedByModal?`, `onClose`). Internal: `ROLES`, `Role`, `Phase = 'setup'|'connected'|'joined'`, `SeatMode` + `UNMOUNT_NOTICES`, `uplinkableCommands` (instructor → FLIGHT_COMMANDS, trainee → TRAINEE_ALLOWED_COMMANDS, observer → []), `canUplink`, `canInject` (instructor only), `selectableFaults` (profile-filtered), `sendToGateway()`, `injectRemote()`, `clearRemote()`, `uplinkRemote()`, `teardown()`. testids/labels: dialog `aria-labelledby` heading "Multiplayer training room"; close `aria-label="Close multiplayer training room"`; role buttons `aria-label={role.toUpperCase()}` + `aria-pressed`; secret `#multiplayer-secret-input`; room `#multiplayer-room-id-input`; selects `aria-label="Remote fault type to inject"` / `"Remote flight command to uplink"`; buttons `aria-label="INJECT"`/`"UPLINK"`/`"CLEAR ALL FAULTS"`; regions "Physics ownership", "Remote simulation controls", "Set up a seat", "Enter the room".
- Contracts/invariants (pinned across `.test.tsx`, `.w59.test.tsx`, `.w68.test.tsx`):
  - K4-11: joined chrome gated on `phase === 'joined'` ALONE — a seat with no `session` projection still sees LEAVE, HOST, FOLLOW, CLEAR and a "Waiting for the room's session broadcast…" status; session card renders scenario/spacecraft/trainees/instructor/host/active faults.
  - K4-45: unmount teardown stops hosting/following and disconnects, and raises the mode-specific notice when the seat was live; an explicit LEAVE suppresses the unmount notice; a never-connected unmount stays silent but still disconnects (D-11 secret hygiene).
  - W59: INJECT/UPLINK/CLEAR confirm success ONLY when `connected` is true (`sendToGateway`); a dead link raises a persistent `role="alert"` naming `<what> was NOT sent — no gateway link`; gateway `onRoomError` events surface as `<code>: <message>` (or code alone, never "undefined"), and a successful send clears the banner.
  - W68: command picker offers exactly the role's allowed commands (trainee = `TRAINEE_ALLOWED_COMMANDS` sorted, instructor = full `FLIGHT_COMMANDS`, observer = none and UPLINK disabled); trainee default selection is `TRAINEE_ALLOWED_COMMANDS[0]`, never `ADCS_SWITCH_WHEEL_SPARE`; INJECT/CLEAR disabled for non-instructors and the handler backstops.
  - G2: picker offers only faults the active profile admits; `faultSelectionProblem` refuses before emitting; selection reconciled on profile/role change.
  - Lifecycle: listeners unsubscribed on unmount (all three registries return size 0); StrictMode replay re-arms `mountedRef`; pending `createRoom` resolving after unmount must not join or toast; unmount effect depends only on memoised `teardown`.
  - Theme: no light utility classes; `od-dialog-backdrop`/`od-dialog-surface`/`od-control` classes pinned by the theme suite.
- Cross-refs: `services/socketService` (configureRoomRole, createRoom, joinRoom, getRoomConnection, disconnectFromRoom, onRoomConnectionChange/onRoomError/onSessionState, sendInjectAnomaly/sendClearFaults/sendTelecommand/sendHostCommand), `state/twinStore`, `@shared/faultNames`, `@shared/commandVocabulary`, `@shared/roomEvents`, `data/channelResolver`, `scenarios/faultRouting`, `utils/toast`.
- Observations: `:134-136` `setGatewayError(`${err.code}:${detail}`…)` — when `message` exists the result is `RATE_LIMITED: Room join rate limited…` (colon then space); when absent it is `VALIDATION_ERROR:` trailing colon trimmed by `trimEnd()` — matches the w59 pins. `:397` `uplinkRemote` sends `sendTelecommand` for instructor OR trainee (server enforces the trainee whitelist) and `sendHostCommand` for observer — but observers can never reach it (`canUplink` false), dead branch. `:414-415` standalone render declares its own `role="dialog"`; hosted render suppresses it (D-43). `:682` "Clear all faults" button is styled `od-control` (not critical) unlike around it. `:500` `setRoomId(e.target.value.trim())` trims on each keystroke so a trailing space cannot be typed — minor UX. The `headingId` at `:419` is only used in standalone mode.

### src/web/src/components/multiplayer/MultiplayerRoomModal.test.tsx (390 lines) [modified]
- Purpose: K4-11 joined-chrome survival, K4-45 unmount notice, pending-creation lifecycle, listener hygiene, theme/responsive.
- Key exports/symbols: `socketMock` (real listener Sets, `emitConnection/emitSession/emitError`), `twinMock`, `toastMock`, `SESSION`, `driveToJoined()`, `clickButton()`, `emitSession()`, `unmountModal()`, `rerenderModal()`, `CLOSED_BY_UNMOUNT`.
- Contracts/invariants: as in the component entry; StrictMode replay test; "unsubscribes both listeners" (session + connection) on unmount; one dialog named "Multiplayer training room" with `od-dialog-backdrop`.
- Cross-refs: `MultiplayerRoomModal`, mocked `socketService`/`twinStore`/`toast`.
- Observations: `:367` uses `toHaveClass` (jest-dom) in the theme test — house rule says zero jest-dom matchers; `:384-389` also uses `toHaveClass`.

### src/web/src/components/multiplayer/MultiplayerRoomModal.w59.test.tsx (280 lines) [modified]
- Purpose: W59 dead-link uplink honesty, gateway-refusal banner, accessible names/state.
- Key exports/symbols: same hoisted mock shape; `toastTexts()` reads the REAL toast DOM, `joinWithLiveLink()`; describes `W59 — an uplink is confirmed only when the gateway actually carried it`, `W59 — gateway-side refusals reach the operator`, `W59 — accessible names and state on interactive controls`.
- Contracts/invariants: dead link → no "Uplinked inject" toast, alert "was NOT sent"/"no gateway link", no emit; live link → `sendTelecommand` called + "Uplinked" toast; CLEAR refusal "Clear-all-faults was NOT sent"; RATE_LIMITED/VALIDATION_ERROR render; stale refusal cleared on next success; error listener unsubscribed; inputs named by visible labels; aria-pressed toggles.
- Cross-refs: `MultiplayerRoomModal`, real `utils/toast`.
- Observations: `:108` connects only via `CONNECT AS`/`JOIN ROOM` then manually emits `connection true` — matches the component's `connected` mirror.

### src/web/src/components/multiplayer/MultiplayerRoomModal.w68.test.tsx (244 lines) [modified]
- Purpose: W68 role-scoped command picker and instructor-only inject/clear.
- Key exports/symbols: `driveToJoinedAs(role)`, `commandOptionValues()`; describes `W68 — the command picker offers only the commands the server lets this seat send`, `W68 — fault injection and clear-all are instructor-only`.
- Contracts/invariants: trainee exact `TRAINEE_ALLOWED_COMMANDS` and none of 7 named instructor-only commands; trainee default not `ADCS_SWITCH_WHEEL_SPARE`; instructor full `FLIGHT_COMMANDS`; observer none + select/uplink disabled; INJECT/CLEAR enabled instructor, disabled trainee/observer; disabled trainee click emits nothing.
- Cross-refs: `@shared/commandVocabulary`, `MultiplayerRoomModal`.
- Observations: `driveToJoinedAs` never emits a connection, so the suite runs with `connected=false` — irrelevant to its assertions but means these flows never exercise `sendToGateway`'s success branch.

---

### src/web/src/components/pilot/PilotReport.tsx (366 lines) [modified]
- Purpose: the pilot report panel — reads the durable AAR store (`GET /api/aar`, owner-scoped) and renders three headline figures (first stored run, best score, mean duration) plus a run-records table, refusing to fabricate any number.
- Key exports/symbols: `PilotReport` (`limit? = 50`), default export. Internal: `View` union (`loading|ready|failed`), `FAILURE_TEXT`, `failureMessage()`, `formatSeconds`, `formatStoredAt`, `formatScore`, `finiteScore`, `finiteDuration`, `baselineCell`, `computeHeadline()`, `PilotTrajectory`. testids: `pilot-report`, `pilot-loading`, `pilot-failure` (with `data-reason`), `pilot-empty`, `pilot-unreadable`, `pilot-scope`, `pilot-first-run`, `pilot-best-score`, `pilot-mean-duration`, `pilot-missing`, `pilot-table`, `pilot-row-<id>`. Table region `aria-label="Stored run table"` tabIndex 0.
- Contracts/invariants (pinned in `PilotReport.test.tsx`, `PilotReportModal.test.tsx`):
  - Rows come from the response, one per entry, carrying the entry's own title/status/score/duration/id; request is `/api/aar?limit=50` with `Authorization: Bearer <token>`.
  - Headline figures equal the fixture's own arithmetic; a figure with no supporting field is OMITTED plus a `pilot-missing` line, never 0/"—".
  - "No stored runs yet" only when `total === 0 && skipped === 0 && entries empty`; otherwise "No readable stored runs were returned. This response does not confirm an empty history."
  - Failure states by reason: `no-token` (no fetch attempted, quiet, no `role="alert"`, no critical colour), `http` (message includes `HTTP <status>`, `role="alert"`, critical), `network` (quiet). Every failure carries a Retry button that re-fetches.
  - N9: `total > entries.length` → `pilot-scope` says "the newest N of M stored runs — one page, not the whole trajectory" (or "N of M" without "newest" when entries were skipped); no scope note when the page is the whole store.
  - Baseline cell `"<expert> s (planning estimate — not measured)"` via `baselineQualifier`; no institutional attribution (no istrat/nasa/esa/…).
  - `durationSeconds` only — never the `elapsedSeconds` alias; missing field → "not recorded".
  - A non-envelope response (e.g. `{somethingElse:true}`) is a FAILED read, not empty.
- Cross-refs: `services/aarHistory` (`fetchAarHistory`, `AarHistoryEntry`, `StoredAarRecord`), `aar/aarEvaluatorObservations.baselineQualifier`, `../aar/evidence-report.css` (owned by reader 21).
- Observations: `:245-254` nested ternary over `view.kind === 'ready'`; fine but dense. `:274` scope text for `total === null` says "N stored runs from this page" — good. `:285` emits two spaces before " 1 unreadable" (template literal with leading space + join) — cosmetic. `:350` `entry.record.scenarioTitle ?? 'untitled scenario'`; status fallback "status not recorded". `:326` table region lacks a `<caption>` but has an aria-label — acceptable.

### src/web/src/components/pilot/PilotReportModal.tsx (85 lines) [modified]
- Purpose: the registry dialog mounting `PilotReport` — header "Pilot report / Stored run trajectory", a scrollable body, and a close control; ships zero dialog semantics of its own.
- Key exports/symbols: `PilotReportModal` (`onClose`), default export. testids `pilot-modal`, `pilot-modal-panel`, `pilot-modal-close`, `pilot-modal-body`; close `aria-label="Close pilot report"`.
- Contracts/invariants (pinned in `PilotReportModal.test.tsx`): heading level 2 "Pilot report Stored run trajectory" + level 3 "Source and scope"; close fires once; bare render has overlay root `.fixed.inset-0.z-50` and ZERO `[role="dialog"]`, wrapped in `<Modal>` exactly one; no-token state is quiet (`data-reason="no-token"`, no alert, no `mcc-critical`); layout — `w-full` + a `max-w-*`, no fixed pixel width, body `overflow-y-auto`, overlay `p-N` padding, report's table region `overflow-x-auto max-w-full` tabbable.
- Cross-refs: `./PilotReport`, `layout/Modal` (test), `../aar/evidence-report.css`.
- Observations: `:29-32` header says panel is `max-w-4xl` but the class is `max-w-5xl` (`:55`) — stale comment. `:4-8` header claims the modal is "opened from the cold-entry banner and the adoption guide" — registry wiring is reader 21/layout's concern; not verifiable here.

### src/web/src/components/pilot/PilotReport.test.tsx (457 lines) [modified]
- Purpose: PilotReport contract suite — data-driven rows, computed headlines, page-scope honesty (N9), retry, empty-vs-failed distinctions.
- Key exports/symbols: `storedRecord()`, `FIXTURE` (3 entries, deliberately unordered), `expectedFromFixture()`, `stubFetchOk()`, `panelText()`; describes `the table is the stored data`, `the three headline figures are computed from the data`, `a paged store is not presented as full history (N9)`, `empty and failed reads are different…`.
- Contracts/invariants: as in the component entry; a 50-row page-of-80 scope test; retry re-fetches (mock called twice); `it.each` of malformed envelopes.
- Cross-refs: `PilotReport`, mocked `services/apiAuth`, global `fetch` stub.
- Observations: `:44` an `import` after `vi.mock` — ESM hoisting makes it work, odd placement. `:357` asserts absence of a `Ns (planning estimate` pattern — good non-vacuity. `:377` uses `record: []` as a malformed record cast — JS allowed; the service must skip it.

### src/web/src/components/pilot/PilotReportModal.test.tsx (207 lines) [modified]
- Purpose: mount + D-43 + quiet anonymous state + bounded-layout pins for the pilot report modal.
- Key exports/symbols: `record()`, `FIXTURE`, `stubFetchOk()`; describes `the report is actually mounted and reads the store`, `D-43 chrome contract`, `an anonymous visitor sees a quiet state, not a fault`, `bounded layout that does not widen the document`.
- Contracts/invariants: as in the modal entry.
- Cross-refs: `PilotReportModal`, `layout/Modal`, mocked `apiAuth`, global `fetch`.
- Observations: none.

---

### src/web/src/components/replay/TelemetryReplayBar.tsx (363 lines) [modified]
- Purpose: the replay transport bar under the console — play/pause, RETURN LIVE, 1x/2x/5x speed, a scrubber across the 1 Hz snapshot buffer with event bookmarks, frame clock/BUF readout, CSV export, Fork Counterfactual, and the recording import control; also the single source of the recording playback clock.
- Key exports/symbols: `TelemetryReplayBar` (`history`, `isLive`, `playbackIndex`, `onToggleLive`, `onSeek`, `onExportCsv`, `onForkCounterfactual?`), re-exported type `TelemetrySnapshot`. Controls: play button `aria-label={!isLive && isPlaying ? 'Pause replay' : 'Play historical telemetry'}` + `aria-pressed`; LIVE/RETURN LIVE button with `aria-pressed={isLive}`; speed group `aria-label="Replay speed"` with `Replay at Nx speed`; scrubber `aria-label="Telemetry replay position"` + `aria-valuetext`; bookmark buttons `aria-label="Jump to event: <label>"`; groups `Replay transport`, `Recording and export`; footer `aria-label="Telemetry replay"`. Empty readout `<span role="note">NO DATA — buffer empty</span>`; placeholder `--:--:--`.
- Contracts/invariants (pinned in `.lifecycle.test.tsx`, `.recordingClock.test.tsx`, plus `w59SmallFolders` per header):
  - W59/ISS-31: timer retires without seeking when `length <= 1`; advance = clamp(current)+1, never past `last`; leaving replay for live stops `isPlaying`; `safeIndex` clamps before indexing (ISS-32 — never `--:--:--` from a stale index).
  - FEAT-19: interval is `1000/playbackSpeed` ms and each tick advances exactly ONE snapshot; re-subscribes immediately on speed change.
  - Keyboard: Space toggles play (from live: leave live + play), ←/→ step one frame (clamped; from live starts at last), R returns live + seeks newest; ignored while focus is in editable/activatable controls except native-key exemptions (`windowUiMath.isEditableOrActivatable` / `isEditableTarget`); no Ctrl/Cmd/Alt chords; no auto-repeat.
  - Lifecycle: the interval and the window `keydown` listener must both be removed on unmount — post-unmount `onSeek`/`onToggleLive` call counts must not advance; no timer survives pause/resume or speed re-subscription.
  - Empty/singleton buffers: Play and arrow/R shortcuts never seek; R alone may still toggle live.
  - Frame-0 falsy-vs-absent: `T+000`/`timeSec 0` is a real reading, never the placeholder.
  - R-TR-1: the bar drives `setRecordingClock(playhead.timeSec)` via `useLayoutEffect`, tracking the recording revision, so the trend recorder samples the recording at the displayed time (advanced to 10 s → recorded value 24.5, clock reads 10; live mode → newest frame 20).
- Cross-refs: `types/replay`, `../mcc/windowUiMath`, `./RecordingImportButton`, `state/recordingStore` (`getRecordingRevision`, `setRecordingClock`, `subscribeRecording`), `utils` none. Pinned by `TelemetryReplayBar.lifecycle.test.tsx`, `.recordingClock.test.tsx`, `w59SmallFolders.test.tsx` (outside this slice).
- Observations: `:209` the footer is the bar's root (semantically a `<footer>` inside the console layout). `:325` bookmark left uses `clamp(0.375rem, N%, 100% - 0.375rem)` — valid CSS `clamp` with mixed units. `:230` the title attribute contains "←/→ step frame" characters. `:258` speed buttons use `aria-pressed` but sit in a `role="group"` rather than a radiogroup — acceptable. `:307` bookmark `seekToBookmark` re-checks `history.length` — defensive. `:200` `useSyncExternalStore` third arg (getServerSnapshot) same fn — fine for SPA.

### src/web/src/components/replay/RecordingImportButton.tsx (164 lines) [modified]
- Purpose: G3 "Load recording" — picks a telemetry CSV, parses it strictly, switches the console strips to the recording, or lists every parse error with nothing loaded; the loaded state shows a "Recording: N samples / M ch" chip that clears back to the simulator.
- Key exports/symbols: `RecordingImportButton` (`onRecordingChange?`), `MAX_RECORDING_BYTES = 25 MiB`. Hidden `<input type="file" accept=".csv,text/csv" aria-label="Choose a telemetry CSV to replay">`; buttons "Load recording" / "Recording: N samples / M ch"; status "Imported history — not simulator output"; error alert `Recording not loaded — N problem(s)` listing up to 6 errors then "…and N more".
- Contracts/invariants: size guard BEFORE `file.text()` ("file is N MB, over the 25 MB limit — split it or downsample"); `text()` rejection and `parseTelemetryCsv` throw both become listed errors (line 0); a failed parse loads NOTHING and keeps the previous recording; a successful load calls `loadRecording` + `onRecordingChange`; clear calls `clearRecording` + callback; re-picking the same file re-fires change (`e.target.value = ''`).
- Cross-refs: `data/telemetryRecording.parseTelemetryCsv`, `state/recordingStore` (`loadRecording`, `clearRecording`, `getRecording`). No colocated suite in this slice — covered indirectly through `recordingClock` fixture and `w59SmallFolders` (outside slice).
- Observations: **no colocated test file** for this component in this slice (the `recordingClock` suite uses `parseTelemetryCsv`/`recordingStore` directly, not the button) — the import button's error/limit paths are only reachable through whatever `w59SmallFolders` (reader 23's or web tests) covers. `:46` `errors` state is typed `RecordingParseError[]`; synthetic errors use `line: 0` which the renderer maps to no line prefix — fine. `:155` renders only the first 6 errors though the header says N problems — the "and N more" covers the rest; the file header's "show all six" claim matches exactly 6, not all.

### src/web/src/components/replay/TelemetryReplayBar.lifecycle.test.tsx (387 lines) [modified]
- Purpose: W60 resource-lifecycle suite — the play interval and the window keydown listener must not outlive the bar; empty/singleton degradation; frame-0 display.
- Key exports/symbols: `snap()`, `HISTORY_5`, `mount()` harness (mirrors `onSeek` back into a ref + rerender helper), `pressPlay()`, `tick()`; describes `W60 (REPLAY-CLEANUP)`, `W60 (REPLAY-LISTENER)`, `W60 (REPLAY-EMPTY)`.
- Contracts/invariants: post-unmount `onSeek` stays flat after playing / pause-resume / speed changes; R and arrow shortcuts inert after unmount; a fresh mount's listener fires exactly once (no inherited listener); two-bar test; empty buffer Play/arrow never seek and R only toggles live; `T+000` at frame 0.
- Cross-refs: `TelemetryReplayBar`, `types/replay`.
- Observations: `:35` `state = {} as TelemetrySnapshot['state']` — a cast the "complete literal" house rule avoids elsewhere (the component never reads snapshot state, so harmless). `:286-304` Space test's doc comment is convoluted but the assertion (second mount's R fires once) is meaningful.

### src/web/src/components/replay/TelemetryReplayBar.recordingClock.test.tsx (197 lines) [modified]
- Purpose: MCC R-TR-1 end-to-end pin — the replay playhead drives `recordingStore`'s clock so the trend recorder samples a loaded recording at the displayed time.
- Key exports/symbols: `HISTORY_21`, `RECORDED_CSV`/`loadFixture()`, `simState()`, `ingestOne()`, `mount()`; describe `MCC R-TR-1: the replay playhead drives the recording clock`.
- Contracts/invariants: after 10 playback ticks the TrendRecorder series value is 24.5 (recorded at 10 s) and the clock is 10; loading a recording while parked at index 10 syncs without seeking; mounting mid-playback syncs immediately; live mode → clock 20 (newest frame, clamped by the recording span).
- Cross-refs: `TelemetryReplayBar`, `data/telemetryRecording`, `state/recordingStore`, `state/trendRecorder`.
- Observations: `:70` `as unknown as SatelliteState` cast — minimal fixture by design (documented). `:132` `state: {} as TelemetrySnapshot['state']`.

---

### src/web/src/components/scenarios/ScenarioAuthoringModal.tsx (498 lines) [modified]
- Purpose: the FDIR Scenario Authoring Studio — a YAML editor whose text is validated and compiled through the canonical scenario pipeline, previewed as read-only metadata, flight-tested against the headless twin, loaded into the simulator, or published to the server.
- Key exports/symbols: `ScenarioAuthoringModal` (`hostedByModal?`, `onAddCustomScenario`, `onClose`). Internal: `DEFAULT_CANONICAL_YAML` (SCN-ADCS-05 template), `YamlValidationResult`, `validateYaml()` (parse → mapping → legacy-DSL rejection → `validateScenarioAgainstSchema` → `normalizeFaultType` → `compileScenario`), debounced `yamlValidation` (300 ms) + `validationNow()`, `metaField()`, `handleSaveScenario`, `runFlightTest`, `handlePublishToServer`, `handleFlightTestButton`. Controls: "Copy YAML", "Flight Test", "Save to Server", "Compile & Load to Simulator", "Cancel", close `aria-label="Close scenario authoring studio"`; textarea labelled "1. Edit scenario YAML"; regions "Scenario editor", "Scenario verification and actions", "Parsed scenario preview"; flight-test badge summary text `✓ Flight-tested` / `✗ Flight test failed` / `Edited — changes not re-tested` + `· N steps`.
- Contracts/invariants (pinned in `.test.tsx`, `.w59.test.tsx`, `.copy.test.tsx`):
  - A11 MAJOR-2: one DSL/validator/compiler — legacy `fdir_checklist`/`acceptance_criteria` without `steps` is REJECTED with a migration error; unsupported `fault_type` produces a clean error listing `SUPPORTED_FAULT_TYPES`.
  - Actions (Flight Test / Save / Publish) compile the EXACT on-screen text (`validationNow`), never the debounced mirror (P2).
  - Save: runtime id `SCN-${Date.now()}`, keeps authored `scenario_id`/`code` and `customYamlSource`; toasts success and closes.
  - ADV-06 + W59: publish reuses a flight-test report ONLY when `testedYaml === yamlCode`; an edited document forces a re-run; a `pass:false` report blocks publish; a `null` report (run error/timeout) blocks publish with "no verdict"; a first publish's success toast carries `pack flight-tested (N steps reachable)`.
  - NEW-SAM-1: server-rejected publish → error toast + inline `Server: <first error>` list, no refresh; accepted publish + refresh resolves → success toast + refresh; accepted + refresh REJECTS → success toast PLUS degraded warning "published and stored on the server … could not reload", `console.error` kept, button re-enabled, never "Publish failed unexpectedly."; a genuinely rejected publish promise stays a hard error.
  - Copy YAML: awaits `navigator.clipboard.writeText`; success only on resolve; reject/absent → honest warning "select the YAML text and copy it manually", no throw out of the handler.
- Cross-refs: `yaml.parseDocument`, `scenarios/loader` (`compileScenario`, `validateScenarioAgainstSchema`), `scenarios/faultRouting` (`normalizeFaultType`, `SUPPORTED_FAULT_TYPES`), `services/scenarioPackService.publishScenarioPack`, `state/twinStore.refreshScenarioPacks`, `sim/packFlightTest.flightTestScenarioAsync`, `utils/toast`.
- Observations: `:190` `handleSaveScenario` checks `yamlValidation.valid` (debounced) rather than the fresh `validationNow()` result it already computed at `:189` — a just-typed fix that has not debounced yet could still be refused (falsely), or conversely `compiled` from fresh text with a stale validity flag; the guard should use the fresh result's own `valid`/`error`. `:273` `testedYaml === yamlCode` compares raw text — a whitespace-only edit invalidates; intended. `:295` pack id derivation lowercases/slices to 64 chars. `:321` `refreshScenarioPacks().catch(...)` inside the publish `.then` correctly avoids the outer catch — good. `:341-342` standalone dialog semantics only when not hosted (D-43). `:363` a `<label htmlFor>` wraps the section heading "1. Edit scenario YAML" (a label inside an h3) — valid but unusual structure. `:489` "Simulink parameter mapping compatible" — marketing claim in a modal describing what compiles; the sentence underneath is honest.

### src/web/src/components/scenarios/ScenarioAuthoringModal.test.tsx (224 lines) [tracked]
- Purpose: NEW-SAM-1 publish-vs-refresh outcome separation + first-publish flight-test gate + palette/responsive pins.
- Key exports/symbols: mocks `toast`/`scenarioPackService`/`twinStore`/`packFlightTest`; `PUBLISH_OK`, `renderAndClickPublish()`; describe `ScenarioAuthoringModal — publish vs refresh outcomes (NEW-SAM-1)`.
- Contracts/invariants: cases 1–4 as in the component entry; failing flight test blocks publish; palette/CTA classes (`saveBtn` is `od-control` NOT primary; `compileBtn` is primary).
- Cross-refs: `ScenarioAuthoringModal`, mocked modules; imports `@testing-library/jest-dom/vitest` at `:32` for `toBeDisabled`/`toBeInTheDocument`/`toHaveClass`.
- Observations: `:32` this suite does install jest-dom — contradicts the repo's "zero jest-dom matchers" house rule repeated elsewhere, but the file's own header does not claim that rule.

### src/web/src/components/scenarios/ScenarioAuthoringModal.copy.test.tsx (130 lines) [tracked]
- Purpose: copy-YAML honesty spec — success only after the clipboard write resolves; reject and absent-clipboard paths must not claim a copy.
- Key exports/symbols: `stubClipboard()`, describe `scenarios — "Copy YAML" reports the clipboard write honestly`; three cases.
- Cross-refs: `ScenarioAuthoringModal`, mocked toast/pack service/twin/packFlightTest.
- Observations: `:77` `void flightMock;` is a no-op statement to "retain the mock" — unnecessary (vi.mock is hoisted), harmless.

### src/web/src/components/scenarios/ScenarioAuthoringModal.w59.test.tsx (281 lines) [modified]
- Purpose: W59 pin — a flight-tested verdict describes only the exact document it was computed from; edited YAML forces a re-test; no-verdict runs block publish.
- Key exports/symbols: `PASSING_REPORT`, `BASE_YAML`/`EDITED_YAML`, `typeYaml()`, `body()`, `editor()`; describes `W59 — an edited document cannot be published on the old verdict`, `W59 (ADV-06) · a flight-test run that produces NO verdict blocks publish`.
- Contracts/invariants: edited → badge "Edited — changes not re-tested", publish re-runs the flight test (call count 2); pack id derived from the edited `scenario_id` (`scn-adcs-09`); unchanged text reuses the verdict (no second flight test); a re-run failure blocks with the verdict text; first publish shows the "pack flight-tested (1 steps reachable)" suffix; `FlightTestTimeoutError` → "no verdict" error and no publish.
- Cross-refs: `ScenarioAuthoringModal`, mocked modules; imports `FlightTestTimeoutError` from the mocked module.
- Observations: `:239` asserts the plural-less string "1 steps reachable" — the component interpolates `${report.steps.length}` without pluralisation; the test pins the grammar bug as-is (a redesign should be careful not to "fix" it without updating the test).

### src/web/src/components/scenarios/ScenarioAuthoringModal.templates.test.tsx (186 lines) [untracked]
- Purpose: guided first-run "Start from a template" row — every SCENARIO_TEMPLATES starter must be a valid canonical pack through the REAL loader, with pristine/dirty-editor click semantics.
- Key exports/symbols: mocks at module boundaries only (toast, scenarioPackService, twinStore, packFlightTest) — the real modal, loader and fault routing run; `PASSING_REPORT` fixture mirroring the modal's initial document.
- Contracts/invariants: all three templates (minimal drill, battery fault, attitude drift) pass `validateScenarioAgainstSchema` AND `compileScenario` with EMPTY loaderDiagnostics (a warning-only diagnostic still compiles, so non-null alone is not enough); pristine-editor click loads immediately (no arm); dirty-editor click only arms ("Click again to replace editor") — editor untouched after the first click, replaced after the second, and a further edit disarms the arm; editing after loading marks any flight-test verdict stale (pre-existing W59 behaviour re-verified).
- Cross-refs: `ScenarioAuthoringModal` + `SCENARIO_TEMPLATES`, `scenarios/loader`, `sim/packFlightTest`.
- Observations: `void showToast/publishMock/refreshMock` retain-mock no-ops (:54-56) — unnecessary under hoisted vi.mock, harmless.

---

### src/web/src/components/spaceweather/SpaceWeatherHUDModal.tsx (285 lines) [modified]
- Purpose: the environment monitor — a NOAA feed-state badge plus solar X-ray/Kp/solar-wind readings, the radiation/SAA/SEU card, and the atmosphere/drag/F10.7 card, with honest absence markers everywhere.
- Key exports/symbols: `SpaceWeatherHUDModal` (`state`, `onClose`). Internal: `xrayStatusText()` (A/B→Quiet, C/M/X bands), `kpStormText()` (NOAA G0–G5), `isReportable()` (finite test), `ABSENT_READING = '—'`, `feedBadge` derivation over `selectTelemetryFeed` + `selectFeedFreshness`. Badge texts: `DATASETS NOT INSTALLED`, `STALE FEED — <names>` (title names per-feed ages), `NO LIVE DATA — RETRYING`, `FEED STALE`, `NOAA GOES-18 Live Sync`, `CONNECTING…`. Badge is `role="status"` with a `title`; close `aria-label="Close space weather monitor"`. When mounted inside shared `Modal` (per w59 suite) exactly one dialog.
- Contracts/invariants (pinned in `.w59.test.tsx`, `.lane4.test.tsx`):
  - W59 claim honesty: no "Solar Radiation Pressure"/"Compensation Active"; footer says "no compensation model in this build"; no "Radiation Shielding:"/"2.5mm Al", instead "Shielding: not modelled"; SEU risk level still rendered.
  - Badge ordering: datasetsMissing > per-feed stale > cold-start failures (no last success) > transport stale > live > connecting; live tooltip names last successful poll and oldest feed age.
  - SW-NONFINITE: Kp NaN → `—` + "index unavailable — storm level not assessed", never "Kp NaN"/G0; wind/proton/density NaN → `—`/not available; X-ray magnitude NaN/null → `(—)`, class letter preserved, no `NaN W/m²`, never a render throw.
  - Falsy-vs-absent: Kp 0.0 → real reading + `G0 (No Storm Activity)`; solar-wind store value 0 → "0 km/s"; absent → `—`. Every G boundary pinned (4.9→G0 … 9→G5).
  - FEAT-12: X-ray status derives from the class; F10.7 reads the store (no hardcoded "142.5 sfu"); decay rate has no feed → "not available from current feed".
- Cross-refs: `state/telemetryStore` (`useTelemetryStore`, `selectF107`, `selectSolarWind`, `selectTelemetryFeed`, `selectFeedFreshness`, `FeedFreshness`), `types/satellite`, `layout/Modal` (test only).
- Observations: `:219` `isReportable(solarWindSpeed ?? NaN)` — `undefined` → NaN → absent; correct but a curious idiom. `:81-84` stray blank lines where an old block was removed. `:246` SEU risk colour keys on `NOMINAL` vs everything else (CRITICAL/ELEVATED all red) — coarse but honest. `:258` claims "Jacchia–Bowman 2008 / NRLMSISE-00 thermospheric density estimate" while the value comes straight from `state` — that's the engine's provenance claim, restated here.

### src/web/src/components/spaceweather/SpaceWeatherHUDModal.w59.test.tsx (369 lines) [modified]
- Purpose: W59 coverage suite — claim honesty (SRP/shielding removal), feed badge states, derived classifications, SW-NONFINITE, dark palette/responsive.
- Key exports/symbols: hoisted `store` + module mock of `telemetryStore`, `spaceWeather()`, `renderHud()` (wraps in `<Modal>`), `text()`, `spaceWaterInSAA()` (typo in name — intentional historical); describes `W59 — the modal makes no claim the app cannot back`, `W59 — the feed badge distinguishes poll and data states`, `W59 — derived classifications follow the live values`, `SpaceWeatherHUDModal — dark MCC surface…`.
- Contracts/invariants: as in the component entry; badge title assertions via `span[title]`; G-scale boundary table; X-ray magnitude null non-throw.
- Cross-refs: `SpaceWeatherHUDModal`, `layout/Modal`, mocked `telemetryStore`.
- Observations: `:346` helper `spaceWaterInSAA` is a typo of "SpaceWeather" — cosmetic. `:356` selector `.od-dialog-backdrop > .od-dialog-surface` inside the dialog queried from `container.querySelector('[role="dialog"]')` — works because the surface is a descendant of the dialog element? The selector is `X > Y`; `dialog.querySelector('.od-dialog-backdrop > .od-dialog-surface')` requires a `.od-dialog-backdrop` descendant whose direct child is the surface — the dialog in the `<Modal>` wrapper is presumably the surface's ancestor, not the backdrop... it passes today per the suite; a redesign that reorders wrapper classes would red it.

### src/web/src/components/spaceweather/SpaceWeatherHUDModal.lane4.test.tsx (194 lines) [tracked]
- Purpose: LANE-4 pin — badge reports DATA freshness per feed, not just transport health.
- Key exports/symbols: `FRESH`/`UNKNOWN`, hoisted `store` with `freshness`, `setFreshness()`, `spaceWeather()`, `renderHud()`, `text()`; describe `LANE-4 — the badge reports DATA freshness, not just transport health`.
- Contracts/invariants: live transport + stale Kp → no "NOAA GOES-18 Live Sync", shows `STALE FEED`; names WHICH feed (KP, F10.7) and ages ("30 min old", "120 min old", "no longer current"); per-feed stale outranks transport-stale; datasetsMissing outranks all; all-fresh → Live Sync with "Oldest feed" in title; age null → "age unknown".
- Cross-refs: `SpaceWeatherHUDModal`, mocked `telemetryStore` (`FeedFreshness`).
- Observations: `renderHud` here mounts the component bare (not inside `<Modal>`) unlike the w59 suite — fine since the component owns its overlay.

---

### src/web/src/components/theater/MissionTheaterModal.tsx (543 lines) [modified]
- Purpose: the Mission Theater — loads a room's hash-chained session journal (events + 1 Hz mirror samples) from the gateway, verifies the chain/signature, and scrubs the mirror timeline with a chart, event markers, and a raw event log.
- Key exports/symbols: `MissionTheaterModal` (`onClose`, `initialRoomId?`). Internal: `fetchJournalPublicKey()` (JWKS `/.well-known/jwks.json`, RS256+use:sig), `UNCHECKABLE_REASONS` (`gateway-key-unavailable`, `webcrypto-unavailable`, `events-truncated`), `verdictConsequence()`, `finiteOrGap()`, `fmtTPlusSec()`, `fmtScrubSec()`, `fmtEvent()`, `toChartRow()`, memoized `EventLog`, `CHANNELS` (rw2CurrentAmps/globalHealth/socPct), chart append cache, binary-search `eventsUpToNow`/`anchorIndex`. Controls: room-id input `aria-label="Room ID to load a recorded session journal for"`; "LOAD JOURNAL"; Play/Pause; scrubber `aria-label="Scrub mission timeline"`; close `aria-label="Close mission theater"`; regions "Journal overview", "Recorded events", "Replay timeline".
- Contracts/invariants (pinned across `.test.tsx` W53, `.chainverdict.test.tsx`, `.load.test.tsx`, `.chartIntegrity.test.tsx`):
  - W53/JOURNAL-1: verification routes on a fetched key → `verifySignedJournal`; when no key, `verifyJournalChain` and the badge reads "gateway signature NOT checked" (never "✓ chain verified"); a bad signature reports FAILED.
  - THEATER-3: the consequence sentence branches on the reason code — uncheckable reasons say "the signature could not be checked … unverified — do not use as evidence", never "has been altered"; tampered/malformed/bad-signature/unsigned-head keep the altered accusation.
  - S1-3: fetch uses `/journal?limit=1000`; a response with `eventsTruncated: true` shows "newest N of M events — the chain head cannot be verified from a partial window" and never "has been altered".
  - Load safety: blank room id disables LOAD and early-returns; 403 explains "join this room…"; a malformed payload (no mirrors/events arrays) errors; a second load/unmount aborts the first via load token + AbortController (stale results ignored).
  - Playback: interval 100 ms advances one frame; stops on the LAST sample and self-stops; Play disabled when `mirrors.length < 2`; scrub position clamped with `Number.isFinite`; chart rows append-cached.
  - Chart integrity: NaN channels → `null` gaps; absent channels → gaps; non-finite/negative `t` → `T+—`/`T+— s` in tick/tooltip/scrub readout; empty mirrors branch replaces the chart (no NaN).
  - Events: markers gated by `e.ts <= current.wallClockMs` and clamped to the sampled window; every journal event listed regardless of scrub position; no-mirror state keeps the event log ("authoritative journal").
  - D-43: zero `[role="dialog"]` in a bare render, overlay root present.
- Cross-refs: `services/socketService` (`getRoomScopedApiToken`, `getJoinedRoomId`), `@shared/missionJournal` (`verifyJournalChain`, `verifySignedJournal`, `RoomJournal`, `JournalEvent`), recharts, `../aar/evidence-report.css` (reader 21).
- Observations: `:35` `fetchJournalPublicKey` fetches the JWKS with `signal` — if aborted it throws into the catch (stale() true → silent) — fine. `:265` comment referencing `server.ts` for "signs on EVERY export" — a server-file citation that could drift. `:480-483` Play/Pause button has no `aria-label`; its accessible name is the text "⏸ Pause"/"▶ Play" — acceptable but the glyph precedes the word. `:494-496` scrub readout includes `({safeFrame + 1}/{mirrors.length})`. `:508` chart markers built from `eventsUpToNow` — only events up to the playhead get a ReferenceLine, intentional. `:331` `safeFrame` recomputed per render (cheap).

### src/web/src/components/theater/MissionTheaterModal.test.tsx (79 lines) [tracked]
- Purpose: W53 contract — a signed journal is not trusted on hash-chain alone; an invalid signature is reported FAILED.
- Key exports/symbols: hoisted `verifyJournalChain`/`verifySignedJournal` mocks, `journal` fixture (signed, `chainHeadSig`), fetch spy with a JWKS fixture; describe `MissionTheater signed journal verification`.
- Contracts/invariants: `verifySignedJournal` called with the journal and a string key; an alert contains "FAILED" and the word "signature"; fetch was called.
- Cross-refs: `MissionTheaterModal`, mocked `socketService`/`@shared/missionJournal`.
- Observations: `:48` uses `vi.spyOn(globalThis,'fetch')` with a manual implementation — restored in afterEach.

### src/web/src/components/theater/MissionTheaterModal.chainverdict.test.tsx (224 lines) [modified]
- Purpose: W59 THEATER-3 + S1-3 — an unverifiable session is not reported as altered; a truncated window is reported honestly.
- Key exports/symbols: REAL `@shared/missionJournal` (not mocked); `sealedJournal()` builds a genuinely sealed chain via `journalEntryCanonical`+`sha256Hex`; `stubFetch(journal, jwksMode)`; describes `W59 (THEATER-3) · an unverifiable session is not reported as an altered one`, `S1-3 · a truncated journal window is not accused as altered`.
- Contracts/invariants: key missing + signature present → "failed"/"could not be checked"/"signing key was unavailable", NOT "has been altered"/"tampered"; key available + bad stub signature → "signature is invalid"; genuinely tampered mirror → "has been altered"; truncation → "newest 2 of 4321 events"; request URL includes `/journal?limit=1000`.
- Cross-refs: `MissionTheaterModal`, `@shared/missionJournal` (real), mocked `socketService`/`recharts`, fetch spy.
- Observations: `:165-176` the "verified when key available" case actually expects an invalid-signature accusation (the stub signature is not real RS256) — the test name overstates what it asserts; the body explains it. `:62-72` recharts stub is minimal.

### src/web/src/components/theater/MissionTheaterModal.load.test.tsx (400 lines) [modified]
- Purpose: W59 first coverage — journal load/error states, scrub, 10x playback boundaries, event markers/log, D-43 chrome, room-id a11y.
- Key exports/symbols: hoisted verifier mocks, `mirror()`, `journal()`, `stubFetch()`, `mountTheater()`, `bodyText()`; describes `W59 · the theater loads a journal and reports what it verified`, `W59 (THEATER-1) · the scrub bar and playback stay inside the sample window`, `W59 (THEATER-2) · events and the empty-mirror state`, `W59 · theater modal chrome`.
- Contracts/invariants: as in the component entry; playback advancing with fake timers and self-stopping; `vi.getTimerCount`-style clearInterval spy on unmount; marker presence by scrub frame; zero dialog roles.
- Cross-refs: `MissionTheaterModal`, mocked `socketService`/`@shared/missionJournal`/`recharts`, fetch spy.
- Observations: `:299-305` comments reason in-line about which event is admitted at frame 0 — careful but convoluted. `:156` `void spy;` no-op to keep the variable — harmless.

### src/web/src/components/theater/MissionTheaterModal.chartIntegrity.test.tsx (267 lines) [modified]
- Purpose: MISSION-COMP — NaN mirror samples become gaps; absent keys are gaps; non-finite `t` yields placeholders in tick/tooltip/scrub readout; zero-mirror branch replaces the chart.
- Key exports/symbols: a data-fidel recharts stand-in with context (renders `rw2|health|soc` per datum and drives real formatters), `mirror()`, `journal()`, `stubFetchRaw()` (raw `.json()` returning NaN), `datumTexts()`; describes `MISSION-COMP (a) …`, `MISSION-COMP (b) · zero-data run`.
- Contracts/invariants: poisoned middle sample reads `null|95|90`; absent key reads `null|95|90`; `NaN t` → `T+—` tick, `T+— s` tooltip; zero mirrors → no chart/tick/tooltip, no NaN anywhere, event log intact.
- Cross-refs: `MissionTheaterModal`, mocked `recharts`/`socketService`/`@shared/missionJournal`.
- Observations: `:217` raw object with `t: NaN` bypasses JSON — documented as deliberate. The stand-in must track the component's dataKey names.

### src/web/src/components/theater/MissionTheaterModal.seqOrder.test.tsx (251 lines) [untracked]
- Purpose: wall-clock ordering hazard pin — Mission Theater must cut and anchor by gateway `seq`, never by `ts`/`wallClockMs` (hashed payload fields with no monotonicity guarantee under an NTP/manual clock step-back).
- Key exports/symbols: hoisted verifier mocks (ok:true — verification not under test), fetch stub, recharts stand-in rendering each ReferenceLine's kind label + x anchor as data attributes; describes `stepped-back gateway clock · "up to now" is the seq prefix`, `…marker anchors follow seq, not wall time`, `mono-clock control…`.
- Contracts/invariants: fixture steps the gateway clock back 1600 ms between seq 6 and 7 while mission time keeps increasing; scrubbing to a pre-step mirror shows exactly events with seq ≤ that mirror (no future-seq leak) and scrubbing past the step never makes shown markers vanish; a post-step event anchors at the first mirror with seq ≥ its own (clamped to first/last outside the window); the mono-clock control reproduces the previous wall-time behaviour, proving the pins discriminate the hazard rather than a broken harness. House rule: ZERO jest-dom matchers.
- Cross-refs: `MissionTheaterModal`, `@shared/missionJournal` (mocked, chartIntegrity pattern), `socketService` room stub.
- Observations: both pre-fix sites (eventsUpToNow upper-bound search, anchorIndex binary search over wallClockMs) broke under a stepped-back clock while the chain still verified — wall time remains display-only.

---

### src/web/src/components/ui/SeverityChip.tsx (58 lines) [modified]
- Purpose: the shared alarm-severity lamp — a compact `EMRG`/`CRIT`/`CAUT` chip with full severity names for assistive tech.
- Key exports/symbols: `SeverityChip` (`severity: AlarmSeverity`, `className?`), `AlarmSeverity` type (`emergency|critical|warning`), default export. Internal `severityChipClass` (module-private), `SEVERITY_LABEL`, `SEVERITY_NAME`.
- Contracts/invariants (pinned in `uiPrimitives.test.tsx`): visible compact label is `aria-hidden`, an `.sr-only` sibling carries Emergency/Critical/Caution; non-interactive `<span>` (no role/tabindex); caller classes merge without dropping the severity band; each severity has a distinct band class.
- Cross-refs: `lib/cn`. The header says the chip was previously copy-pasted across MasterAlarmPanel, AlarmHistoryModal, VoiceLoop, GoNoGoPoll, CommandConsole.
- Observations: `:45` uses `title` for the full name plus `sr-only` — duplicated name surfaces (tooltip and SR) but fine. `:19-24` module-private class map; consumers who needed only classes cannot import it (the header says the map "and the label map are exported" — the code does NOT export either; stale header).

### src/web/src/components/ui/uiPrimitives.test.tsx (65 lines) [modified]
- Purpose: W59 regression suite pinning the defaults of the shared primitive (blast radius = whole console). `ui/ConsoleButton` was deleted as a zero-consumer primitive (Q10, see the file header) and its pinning tests were deleted with it; `SeverityChip` is now the sole `ui/` primitive.
- Key exports/symbols: one describe, `ui/SeverityChip — accessible by default` (the former `ui/ConsoleButton — defaults that every caller inherits` describe is gone with the component).
- Contracts/invariants: as listed for `SeverityChip` above.
- Cross-refs: `SeverityChip` only. (Deleted: `ConsoleButton` — no file on disk, no `git ls-files` entry; grep-proven zero-consumer per the Q10 header.)
- Observations: `:32-37` inside the severity loop uses `render` for each case then `unmount()` — correct; `getByText(label)` after multiple renders would be ambiguous but unmount precedes — fine as written.

---

## Findings

Ranked most severe first. `path:line` cites the working-tree file.

1. **LandingView's `SpacecraftFilm` autoplay gate is untested; its failure-honesty paths are pinned.** `src/web/src/components/landing/SpacecraftFilm.tsx:38-97` — the colocated `SpacecraftFilm.test.tsx` now pins fatal/transient `play()` rejection, the `<video>` `error` latch, and event-driven Play/Pause labels, but reduced-motion honouring, Save-Data gating, viewport-lazy `play()`, and the poster fallback chain (`:127-138`) remain unpinned (the suite stubs reduced-motion to suppress autoplay); `LandingView.test.tsx` still never queries `data-testid="spacecraft-film"`. A redesign can silently break motion accessibility with every gate green.

2. **`load()` in ScenarioAuthoringModal gates on the debounced validation, not the fresh one.** `src/web/src/components/scenarios/ScenarioAuthoringModal.tsx:189-192` computes `validationNow().compiled` but then checks `!yamlValidation.valid` (the 300 ms-debounced state) — a just-typed valid edit is refused, and the error toast quotes the stale `yamlValidation.error` rather than the fresh one.

3. **`scenarios/ScenarioAuthoringModal.tsx:239` ships a grammar bug pinned by its own test.** The first-publish toast interpolates `${report.steps.length}` into "pack flight-tested (1 steps reachable)" — `src/web/src/components/scenarios/ScenarioAuthoringModal.w59.test.tsx:239` pins the ungrammatical string, so any pluralisation fix must update the test.

4. **`mathworks/SimulinkModelViewerModal.download.test.tsx:52-55` contains vacuous assertions.** `const text = '';` followed by `expect(text).not.toContain('queued for download')` / `not.toMatch(/downloaded? (to|in)/i)` — both can never fail. The suite's real discriminators are the `toBeDisabled()` and label/title checks; the negative-claim pins the file exists for are dead. The same file also uses the jest-dom `toBeDisabled` matcher the folder's house rule bans.

5. **`multiplayer/MultiplayerRoomModal.w59.test.tsx`/`.test.tsx` split on jest-dom and the error-listener mock shape.** `MultiplayerRoomModal.test.tsx:367,378,384-388` use `toHaveClass`, and `MultiplayerRoomModal.w59.test.tsx:51` builds a hoisted `errorListeners` set that `beforeEach` never clears in that file (it is cleared only in `.w68`/`.test` suites) — leaked error listeners between cases would surface as a `.w59` failure of the "unsubscribes the error listener" test, a cross-suite ordering hazard rather than a product bug.

6. **RecordingImportButton has no direct test in its own folder.** `src/web/src/components/replay/RecordingImportButton.tsx` — neither replay suite exercises the button's size-cap, `file.text()` rejection, parse-throw, or same-file re-pick paths; the 25 MB guard and the error-list rendering are reachable only through whatever an out-of-slice suite happens to cover.

7. **Stale citations and header drift across several components.** `debrief/MissionDebriefModal.w59.test.tsx:57` cites `MissionDebriefModal.tsx:91` for the default horizon (actually `:162`); `fleet/ConstellationFleetView.test.tsx:108-117` cites `:364` for the pass cell (actually `:344`); `commercial/PricingModal.tsx:12` says "TEN RULES" over 12; `mathworks/SimulinkModelViewerModal.download.test.tsx` describes a "Download SLX Bundle" button that no longer exists (renamed `SLX Bundle (unavailable…)`); `ui/SeverityChip.tsx:6-9` claims class/label maps are "exported" when both are module-private; `pilot/PilotReportModal.tsx:29-32` says `max-w-4xl` while the panel is `max-w-5xl`; `adoption/AdoptionWorkspace.tsx:81-82` describes a `hashchange` listener that is never registered.

8. **FOD rulebook single-sourcing stops at THERMAL/COMMS.** `src/web/src/components/fod/FlightOpsRulebookModal.tsx:93,102,111,120` — THERMAL-01/02 and COMMS-01/02 trigger thresholds remain hard-coded prose while ADCS/EPS/PROP were moved to `FOD_THRESHOLDS`; `instructor/InstructorControlPanel.tsx:304` still hard-codes "24 V redline" against the shared 24.5 V bus tier.

9. **MID-tier dead or misleading code.** `live/RealDataStreamingModal.test.tsx:57` mocks `opssatCacheIsFresh` as a *different* fn from `feed.opssatCacheIsFresh`, so a staleness override through `feed` cannot reach the component in that file; `ai/AICoPilotModal.tsx:383` promises to flush a trailing partial SSE frame in a comment with no implementing code; `mathworks/SimulinkModelViewerModal.tsx:232` "> 0.050 (Stall)" contradicts the same file's note that the engine ramps to 0.085; `instructor/InstructorControlPanel.tsx:207-323` is mis-indented but compiles.

10. **`chat/honesty copy` anomalies worth a human decision.** `ml/MLAnomalyMonitorModal.tsx:681` renders `Date.now()`-based "Ns ago" that freezes once the 4 s status poll stops (`:418`); `live/RealDataStreamingModal.tsx:629` reads `opssatCacheIsFresh()` at render so the stale arm can only refresh on a poll-driven re-render; `spaceweather/SpaceWeatherHUDModal.tsx:219` `isReportable(solarWindSpeed ?? NaN)` is a correct-but-opaque idiom; `theater/MissionTheaterModal.chainverdict.test.tsx:165` is named "still reports a verified session as verified" while its body asserts the invalid-signature accusation.