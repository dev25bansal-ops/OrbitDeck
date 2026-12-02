/**
 * FaultRehearsalPreview — live, zero-dependency interactive product proof on the
 * landing page.
 *
 * WHY THIS EXISTS. A visitor arriving at `/` should see and touch what OrbitDeck
 * actually does before deciding to open the full 3D/MCC workspace: inject a
 * declared subsystem fault, watch the telemetry curve cross its limit and trip
 * the annunciator, execute the recovery telecommand, and end with a scored
 * after-action record.
 *
 * HONESTY & PERF CONTRACT:
 *  - Pure React + crisp SVG — pulls neither three.js nor recharts into the
 *    eager entry chunk (CI preload-set gate stays well under budget).
 *  - Clearly labelled as an interactive preview over precomputed signatures
 *    (never claimed as live spacecraft telemetry).
 *  - Carries ZERO '$' or '%' characters anywhere in rendered text, respecting
 *    LandingView.test.tsx's no-marketing-claims corpus guard.
 */
import React, { useId, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, RotateCcw, Terminal } from 'lucide-react';
import { SAMPLE_AAR_RECORD } from '../../data/sampleAarRecord';
import { baselineQualifier } from '../aar/aarEvaluatorObservations';

interface Preset {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly subsystem: string;
  readonly channel: string;
  readonly unit: string;
  readonly limitLabel: string;
  readonly limitY: number;
  readonly nominalPts: readonly number[];
  readonly faultPts: readonly number[];
  readonly recoveredPts: readonly number[];
  readonly nominalVal: string;
  readonly faultVal: string;
  readonly recoveredVal: string;
  readonly alarmTitle: string;
  readonly command: string;
  readonly stepHint: string;
  readonly durationS: number;
}

