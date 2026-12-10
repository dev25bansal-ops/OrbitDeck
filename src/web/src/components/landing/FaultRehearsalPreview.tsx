/** A lightweight walkthrough over fixed sample traces, not a console run.
 * The worked after-action report is separate from those traces. */
import React, { useId, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, RotateCcw } from 'lucide-react';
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
    stepHint: 'Isolate RW-2 and switch to the backup reaction wheel.',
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
    stepHint: 'Reduce the load on the main bus.',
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
    stepHint: 'Switch to the backup star tracker.',
    durationS: 31,
  },
];

type Phase = 'nominal' | 'faulted' | 'recovered';

const ACTIONS = {
  nominal: { label: 'Inject fault', next: 'faulted', Icon: Play },
  faulted: { label: 'Recover', next: 'recovered', Icon: CheckCircle2 },
  recovered: { label: 'Reset', next: 'nominal', Icon: RotateCcw },
} as const;

function toPolyline(pts: readonly number[]): string {
  return pts
    .map((y, idx) => `${(idx * 320) / Math.max(1, pts.length - 1)},${y}`)
    .join(' ');
}

export const FaultRehearsalPreview: React.FC<{ onOpenConsole: () => void }> = ({
  onOpenConsole,
}) => {
  const [presetIndex, setPresetIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>('nominal');
  const { label, next, Icon } = ACTIONS[phase];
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

  const strokeColor = `var(--color-mcc-${phase === 'faulted' ? 'critical' : phase === 'recovered' ? 'nominal' : 'info'})`;

  const selectPreset = (idx: number) => {
    if (idx === presetIndex) return;
    setPresetIndex(idx);
    setPhase('nominal');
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
    <div data-testid="landing-interactive-preview" className="od-demo" data-phase={phase}>
      <div className="od-demo-header">
        <div className="od-demo-tabs" role="tablist" aria-label="Interactive fault scenarios" onKeyDown={onTablistKeyDown}>
          {PRESETS.map((p, idx) => {
            const active = idx === presetIndex;
            return (
              <button
                key={p.id}
                ref={(el) => { tabRefs.current[idx] = el; }}
                id={tabId(idx)}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                onClick={() => selectPreset(idx)}
              >
                {p.code}
              </button>
            );
          })}
        </div>
        <span>Simulated walkthrough · sample telemetry</span>
      </div>

      <div id={panelId} role="tabpanel" aria-labelledby={tabId(presetIndex)} className="od-demo-grid">
        <div className="od-demo-signal">
          <div className="od-demo-title-row">
            <div>
              <span className="od-demo-caption">{preset.subsystem} telemetry channel</span>
              <span className="od-demo-name">{preset.channel}</span>
            </div>
            <div className="text-right">
              <div className="od-demo-value">{currentValue}</div>
              <div className="od-demo-caption">{preset.limitLabel}</div>
            </div>
          </div>
          <div className="od-demo-chart">
            <svg viewBox="0 0 320 100" role="img" aria-label={`${preset.channel} waveform showing ${phase} state`}>
              {[25, 50, 75].map((y) => (
                <line key={y} x1="0" y1={y} x2="320" y2={y} stroke="var(--color-mcc-line)" strokeWidth="1" />
              ))}
              <line x1="0" y1={preset.limitY} x2="320" y2={preset.limitY} stroke="var(--color-mcc-caution)" strokeWidth="1" strokeDasharray="4 4" />
              <polyline fill="none" stroke={strokeColor} strokeWidth="2.5" strokeLinejoin="round" points={toPolyline(pts)} />
              <circle cx="318" cy={pts[pts.length - 1]} r="3" fill={strokeColor} />
            </svg>
            <div className="od-demo-axis"><span>T+00:00</span><span>{preset.limitLabel}</span><span>T+00:{preset.durationS}</span></div>
          </div>
          <div role="status" className="od-demo-status">
            <span>
              {phase === 'faulted' ? <AlertTriangle size={17} aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}
              <span>{phase === 'faulted'
                ? `ALARM: ${preset.alarmTitle}`
                : phase === 'recovered' ? 'RECOVERED — sample telemetry back within limits' : 'NOMINAL — sample telemetry within limits'}</span>
            </span>
            {phase === 'faulted' && <strong>CRITICAL</strong>}
          </div>
        </div>

        <div className="od-demo-procedure">
          <div className="od-demo-caption">Selected drill</div>
          <span className="od-demo-name">{preset.title}</span>
          <div className="od-demo-guidance">
            <span className="od-demo-caption">Sample recovery action</span>
            <p>{preset.stepHint}</p>
          </div>
          <div className="od-action-row">
            {/* Reuse the button so focus remains while the action advances. */}
            <button type="button" onClick={() => setPhase(next)} className="od-control od-control-primary">
              <Icon size={16} aria-hidden="true" /> {label}
            </button>
            <button type="button" className="od-demo-secondary" onClick={onOpenConsole}>Launch full console</button>
          </div>
        </div>
      </div>

      <section aria-labelledby={`${baseId}-example`} className="od-demo-sample">
        <div>
          <h3 id={`${baseId}-example`}>Worked example: reaction-wheel after-action report</h3>
          <p>Synthetic sample. Not a result of this walkthrough.</p>
        </div>
        <div>
          <strong>Score {SAMPLE_AAR_RECORD.score} / 100 in {SAMPLE_AAR_RECORD.durationSeconds} s</strong>
          <p>
            Steps {SAMPLE_AAR_RECORD.stepsCompleted} / {SAMPLE_AAR_RECORD.totalSteps} ·{' '}
            {SAMPLE_AAR_RECORD.mistakes.length} recorded mistake
            {SAMPLE_AAR_RECORD.mistakes.length === 1 ? '' : 's'} · vs expert{' '}
            {SAMPLE_AAR_RECORD.seniorBaselineComparison.expertTimeSeconds} s{' '}
            {baselineQualifier(SAMPLE_AAR_RECORD.seniorBaselineComparison.basis)}
          </p>
        </div>
      </section>
    </div>
  );
};
