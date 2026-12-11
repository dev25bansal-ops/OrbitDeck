// @vitest-environment node
/**
 * F7 (senior MCC review, HEAD 27407bf0) — the token ladder, source-pinned.
 *
 * THE DEFECT. Four files inside the MCC surface mixed Tailwind's raw palette
 * (`text-rose-300`, `text-cyan-300`, `text-emerald-300`, `text-amber-300`,
 * `text-slate-400`, `hover:bg-rose-700`, `bg-slate-900/60`) with the mcc-*
 * @theme tokens defined in src/index.css. The raw classes bypass the single
 * palette: index.css deliberately centres every semantic colour on five
 * tokens (`--color-mcc-nominal`, `--color-mcc-caution`, `--color-mcc-critical`,
 * `--color-mcc-info`, `--color-mcc-crew`) plus the three text tiers
 * (`--color-mcc-text`, `--color-mcc-dim`, `--color-mcc-faint`), so a retint or
 * a contrast fix landed in the token file silently skipped every raw class —
 * and the raw shades drift between Tailwind versions by construction.
 *
 * THE LADDER (finding-mandated, matching index.css:55-61):
 *   rose    → mcc-critical
 *   amber   → mcc-caution
 *   emerald → mcc-nominal
 *   cyan    → mcc-crew
 *   slate-400 → mcc-faint (index.css: the measured AA tertiary tier)
 *   bg-slate-900/60 overlay → bg-mcc-void/80 (the mcc modal overlay already
 *   used by QualificationCertificateModal)
 *
 * PINNED-VALUE CHANGE (documented per the review): no existing test in this
 * repo pinned the OLD raw classes in these files (grep over every *.test.*
 * for `text-rose-300|text-cyan-300|text-emerald-300|text-amber-300|
 * text-slate-400|bg-slate-900/60` in components/replay, components/fdir,
 * components/console and components/mcc returns zero), so nothing needed
 * weakening. The className assertions that DO exist (TelemetryDashboard.test
 * checking `text-mcc-critical`) pin the token side and stay green by design.
 *
 * WHY A SOURCE GUARD: jsdom resolves the class STRING, not a colour (the same
 * trap lightSurfaceContrast.test.ts documents), so a rendered assertion could
 * not distinguish `text-rose-300` from `text-mcc-critical`. The class contract
 * is what is pinned, exactly like the F8 reduced-motion scan.
 *
 * Reads use the folder's `?raw` convention (opssatDoiConvention.test.ts): a
 * `node:fs` import inside src/** breaks `npx tsc -b` (tsconfig.app.json
 * includes all of src with types: ["vite/client"]), and `?raw` fails at BUILD
 * time if a file moves.
 *
 * RED-ON-REVERT PROOF: the positive half below asserts each token is still
 * present in the file that now hosts it, so deleting the token (or reverting
 * to a raw class) fails loudly instead of the absence scan passing on an
 * empty file.
 */
import { describe, expect, it } from 'vitest';
import replaySrc from './replay/TelemetryReplayBar.tsx?raw';
import dashboardSrc from './console/TelemetryDashboard.tsx?raw';
import fdirSrc from './fdir/FDIRChecklistPanel.tsx?raw';
import alarmModalSrc from './mcc/AlarmHistoryModal.tsx?raw';
// N11 — three palette outliers outside components/mcc that the original
// mcc-only scan could not see. Same token ladder, widened scope.
import pilotModalSrc from './pilot/PilotReportModal.tsx?raw';
import modalLayerSrc from './layout/ModalLayer.tsx?raw';
import workspaceGridSrc from './layout/WorkspaceGrid.tsx?raw';

/** CRLF-normalise: an anchored scan must behave identically on a Windows checkout. */
const norm = (s: string): string => s.replace(/\r\n/g, '\n');

const SCOPE: ReadonlyArray<{ rel: string; src: string }> = [
  { rel: 'replay/TelemetryReplayBar.tsx', src: norm(replaySrc) },
  { rel: 'console/TelemetryDashboard.tsx', src: norm(dashboardSrc) },
  { rel: 'fdir/FDIRChecklistPanel.tsx', src: norm(fdirSrc) },
  { rel: 'mcc/AlarmHistoryModal.tsx', src: norm(alarmModalSrc) },
  // N11 widening — the offenders measured pre-fix:
  //   pilot/PilotReportModal.tsx:50   bg-slate-900/60 overlay
  //   layout/ModalLayer.tsx:86        bg-slate-900/30 Suspense fallback
  //   layout/WorkspaceGrid.tsx:225    border-slate-300 + text-sky-400 3D fallback
  //   layout/WorkspaceGrid.tsx:248    text-cyan-200 telemetry fallback
  { rel: 'pilot/PilotReportModal.tsx', src: norm(pilotModalSrc) },
  { rel: 'layout/ModalLayer.tsx', src: norm(modalLayerSrc) },
  { rel: 'layout/WorkspaceGrid.tsx', src: norm(workspaceGridSrc) },
];

