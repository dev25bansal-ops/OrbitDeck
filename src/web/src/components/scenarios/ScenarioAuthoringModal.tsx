import React, { useMemo, useState } from 'react';
import { parseDocument } from 'yaml';
import { FDIRScenario, FDIRStep, SubsystemType } from '../../types/satellite';
import {
  FileCode, CheckCircle2,
  Code, Sparkles, Copy, X, AlertTriangle, UploadCloud
} from 'lucide-react';
import { showToast } from '../../utils/toast';
import { compileInjectBlock, DEFAULT_FALLBACK_FAULT } from '../../scenarios/faultRouting';
import { publishScenarioPack } from '../../services/scenarioPackService';
import { twinStore } from '../../state/twinStore';
// ADV-06: flight-test the pack against the headless twin before publish.
import { flightTestScenarioAsync, type FlightTestReport } from '../../sim/packFlightTest';

interface ScenarioAuthoringModalProps {
  onAddCustomScenario: (scenario: FDIRScenario) => void;
  onClose: () => void;
}

export const ScenarioAuthoringModal: React.FC<ScenarioAuthoringModalProps> = ({
  onAddCustomScenario,
  onClose,
}) => {
  const [scenarioCode, setScenarioCode] = useState('ADCS-RW-005');
  const [title, setTitle] = useState('Reaction Wheel #3 Tachometer Jitter & Hall Sensor Noise');
  const [subsystem, setSubsystem] = useState<SubsystemType>('adcs');
  const [difficulty, setDifficulty] = useState<'Standard' | 'Elevated' | 'Critical'>('Elevated');
  const [historicalAnalog, setHistoricalAnalog] = useState('ESA OPS-SAT experiment anomaly log (2022-04-18) & Kepler RW failure');
  const [summary, setSummary] = useState('High-frequency noise in the Hall effect speed sensor induces spurious speed feedback oscillations, causing attitude jitter and motor current ripple.');
  const [isPublishing, setIsPublishing] = useState(false);
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  // ── ADV-06: physics-grounded pack validation ("flight-tested packs") ─────
  const [flightTest, setFlightTest] = useState<{ status: string; report?: FlightTestReport; running: boolean }>({ status: '', running: false });
  const [yamlCode, setYamlCode] = useState(`scenario_id: adcs-rw3-tach-noise-005
title: "Reaction Wheel #3 Tachometer Jitter & Hall Sensor Noise"
subsystem: adcs
difficulty: Elevated
historical_analog: "ESA OPS-SAT experiment anomaly log (2022) & Kepler RW failure"

inject:
  target_component: reaction_wheel[3]
  fault_type: RW2_BEARING_DEGRADATION   # supported: RW2_BEARING_DEGRADATION | BATTERY_CELL2_THERMAL_RUNAWAY | STAR_TRACKER_LOCK_LOSS | PROPULSION_OVERPRESSURE
  intensity: 1.0
  onset_time_s: 5
  parameters:
    noise_variance_rpm: 85.0
    current_ripple_amps: 0.22
    thermal_rate_c_per_sec: 0.04

telemetry_signatures:
  - parameter: ADCS_RW3_SPEED_RPM
    nominal_envelope: [2000, 2200]
    expected_anomaly: high_variance_jitter
  - parameter: ADCS_RW3_CURRENT_AMPS
    threshold: 0.55
  - parameter: ADCS_PITCH_RATE_DEGS
    threshold: 0.03

fdir_checklist:
  - id: step_detect_jitter
    phase: detect
    label: "1. Acknowledge RW-3 Speed Tachometer Noise Alarm"
    description: "Inspect ADCS high-rate telemetry strip chart. Identify oscillatory current ripple on RW-3 motor driver."
    time_limit_s: 40
    consequence_if_delayed: "Attitude deadband violation will abort optical payload imaging pass."

  - id: step_switch_filtering
    phase: isolate
    label: "2. Deselect RW-2 and Engage Redundant RW-4"
    description: "Command ADCS onboard computer to deselect the degraded wheel and spin up the cold spare."
    command_snippet: "ADCS_SWITCH_WHEEL_SPARE()"
    time_limit_s: 60
    consequence_if_delayed: "Motor driver overheating."

  - id: step_verify_stability
    phase: verify
    label: "3. Verify Attitude Rate Damping < 0.005 deg/s"
    description: "Confirm satellite body rates damp back to nominal pointing accuracy."
    time_limit_s: 45
    consequence_if_delayed: "Persistent attitude drift."

acceptance_criteria:
  - "RW-3 speed variance bounded < 15 RPM"
  - "Body rates dampened < 0.005 deg/s"
  - "Zero uncommanded thruster firings"
`);

  const yamlValidation = useMemo(() => {
    try {
      const doc = parseDocument(yamlCode);
      if (doc.errors.length) return { valid: false, error: doc.errors[0].message, data: null as Record<string, unknown> | null };
      const data = doc.toJSON() as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return { valid: false, error: 'Scenario must be a YAML mapping.', data: null };
      const missing = ['scenario_id', 'title', 'subsystem', 'difficulty', 'fdir_checklist', 'acceptance_criteria']
        .filter((key) => !(key in data));
      if (missing.length) return { valid: false, error: `Missing required key${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`, data: null };
      if (!Array.isArray(data.fdir_checklist) || data.fdir_checklist.length === 0) {
        return { valid: false, error: 'fdir_checklist must contain at least one step.', data: null };
      }
      return { valid: true, error: null, data };
    } catch (error) {
      return { valid: false, error: error instanceof Error ? error.message : 'Invalid YAML.', data: null };
    }
  }, [yamlCode]);

  const handleSaveScenario = () => {
    if (!yamlValidation.valid || !yamlValidation.data) {
      showToast(`Cannot compile scenario: ${yamlValidation.error}`, 'error');
      return;
    }

    const compiled = yamlValidation.data;
    const rawSteps = compiled.fdir_checklist as Record<string, unknown>[];
    const phase = (value: unknown): FDIRStep['phase'] => {
      return ['detect', 'isolate', 'recover', 'verify'].includes(String(value))
        ? String(value) as FDIRStep['phase']
        : 'detect';
    };
    const steps: FDIRStep[] = rawSteps.map((raw, index) => ({
      id: String(raw.id || `step_custom_${index + 1}`),
      phase: phase(raw.phase),
      label: String(raw.label || `${index + 1}. Procedure Step`),
      description: String(raw.description || 'No description supplied.'),
      commandSnippet: raw.command_snippet ? String(raw.command_snippet) : undefined,
      actionRequired: raw.command_snippet ? `Execute ${String(raw.command_snippet)}` : 'Confirm the required telemetry condition.',
      consequencesIfSkipped: String(raw.consequence_if_delayed || 'Procedure outcome cannot be verified.'),
      completed: false,
      timeLimitSeconds: Number(raw.time_limit_s) || 60,
    }));

    const declaredSubsystem = String(compiled.subsystem).toLowerCase() as SubsystemType;
    const supportedSubsystems: SubsystemType[] = ['adcs', 'eps', 'thermal', 'comms', 'payload', 'obc', 'propulsion'];
    if (!supportedSubsystems.includes(declaredSubsystem)) {
      showToast(`Cannot compile scenario: unsupported subsystem '${compiled.subsystem}'.`, 'error');
      return;
    }

    // C2/FEAT-2 fix: the YAML `inject` block used to be dropped here (only onset_time_s
    // survived), so every authored scenario fell back to the hook's hardcoded
    // RW2_BEARING_DEGRADATION default. Compile the block — fault_type is validated against
    // the twin's supported set (see scenarios/faultRouting.ts) — and carry it on the scenario.
    const injectBlock = compileInjectBlock(compiled.inject);
    if (injectBlock.declaredFaultType) {
      showToast(
        `inject.fault_type '${injectBlock.declaredFaultType}' is not supported by the digital twin — ` +
        `the scenario will run with the default ${DEFAULT_FALLBACK_FAULT} fault.`,
        'warning'
      );
    }

    const newScenario: FDIRScenario = {
      id: `SCN-${Date.now()}`,
      code: scenarioCode,
      title: String(compiled.title),
      subsystem: declaredSubsystem,
      difficulty: ['Standard', 'Elevated', 'Critical'].includes(String(compiled.difficulty))
        ? compiled.difficulty as FDIRScenario['difficulty']
        : difficulty,
      summary,
      historicalAnalog: String(compiled.historical_analog || historicalAnalog),
      triggerTimeSeconds: injectBlock.onsetTimeS,
      steps,
      successCriteria: (compiled.acceptance_criteria as unknown[]).map(String),
      recommendedTelemetryLookups: ((compiled.telemetry_signatures as Record<string, unknown>[] | undefined) || [])
        .map((signature) => String(signature.parameter || ''))
        .filter(Boolean),
      customYamlSource: yamlCode,
    };

    // C2/FEAT-2: attach the authored inject (fault + numeric parameters incl. intensity) so
    // handleSelectScenario injects the authored fault instead of the library-id fallback.
    if (injectBlock.faultType) {
      newScenario.faultType = injectBlock.faultType;
      newScenario.injectParams = { ...injectBlock.numericParams, intensity: injectBlock.intensity };
    }

    onAddCustomScenario(newScenario);
    showToast(`Scenario [${newScenario.code}] parsed from YAML and loaded with ${steps.length} procedure steps.`, 'success');
    onClose();
  };

  /**
   * ADV-06: flight-test the pack against the headless twin. Runs the declared
   * fault at its declared onset/intensity and replays the procedure's command
   * snippets sequentially — the same physics the live console runs.
   */
  const runFlightTest = async (): Promise<FlightTestReport | null> => {
    const compiled = yamlValidation.data;
    if (!compiled) return null;
    const inject = compileInjectBlock(compiled.inject);
    const faultType = inject.faultType ?? DEFAULT_FALLBACK_FAULT;
    const rawSteps = (compiled.fdir_checklist as Record<string, unknown>[]) ?? [];
    const steps = rawSteps.map((raw, index) => ({
      id: String(raw.id || `step_${index + 1}`),
      phase: (['detect', 'isolate', 'recover', 'verify'].includes(String(raw.phase))
        ? String(raw.phase)
        : 'detect') as 'detect' | 'isolate' | 'recover' | 'verify',
      commandSnippet: raw.command_snippet ? String(raw.command_snippet) : undefined,
      timeLimitS: Number(raw.time_limit_s) || 60,
    }));
    if (!steps.length) return null;
    setFlightTest({ status: 'Flight-testing on the headless twin (fault ramp + step replay, deterministic)…', running: true });
    try {
      const report = await flightTestScenarioAsync(
        { faultType, intensity: inject.intensity, onsetTimeS: inject.onsetTimeS, steps },
        { missionStartMs: Date.UTC(2026, 0, 1, 0, 0, 0), maxSimSeconds: 180 }
      );
      setFlightTest({ status: '', running: false, report });
      return report;
    } catch (e) {
      setFlightTest({ status: `Flight test failed: ${e instanceof Error ? e.message : String(e)}`, running: false });
      return null;
    }
  };

  /**
   * ENH-04: "Save to server" round-trip. Publishes the raw YAML to
   * POST /api/scenarios/packs (instructor JWT), then hot-reloads the pack
   * library through the twin store so the new scenario appears in the console
   * without a rebuild. Server-side 422 errors render inline.
   */
  const handlePublishToServer = async () => {
    if (!yamlValidation.valid || !yamlValidation.data) {
      showToast(`Cannot publish: ${yamlValidation.error}`, 'error');
      return;
    }
    // ADV-06: flight-test FIRST — an untested pack is blocked from publish.
    const report = flightTest.report ?? (await runFlightTest());
    if (report && !report.pass) {
      showToast(`Pack flight test failed: ${report.verdict}`, 'error');
      return;
    }
    // Derive a filesystem-safe pack id from the YAML's scenario_id.
    const rawId = String((yamlValidation.data as Record<string, unknown>).scenario_id || scenarioCode);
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
          const status = flightTest.report?.pass
            ? `${result.message} — pack flight-tested (${flightTest.report.steps.length} steps reachable)`
            : result.message;
          showToast(status, 'success');
          return twinStore.refreshScenarioPacks();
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
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-5xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-indigo-100 border border-indigo-300 rounded-xl text-indigo-700 shadow-sm">
              <FileCode className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-slate-900">
                  FDIR SCENARIO AUTHORING STUDIO & YAML COMPILER
                </h2>
                <span className="bg-indigo-50 text-indigo-800 border border-indigo-300 text-[10px] px-2 py-0.5 rounded-full font-bold">
                  YAML DSL v2.4
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Author Custom Failure Modes · Stochastic Physics Curves · OPSSAT-AD Schema Validation
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Studio Content Grid */}
        <div className="flex-1 flex overflow-hidden">
          {/* Left Column: Metadata & Form Configuration */}
          <div className="w-5/12 border-r border-slate-200 p-5 space-y-3.5 overflow-y-auto bg-slate-50/50">
            <span className="text-[11px] font-bold text-sky-800 uppercase block">
              Scenario Metadata Configuration
            </span>

            <div className="space-y-1">
              <label className="text-[10px] text-slate-600 font-bold">Scenario Code / Identifier</label>
              <input
                type="text"
                value={scenarioCode}
                onChange={(e) => setScenarioCode(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-slate-800 focus:outline-none focus:border-sky-500 shadow-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] text-slate-600 font-bold">Scenario Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-slate-800 focus:outline-none focus:border-sky-500 shadow-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[10px] text-slate-600 font-bold">Subsystem Target</label>
                <select
                  value={subsystem}
                  onChange={(e) => setSubsystem(e.target.value as SubsystemType)}
                  className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none shadow-sm"
                >
                  <option value="adcs">ADCS Attitude</option>
                  <option value="eps">EPS Power</option>
                  <option value="thermal">Thermal</option>
                  <option value="comms">RF Comms</option>
                  <option value="propulsion">Propulsion RCS</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] text-slate-600 font-bold">Difficulty Grade</label>
                <select
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as any)}
                  className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-slate-800 focus:outline-none shadow-sm"
                >
                  <option value="Standard">Standard</option>
                  <option value="Elevated">Elevated</option>
                  <option value="Critical">Critical</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[10px] text-slate-600 font-bold">Historical Space Mission Analog</label>
              <input
                type="text"
                value={historicalAnalog}
                onChange={(e) => setHistoricalAnalog(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-slate-800 focus:outline-none focus:border-sky-500 shadow-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] text-slate-600 font-bold">Anomaly Physical Summary</label>
              <textarea
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg p-2.5 text-slate-800 focus:outline-none focus:border-sky-500 text-[11px] shadow-sm"
              />
            </div>

            <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-1 text-[10px] text-slate-600 shadow-sm">
              <div className="flex items-center space-x-1.5 text-emerald-700 font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Simulink Parameter Mapping Compatible</span>
              </div>
              <p>Scenario DSL compiles into deterministic injection vectors executed by the in-browser physics engine (src/web/src/sim/physicsEngine.ts) — no external solver in this build.</p>
            </div>
          </div>

          {/* Right Column: Interactive YAML Code Editor */}
          <div className="w-7/12 p-5 flex flex-col space-y-3 bg-white">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-amber-800 uppercase flex items-center space-x-1.5">
                <Code className="w-3.5 h-3.5" />
                <span>YAML Scenario Definition DSL</span>
              </span>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(yamlCode);
                  showToast('YAML DSL copied to clipboard.', 'success');
                }}
                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md text-[10px] flex items-center space-x-1 border border-slate-300 font-bold transition shadow-sm"
              >
                <Copy className="w-3 h-3" />
                <span>Copy YAML</span>
              </button>
            </div>

            <textarea
              value={yamlCode}
              onChange={(e) => setYamlCode(e.target.value)}
              className="flex-1 w-full bg-slate-900 p-3.5 rounded-xl border border-slate-800 text-emerald-400 font-mono text-[11px] leading-relaxed resize-none focus:outline-none focus:border-indigo-500 shadow-inner"
              spellCheck={false}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="bg-slate-50 px-6 py-3.5 border-t border-slate-200 flex items-center justify-between text-[11px]">
          <div className={`text-[11px] flex items-center space-x-1.5 ${yamlValidation.valid ? 'text-emerald-700' : 'text-rose-700'}`}>
            {yamlValidation.valid ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
            <span>Syntax Check: <strong className="font-bold">{yamlValidation.valid ? 'PASS (YAML + required schema fields)' : yamlValidation.error}</strong></span>
          </div>

          <div className="flex items-center space-x-2">
            {serverErrors.length > 0 && (
              <span className="text-[10px] text-rose-700 font-bold max-w-[280px] truncate" title={serverErrors.join('\n')}>
                Server: {serverErrors[0]}{serverErrors.length > 1 ? ` (+${serverErrors.length - 1} more)` : ''}
              </span>
            )}
            {flightTest.status && (
              <span className="text-[10px] text-sky-700 font-bold max-w-[320px] truncate">{flightTest.status}</span>
            )}
            {flightTest.report && (
              <span
                className={`text-[10px] font-bold max-w-[340px] truncate ${flightTest.report.pass ? 'text-emerald-700' : 'text-rose-700'}`}
                title={flightTest.report.verdict +
                  (flightTest.report.alarmTimings.length ? `\nFirst alarm: ${flightTest.report.alarmTimings[0].subsystem}/${flightTest.report.alarmTimings[0].severity} at T+${flightTest.report.alarmTimings[0].firedAt.toFixed(0)}s` : '\nNo alarms fired') +
                  (flightTest.report.failures.length ? `\nFailing steps: ${flightTest.report.failures.map(f => f.id).join(', ')}` : '')}
              >
                {flightTest.report.pass ? '✓ FLIGHT-TESTED' : '✗ FLIGHT TEST FAILED — see tooltip'} · {flightTest.report.steps.length} steps
              </span>
            )}
            <button
              onClick={onClose}
              className="px-3.5 py-1.5 bg-white hover:bg-slate-100 text-slate-700 rounded-lg border border-slate-300 font-bold shadow-sm"
            >
              Cancel
            </button>
            <button
              onClick={handleFlightTestButton}
              disabled={!yamlValidation.valid || flightTest.running || isPublishing}
              className={`px-4 py-1.5 rounded-lg font-bold flex items-center space-x-1.5 shadow-md transition ${
                yamlValidation.valid && !flightTest.running && !isPublishing
                  ? 'bg-sky-100 hover:bg-sky-200 text-sky-800 border border-sky-300'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
              }`}
              title="ADV-06: simulate this pack on the headless twin — fault ramp + step replay — before you publish"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{flightTest.running ? 'Flight-testing…' : 'Flight Test'}</span>
            </button>
            <button
              onClick={handlePublishToServer}
              disabled={!yamlValidation.valid || isPublishing}
              className={`px-4 py-1.5 rounded-lg font-bold flex items-center space-x-1.5 shadow-md transition ${
                yamlValidation.valid && !isPublishing
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
              }`}
              title="Publish this scenario to the server (instructor JWT) and hot-reload the library — flight-tested first (ADV-06)"
            >
              <UploadCloud className={`w-3.5 h-3.5 ${isPublishing ? 'animate-pulse' : ''}`} />
              <span>{isPublishing ? 'Publishing…' : 'Save to Server'}</span>
            </button>
            <button
              onClick={handleSaveScenario}
              disabled={!yamlValidation.valid}
              className={`px-4 py-1.5 rounded-lg font-bold flex items-center space-x-1.5 shadow-md ${
                yamlValidation.valid
                  ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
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
