/**
 * SeverityChip — the shared alarm-severity lamp (design-system primitive).
 *
 * The same ternary (EMRG/CRIT/CAUT label + critical/caution band classes)
 * was copy-pasted across MasterAlarmPanel, AlarmHistoryModal, VoiceLoop,
 * GoNoGoPoll and CommandConsole. This is the single home: the class map and
 * the label map are exported for the handful of sites that only need one of
 * the two (a table cell that styles its own wrapper), while the component
 * covers the common "just render the chip" case.
 */
import React from 'react';
import { cn } from '../../lib/cn';

export type AlarmSeverity = 'emergency' | 'critical' | 'warning';

/** Flight-rule chip classes for a severity (token-derived, AA-safe).
 *  Module-private: consumers use <SeverityChip> — the component is the API
 *  (keeps this a component-only module for fast-refresh boundaries). */
const severityChipClass = (severity: AlarmSeverity): string =>
  severity === 'emergency'
    ? 'bg-mcc-critical/20 text-mcc-critical border-mcc-critical'
    : severity === 'critical'
      ? 'bg-mcc-critical/10 text-mcc-critical border-mcc-critical/60'
      : 'bg-mcc-caution/10 text-mcc-caution border-mcc-caution/60';

/** Compact annunciator labels paired with complete names for assistive tech. */
const SEVERITY_LABEL: Record<AlarmSeverity, string> = {
  emergency: 'EMRG',
  critical: 'CRIT',
  warning: 'CAUT',
};

const SEVERITY_NAME: Record<AlarmSeverity, string> = {
  emergency: 'Emergency',
  critical: 'Critical',
  warning: 'Caution',
};

export const SeverityChip: React.FC<{
  severity: AlarmSeverity;
  /** Extra classes (sizing/placement) — token conflicts resolve last-wins. */
  className?: string;
}> = ({ severity, className }) => (
  <span
    title={SEVERITY_NAME[severity]}
    className={cn(
      'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-[13px] font-semibold leading-tight',
      severityChipClass(severity),
      className,
    )}
  >
    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
    <span aria-hidden="true">{SEVERITY_LABEL[severity]}</span>
    <span className="sr-only">{SEVERITY_NAME[severity]}</span>
  </span>
);

export default SeverityChip;