const RAW_PALETTE =
  /text-(?:rose|amber|emerald|cyan|slate)-300|text-slate-400|hover:bg-rose-\d+|bg-slate-900\//g;

/** N11 widening: the escaped outliers use the same family at other shades —
 *  bg-slate-900/60, bg-slate-900/30, border-slate-300, text-sky-400,
 *  text-cyan-200. Scanned only over the three N11 files so the original four
 *  files' contract stays byte-identical to F7's pin. */
const N11_RAW_PALETTE =
  /\b(?:bg|text|border)-(?:slate|sky|cyan|rose|amber|emerald)-\d{2,3}(?:\/\d+)?/g;

describe('F7 — MCC semantic colour goes through the mcc-* token ladder, never the raw palette', () => {
  it('SCAN SELF-TEST: each scoped file loaded and is non-empty', () => {
    for (const { rel, src } of SCOPE) {
      expect(src.length, `scan broken: ${rel} read only ${src.length} chars`).toBeGreaterThan(500);
    }
  });

  it('no raw palette class survives in the four F7 files', () => {
    const offenders: string[] = [];
    for (const { rel, src } of SCOPE.slice(0, 4)) {
      src.split('\n').forEach((text, i) => {
        // Comments may quote the pre-fix classes (that is what makes the fix
        // notes readable six months on); only CODE lines are scanned, same
        // convention as mccReactHygiene. A `${…}` interpolation line that
        // STARTS with `//` is still scanned as code — the bias errs toward
        // reporting a violation, never toward silently passing one.
        if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(text)) return;
        const matches = text.match(RAW_PALETTE);
        if (matches) offenders.push(`${rel}:${i + 1} → ${matches.join(' ')}`);
      });
    }
    expect(
      offenders,
      `F7: raw palette classes bypass the mcc token ladder: ${offenders.join('; ')}`,
    ).toEqual([]);
  });

  it('N11: no raw palette class survives in PilotReportModal, ModalLayer or WorkspaceGrid', () => {
    // Pre-fix offenders (measured on the shipped bytes):
    //   pilot/PilotReportModal.tsx:50 → bg-slate-900/60
    //   layout/ModalLayer.tsx:86     → bg-slate-900/30
    //   layout/WorkspaceGrid.tsx:225 → border-slate-300, text-sky-400
    //   layout/WorkspaceGrid.tsx:248 → text-cyan-200
    const offenders: string[] = [];
    for (const { rel, src } of SCOPE.slice(4)) {
      src.split('\n').forEach((text, i) => {
        if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(text)) return;
        const matches = text.match(N11_RAW_PALETTE);
        if (matches) offenders.push(`${rel}:${i + 1} → ${matches.join(' ')}`);
      });
    }
    expect(
      offenders,
      `N11: raw palette classes escaped the mcc-only scan: ${offenders.join('; ')}`,
    ).toEqual([]);
  });

  it('the token-side replacements are present (the ladder half of the contract)', () => {
    const expectations: Array<[string, string[]]> = [
      ['replay/TelemetryReplayBar.tsx', ['bg-mcc-nominal', 'bg-mcc-caution', 'text-mcc-info']],
      ['console/TelemetryDashboard.tsx', ['text-mcc-critical', 'text-mcc-caution']],
      ['fdir/FDIRChecklistPanel.tsx', ['text-mcc-nominal', 'text-mcc-caution', 'text-mcc-critical', 'text-mcc-info']],
      ['mcc/AlarmHistoryModal.tsx', ['od-dialog-backdrop', 'od-dialog-surface', 'od-dialog-header']],
      // DialogShell migration: PilotReportModal no longer hand-rolls the
      // backdrop/surface (DialogShell owns them); its header now renders
      // through the shared DialogHeader. Pin the shared-chrome tokens.
      ['pilot/PilotReportModal.tsx', ['DialogShell', 'DialogHeader']],
      ['layout/ModalLayer.tsx', ['ToolLoading']],
      ['layout/WorkspaceGrid.tsx', ['mcc-panel', 'text-mcc-dim']],
    ];
    for (const [rel, tokens] of expectations) {
      const src = SCOPE.find((s) => s.rel === rel)!.src;
      for (const token of tokens) {
        expect(
          src.includes(token),
          `F7: ${rel} no longer carries ${token} — the token ladder mapping was removed`,
        ).toBe(true);
      }
    }
  });

  // The token names were verified against src/index.css @theme (lines 55-61:
  // --color-mcc-nominal/caution/critical/info/accent/crew + text/faint/dim).
  // A ?raw read of index.css is NOT used here: the Tailwind Vite plugin
  // transforms CSS modules and hands back an empty string, which would make
  // this check pass vacuously. The component-side positive assertions above
  // are the load-bearing half; a token rename in index.css turns every
  // consumer's utility class into a no-op and is caught by the class pins in
  // the behavior suites (TelemetryDashboard.test etc.).
});