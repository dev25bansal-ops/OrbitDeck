/**
 * ADV-01: Mission Debrief — deterministic counterfactual branching UI.
 *
 * "FORK COUNTERFACTUAL" from any replay frame: the fork state comes from the
 * store's 1 Hz presentation history; the real timeline is the store's
 * mission-event journal. The operator edits the BRANCH timeline (drop / add /
 * re-time mutations), runs both timelines headless through the branch
 * simulator, and reads the verdict — e.g. "had RW-2 → RW-4 been uplinked 30 s
 * earlier, peak current stays at 0.62 A vs 3.0 A."
 *
 * The run goes to a ONE-OFF physics worker (the main thread stays
 * interactive), with a synchronous fallback where no Worker exists (tests).
 * Audio is twin-scoped suppressed during headless runs; the live console's
 * alarms are never muted. Cancellation: closing the modal mid-run voids the
 * result so a stale run never touches an unmounted component.
 *
 * D-43: dialog chrome (role="dialog", aria-modal, accessible name, focus
 * trap, Escape) comes from the shared <Modal> primitive that ModalSlot wraps
 * around this component — this file owns its visual overlay root only. A
 * second <Modal> here produced a twin dialog with the same name.
 */
import React from 'react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, ReferenceLine,
} from 'recharts';
import { twinStore } from '../../state/twinStore';
import { runCounterfactualAsync, type BranchResult, type BranchEvent } from '../../sim/branchSimulator';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { FLIGHT_COMMANDS } from '@shared/commandVocabulary';
import { showToast } from '../../utils/toast';

const HORIZON_OPTIONS_S = [60, 120, 300];

interface BranchRow {
  id: number;
  kind: BranchEvent['kind'];
  /** Seconds AFTER the fork (0 = at fork). */
  offsetSec: number;
  faultType?: string;
  commandName?: string;
  intensity: number;
  enabled: boolean;
}

/**
 * W59: the offset number input already declares `max={horizonS}`, but that attribute
 * only constrains the SPINNER — a typed value (or a wheel scroll) is not clamped by it,
 * and the handler took whatever number came back verbatim.
 *
 * That produced a genuinely misleading result rather than a cosmetic one. The simulator
 * only consumes events at or before the horizon end (`branchSimulator.ts:267-271`: it
 * walks `t` from the fork to `horizonSeconds` and applies events with
 * `atMissionTimeSeconds <= t`), so a row authored past the horizon was DISCARDED. The
 * operator then read a verdict showing "no difference from baseline" — which is exactly
 * the answer a real counterfactual that happened not to help would also produce. There
 * was no way to tell "my what-if was never run" from "my what-if did not help", and the
 * whole point of this dialog is that comparison.
 *
 * FIX: clamp at authoring time to the same bound the input advertises, so the value in
 * the field is always the value that will actually run. `clampOffsetToHorizon` is shared
 * with the row renderer so a shrinking horizon also re-clamps rows typed under a wider
 * one (see `offsetExceedsHorizon`).
 */
const clampOffsetToHorizon = (seconds: number, horizonS: number): number =>
  Math.min(Math.max(0, Number.isFinite(seconds) ? seconds : 0), horizonS);

/** True when a row's stored offset is outside the CURRENT horizon and will not run. */
const offsetExceedsHorizon = (row: BranchRow, horizonS: number): boolean => row.offsetSec > horizonS;

/**
 * MISSION-COMP audit (check a): a recharts series must hand a NON-FINITE sample an honest
 * gap (null), never a point. `?? null` alone only maps ABSENT (undefined) to a gap — a
 * present NaN survives it (`NaN ?? null === NaN`) and recharts plots that as a spike. That
 * is the exact NaN→gap contract the mcc wave already pinned on the StripChart (a different
 * component). A finite value passes through unchanged, so a well-formed run renders
 * identically.
 */
const finiteOrGap = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * MISSION-COMP audit (check a, summary figures): a verdict figure is a number the operator
 * reads as the answer. A non-finite one (e.g. a NaN peak from a non-finite fork frame
 * surviving the re-sim — `peak` is a `Math.max` reduce, so ONE NaN poisons the whole peak)
 * must print a visibly-absent placeholder, never the literal string "NaN". "Peak RW-2:
 * NaN A" is a claim the run did not make. Finite values are unchanged.
 */
