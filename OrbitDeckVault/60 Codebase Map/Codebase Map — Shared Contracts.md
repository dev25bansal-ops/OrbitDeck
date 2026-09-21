---
tags: [architecture, codebase-map, standards, specification]
updated: 2026-09-21
---

# Codebase Map — Shared Contracts

> `src/shared` is the monorepo's anti-drift layer: eight hand-authored TypeScript modules that single-source the vocabulary both halves of the product must agree on. Verified 2026-09-21.

## 1 · The mechanism, and its one flaw

Web imports these via the `@shared/*` alias (`src/web/tsconfig.app.json:15-17`, `vite.config.ts:14`); the server imports them via **relative `../../shared/*.js`** (`server.ts:35,36,45,50,51,55`). Two resolution paths, one package. `src/shared/package.json` is only `{"type":"module"}` and `src/shared/tsconfig.json` is referenced by no script or CI job — the web app covers it transitively through imports.

The shared pieces are the **constant lists**. The validation *procedure* that consumes them is duplicated: `loader.ts:42-105` and `server.ts:2097-2160` are ~65 lines each doing the same checks. The claim that "drift becomes a compile error" (`scenarioSchema.ts:9-10`, `server.ts:2094-2095`) is therefore only half true — drop a rule from one copy and both still compile. See [[Codebase Map — Defect Register]] D-25.

## 2 · Contract inventory

| export | file:line | models | consumers |
|---|---|---|---|
| `SCHEMA_REQUIRED`, `SCHEMA_SUBSYSTEMS`, `SCHEMA_PHASES`, `SCHEMA_DIFFICULTIES`, `STEP_REQUIRED`, `SCENARIO_ID_PATTERN` | `scenarioSchema.ts:13,27,29,31,33,44` | scenario DSL vocabulary | web `loader.ts:9-17`; server `server.ts:28-35` → `validateScenarioPack` (`:2109,2114,2117,2120,2145,2152`) |
| `SUPPORTED_FAULT_TYPES`, `SupportedFaultType` | `faultNames.ts:13,20` | the 4 faults the twin has physics for | `loader.ts:6`, `faultRouting.ts`, `twinStore.ts`, `MultiplayerRoomModal.tsx`, `MissionDebriefModal.tsx` |
| `LIBRARY_SCENARIO_FAULTS`, `DEFAULT_FALLBACK_FAULT`, `normalizeFaultType` | `faultNames.ts:23,26,53` | id→fault map, 11 aliases | server `:51` → `ALLOWED_SCENARIOS` (`:951`); `faultRouting.ts` |
| `FLIGHT_COMMANDS`, `FlightCommand` | `commandVocabulary.ts:25,36` | 8 flight-qualified telecommands | `TelemetryDashboard`, `CommandConsole`, `commandConsoleLogic.ts`, `MissionDebriefModal`, `saraswatiToolUseService.ts`, `voiceIOService.ts`, `twinStore.ts` |
| `TRAINEE_ALLOWED_COMMANDS` | `commandVocabulary.ts:47` | trainee RBAC whitelist (2 commands) | **server gate** `server.ts:55,1000`; client filtering; asserted by `tests/unit/commandVocabulary.test.ts:41-45` |
| `VOICE_COMMAND_PHRASES` | `commandVocabulary.ts:60` | per-command push-to-talk grammar | `voiceIOService.ts` |
| `CertificateHashRecord`, `buildCertificateHashInput` | `aarCanonicalization.ts:21,42` | key-order-load-bearing SHA-256 input | `QualificationCertificateModal.tsx`; `persistence.ts:37,162,173` |
| `MissionRole`, `ClientToServerEvent`, `ServerToClientEvent`, `MirrorStatePayload`, `HostCommandPayload`, `RoomSessionView` | `roomEvents.ts:25,28,41,53,66,84,93` | socket contract, 6 client→server / 7 server→client | `socketService.ts`, `MultiplayerRoomModal.tsx`; server `:50,389` (type-only) |
| `FEDERATED_SUBSYSTEMS`, `RoundContribution`, `aggregateRound`, `roundResultCanonical`, `RoundReceipt` | `federatedRounds.ts:31,39,73,123,145` | FedAvg round contract + deterministic digest | `server.ts:39-45,1512,1668` |
| `JournalEvent`, `RoomJournal`, `verifyJournalChain`, `sha256Hex` | `missionJournal.ts:24,55,160,150` | tamper-evident seq-merged SHA-256 chain (WebCrypto + pure-JS fallback) | `server.ts:36`; `MissionTheaterModal.tsx` |

## 3 · Scenario DSL — two dialects, one live

**(A) Runtime-canonical** — `src/web/src/scenarios/library/NN_<CODE>.yaml`. Formal spec is `scenario.schema.json` (draft-07, `additionalProperties: true`); the runtime check is a hand-rolled subset in `loader.ts:42-105` with no ajv, mirrored server-side at `server.ts:2097-2160`.

