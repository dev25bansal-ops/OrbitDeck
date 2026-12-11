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
import { DialogShell } from '../layout/ModalChrome';

interface ScenarioAuthoringModalProps {
  /** ModalLayer owns the role and focus when this tool is hosted there. */
  hostedByModal?: boolean;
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
    friction_coeff_initial: 0.011
    friction_rate_per_sec: 0.0015
    friction_coeff_terminal: 0.085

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

/**
 * Guided first-run entry: starter templates offered in the "Start from a
 * template" row above the editor. Each YAML is written in the same canonical
 * DSL the loader enforces (SCHEMA_REQUIRED + step shape in
 * src/shared/scenarioSchema.ts, fault parameters per SUPPORTED_FAULT_PARAMETERS
 * in faultRouting.ts, command_snippet names from the flight-qualified
 * vocabulary), so a template is a valid pack the moment it lands in the editor
 * — pinned by ScenarioAuthoringModal.templates.test.tsx, which runs every
 * template through compileScenario with no loader diagnostics.
 *
 * scenario_ids (SCN-ADCS-11, SCN-EPS-11, SCN-ADCS-12) deliberately avoid the
 * ten bundled library packs (SCN-…-01…10) and the modal's initial document
 * (SCN-ADCS-05), so publishing a template as-is cannot shadow a shipped pack.
 * Success criteria reuse wordings with evaluable rules in
 * src/shared/successCriteria.ts (the same strings the library packs ship).
 */
export interface ScenarioTemplate {
  id: string;
  name: string;
  /** One-line hint shown as the button tooltip. */
  description: string;
  yaml: string;
}

export const SCENARIO_TEMPLATES: readonly ScenarioTemplate[] = [
  {
    id: 'minimal-drill',
    name: 'Minimal drill',
    description: 'Short two-step drill at half intensity — acknowledge and verify',
    yaml: `scenario_id: SCN-ADCS-11
code: ADCS-RW-011
title: "Minimal Drill: Reaction Wheel Friction"
subsystem: adcs
difficulty: Standard
summary: >-
  A short first drill: RW-2 friction ramps up gently at half intensity, so the
  operator can practise acknowledging the alarm and verifying that attitude
  rates stay bounded before trying the full library packs.
historical_analog: "Kepler reaction wheel mechanical failures (2010-2013)"
trigger_time_s: 5
recommended_telemetry_lookups: [RW_CURRENT_DRAW, ATTITUDE_RATES]

inject:
  target_component: "reaction_wheel[2]"
  fault_type: RW2_BEARING_DEGRADATION
  onset_time_s: 5.0
  intensity: 0.5
  parameters:
    friction_coeff_initial: 0.011
    friction_rate_per_sec: 0.001
    friction_coeff_terminal: 0.05

telemetry_signatures:
  - parameter: ADCS_RW2_CURRENT_AMPS
    nominal_envelope: [0.35, 0.45]
    warning_threshold: 0.55
    critical_threshold: 0.85
    apid: 0x102
  - parameter: ADCS_PITCH_RATE_DEGS
    nominal_envelope: [-0.005, 0.005]
    critical_threshold: 0.05
    apid: 0x101

steps:
  - id: step_detect_rw
    phase: detect
    label: "1. Acknowledge the RW-2 Friction Alarm"
    description: "Acknowledge the ADCS annunciator and confirm RW-2 current draw is climbing past its nominal band."
    action_required: "Acknowledge the RW-2 alarm on the ADCS panel."
    consequences_if_skipped: "The friction ramp continues unchecked and body rates grow toward the attitude deadband."
    time_limit_s: 45

  - id: step_verify_rates
    phase: verify
    label: "2. Verify Body Rates Stay Bounded"
    description: "Watch the attitude-rate strip chart and confirm rates settle back under 0.005 deg/s."
    action_required: "Confirm attitude-rate telemetry is back inside the nominal envelope."
    consequences_if_skipped: "An unbounded drift goes unnoticed and contaminates the rest of the drill."
    time_limit_s: 45

success_criteria:
  - "Spacecraft body rates < 0.005°/s"
  - "Recovery completed within 150 seconds (step budgets sum to 90 s + 60 s margin)"
`,
  },
  {
    id: 'battery-fault',
    name: 'Battery fault',
    description: 'EPS thermal runaway — isolate the cell, then shed loads',
    yaml: `scenario_id: SCN-EPS-11
code: EPS-BAT-011
title: "Battery Cell #2 Thermal Runaway"
subsystem: eps
difficulty: Elevated
summary: >-
  An internal short in Battery Cell #2 drives exothermic heating and voltage
  decay. Isolate the faulted cell first, then shed non-essential loads to
  protect the healthy string.
historical_analog: "Mars Global Surveyor battery overheating incident (2006)"
trigger_time_s: 5
recommended_telemetry_lookups: [BAT_CELL_VOLTAGE, BAT_TEMPERATURE, BUS_VOLTAGE]

inject:
  target_component: "battery.cells[2]"
  fault_type: BATTERY_CELL2_THERMAL_RUNAWAY
  onset_time_s: 5.0
  intensity: 1.0
  parameters:
    exothermic_heating_rate_c_per_sec: 0.8
    terminal_temperature_c: 88.0
    voltage_decay_rate_v_per_sec: 0.03

telemetry_signatures:
  - parameter: EPS_BAT_CELL2_TEMP_C
    nominal_envelope: [15.0, 25.0]
    warning_threshold: 35.0
    critical_threshold: 45.0
    apid: 0x202
  - parameter: EPS_BAT_CELL2_VOLTAGE_V
    nominal_envelope: [3.8, 4.15]
    critical_threshold: 3.2
    apid: 0x202
  - parameter: EPS_BUS_VOLTAGE_V
    nominal_envelope: [27.5, 28.5]
    critical_threshold: 24.5
    apid: 0x201

steps:
  - id: step_detect_bat
    phase: detect
    label: "1. Acknowledge the EPS Emergency Alarm"
    description: "Acknowledge the annunciator and confirm Cell #2 temperature is rising through the 35 C warning band."
    action_required: "Acknowledge the EPS emergency alarm on the top annunciator."
    consequences_if_skipped: "The cell keeps heating and the fault can propagate to adjacent cells."
    time_limit_s: 30

  - id: step_isolate_cell
    phase: isolate
    label: "2. Isolate Faulty Cell #2 via SSR Bypass"
    description: "Open solid-state relay SSR-BAT-02 to take Cell #2 off the battery string."
    command_snippet: "EPS_ISOLATE_BATTERY_CELL(cellId=2)"
    action_required: "Send the battery cell isolation command sequence."
    consequences_if_skipped: "A hot cell left paralleled drags the string voltage down toward a bus collapse."
    time_limit_s: 60

  - id: step_shed_loads
    phase: recover
    label: "3. Shed Non-Essential Loads"
    description: "Reduce bus demand so the healthy cells carry the spacecraft through the transient."
    command_snippet: "EPS_SHED_NONESSENTIAL_LOADS"
    action_required: "Uplink the non-essential load-shed command."
    consequences_if_skipped: "The remaining string keeps sourcing the full payload demand with no margin."
    time_limit_s: 60

  - id: step_verify_eps
    phase: verify
    label: "4. Verify Bus Voltage and Cell Temperature Quench"
    description: "Confirm Cell #2 current has dropped to 0 A, the bus is stable, and the cell temperature is falling."
    action_required: "Confirm nominal EPS health status indicators."
    consequences_if_skipped: "An unverified string can re-fault on the next eclipse entry."
    time_limit_s: 45

success_criteria:
  - "Battery Cell #2 isolated and current drops to 0A"
  - "Recovery completed within 240 seconds (step budgets sum to 195 s + 45 s margin)"
`,
  },
  {
    id: 'attitude-drift',
    name: 'Attitude drift',
    description: 'ST-1 lock loss — switch to ST-2, then watchdog-reset ST-1',
    yaml: `scenario_id: SCN-ADCS-12
code: ADCS-ST-012
title: "Star Tracker Lock Loss and Attitude Drift"
subsystem: adcs
difficulty: Critical
summary: >-
  A single-event upset corrupts Star Tracker #1 pattern matching, so attitude
  estimation drifts open-loop. Switch navigation to Star Tracker #2, then
  watchdog-reset ST-1 to restore redundancy.
historical_analog: "Deep Space 1 autonomous navigation optical blindness (1998)"
trigger_time_s: 5
recommended_telemetry_lookups: [STAR_COUNT, QUATERNION_RESIDUAL, YAW_DRIFT_RATE]

inject:
  target_component: "star_trackers[1]"
  fault_type: STAR_TRACKER_LOCK_LOSS
  onset_time_s: 5.0
  intensity: 1.0
  parameters:
    tracked_stars_drop_to: 1

telemetry_signatures:
  - parameter: ADCS_ST1_TRACKED_STARS
    nominal_envelope: [12, 20]
    critical_threshold: 3
    apid: 0x101
  - parameter: ADCS_YAW_RATE_DEGS
    nominal_envelope: [-0.005, 0.005]
    critical_threshold: 0.05
    apid: 0x101

steps:
  - id: step_detect_st
    phase: detect
    label: "1. Acknowledge the Star Tracker Lock Loss Alarm"
    description: "Acknowledge the ADCS alarm and confirm ST-1 tracked stars have collapsed below the 3-star critical threshold."
    action_required: "Acknowledge the ST-1 loss-of-lock alarm."
    consequences_if_skipped: "Attitude drift mispoints the communications antenna and the downlink is lost."
    time_limit_s: 40

  - id: step_switch_st2
    phase: recover
    label: "2. Switch Navigation to Star Tracker #2"
    description: "Designate ST-2 as the primary attitude reference so estimation recovers on a healthy sensor."
    command_snippet: "ADCS_SWITCH_SECONDARY_STAR_TRACKER"
    action_required: "Execute the navigation source transfer to ST-2."
    consequences_if_skipped: "Attitude control keeps steering on corrupted quaternion estimates and diverges."
    time_limit_s: 60

  - id: step_reset_st1
    phase: recover
    label: "3. Watchdog-Reset Star Tracker #1"
    description: "Warm-reboot ST-1 to clear the upset and restore star pattern matching."
    command_snippet: "ADCS_RESET_STAR_TRACKER(trackerId=1)"
    action_required: "Execute the ST-1 watchdog reset."
    consequences_if_skipped: "The spacecraft is left without attitude-sensor redundancy."
    time_limit_s: 60

  - id: step_verify_st
    phase: verify
    label: "4. Verify Dual Lock and Bounded Body Rates"
    description: "Confirm both star trackers report valid lock and body rates are back under 0.005 deg/s."
    action_required: "Verify star tracker lock and attitude-rate telemetry."
    consequences_if_skipped: "An unverified recovery risks a secondary lock loss during the next slew."
    time_limit_s: 45

success_criteria:
  - "Navigation switched to ST-2 without attitude divergence"
  - "Spacecraft body rates < 0.005°/s"
  - "Recovery completed within 250 seconds (step budgets sum to 205 s + 45 s margin)"
`,
  },
];

interface YamlValidationResult {
  valid: boolean;
  error: string | null;
  /** All user-facing problems, paths stripped; `error` is the first of these. */
  errors: string[];
  /** Parsed YAML mapping (metadata mirror for the form), null when unparseable. */
  data: Record<string, unknown> | null;
  /** Compiled canonical scenario — present exactly when `valid` is true. */
  compiled: FDIRScenario | null;
}

/** Strip internal file paths (e.g. `shared/faultNames.ts`) from a diagnostic. */
function stripInternalPaths(message: string): string {
  return message
    .replace(/\s*(?:in|from|at)\s+[\w./-]+\.(?:ts|tsx|js|mjs)\b(?=[:\s,;).]|$)/gi, '')
    .replace(/[\w.-]+\/(?:[\w.-]+\/)+[\w.-]+\.(?:ts|tsx|js|mjs)\b/g, 'the fault list')
    .replace(/shared\/faultNames\.ts/g, 'the fault list')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const ScenarioAuthoringModal: React.FC<ScenarioAuthoringModalProps> = ({
  onAddCustomScenario,
  onClose,
  hostedByModal = false,
}) => {
  const headingId = useId();
  const editorId = `${headingId}-yaml`;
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
  const [publishArmed, setPublishArmed] = useState(false);
  // Guided first-run entry: the template whose replacement is armed for a
  // second click (ids only), mirroring the publishArm pattern. Set only when
  // the editor holds unsaved edits (yamlCode !== DEFAULT_CANONICAL_YAML); the
  // armed click then replaces the document outright. setYamlCode below resets
  // it via the yamlCode effect, exactly as publishArmed is reset.
  const [templateArmId, setTemplateArmId] = useState<string | null>(null);
  const [flightElapsedS, setFlightElapsedS] = useState(0);
  const flightStartedAtRef = React.useRef<number | null>(null);

  useEffect(() => {
    if (!flightTest.running) {
      flightStartedAtRef.current = null;
      return undefined;
    }
    flightStartedAtRef.current = Date.now();
    setFlightElapsedS(0);
    const id = window.setInterval(() => {
      if (flightStartedAtRef.current !== null) {
        setFlightElapsedS(Math.floor((Date.now() - flightStartedAtRef.current) / 1000));
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [flightTest.running]);

  useEffect(() => {
    setPublishArmed(false);
  }, [yamlCode]);

  useEffect(() => {
    setTemplateArmId(null);
  }, [yamlCode]);

  /** Single validation/compile path over an explicit text (see A11 steps below). */
  const validateYaml = (text: string): YamlValidationResult => {
    const invalid = (errors: string[] | string): YamlValidationResult => {
      const list = (Array.isArray(errors) ? errors : [errors]).map(stripInternalPaths).filter(Boolean);
      return { valid: false, error: list[0] ?? 'Invalid scenario.', errors: list, data: null, compiled: null };
    };
    try {
      const doc = parseDocument(text);
      if (doc.errors.length) {
        return invalid(doc.errors.map((e) => {
          const line = e.linePos?.[0]?.line;
          return line ? `Line ${line}: ${e.message}` : e.message;
        }));
      }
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
      if (schemaErrors.length) return invalid(schemaErrors);
      if (!normalizeFaultType(inject.fault_type)) {
        return invalid(`/inject/fault_type: "${String(inject.fault_type)}" is not a supported fault (supported: ${SUPPORTED_FAULT_TYPES.join(', ')} and the alias names in the fault list).`);
      }
      const compiled = compileScenario(text, 'authoring://modal');
      if (!compiled) {
        // Unreachable in practice (schema + fault checks passed); never a silent PASS.
        return invalid('Scenario failed canonical compilation — see loader diagnostics.');
      }
      return { valid: true, error: null, errors: [], data, compiled };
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

  const disabledHint = !yamlValidation.valid
    ? 'Fix the scenario errors above to continue.'
    : flightTest.running
      ? 'Flight test running…'
      : isPublishing
        ? 'Publishing to server…'
        : null;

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

  /**
   * Guided first-run entry: load a starter template into the editor. When the
   * editor holds unsaved edits (the document differs from the modal's initial
   * template), the first click only ARMS the replacement — the button flips to
   * "Click again to replace editor" (same two-step pattern as Save to Server)
   * and the hint names the cost. The second click replaces the document; the
   * yamlCode effect then disarms. Loading onto a pristine editor needs no arm.
   */
  const handleTemplateClick = (template: ScenarioTemplate): void => {
    if (yamlCode !== DEFAULT_CANONICAL_YAML && templateArmId !== template.id) {
      setTemplateArmId(template.id);
      return;
    }
    setYamlCode(template.yaml);
  };

  return (
    <DialogShell
      backdropProps={{
        role: hostedByModal ? undefined : 'dialog',
        'aria-modal': hostedByModal ? undefined : true,
        'aria-labelledby': hostedByModal ? undefined : headingId,
      }}
      size="2xl"
      className="bg-mcc-panel flex h-[min(90dvh,58rem)] flex-col overflow-hidden text-sm"
    >
        <div className="od-dialog-header flex shrink-0 items-start justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mcc-inset hidden shrink-0 p-2.5 text-mcc-info sm:block"><FileCode className="size-5" aria-hidden="true" /></span>
            <div className="min-w-0">
              <h2 id={headingId} className="text-xl font-semibold leading-tight">FDIR Scenario Authoring Studio &amp; YAML Compiler</h2>
              <p className="mt-1 text-[13px] text-mcc-dim">Edit the canonical scenario, verify it in the twin, then load it locally or publish it.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close scenario authoring studio" title="Close scenario authoring studio" className="od-icon-button">
            <X className="size-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <div className="grid lg:grid-cols-[minmax(0,7fr)_minmax(0,4fr)]">
            <section className="min-w-0 space-y-3 p-4 sm:p-6" aria-label="Scenario editor">
              <div className="space-y-2">
                <h3 className="flex items-center gap-2 text-base font-semibold">
                  <Sparkles className="size-4 text-mcc-info" aria-hidden="true" />
                  Start from a template
                </h3>
                <p className="text-[13px] text-mcc-dim">
                  Load a starter scenario into the editor, then adapt it — each template already passes the schema check on the right.
                </p>
                <ul className="flex flex-wrap gap-2">
                  {SCENARIO_TEMPLATES.map((template) => {
                    const armed = templateArmId === template.id;
                    return (
                      <li key={template.id}>
                        <button
                          type="button"
                          onClick={() => handleTemplateClick(template)}
                          title={template.description}
                          aria-pressed={armed}
                          className="od-control"
                        >
                          {armed ? 'Click again to replace editor' : template.name}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {templateArmId && (
                  <p role="status" className="text-[13px] text-mcc-caution">
                    Replacing the editor will discard your unsaved YAML edits. Click “Click again to replace editor” on the same template to confirm.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-base font-semibold">
                  <Code className="size-4 text-mcc-info" aria-hidden="true" />
                  <label htmlFor={editorId}>1. Edit scenario YAML</label>
                </h3>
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
                  className="od-control"
                >
                  <Copy className="size-4" aria-hidden="true" />
                  Copy YAML
                </button>
              </div>
              <textarea
                id={editorId}
                value={yamlCode}
                onChange={(e) => setYamlCode(e.target.value)}
                className="mcc-inset block h-[clamp(17rem,46dvh,32rem)] w-full min-w-0 resize-y overscroll-contain p-3 font-mono text-[13px] leading-relaxed text-mcc-text focus-visible:ring-2 focus-visible:ring-mcc-accent"
                spellCheck={false}
              />
            </section>

            <section className="border-t border-mcc-line px-4 py-4 sm:px-6 lg:col-start-1 lg:row-start-2" aria-label="Scenario verification and actions">
              <h3 className="text-base font-semibold">2. Verify and use the scenario</h3>
              <div className="my-3 min-w-0 space-y-2 break-words rounded-md border border-mcc-line bg-mcc-void/50 p-3 text-[13px]">
                <div className={`flex items-start gap-2 ${yamlValidation.valid ? 'text-mcc-nominal' : 'text-mcc-critical'}`}>
                  {yamlValidation.valid ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0">Schema Check: <strong className="font-semibold">{yamlValidation.valid ? 'Pass (YAML + canonical scenario schema + supported fault)' : 'Needs attention'}</strong></span>
                </div>
                {!yamlValidation.valid && yamlValidation.errors.length > 0 && (
                  <ul className="space-y-1 text-mcc-critical">
                    {yamlValidation.errors.map((error, index) => <li key={index}>{error}</li>)}
                  </ul>
                )}
                {serverErrors.length > 0 && (
                  <ul className="space-y-1 text-mcc-critical">
                    {serverErrors.map((error, index) => <li key={index}>Server: {error}</li>)}
                  </ul>
                )}
                {flightTest.status && (
                  <p role="status" className="text-mcc-dim">
                    {flightTest.status}
                    {flightTest.running && ` (${formatElapsed(flightElapsedS)})`}
                  </p>
                )}
                {flightTest.report && (
                  // A result only describes the exact document tested; editing invalidates the badge.
                  <details>
                    <summary tabIndex={0} className={`cursor-pointer font-semibold ${
                      testedYaml !== yamlCode ? 'text-mcc-caution' : flightTest.report.pass ? 'text-mcc-nominal' : 'text-mcc-critical'
                    }`}>
                      {testedYaml !== yamlCode
                        ? 'Edited — changes not re-tested'
                        : flightTest.report.pass ? '✓ Flight-tested' : '✗ Flight test failed'}
                      {testedYaml === yamlCode && ` · ${flightTest.report.steps.length} steps`}
                    </summary>
                    {testedYaml === yamlCode && (
                      <div className="mt-2 space-y-1 border-l border-mcc-line pl-3 text-mcc-dim">
                        <p>{flightTest.report.verdict}</p>
                        <p>{flightTest.report.alarmTimings.length
                          ? `First alarm: ${flightTest.report.alarmTimings[0].subsystem}/${flightTest.report.alarmTimings[0].severity} at T+${Number.isFinite(flightTest.report.alarmTimings[0].firedAt) ? flightTest.report.alarmTimings[0].firedAt.toFixed(0) : '—'}s`
                          : 'No alarms fired'}</p>
                        {flightTest.report.failures.length > 0 && <p>Failing steps: {flightTest.report.failures.map((failure) => failure.id).join(', ')}</p>}
                      </div>
                    )}
                    {testedYaml !== yamlCode && <p className="mt-2 text-mcc-dim">Run Flight Test again to verify this revision.</p>}
                  </details>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleFlightTestButton}
                  disabled={!yamlValidation.valid || flightTest.running || isPublishing}
                  className="od-control"
                  title="Simulate this scenario on the headless twin before publishing"
                >
                  <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                  {flightTest.running ? 'Flight-testing…' : 'Flight Test'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!publishArmed) {
                      setPublishArmed(true);
                      return;
                    }
                    setPublishArmed(false);
                    void handlePublishToServer();
                  }}
                  disabled={!yamlValidation.valid || isPublishing}
                  className="od-control"
                  title="Publish this scenario to the server and reload the library (instructor access required)"
                >
                  <UploadCloud className="size-4 shrink-0" aria-hidden="true" />
                  {isPublishing ? 'Publishing…' : publishArmed ? 'Click again to publish' : 'Save to Server'}
                </button>
                <button
                  type="button"
                  onClick={handleSaveScenario}
                  disabled={!yamlValidation.valid}
                  className="od-control od-control-primary max-w-full"
                >
                  <Sparkles className="size-4 shrink-0" aria-hidden="true" />
                  Compile &amp; Load to Simulator
                </button>
                <button type="button" onClick={onClose} className="od-control sm:ml-auto">Cancel</button>
              </div>
              {disabledHint && <p className="mt-2 text-[13px] text-mcc-dim">{disabledHint}</p>}
              {publishArmed && yamlValidation.valid && !isPublishing && (
                <p className="mt-2 text-[13px] text-mcc-caution">Save to Server will publish this pack and reload the library. Click “Click again to publish” to confirm.</p>
              )}
            </section>
            <section className="min-w-0 border-t border-mcc-line p-4 sm:p-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-l lg:border-t-0" aria-label="Parsed scenario preview">
              <h3 className="text-base font-semibold">Scenario metadata</h3>
              <p className="mt-1 text-[13px] text-mcc-dim">Read-only preview parsed from the YAML and validated against the shared scenario schema.</p>
              <dl className="mt-4 divide-y divide-mcc-line break-words">
                {[
                  ['Scenario ID / Code', `${metaField('scenario_id')} / ${metaField('code')}`, true],
                  ['Scenario title', metaField('title')],
                  ['Subsystem target', metaField('subsystem')],
                  ['Difficulty grade', metaField('difficulty')],
                  ['Historical space mission analog', metaField('historical_analog')],
                  ['Anomaly physical summary', metaField('summary')],
                ].map(([name, value, code]) => (
                  <div key={String(name)} className="py-2.5">
                    <dt className="text-[13px] text-mcc-dim">{name}</dt>
                    <dd className={code ? 'font-mono text-[13px]' : 'text-sm font-medium'}>{value || '—'}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-4 border-t border-mcc-line pt-3 text-[13px] text-mcc-dim">
                <p className="font-semibold text-mcc-text">Simulink parameters — compatible.</p>
                <p className="mt-1">OrbitDeck runs the scenario in the browser; no external solver is used.</p>
              </div>
            </section>
          </div>
        </div>
      </DialogShell>
  );
};