const fmtFig = (v: number, digits: number): string =>
  Number.isFinite(v) ? v.toFixed(digits) : '—';

/**
 * MISSION-COMP audit (check c): a fork-window stamp is mission-ELAPSED seconds. The mission
 * clock is unsigned and starts at T+0, so a malformed preselect (a negative "fork before
 * launch" or a NaN) must clamp to T+0 / print a placeholder instead of the malformed
 * `T+-5 s` / `T+NaN s` the raw `toFixed` produces. This is the seconds-stamp case the
 * missionClockFormat census lists OUT of HH:MM scope (its `Math.floor`/`padStart` arithmetic
 * cannot render an hours field), so it clamps per the house unsigned-clock convention
 * rather than importing the HH:MM formatter.
 */
const fmtForkSec = (seconds: number): string =>
  Number.isFinite(seconds) ? Math.max(0, seconds).toFixed(0) : '—';

/**
 * MISSION-COMP audit (check c): the chart's mission-time labels (XAxis ticks + tooltip)
 * format the sampled `t`, which is the fork instant plus elapsed seconds — unsigned and
 * finite in a well-formed run. A non-finite `t` (a NaN fork frame state) must not print
 * `T+NaN`. Same clamp/placeholder policy as `fmtForkSec`, but already stamped, and
 * `digits`-parametrised because the tick prints whole seconds and the tooltip one decimal
 * (matching the two formatters' historical contracts).
 */
const fmtTPlusSec = (seconds: number, digits: number): string =>
  Number.isFinite(seconds) ? `T+${Math.max(0, seconds).toFixed(digits)}` : 'T+—';

/**
 * K4-29: PURE initial-fork computation. The out-of-window notice is RETURNED
 * as data, never dispatched here — the caller raises it from a mount effect,
 * so a side effect can no longer run twice under StrictMode's double-invoked
 * lazy initializers (React dev mode re-runs useState initializers).
 */
const planInitialFork = (
  history: ReturnType<typeof twinStore.getHistory>,
  initialForkTimeSec: number | undefined,
): { idx: number; outOfWindowMsg: string | null } => {
  if (initialForkTimeSec !== undefined) {
    // NEW-MDM-1: this out-of-window test MUST run BEFORE the findIndex below.
    // The operator's chosen frame fell out of the retained history window
    // (HISTORY_CAP) — retarget to the OLDEST retained frame and say so, so
    // the fork moment is never silently different from the viewed one.
    // Strict `<`: a pick exactly AT history[0].timeSec is still in-window.
    if (history.length > 0 && initialForkTimeSec < history[0].timeSec) {
      return {
        idx: 0,
        outOfWindowMsg: `Fork frame T+${fmtForkSec(initialForkTimeSec)} s has scrolled out of the retained history window — starting from the oldest retained frame (T+${fmtForkSec(history[0].timeSec)} s).`,
      };
    }
    // `timeSec >= initialForkTimeSec` also matches frame 0 whenever the
    // requested time is BELOW history[0], which is exactly the scrolled-out
    // case handled above — so by the time we get here a hit is a genuine
    // in-window frame.
    const i = history.findIndex((h) => h.timeSec >= initialForkTimeSec);
    if (i >= 0) return { idx: i, outOfWindowMsg: null };
  }
  return { idx: Math.max(0, history.length - 1), outOfWindowMsg: null };
};

interface MissionDebriefModalProps {
  onClose: () => void;
  /** Mission time (s) to preselect as the fork (the replay bar's current
   *  frame). undefined = default to the latest history frame. */
  initialForkTimeSec?: number;
}