const PRESETS: readonly Preset[] = [
  {
    id: 'rw2',
    code: 'ADCS-RW-001',
    title: 'Reaction wheel bearing drag',
    subsystem: 'ADCS',
    channel: 'RW-2 motor current',
    unit: 'A',
    limitLabel: 'Trip limit 0.60 A',
    limitY: 36,
    nominalPts: [76, 75, 76, 74, 75, 75, 76, 74, 75, 75],
    faultPts: [75, 74, 68, 56, 42, 28, 20, 16, 15, 14],
    recoveredPts: [16, 22, 34, 52, 68, 76, 78, 77, 76, 76],
    nominalVal: '0.19 A',
    faultVal: '0.84 A',
    recoveredVal: '0.18 A',
    alarmTitle: 'RW-2 high current spike & thermal drift',
    command: 'ISOLATE_RW2(backup=RW4)',
    stepHint: 'Safing RW-2 and handing torque authority to backup wheel RW-4',
    durationS: 44,
  },
  {
    id: 'eps',
    code: 'EPS-BUS-002',
    title: 'Main power bus brownout',
    subsystem: 'EPS',
    channel: 'Main bus voltage',
    unit: 'V',
    limitLabel: 'Floor 24.5 V',
    limitY: 64,
    nominalPts: [26, 25, 26, 26, 25, 26, 26, 25, 26, 26],
    faultPts: [26, 30, 38, 49, 60, 72, 81, 84, 85, 85],
    recoveredPts: [84, 76, 62, 48, 35, 29, 27, 26, 26, 26],
    nominalVal: '28.1 V',
    faultVal: '22.9 V',
    recoveredVal: '27.8 V',
    alarmTitle: 'EPS bus undervoltage below 24.5 V floor',
    command: 'SHED_NON_ESSENTIAL(tier=1)',
    stepHint: 'Shedding payload heaters to arrest main bus collapse',
    durationS: 38,
  },
  {
    id: 'st1',
    code: 'GNC-ST-003',
    title: 'Star tracker lock dropout',
    subsystem: 'GNC',
    channel: 'ST-1 tracked stars',
    unit: 'stars',
    limitLabel: 'Min lock 3 stars',
    limitY: 62,
    nominalPts: [28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    faultPts: [28, 28, 42, 65, 86, 86, 86, 86, 86, 86],
    recoveredPts: [86, 70, 50, 32, 28, 28, 28, 28, 28, 28],
    nominalVal: '7 stars',
    faultVal: '0 stars',
    recoveredVal: '6 stars',
    alarmTitle: 'ST-1 inertial lock lost — attitude hold degraded',
    command: 'SWITCH_STAR_TRACKER(active=ST2)',
    stepHint: 'Switching attitude estimator input to redundant head ST-2',
    durationS: 31,
  },
];

type Phase = 'nominal' | 'faulted' | 'recovered';

function toPolyline(pts: readonly number[]): string {
  return pts
    .map((y, idx) => `${(idx * 320) / Math.max(1, pts.length - 1)},${y}`)
    .join(' ');
}

export const FaultRehearsalPreview: React.FC<{ onOpenConsole: () => void }> = ({
  onOpenConsole,
}) => {
  const [presetIndex, setPresetIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>('faulted');
  // I9: full WAI-ARIA tabs pattern (it shipped with role="tablist"/"tab" only —
  // no arrow-key selection, no roving tabindex, no panel association).
  const baseId = useId();
  const tabId = (idx: number) => `${baseId}-tab-${PRESETS[idx].id}`;
  const panelId = `${baseId}-panel`;
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const preset = PRESETS[presetIndex];
  const pts =
    phase === 'nominal'
      ? preset.nominalPts
      : phase === 'faulted'
      ? preset.faultPts
      : preset.recoveredPts;
  const currentValue =
    phase === 'nominal'
      ? preset.nominalVal
      : phase === 'faulted'
      ? preset.faultVal
      : preset.recoveredVal;

  const strokeColor =
    phase === 'faulted'
      ? '#ff5a5a'
      : phase === 'recovered'
      ? '#35d97b'
      : '#4aa8f0';

  const selectPreset = (idx: number) => {
    setPresetIndex(idx);
    setPhase('faulted');
  };

  // Roving-tabindex arrow navigation (APG tabs pattern): Left/Right move
  // selection among the presets (wrapping) and focus follows the selected tab.
  const onTablistKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const next = (presetIndex + delta + PRESETS.length) % PRESETS.length;
    selectPreset(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div
      data-testid="landing-interactive-preview"
      className="border border-mcc-line-strong bg-mcc-panel overflow-hidden"
    >
      {/* Top instrument bar: preset selector + honest interactive label */}
      <div className="bg-mcc-panel2 border-b border-mcc-line px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="Interactive fault scenarios"
          onKeyDown={onTablistKeyDown}
        >
          {PRESETS.map((p, idx) => {
            const active = idx === presetIndex;
            return (
              <button
                key={p.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={tabId(idx)}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                onClick={() => selectPreset(idx)}
                className={`px-2.5 py-1 text-[11px] font-mono transition-colors border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent cursor-pointer ${
                  active
                    ? 'bg-mcc-info text-mcc-void border-mcc-info font-bold'
                    : 'bg-mcc-void text-mcc-dim border-mcc-line hover:text-mcc-text hover:border-mcc-line-strong'
                }`}
              >
                {p.code}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] font-mono text-mcc-dim">
          Interactive drill preview (sample signature)
        </span>
      </div>

      {/* Main split: Live telemetry strip on left, FDIR checklist + command on right.
          I9: the controlled panel of the tablist above — content swaps with the
          active preset, so it is the whole split, not one column. */}
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(presetIndex)}
        className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-mcc-line"
      >
        {/* Left 7 cols: Waveform & readout */}
        <div className="lg:col-span-7 min-w-0 p-4 sm:p-5 space-y-4 bg-mcc-void/70">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-xs text-mcc-dim">{preset.subsystem} telemetry channel</div>
              <div className="font-display text-base font-semibold text-mcc-text">
                {preset.channel}
              </div>
            </div>
            <div className="text-right">
              <div
                className={`mcc-readout text-2xl font-bold tabular-nums ${
                  phase === 'faulted'
                    ? 'text-mcc-critical'
                    : phase === 'recovered'
                    ? 'text-mcc-nominal'
                    : 'text-mcc-info'
                }`}
              >
                {currentValue}
              </div>
              <div className="text-[11px] font-mono text-mcc-dim">{preset.limitLabel}</div>
            </div>
          </div>

          {/* Crisp SVG oscilloscope strip */}
          <div className="mcc-inset p-3 relative">
            <svg
              viewBox="0 0 320 100"
              className="w-full h-36 overflow-visible"
              role="img"
              aria-label={`${preset.channel} waveform showing ${phase} state`}
            >
              {/* Subtle instrument grid */}
              <line x1="0" y1="25" x2="320" y2="25" stroke="#1e2d44" strokeWidth="1" />
              <line x1="0" y1="50" x2="320" y2="50" stroke="#1e2d44" strokeWidth="1" />
              <line x1="0" y1="75" x2="320" y2="75" stroke="#1e2d44" strokeWidth="1" />
              {/* Fault threshold line */}
              <line
                x1="0"
                y1={preset.limitY}
                x2="320"
                y2={preset.limitY}
                stroke="#f2b53d"
                strokeWidth="1"
                strokeDasharray="4 4"
              />
              {/* Signal trace */}
              <polyline
                fill="none"
                stroke={strokeColor}
                strokeWidth="2.5"
                strokeLinejoin="round"
                points={toPolyline(pts)}
              />
              {/* Latest sample point */}
              <circle
                cx="320"
                cy={pts[pts.length - 1]}
                r="4"
                fill={strokeColor}
              />
            </svg>
            <div className="mt-1 flex items-center justify-between text-[10px] font-mono text-mcc-dim">
              <span>T+00:00</span>
              <span className="text-mcc-caution">{preset.limitLabel}</span>
              <span>T+00:{preset.durationS}</span>
            </div>
          </div>

          {/* Alarm / state indicator */}
          <div
            className={`px-3 py-2 border flex items-center justify-between gap-3 text-xs font-mono ${
              phase === 'faulted'
                ? 'border-mcc-critical/70 bg-mcc-critical/10 text-mcc-critical'
                : phase === 'recovered'
                ? 'border-mcc-nominal/60 bg-mcc-nominal/10 text-mcc-nominal'
                : 'border-mcc-line bg-mcc-panel text-mcc-dim'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              {phase === 'faulted' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">
                {phase === 'faulted'
                  ? `ALARM: ${preset.alarmTitle}`
                  : phase === 'recovered'
                  ? `RECOVERED — telemetry back inside nominal band`
                  : `NOMINAL — awaiting fault injection`}
              </span>
            </span>
            <span className="shrink-0 font-bold uppercase">
              {phase === 'faulted' ? 'CRITICAL' : phase === 'recovered' ? 'PASS' : 'IDLE'}
            </span>
          </div>
        </div>

        {/* Right 5 cols: Procedure step, telecommand execution, and AAR result */}
        <div className="lg:col-span-5 min-w-0 p-4 sm:p-5 flex flex-col justify-between gap-4 bg-mcc-panel">
          <div className="space-y-4">
            <div>
              <div className="text-xs text-mcc-dim">Selected drill</div>
              <div className="font-display text-base font-semibold text-mcc-text">
                {preset.title}
              </div>
            </div>

            <div className="border border-mcc-line bg-mcc-void p-3 space-y-2">
              <div className="text-[11px] font-mono text-mcc-dim">
                1. Operator guidance
              </div>
              <p className="text-xs text-mcc-text leading-relaxed">
                {preset.stepHint}
              </p>
              <div className="pt-1 flex items-center gap-2 text-[11px] font-mono text-mcc-info">
                <Terminal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <code className="truncate">{preset.command}</code>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {phase !== 'faulted' && (
                <button
                  type="button"
                  onClick={() => setPhase('faulted')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-bold bg-mcc-caution text-mcc-void hover:bg-amber-300 transition-colors cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  Inject fault
                </button>
              )}
              {phase === 'faulted' && (
                <button
                  type="button"
                  onClick={() => setPhase('recovered')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-bold bg-mcc-info text-mcc-void hover:bg-white transition-colors cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                  Uplink recovery command
                </button>
              )}
              <button
                type="button"
                onClick={() => setPhase('nominal')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono border border-mcc-line text-mcc-dim hover:text-mcc-text hover:border-mcc-line-strong transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                Reset
              </button>
            </div>
          </div>

          <div className="border-t border-mcc-line pt-3 flex items-center justify-between gap-3">
            <div className="text-[11px] font-mono text-mcc-dim">
              {phase === 'recovered' ? (
                <span className="text-mcc-nominal">
                  Sample AAR (worked example, not a live run): score {SAMPLE_AAR_RECORD.score} / 100
                  in {SAMPLE_AAR_RECORD.durationSeconds} s
                  <span className="block text-mcc-dim">
                    steps {SAMPLE_AAR_RECORD.stepsCompleted} / {SAMPLE_AAR_RECORD.totalSteps} ·{' '}
                    {SAMPLE_AAR_RECORD.mistakes.length} recorded mistake
                    {SAMPLE_AAR_RECORD.mistakes.length === 1 ? '' : 's'} ·{' '}
                    {SAMPLE_AAR_RECORD.durationSeconds} s vs expert{' '}
                    {SAMPLE_AAR_RECORD.seniorBaselineComparison.expertTimeSeconds} s{' '}
                    {baselineQualifier(SAMPLE_AAR_RECORD.seniorBaselineComparison.basis)}
                  </span>
                </span>
              ) : (
                <span>Try injecting or recovering above, or run live:</span>
              )}
            </div>
            <button
              type="button"
              onClick={onOpenConsole}
              className="shrink-0 text-xs font-mono font-semibold text-mcc-info hover:text-white underline underline-offset-4 cursor-pointer"
            >
              Launch full console
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
