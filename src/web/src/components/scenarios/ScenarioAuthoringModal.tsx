import React, { useEffect, useId, useMemo, useState } from 'react';
import { parseDocument } from 'yaml';
import { FDIRScenario } from '../../types/satellite';
import {
  FileCode, CheckCircle2,
  Code, Sparkles, Copy, X, AlertTriangle, UploadCloud
} from 'lucide-react';
import { showToast } from '../../utils/toast';
// A11 MAJOR-2: the modal no longer hand-validates its own legacy DSL dialect. It
// compiles through the SAME canonical pipeline the scenario library uses:
//   validateScenarioAgainstSchema (loader.ts, composed from @shared/scenarioSchema)
//   + compileScenario (loader.ts, fault support checked against @shared/faultNames).
// One DSL, one validator, one compiler — no split-brain, no false PASS.
import { compileScenario, validateScenarioAgainstSchema } from '../../scenarios/loader';
import { normalizeFaultType, SUPPORTED_FAULT_TYPES } from '../../scenarios/faultRouting';
import { publishScenarioPack } from '../../services/scenarioPackService';
import { twinStore } from '../../state/twinStore';
// ADV-06: flight-test the pack against the headless twin before publish.
import { flightTestScenarioAsync, type FlightTestReport } from '../../sim/packFlightTest';

interface ScenarioAuthoringModalProps {
  onAddCustomScenario: (scenario: FDIRScenario) => void;
  onClose: () => void;
}

/**
 * A11 MAJOR-2: the default template is written in the CANONICAL DSL — SCN- id
 * pattern, code/summary/trigger_time_s, `steps` with action_required +
 * consequences_if_skipped, and success_criteria (see scenarios/scenario.schema.json
 * and src/shared/scenarioSchema.ts). SCN-ADCS-05 does not collide with the four
 * bundled library ids (SCN-ADCS-01/03, SCN-EPS-02, SCN-PROP-04).
 */
const DEFAULT_CANONICAL_YAML = `scenario_id: SCN-ADCS-05
code: ADCS-RW-005
title: "Reaction Wheel #3 Tachometer Jitter & Hall Sensor Noise"
subsystem: adcs
difficulty: Elevated
summary: >-
  High-frequency noise in the Hall effect speed sensor induces spurious speed feedback
  oscillations, causing attitude jitter and motor current ripple.
historical_analog: "ESA OPS-SAT experiment anomaly log (2022-04-18) & Kepler RW failure"
trigger_time_s: 5
recommended_telemetry_lookups: [ADCS_RW3_SPEED_RPM, ADCS_RW3_CURRENT_AMPS, ADCS_PITCH_RATE_DEGS]

inject:
  target_component: "reaction_wheel[3]"
  fault_type: RW2_BEARING_DEGRADATION
  onset_time_s: 5.0
  intensity: 1.0
  parameters:
    noise_variance_rpm: 85.0
    current_ripple_amps: 0.22

steps:
  - id: step_detect_jitter
    phase: detect
    label: "1. Acknowledge RW-3 Speed Tachometer Noise Alarm"
    description: "Inspect ADCS high-rate telemetry strip chart. Identify oscillatory current ripple on RW-3 motor driver."
    action_required: "Acknowledge the ADCS tachometer-noise alarm on the annunciator."
    consequences_if_skipped: "Attitude deadband violation will abort the optical payload imaging pass."
    time_limit_s: 40

  - id: step_switch_filtering
    phase: isolate
    label: "2. Deselect the Degraded Wheel and Engage Redundant RW-4"
    description: "Command the ADCS onboard computer to deselect the degraded wheel and spin up the cold spare."
    command_snippet: "ADCS_SWITCH_WHEEL_SPARE()"
    action_required: "Execute ADCS_SWITCH_WHEEL_SPARE()."
    consequences_if_skipped: "Motor driver overheating."
    time_limit_s: 60

  - id: step_verify_stability
    phase: verify
    label: "3. Verify Attitude Rate Damping < 0.005 deg/s"
    description: "Confirm satellite body rates damp back to nominal pointing accuracy."
    action_required: "Observe attitude-rate telemetry stabilization."
    consequences_if_skipped: "Persistent attitude drift."
    time_limit_s: 45

success_criteria:
  - "RW-3 speed variance bounded < 15 RPM"
  - "Body rates dampened < 0.005 deg/s"
  - "Zero uncommanded thruster firings"
`;