export const MissionDebriefModal: React.FC<MissionDebriefModalProps> = ({ onClose, initialForkTimeSec }) => {
  const [history, setHistory] = React.useState(() => twinStore.getHistory());
  const [events, setEvents] = React.useState(() => twinStore.getMissionEventJournal().slice());
  const [scenario] = React.useState(() => twinStore.getActiveScenario());
  // K4-29: pure pick + deferred notice (see planInitialFork above).
  const [forkPlan] = React.useState(() => planInitialFork(history, initialForkTimeSec));
  const [forkIdx, setForkIdx] = React.useState<number>(forkPlan.idx);
  const [horizonS, setHorizonS] = React.useState(120);
  const [rows, setRows] = React.useState<BranchRow[]>([]);
  const [result, setResult] = React.useState<BranchResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [showBaseline, setShowBaseline] = React.useState(true);
  const mountedRef = React.useRef(true);
  const runSeqRef = React.useRef(0);
  // K4-52: row ids are a per-mount counter (was a module-global `rowSeq`).
  // They serve only as React keys and local row identity — never leave this
  // component — so uniqueness per mount is the correct scope.
  const rowSeqRef = React.useRef(0);
  const newRow = (kind: BranchEvent['kind']): BranchRow => ({
    id: ++rowSeqRef.current, kind, offsetSec: 0, intensity: 1.0, enabled: true,
  });

  const fork = history[forkIdx];

  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // K4-29: one-shot mount notice for a fork frame that scrolled out of the
  // retained window. The ref guard makes it fire exactly once per mount even
  // when StrictMode re-runs the effect on the simulated remount — the toast
  // implementation itself does NOT dedupe (it appends a new element per call).
  const forkWarnedRef = React.useRef(false);
  React.useEffect(() => {
    if (forkWarnedRef.current) return;
    forkWarnedRef.current = true;
    if (forkPlan.outOfWindowMsg) {
      showToast(forkPlan.outOfWindowMsg, 'warning');
    }
  }, [forkPlan]);

  /**
   * W59 (DEBRIEF-1): a verdict is a product of ONE run, and the fork frame and the
   * horizon are the two inputs that define that run. Moving either left the previous
   * `result` mounted, so the panel kept rendering under a header built from
   * `result.fromMissionTimeSeconds` / `result.horizonSeconds` — fields the SIMULATOR
   * stamped, not the controls above it. The operator slid the fork to a different
   * instant and the panel below kept reading "fork at T+66 s, horizon 120 s" over
   * controls reading T+63 s / 60 s, reporting a comparison computed for a different
   * fork. In a counterfactual dialog that is not a stale label, it is a DIFFERENT WHAT-IF
   * presented as the one being asked about, with nothing on screen to say otherwise.
   *
   * The verdict is therefore DROPPED on any change to the run's inputs, so the operator
   * re-runs to get an answer about the run they just set up. Keeping the old result and
   * re-labelling it was rejected: the numbers, the series and the verdict sentence were
   * all produced from settings that no longer hold, and there is no honest way to
   * re-present them under new ones.
   *
   * `showBaseline` is deliberately NOT in this dependency list — it is a display toggle,
   * not an input to the run, and unticking it to study the branch trace must not throw
   * away the verdict (pinned by the control case in the .debrief1 suite).
   */
  React.useEffect(() => {
    setResult(null);
  }, [forkIdx, horizonS]);

  // Keep the pickers fed while live (history grows at 1 Hz; the journal can
  // also grow — a live inject while the debrief is open must be replayable).
  // P2: setState ONLY when the feeds actually changed (length / id sequence)
  // — an unconditional setState re-rendered the whole debrief every second
  // even with a static store. Returning the previous reference bails out.
  React.useEffect(() => {
    const sameHistory = (a: typeof history, b: typeof history) =>
      a.length === b.length && a.every((f, i) => f.timeSec === b[i]?.timeSec);
    const sameEvents = (a: typeof events, b: typeof events) =>
      a.length === b.length && a.every((e, i) => e.seq === b[i]?.seq);
    const id = window.setInterval(() => {
      if (!mountedRef.current) return;
      const h = twinStore.getHistory();
      setHistory((prev) => (sameHistory(prev, h) ? prev : h));
      const ev = twinStore.getMissionEventJournal().slice();
      setEvents((prev) => (sameEvents(prev, ev) ? prev : ev));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const branchEvents: BranchEvent[] = React.useMemo(() => {
    if (!fork) return [];
    const forkT = fork.timeSec;
    // Branch timeline = the REAL journal PLUS the operator's rows. The
    // checkpoint folds the real pre-fork events into the fork state, and the
    // post-fork real events apply to the branch too — so an EMPTY branch is
    // genuinely "do nothing different" and matches the baseline exactly.
    const real = events.map((e) => ({ ...e }));
    const userRows = rows
      .filter((r) => r.enabled)
      .map((r) => ({
        atMissionTimeSeconds: forkT + r.offsetSec,
        kind: r.kind,
        ...(r.kind === 'command' ? { commandName: r.commandName } : { faultType: r.faultType }),
        intensity: r.kind === 'inject' ? r.intensity : undefined,
        label: r.kind === 'command' ? (r.commandName ?? 'command') : (r.faultType ?? r.kind),
      }));
    return [...real, ...userRows];
  }, [rows, fork, events]);

  const onRun = () => {
    if (!fork) return;
    // Twin's pinned epoch: threaded through the store from the transport's
    // snapshot stream (full-precision ms). The display timestamp is a
    // "HH:MM:SS" string and MUST NOT be parsed (Date.parse of it is NaN).
    const missionStartMs = fork.missionStartMs ?? fork.state.timestamp - fork.timeSec * 1000;
    if (typeof missionStartMs !== 'number' || !Number.isFinite(missionStartMs)) {
      showToast('Cannot fork: mission epoch unavailable for this frame.', 'error');
      return;
    }
    setBusy(true);
    const runId = ++runSeqRef.current;
    runCounterfactualAsync({
      frameState: fork.state,
      missionStartMs,
      baselineEvents: events,
      branchEvents,
      horizonSeconds: horizonS,
    })
      .then((r) => {
        if (runSeqRef.current !== runId || !mountedRef.current) return;
        setResult(r);
      })
      .catch((e: unknown) => {
        if (runSeqRef.current !== runId || !mountedRef.current) return;
        showToast(e instanceof Error ? e.message : 'Branch simulation failed', 'error');
      })
      .finally(() => {
        if (runSeqRef.current === runId && mountedRef.current) setBusy(false);
      });
  };

  const updateRow = (id: number, patch: Partial<BranchRow>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const chartData = React.useMemo(() => {
    if (!result) return [];
    return result.baseline.map((b, i) => ({
      t: b.t,
      baselineRw2: finiteOrGap(b.rw2CurrentAmps),
      branchRw2: finiteOrGap(result.branch[i]?.rw2CurrentAmps ?? null),
      baselineRate: finiteOrGap(b.bodyRateMagDegS),
      branchRate: finiteOrGap(result.branch[i]?.bodyRateMagDegS ?? null),
    }));
  }, [result]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-[880px] w-full max-h-[88vh] overflow-y-auto shadow-2xl">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 860, padding: '0 16px 16px' }}>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose} aria-label="Close mission debrief"
            style={{ border: '1px solid rgba(128,128,128,.4)', borderRadius: 6, padding: '2px 10px', fontSize: 12 }}>
            Close ✕
          </button>
        </div>
        <p style={{ margin: 0, opacity: 0.85, fontSize: 13 }}>
          Scenario: <strong>{scenario.title}</strong> · journal: {events.length} event{events.length === 1 ? '' : 's'} ·
          re-simulated with the deterministic physics engine (no live feeds, no audio). Both timelines run from the fork —
          the baseline doubles as a checkpoint-fidelity check against the real history.
        </p>

        {!fork && (
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#fca5a5' }} role="note">
            NO DATA — no history frames are retained, so there is no fork frame. Wait for telemetry or reset the scenario.
          </p>
        )}

        {/* ── Fork picker ─────────────────────────────────────────────── */}
        <fieldset style={{ border: '1px solid rgba(128,128,128,.35)', borderRadius: 8, padding: 12 }}>
          <legend style={{ fontSize: 12, opacity: 0.8 }}>1 · Fork frame</legend>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 13 }}>
              Mission time (s):
              <input
                type="range"
                aria-label="Fork mission time in seconds"
                min={0}
                max={Math.max(0, history.length - 1)}
                value={forkIdx}
                onChange={(e) => setForkIdx(Number(e.target.value))}
                style={{ marginLeft: 8, verticalAlign: 'middle' }}
              />
              <strong style={{ marginLeft: 8 }}>T+{fork ? fmtForkSec(fork.timeSec) : '—'}</strong>
            </label>
            <label style={{ fontSize: 13 }}>
              Horizon:
              <select aria-label="Simulation horizon in seconds" value={horizonS} onChange={(e) => setHorizonS(Number(e.target.value))} style={{ marginLeft: 8 }}>
                {HORIZON_OPTIONS_S.map((h) => (
                  <option key={h} value={h}>{h} s</option>
                ))}
              </select>
            </label>
          </div>
        </fieldset>

        {/* ── Branch timeline editor ──────────────────────────────────── */}
        <fieldset style={{ border: '1px solid rgba(128,128,128,.35)', borderRadius: 8, padding: 12 }}>
          <legend style={{ fontSize: 12, opacity: 0.8 }}>2 · Branch timeline (the &quot;what if&quot;)</legend>
          {rows.length === 0 && (
            <p style={{ margin: '4px 0 8px', fontSize: 13, opacity: 0.7 }}>
              Empty branch = &quot;do nothing different&quot; — the real timeline runs for both branch and
              baseline. Add rows to act differently from the fork (e.g. an earlier wheel switch).
            </p>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {rows.map((r, rowIdx) => (
              <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
                <select value={r.kind} onChange={(e) => updateRow(r.id, { kind: e.target.value as BranchRow['kind'] })}>
                  <option value="inject">inject fault</option>
                  <option value="clear">clear all faults</option>
                  <option value="command">telecommand</option>
                </select>
                {r.kind === 'command' ? (
                  <select aria-label={`Branch row ${rowIdx + 1} telecommand`} value={r.commandName ?? ''} onChange={(e) => updateRow(r.id, { commandName: e.target.value })}>
                    <option value="" disabled>select command…</option>
                    {FLIGHT_COMMANDS.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                ) : r.kind === 'inject' ? (
                  <>
                    <select aria-label={`Branch row ${rowIdx + 1} fault to inject`} value={r.faultType ?? ''} onChange={(e) => updateRow(r.id, { faultType: e.target.value })}>
                      <option value="" disabled>select fault…</option>
                      {SUPPORTED_FAULT_TYPES.map((f) => <option key={f} value={f}>{f}</option>)}
                    </select>
                    <label>
                      ×{r.intensity.toFixed(1)}
                      <input
                        type="range" aria-label={`Branch row ${rowIdx + 1} fault intensity`} min={0.2} max={2} step={0.1} value={r.intensity}
                        onChange={(e) => updateRow(r.id, { intensity: Number(e.target.value) })}
                        style={{ marginLeft: 6, verticalAlign: 'middle' }}
                      />
                    </label>
                  </>
                ) : null}
                <label>
                  +{r.offsetSec}s
                  <input
                    type="number" min={0} max={horizonS} step={1} value={r.offsetSec}
                    onChange={(e) => updateRow(r.id, { offsetSec: clampOffsetToHorizon(Number(e.target.value) || 0, horizonS) })}
                    style={{ marginLeft: 4, width: 64 }}
                  />
                  {/* W59: say so when a stored offset is out of range, instead of
                      letting the simulator quietly drop it and report "no difference". */}
                  {offsetExceedsHorizon(r, horizonS) && (
                    <span style={{ marginLeft: 6, color: '#fca5a5' }}>
                      outside the {horizonS} s horizon — this row will not run
                    </span>
                  )}
                </label>
                <label style={{ opacity: r.enabled ? 1 : 0.5 }}>
                  <input
                    type="checkbox" checked={r.enabled}
                    onChange={(e) => updateRow(r.id, { enabled: e.target.checked })}
                  />{' '}enabled
                </label>
                <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>remove</button>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" onClick={() => setRows((rs) => [...rs, newRow('inject')])}>+ inject</button>
            <button type="button" onClick={() => setRows((rs) => [...rs, newRow('clear')])}>+ clear</button>
            <button type="button" onClick={() => setRows((rs) => [...rs, newRow('command')])}>+ telecommand</button>
          </div>
        </fieldset>

        {/* ── Run ─────────────────────────────────────────────────────── */}
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <button
            type="button"
            onClick={onRun}
            disabled={busy || !fork}
            style={{ padding: '8px 18px', fontWeight: 600 }}
          >
            {busy ? 'Simulating…' : '▶ RUN COUNTERFACTUAL'}
          </button>
          {result && (
            <label style={{ fontSize: 13 }}>
              <input type="checkbox" checked={showBaseline} onChange={(e) => setShowBaseline(e.target.checked)} /> show baseline
            </label>
          )}
        </div>

        {/* ── Results ─────────────────────────────────────────────────── */}
        {result && (
          <fieldset style={{ border: '1px solid rgba(128,128,128,.35)', borderRadius: 8, padding: 12 }}>
            <legend style={{ fontSize: 12, opacity: 0.8 }}>
              3 · Verdict — fork at T+{fmtForkSec(result.fromMissionTimeSeconds)} s, horizon {result.horizonSeconds} s
            </legend>
            <p style={{ margin: '4px 0 10px', fontSize: 14, fontWeight: 600 }}>{result.summary.verdict}</p>
            <div style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 6, right: 16, bottom: 0, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                  <XAxis dataKey="t" tick={{ fontSize: 11 }} tickFormatter={(v) => fmtTPlusSec(Number(v), 0)} />
                  <YAxis yAxisId="a" tick={{ fontSize: 11 }} width={44} label={{ value: 'A', position: 'insideLeft', fontSize: 11 }} />
                  <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11 }} width={56} label={{ value: '°/s', position: 'insideRight', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{ fontSize: 12 }}
                    labelFormatter={(v) => `${fmtTPlusSec(Number(v), 1)} s`}
                    formatter={(v, n) => [typeof v === 'number' ? v.toFixed(3) : String(v), String(n)]}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <ReferenceLine yAxisId="a" x={result.fromMissionTimeSeconds} stroke="#888" strokeDasharray="4 4" label={{ value: 'fork', fontSize: 11 }} />
                  {showBaseline && (
                    <Line yAxisId="a" type="monotone" dataKey="baselineRw2" name="RW-2 A (real)" dot={false} stroke="#8884d8" strokeWidth={2} />
                  )}
                  <Line yAxisId="a" type="monotone" dataKey="branchRw2" name="RW-2 A (branch)" dot={false} stroke="#82ca9d" strokeWidth={2} />
                  {showBaseline && (
                    <Line yAxisId="r" type="monotone" dataKey="baselineRate" name="body rate °/s (real)" dot={false} stroke="#c8b7e6" strokeWidth={1.5} strokeDasharray="5 3" />
                  )}
                  <Line yAxisId="r" type="monotone" dataKey="branchRate" name="body rate °/s (branch)" dot={false} stroke="#7fd8d8" strokeWidth={1.5} strokeDasharray="5 3" />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div style={{ display: 'flex', gap: 18, fontSize: 13, marginTop: 8, flexWrap: 'wrap' }}>
              <span>Peak RW-2: <strong>{fmtFig(result.summary.peakRw2CurrentAmps.branch, 2)} A</strong> vs {fmtFig(result.summary.peakRw2CurrentAmps.baseline, 2)} A</span>
              <span>Settle: <strong>{result.summary.settleTimeSeconds.branch !== null && Number.isFinite(result.summary.settleTimeSeconds.branch) ? `${result.summary.settleTimeSeconds.branch.toFixed(0)} s` : 'never'}</strong> vs {result.summary.settleTimeSeconds.baseline !== null && Number.isFinite(result.summary.settleTimeSeconds.baseline) ? `${result.summary.settleTimeSeconds.baseline.toFixed(0)} s` : 'never'}</span>
              <span>End SoC: <strong>{fmtFig(result.summary.socAtEndPct.branch, 1)}%</strong> vs {fmtFig(result.summary.socAtEndPct.baseline, 1)}%</span>
            </div>
          </fieldset>
        )}
        </div>
      </div>
    </div>
  );
};
