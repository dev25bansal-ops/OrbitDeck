/**
 * dialogShellRatchet.test.ts — the DialogShell migration cannot regress.
 *
 * WHY. The 17 modal bodies each hand-rolled their backdrop + surface div
 * with their own width classes; the size scale lived in 17 places and had
 * drifted. DialogShell (ModalChrome.tsx) now owns the two-div structure
 * and the DIALOG_WIDTHS scale. This ratchet pins three things:
 *
 *  1. No component source reintroduces a raw `od-dialog-surface … max-w-*`
 *     surface or a hand-rolled `od-dialog-backdrop fixed inset-0` root —
 *     EXCEPT the recorded allowlist below (components that own their
 *     dialog semantics themselves: AlarmHistoryModal's self-trapped
 *     standalone dialog, ModalChrome's own shell/error panel, and
 *     RouteErrorBoundary's centred panel).
 *  2. Every migrated body actually renders through <DialogShell> at its
 *     recorded size, and carries no raw dialog chrome of its own.
 *  3. The size tokens map to the exact Tailwind widths the migration
 *     preserved (this change must never silently resize a dialog).
 *
 * The source scans use `?raw` imports like the repo's other contract
 * suites; they assert structure, not pixels (jsdom has no layout).
 *
 * Glob keys are relative to this file (src/components/layout/), so a
 * sibling-folder body is '../aar/AfterActionReviewModal.tsx'.
 */
import { describe, expect, it } from 'vitest';
import { DIALOG_WIDTHS, type DialogSize } from './ModalChrome';

const MIGRATED_BODIES: ReadonlyArray<{ file: string; size: DialogSize }> = [
  { file: '../aar/AfterActionReviewModal.tsx', size: 'md' },
  { file: '../aar/QualificationCertificateModal.tsx', size: 'md' },
  { file: '../adoption/FmecaMappingModal.tsx', size: 'xl' },
  { file: '../ai/AICoPilotModal.tsx', size: 'lg' },
  { file: '../campaign/CampaignRunner.tsx', size: 'xl' },
  { file: '../ccsds/CCSDSPacketInspectorModal.tsx', size: '2xl' },
  { file: '../commercial/PricingModal.tsx', size: '2xl' },
  { file: '../debrief/MissionDebriefModal.tsx', size: 'lg' },
  { file: '../fleet/ConstellationFleetView.tsx', size: '2xl' },
  { file: '../fod/FlightOpsRulebookModal.tsx', size: 'xl' },
  { file: '../live/RealDataStreamingModal.tsx', size: 'xl' },
  { file: '../mathworks/SimulinkModelViewerModal.tsx', size: 'xl' },
  { file: '../ml/MLAnomalyMonitorModal.tsx', size: 'xl' },
  { file: '../multiplayer/MultiplayerRoomModal.tsx', size: 'md' },
  { file: '../pilot/PilotReportModal.tsx', size: 'xl' },
  { file: '../scenarios/ScenarioAuthoringModal.tsx', size: '2xl' },
  { file: '../spaceweather/SpaceWeatherHUDModal.tsx', size: 'lg' },
  { file: '../theater/MissionTheaterModal.tsx', size: 'lg' },
];

/** Bodies that legitimately hand-roll the backdrop+surface today. Each entry
 *  records WHY, so widening the list is a deliberate act, not drift. */
const ALLOWLIST: ReadonlyArray<{ keySuffix: string; why: string }> = [
  {
    keySuffix: 'mcc/AlarmHistoryModal.tsx',
    why: 'owns its own dialog semantics + focus trap even when standalone-hosted (role/aria-modal/ref/tabIndex on the backdrop div); the generic shell cannot express that without becoming it',
  },
  {
    // Same-dir glob key is './ModalChrome.tsx' (no folder prefix).
    keySuffix: 'ModalChrome.tsx',
    why: 'hosts DialogShell itself, ModalErrorPanel, and ToolLoading',
  },
  {
    keySuffix: 'ErrorBoundary/RouteErrorBoundary.tsx',
    why: 'centres its panel with grid place-items-center (a route-section boundary, not a modal body); its copy/shape are pinned by errorBoundary.test.tsx',
  },
];

const rawSources = import.meta.glob<string>(['../**/*.tsx', './*.tsx'], { query: '?raw', import: 'default', eager: true });

const isAllowlisted = (key: string): boolean =>
  ALLOWLIST.some((a) => key === a.keySuffix || key.endsWith(`/${a.keySuffix}`) || key.endsWith(a.keySuffix));

describe('DialogShell migration ratchet', () => {
  it('the width tokens still map to the widths the migration preserved', () => {
    expect(DIALOG_WIDTHS).toEqual({
      sm: 'max-w-md',
      md: 'max-w-3xl',
      lg: 'max-w-4xl',
      xl: 'max-w-5xl',
      '2xl': 'max-w-6xl',
    });
  });

  it.each(MIGRATED_BODIES)('$file renders through <DialogShell size="$size">', ({ file, size }) => {
    const src = rawSources[file];
    expect(src, `source not found for ${file} (keys seen: ${Object.keys(rawSources).slice(0, 3).join(', ')}…)`).toBeTruthy();
    expect(src).toContain('<DialogShell');
    expect(src).toContain(`size="${size}"`);
    expect(src).not.toContain('od-dialog-surface');
    expect(src).not.toContain('od-dialog-backdrop fixed inset-0');
  });

  it('no non-allowlisted source hand-rolls a backdrop root or a widthed surface', () => {
    const offenders: string[] = [];
    for (const [key, src] of Object.entries(rawSources)) {
      if (key.endsWith('.test.tsx')) continue;
      const hit = /od-dialog-backdrop fixed inset-0/.test(src) || /od-dialog-surface[^"]*max-w-/.test(src);
      if (!hit) continue;
      if (!isAllowlisted(key)) offenders.push(key);
    }
    expect(offenders, `hand-rolled dialog chrome outside the allowlist: ${offenders.join(', ')}`).toEqual([]);
  });

  it('the allowlist files still exist (a stale exemption is drift too)', () => {
    for (const { keySuffix } of ALLOWLIST) {
      const found = Object.keys(rawSources).some((k) => k === keySuffix || k.endsWith(`/${keySuffix}`) || k.endsWith(keySuffix));
      expect(found, `${keySuffix} missing from source glob`).toBe(true);
    }
  });
});