interface YamlValidationResult {
  valid: boolean;
  error: string | null;
  /** Parsed YAML mapping (metadata mirror for the form), null when unparseable. */
  data: Record<string, unknown> | null;
  /** Compiled canonical scenario — present exactly when `valid` is true. */
  compiled: FDIRScenario | null;
}

export const ScenarioAuthoringModal: React.FC<ScenarioAuthoringModalProps> = ({
  onAddCustomScenario,
  onClose,
}) => {
  const headingId = useId();
  const [isPublishing, setIsPublishing] = useState(false);
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  // ── ADV-06: physics-grounded pack validation ("flight-tested packs") ─────
  // W59: `testedYaml` is the SOURCE TEXT the current report was produced from. The
  // publish gate below reuses `flightTest.report` whenever it is non-null, and that
  // reuse was UNSCOPED to the document: editing the YAML left the previous report in
  // state, so the very next "Save to Server" shipped the EDITED pack while being
  // waved through on the verdict of the PREVIOUS text. A pack whose whole point is
  // that it was flight-tested could therefore reach the server untested, carrying a
  // green "✓ FLIGHT-TESTED" badge. Keying the report to the exact text it was
  // computed from makes the gate self-invalidating.
  const [flightTest, setFlightTest] = useState<{ status: string; report?: FlightTestReport; running: boolean }>({ status: '', running: false });
  const [yamlCode, setYamlCode] = useState(DEFAULT_CANONICAL_YAML);
  // P2: debounce the validation input — parseDocument + canonical
  // validation + compile run ~300 ms after the last keystroke, not per
  // keystroke. The editor itself stays on `yamlCode` (immediate).
  const [debouncedYaml, setDebouncedYaml] = useState(yamlCode);
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedYaml(yamlCode), 300);
    return () => window.clearTimeout(id);
  }, [yamlCode]);
  // P2: the debounce must not silently compile a stale document on Flight
  // Test / Save / Publish — those actions call `validationNow()` below
  // (compile the exact on-screen text) instead of the debounced mirror.
  // W59: the exact YAML the current flight-test verdict belongs to. See the state
  // comment above — this is what makes "flight-tested" a claim about the document
  // that is about to be published rather than about whatever was authored earlier.
  const [testedYaml, setTestedYaml] = useState<string | null>(null);

  /** Single validation/compile path over an explicit text (see A11 steps below). */
  const validateYaml = (text: string): YamlValidationResult => {
    const invalid = (error: string): YamlValidationResult => ({ valid: false, error, data: null, compiled: null });
    try {
      const doc = parseDocument(text);
      if (doc.errors.length) return invalid(doc.errors[0].message);
      const data = doc.toJSON() as Record<string, unknown> | null;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return invalid('Scenario must be a YAML mapping.');
      }
      const inject = (data.inject && typeof data.inject === 'object' && !Array.isArray(data.inject)
        ? data.inject
        : {}) as Record<string, unknown>;
      if (!('steps' in data) && ('fdir_checklist' in data || 'acceptance_criteria' in data)) {
        return invalid('Legacy DSL — migrate to steps: the canonical schema requires steps/success_criteria (fdir_checklist/acceptance_criteria are no longer accepted).');
      }
      const schemaErrors = validateScenarioAgainstSchema(data);
      if (schemaErrors.length) return invalid(schemaErrors[0]);
      if (!normalizeFaultType(inject.fault_type)) {
        return invalid(`/inject/fault_type: "${String(inject.fault_type)}" is not a supported fault (supported: ${SUPPORTED_FAULT_TYPES.join(', ')} and the alias names in shared/faultNames.ts).`);
      }
      const compiled = compileScenario(text, 'authoring://modal');
      if (!compiled) {
        // Unreachable in practice (schema + fault checks passed); never a silent PASS.
        return invalid('Scenario failed canonical compilation — see loader diagnostics.');
      }
      return { valid: true, error: null, data, compiled };
    } catch (error) {
      return invalid(error instanceof Error ? error.message : 'Invalid YAML.');
    }
  };

  /**
   * A11 MAJOR-2: single validation/compile path (render path, debounced).
   *  1. YAML must parse and be a mapping.
   *  2. Legacy DSL (fdir_checklist / acceptance_criteria, no `steps`) is REJECTED
   *     with an honest migration error — it can never reach a false PASS.
   *  3. The canonical schema validator (shared vocabulary from @shared/scenarioSchema)
   *     produces path-qualified errors.
   *  4. fault_type must resolve through the shared fault-name table (pre-checked so an
   *     unsupported fault surfaces as a clean error, not loader diagnostics spam).
   *  5. compileScenario (the library's own compiler) yields the FDIRScenario that the
   *     simulator, the flight test and the publish round-trip all consume.
   */
  const yamlValidation = useMemo<YamlValidationResult>(() => validateYaml(debouncedYaml), [debouncedYaml]);
  // Actions compile the EXACT on-screen text (bypassing the 300 ms debounce
  // lag for the compile below, while the render path above stays debounced).
  const validationNow = () => validateYaml(yamlCode);

  /** Metadata form mirrors the YAML — the document is the single source of truth. */
  const metaField = (key: string): string => {
    const value = yamlValidation.data?.[key];
    return value === undefined || value === null ? '—' : String(value);
  };

  const handleSaveScenario = () => {
    const compiled = validationNow().compiled;
    if (!yamlValidation.valid || !compiled) {
      showToast(`Cannot compile scenario: ${yamlValidation.error}`, 'error');
      return;
    }
    // Runtime id is timestamped so an authored pack can never shadow a bundled
    // library id (campaign resolution matches on FDIRScenario.id); the authored
    // scenario_id/code remain visible via code + customYamlSource.
    const newScenario: FDIRScenario = {
      ...compiled,
      id: `SCN-${Date.now()}`,
      customYamlSource: yamlCode,
    };
    onAddCustomScenario(newScenario);
    showToast(`Scenario [${newScenario.code}] compiled against the canonical schema and loaded with ${newScenario.steps.length} procedure steps.`, 'success');
    onClose();
  };

  /**
   * ADV-06: flight-test the pack against the headless twin. A11 MAJOR-2: the replay
   * reads the COMPILED canonical steps (never a legacy fdir_checklist), so what is
   * tested is exactly what the simulator will run.
   */
  const runFlightTest = async (): Promise<FlightTestReport | null> => {
    // W59: capture the text this run is about, BEFORE the await. Reading `yamlCode`
    // after the await would race an operator who keeps typing during a 30 s headless
    // run and would tag the verdict to a document the run never saw.
    const testedText = yamlCode;
    const compiled = validationNow().compiled;
    if (!compiled || !compiled.steps.length) return null;
    const steps = compiled.steps.map((step) => ({
      id: step.id,
      phase: step.phase,
      commandSnippet: step.commandSnippet,
      timeLimitS: step.timeLimitSeconds,
    }));
    setFlightTest({ status: 'Flight-testing on the headless twin (fault ramp + step replay, deterministic)…', running: true });
    try {
      const report = await flightTestScenarioAsync(
        {
          faultType: compiled.faultType ?? SUPPORTED_FAULT_TYPES[0],
          intensity: compiled.injectParams && typeof compiled.injectParams.intensity === 'number' ? compiled.injectParams.intensity : 1.0,
          injectParams: compiled.injectParams,
          onsetTimeS: compiled.triggerTimeSeconds,
          steps,
        },
        { missionStartMs: Date.UTC(2026, 0, 1, 0, 0, 0), maxSimSeconds: 240 }
      );
      // W59: the verdict is bound to `testedText`. If the operator has edited the YAML
      // while the run was in flight, `testedText !== yamlCode` and the gate will not
      // honour this report — an honest "re-test the current text", never a stale pass.
      setFlightTest({ status: '', running: false, report });
      setTestedYaml(testedText);
      return report;
    } catch (e) {
      setFlightTest({ status: `Flight test failed: ${e instanceof Error ? e.message : String(e)}`, running: false });
      setTestedYaml(testedText);
      return null;
    }
  };

  /**
   * ENH-04: "Save to server" round-trip. Publishes the raw YAML to
   * POST /api/scenarios/packs (instructor JWT), then hot-reloads the pack
   * library through the twin store so the new scenario appears in the console
   * without a rebuild. The server validates against the SAME shared schema
   * constants (@shared/scenarioSchema), so a modal-PASS is a server-PASS.
   */
  const handlePublishToServer = async () => {
    // P2: gate and derive the pack id from the exact on-screen text so a
    // 300 ms debounce lag can never publish the previous document.
    const now = validationNow();
    if (!now.valid || !now.data) {
      showToast(`Cannot publish: ${now.error}`, 'error');
      return;
    }
    // ADV-06: flight-test FIRST — an untested pack is blocked from publish.
    //
    // W59: the report is reusable ONLY when it was computed from the exact text about
    // to be published. Pre-fix `flightTest.report ?? (await runFlightTest())` accepted
    // any prior verdict, so editing the YAML after a PASS shipped the edit untested
    // while the footer still showed a green "✓ FLIGHT-TESTED" badge. `staleReport` is
    // that usable verdict; when the document moved on, the only honest options are to
    // re-test now or refuse, and re-testing is the one that keeps the operator's flow.
    const staleReport = testedYaml === yamlCode ? flightTest.report : undefined;
    const report = staleReport ?? (await runFlightTest());
    if (report && !report.pass) {
      showToast(`Pack flight test failed: ${report.verdict}`, 'error');
      return;
    }
    // ADV-06: a null report means the headless run produced NO verdict at all —
    // `runFlightTest` returns null (not a report) when the run itself fails rather
    // than the verdict, i.e. `flightTestScenarioAsync` rejects (FlightTestTimeoutError
    // when the worker took the pack and the 90 s budget expired, FlightTestRuntimeError
    // when the twin threw off-thread). The guard above only catches a FAILING verdict
    // (`report && !report.pass`), which is false for null — so pre-fix an erroring run
    // fell straight through to publish with a plain success toast: an untested pack
    // reaching the server, exactly what the "flight-test FIRST" line above forbids.
    // The W59 stale-report fix closed the STALE-verdict hole; this closes the no-verdict
    // half of the same gate. Block it and say so instead of shipping untested.
    if (!report) {
      showToast('Pack could not be flight-tested — the headless run produced no verdict; nothing was published.', 'error');
      return;
    }
    // Derive a filesystem-safe pack id from the YAML's scenario_id (schema-required).
    const rawId = String((now.data as Record<string, unknown>).scenario_id);
    const packId = rawId.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    if (!packId) {
      showToast('Cannot derive a pack id from scenario_id — set a valid scenario_id first.', 'error');
      return;
    }
    setIsPublishing(true);
    setServerErrors([]);
    publishScenarioPack(packId, yamlCode)
      .then((result) => {
        if (result.ok) {
          // W59: describe the verdict THIS publish was gated on (`report`), not
          // `flightTest.report` from the render closure. The two disagree exactly when
          // the gate just ran a fresh test, which is the case where the claim matters
          // most — pre-fix a re-tested pack published without the flight-tested note
          // because the closure still held the (edited-away) old report.
          const status = report?.pass
            ? `${result.message} — pack flight-tested (${report.steps.length} steps reachable)`
            : result.message;
          showToast(status, 'success');
          // NEW-SAM-1: a refresh rejection AFTER an accepted publish is a DEGRADED
          // state, not a failed publish — the POST already returned 2xx, the pack IS
          // stored. It must never fall into the generic publish catch below (that told
          // the operator "Publish failed unexpectedly." about a publish that succeeded).
          // K1-12 deliberately left refreshScenarioPacks rejectable (loadScenarioPacks
          // has no try/catch by contract), so swallowing it here would reopen K1-12:
          // report the throw (console.error with context) AND announce it honestly.
          return twinStore.refreshScenarioPacks().catch((err: unknown) => {
            console.error('[ScenarioAuthoringModal] pack published, but the scenario library could not reload:', err);
            showToast(
              'Pack is published and stored on the server, but the scenario library could not reload — the new pack may be missing until the page is refreshed.',
              'warning',
            );
          });
        }
        setServerErrors(result.errors.length ? result.errors : [result.message]);
        showToast(result.message, 'error');
      })
      .catch(() => showToast('Publish failed unexpectedly.', 'error'))
      .finally(() => setIsPublishing(false));
  };

  const handleFlightTestButton = () => {
    void runFlightTest();
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel text-mcc-text border border-mcc-line-strong max-w-5xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-4 border-b border-mcc-line flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-mcc-info/15 border border-mcc-info/40 text-mcc-info">
              <FileCode className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={headingId} className="text-sm font-bold text-mcc-text">
                  FDIR SCENARIO AUTHORING STUDIO & YAML COMPILER
                </h2>
                <span className="bg-mcc-info/15 text-mcc-info border border-mcc-info/40 text-[10px] px-2 py-0.5 font-bold">
                  Canonical DSL
                </span>
              </div>
              <p className="text-[11px] text-mcc-dim mt-0.5">
                Author Custom Failure Modes · Stochastic Physics Curves · scenario.schema.json Validation (shared vocabulary)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close scenario authoring studio"
            title="Close scenario authoring studio"
            className="text-mcc-dim hover:text-mcc-text p-1.5 border border-transparent hover:border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Studio Content Grid */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden">
          {/* Left Column: Metadata mirrored from the YAML (single source of truth) */}
          <div className="w-full md:w-5/12 md:border-r border-b md:border-b-0 border-mcc-line p-4 sm:p-5 space-y-3.5 md:overflow-y-auto bg-mcc-panel">
            <span className="text-[11px] font-bold text-mcc-info uppercase block">
              Scenario Metadata (mirrored from YAML)
            </span>
            <p className="text-[10px] text-mcc-dim">
              The YAML document is the single source of truth — edit it in the editor on the
              right. These fields reflect the parsed document and are validated against the
              canonical scenario schema shared with the server.
            </p>

            <div className="space-y-1">
              <label className="text-[10px] text-mcc-dim font-bold">Scenario ID / Code</label>
              <input
                type="text"
                readOnly
                value={`${metaField('scenario_id')} / ${metaField('code')}`}
                className="w-full mcc-inset px-3 py-1.5 text-mcc-text cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] text-mcc-dim font-bold">Scenario Title</label>
              <input
                type="text"
                readOnly
                value={metaField('title')}
                className="w-full mcc-inset px-3 py-1.5 text-mcc-text cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[10px] text-mcc-dim font-bold">Subsystem Target</label>
                <input
                  type="text"
                  readOnly
                  value={metaField('subsystem')}
                  className="w-full mcc-inset px-2.5 py-1.5 text-mcc-text cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[10px] text-mcc-dim font-bold">Difficulty Grade</label>
                <input
                  type="text"
                  readOnly
                  value={metaField('difficulty')}
                  className="w-full mcc-inset px-2.5 py-1.5 text-mcc-text cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[10px] text-mcc-dim font-bold">Historical Space Mission Analog</label>
              <input
                type="text"
                readOnly
                value={metaField('historical_analog')}
                className="w-full mcc-inset px-3 py-1.5 text-mcc-text cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] text-mcc-dim font-bold">Anomaly Physical Summary</label>
              <textarea
                rows={3}
                readOnly
                value={metaField('summary')}
                className="w-full mcc-inset p-2.5 text-mcc-text text-[11px] resize-none cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              />
            </div>

            <div className="p-3 bg-mcc-nominal/15 border border-mcc-nominal/40 space-y-1 text-[10px] text-mcc-dim">
              <div className="flex items-center space-x-1.5 text-mcc-nominal font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Simulink Parameter Mapping Compatible</span>
              </div>
              <p>Scenario DSL compiles into deterministic injection vectors executed by the in-browser physics engine (src/web/src/sim/physicsEngine.ts) — no external solver in this build.</p>
            </div>
          </div>

          {/* Right Column: Interactive YAML Code Editor */}
          <div className="w-full md:w-7/12 p-4 sm:p-5 flex flex-col space-y-3 bg-mcc-panel min-h-[260px] md:min-h-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-mcc-caution uppercase flex items-center space-x-1.5">
                <Code className="w-3.5 h-3.5" />
                <span>YAML Scenario Definition DSL (canonical)</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  // HONEST-COPY: `writeText` is async — the old handler fired the
                  // "copied" success toast WITHOUT awaiting it, so a rejected write
                  // (permission denied / background tab / clipboard busy) or an
                  // absent `navigator.clipboard` (non-secure context) still read as
                  // a copy. Await the write; report success only on resolve, and on
                  // reject/throw tell the operator to copy by hand instead of
                  // claiming what did not happen.
                  void (async () => {
                    try {
                      await navigator.clipboard.writeText(yamlCode);
                      showToast('YAML DSL copied to clipboard.', 'success');
                    } catch {
                      showToast('Copy to clipboard failed — select the YAML text and copy it manually.', 'warning');
                    }
                  })();
                }}
                className="px-2.5 py-1 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text text-[10px] flex items-center space-x-1 border border-mcc-line-strong font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              >
                <Copy className="w-3 h-3" />
                <span>Copy YAML</span>
              </button>
            </div>

            <textarea
              value={yamlCode}
              onChange={(e) => setYamlCode(e.target.value)}
              className="flex-1 w-full min-h-[220px] mcc-inset p-3.5 text-mcc-nominal font-mono text-[11px] leading-relaxed resize-none focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent focus:border-mcc-accent"
              spellCheck={false}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-3.5 border-t border-mcc-line flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
          <div className={`text-[11px] flex items-center space-x-1.5 ${yamlValidation.valid ? 'text-mcc-nominal' : 'text-mcc-critical'}`}>
            {yamlValidation.valid ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
            <span>Schema Check: <strong className="font-bold">{yamlValidation.valid ? 'PASS (YAML + canonical scenario schema + supported fault)' : yamlValidation.error}</strong></span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {serverErrors.length > 0 && (
              <span className="text-[10px] text-mcc-critical font-bold max-w-[280px] truncate" title={serverErrors.join('\n')}>
                Server: {serverErrors[0]}{serverErrors.length > 1 ? ` (+${serverErrors.length - 1} more)` : ''}
              </span>
            )}
            {flightTest.status && (
              <span className="text-[10px] text-mcc-info font-bold max-w-[320px] truncate">{flightTest.status}</span>
            )}
            {flightTest.report && (
              // W59: the badge is a claim ABOUT THE CURRENT DOCUMENT, so it is gated on
              // the same `testedYaml === yamlCode` condition as the publish gate. After
              // an edit the old verdict belongs to text that no longer exists — showing
              // "✓ FLIGHT-TESTED" then would be the same lie the gate would have told,
              // just quieter. The "CHANGES NOT RE-TESTED" arm keeps the information the
              // operator needs to know WHY the verdict stopped applying.
              <span
                className={`text-[10px] font-bold max-w-[340px] truncate ${
                  testedYaml !== yamlCode ? 'text-mcc-caution' : flightTest.report.pass ? 'text-mcc-nominal' : 'text-mcc-critical'
                }`}
                title={flightTest.report.verdict +
                  (flightTest.report.alarmTimings.length ? `\nFirst alarm: ${flightTest.report.alarmTimings[0].subsystem}/${flightTest.report.alarmTimings[0].severity} at T+${Number.isFinite(flightTest.report.alarmTimings[0].firedAt) ? flightTest.report.alarmTimings[0].firedAt.toFixed(0) : '—'}s` : '\nNo alarms fired') +
                  (flightTest.report.failures.length ? `\nFailing steps: ${flightTest.report.failures.map(f => f.id).join(', ')}` : '')}
              >
                {testedYaml !== yamlCode
                  ? '⟳ EDITED — CHANGES NOT RE-TESTED'
                  : flightTest.report.pass ? '✓ FLIGHT-TESTED' : '✗ FLIGHT TEST FAILED — see tooltip'}
                {testedYaml === yamlCode && ` · ${flightTest.report.steps.length} steps`}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 bg-mcc-panel hover:bg-mcc-line text-mcc-text border border-mcc-line-strong font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleFlightTestButton}
              disabled={!yamlValidation.valid || flightTest.running || isPublishing}
              className={`px-4 py-1.5 font-bold flex items-center space-x-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                yamlValidation.valid && !flightTest.running && !isPublishing
                  ? 'bg-mcc-info/15 hover:bg-mcc-info/25 text-mcc-info border border-mcc-info/50'
                  : 'bg-mcc-panel text-mcc-faint border border-mcc-line cursor-not-allowed'
              }`}
              title="ADV-06: simulate this pack on the headless twin — fault ramp + step replay — before you publish"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{flightTest.running ? 'Flight-testing…' : 'Flight Test'}</span>
            </button>
            <button
              type="button"
              onClick={handlePublishToServer}
              disabled={!yamlValidation.valid || isPublishing}
              className={`px-4 py-1.5 font-bold flex items-center space-x-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                yamlValidation.valid && !isPublishing
                  ? 'bg-mcc-nominal hover:bg-mcc-nominal/90 text-mcc-void'
                  : 'bg-mcc-panel text-mcc-faint border border-mcc-line cursor-not-allowed'
              }`}
              title="Publish this scenario to the server (instructor JWT) and hot-reload the library — flight-tested first (ADV-06)"
            >
              <UploadCloud className={`w-3.5 h-3.5 ${isPublishing ? 'animate-pulse' : ''}`} />
              <span>{isPublishing ? 'Publishing…' : 'Save to Server'}</span>
            </button>
            <button
              type="button"
              onClick={handleSaveScenario}
              disabled={!yamlValidation.valid}
              className={`px-4 py-1.5 font-bold flex items-center space-x-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                yamlValidation.valid
                  ? 'bg-mcc-info hover:bg-mcc-info/90 text-mcc-void'
                  : 'bg-mcc-panel text-mcc-faint border border-mcc-line cursor-not-allowed'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Compile & Load to Simulator</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