Keys: `scenario_id` (`^SCN-[A-Z0-9]+-[0-9]{2,}$`), `code`, `title`, `subsystem` ∈ {adcs, eps, propulsion, thermal, comms}, `difficulty` ∈ {Standard, Elevated, Critical}, `summary`, `historical_analog`, `trigger_time_s` ≥ 0, `recommended_telemetry_lookups[]`, `inject{target_component, fault_type, onset_time_s, intensity 0.1–2, parameters}`, `telemetry_signatures[]`, `steps[]{id, phase, label, description, command_snippet, action_required, consequences_if_skipped, time_limit_s>0}`, `success_criteria[]`.

Invalid input → the scenario is **excluded from `SCENARIO_LIBRARY`** and pushed to `loaderDiagnostics` (`:113`, `:126-148`). It is never partially compiled. `fault_type` normalises through `faultNames.ts:38-51`; unknown → warn + `DEFAULT_FALLBACK_FAULT`. `compileScenario` (`:151-184`) maps snake_case → `FDIRScenario` camelCase; `inject.fault_type` + `parameters` become the `injectFault` arguments.

Keys present in YAML that the compiler **never reads**: `telemetry_signatures`, `inject.parameters`, `expected_alarm`, `apid`.

**(B) Legacy, dead** — `src/scenarios/**/*.yaml`. Uses `fdir_checklist` / `consequence_if_delayed` / `acceptance_criteria` and slug-style `scenario_id`s, and fails (A)'s validator on four required keys. Only its own README explains why that is harmless, and `ScenarioAuthoringModal.tsx:130` actively rejects it with "Legacy DSL — migrate to steps". All four files break validation and nothing loads them, so the breakage is invisible. `src/scenarios/comms/` and `src/scenarios/thermal/` are empty directories not even named by the README.

**(C) Campaign DSL** — `src/campaigns/pslv-c59.yaml`: `campaign_id`, `title`, `spacecraft`, `ground_stations[]`, `aar_baseline{expert_time_seconds, average_operator_time_seconds}`, `scenarios[]{at, scenario_id, inject{fault,intensity,onset_s}, pass{station,aos,los,max_elevation_deg}, fdir_phase, time_limit_s, success_criteria[], aar_briefing}`.

**No runtime validation at all.** `campaignOrchestrator.ts:191-199` `parseCampaign` is `JSON.parse` → else `yaml.parse` → bare `as Campaign` cast; a malformed `at` silently becomes `0` (`:117-122`). The only gate is build-time: `tests/unit/campaignYamlParity.test.ts:78-101` flattens 20 listed paths and diffs YAML against the two JSON copies. The file header at `:5-7` records that they **had already drifted** once. And CI's parity step compares JSON to JSON, never compiling the YAML — see [[Codebase Map — Testing And Gates]] §4.

## 4 · Conventions

*New scenario:* author under `src/web/src/scenarios/library/` — **not** `src/scenarios/`. Use `scenario_id: SCN-<SUBSYSTEM>-NN`, `steps:` not `fdir_checklist:`, `success_criteria:` not `acceptance_criteria:`, top-level `trigger_time_s:`, and per-step `action_required` + `consequences_if_skipped`. `inject.fault_type` must resolve to one of the four in `faultNames.ts:13-18` or its alias table.

*New vocabulary value:* edit `src/shared/scenarioSchema.ts` (or `faultNames.ts`) **first** — the constant lists are shared, so both validator call sites then see it.

*New shared module:* drop the file in `src/shared/*.ts`; there is deliberately no `index.ts` barrel. Import web-side as `@shared/x`, server-side as `../../shared/x.js`.

## 5 · Contradictions found in this layer

| claim | source | reality |
|---|---|---|
| "server.ts `InjectAnomalySchema` zod enum" imports the fault list | `faultNames.ts:6` | `server.ts:973` is a charset-only `regex(/^[A-Z0-9_]+$/)` and `:969-972` explicitly says the socket schema validates **structure, not vocabulary**. A reader believes fault names are server-enforced on the wire; they are not. |
| "the shared-invariants test suite" | `commandVocabulary.ts:44` | no suite by that name; assertions live in `src/web/tests/unit/commandVocabulary.test.ts:41-45` |
| median is order-independent so determinism survives | `federatedRounds.ts:70` | true about determinism, wrong about the estimator: `:91` uses `s[Math.floor(len/2)]`, the **upper** element for even counts, so with 2 contributors the sample cap is 4× the larger claim, not the median |
| `hostMode?: boolean` | `roomEvents.ts:106` | `@deprecated`, never populated by the gateway, kept "purely as a pass-through" — dead field on a live interface |

Related: [[Codebase Map — Server Gateway]] §6, [[Codebase Map — Data, Twin And ML]] §6, [[Codebase Map — Doc Accuracy Register]] §3.
