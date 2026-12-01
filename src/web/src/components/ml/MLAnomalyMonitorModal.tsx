import React, { useId, useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { SatelliteState } from '../../types/satellite';
import { mlAnomalyDetectorService, getTrainedChannelId, MLInferenceResult } from '../../services/mlAnomalyDetectorService';
import { federatedLearningService, FederatedAuthError, FEDERATED_PRIVACY_DISCLAIMER, FEDERATED_ROUND_DISCLAIMER, RoundError } from '../../services/federatedLearningService';
import { getJoinedRoomId } from '../../services/socketService';
import { TelemetryRingBuffer } from '../../utils/telemetryRingBuffer';
import { ErrorBoundary } from '../ErrorBoundary';
import mlTrainedModelsMetadata from '../../data/mlTrainedModelsMetadata.json';
import {
  distinctEvaluationDates,
  type MlEvaluationBlock,
} from '../../../../models/ml/mlMetadataHonesty';
import {
  BrainCircuit, CheckCircle2, Activity, Zap, Flame, X, BarChart3, SlidersHorizontal
} from 'lucide-react';

/**
 * W59 (NAN-3): an inference result that does not exist must render as ABSENT.
 *
 * These three helpers exist because the three subsystem cards each rendered a
 * CONFIDENT VERDICT for a detector that had not produced a reading. Measured, not
 * assumed — on a state where no inference has run, all three cards printed:
 *
 *   badge      "NOMINAL"                          (green)
 *   score      "0%"                               (emerald text)
 *   bar        0%-wide, emerald-filled            (a drawn bar)
 *   confidence ""%                                (literally the empty string + %)
 *
 * That state is REACHABLE and not a flash: `adcsResult`/`epsResult`/`thermalResult`
 * initialise to `null`, and the 400 ms inference interval early-returns WITHOUT setting
 * them whenever `state.solarArrays[0]` is absent —
 *
 *     const array1PowerW = s.solarArrays[0]?.powerWatts;
 *     if (array1PowerW === undefined) return;
 *
 * That guard is correct and stays (feeding a fabricated 0 W into the EPS model would
 * mis-detect); it is the RENDERER that was wrong. On that path an operator saw, for the
 * whole time the panel was open, the most reassuring possible reading — three green
 * "NOMINAL" verdicts, zero anomalies, zero confidence — for subsystems that had not been
 * evaluated at all. An absent measurement drawn as a perfect score is precisely the
 * false-precision defect the AAR folder fixed on the debrief panel (W59/NAN-1/2), on the
 * surface an operator reads DURING a run instead of after one.
 *
 * `NOMINAL` is a VERDICT, and there is no verdict without a result — so the badge, the
 * score, the bar and the confidence are all suppressed rather than defaulted.
 */
const ABSENT_READING = '—';

/** The verdict badge, or an explicit "not evaluated" when there is no result to judge. */
const verdictFor = (r: MLInferenceResult | null): string => {
  if (!r) return 'NOT EVALUATED';
  return r.isAnomaly ? 'ANOMALY DETECTED' : 'NOMINAL';
};

/** The score, or the absent marker. Never a defaulted 0 — 0 is a real, low score. */
const scoreTextFor = (r: MLInferenceResult | null): string =>
  r ? `${(r.anomalyScore * 100).toFixed(1)}%` : ABSENT_READING;

/**
 * Bar fill as a CSS width. An absent result yields an EMPTY STRING, which means the fill
 * element is not drawn at all — a 0%-wide emerald bar is still a drawn, "nominal" bar.
 */
const barWidthFor = (r: MLInferenceResult | null): string =>
  r ? `${Math.min(100, r.anomalyScore * 100)}%` : '';

/** Confidence, or the absent marker. The old `{r?.confidencePct}%` printed a bare "%". */
const confidenceFor = (r: MLInferenceResult | null): string =>
  r ? `${r.confidencePct}%` : ABSENT_READING;

interface MLAnomalyMonitorModalProps {
  state: SatelliteState;
  ringBufferRef: React.MutableRefObject<TelemetryRingBuffer>;
  onClose: () => void;
}

export const MLAnomalyMonitorModal: React.FC<MLAnomalyMonitorModalProps> = ({
  state,
  ringBufferRef,
  onClose,
}) => {
  const headingId = useId();
  const [adcsResult, setAdcsResult] = useState<MLInferenceResult | null>(null);
  const [epsResult, setEpsResult] = useState<MLInferenceResult | null>(null);
  const [thermalResult, setThermalResult] = useState<MLInferenceResult | null>(null);

  // ─── ENH-08: honest threshold control + evaluation evidence tab ────────────
  // The slider now drives the z-score fallback's REAL decision line via
  // mlAnomalyDetectorService.setFallbackThreshold (was: display-only comparison
  // while isAnomaly came from the model). ONNX mode keeps its train-time
  // threshold — the evaluated operating point is displayed next to the control.
  // L7 (A12): the initial slider value is the metadata-derived EFFECTIVE fallback
  // threshold (ADCS — the first monitored subsystem's evaluated train-time point),
  // not the old hardcoded 0.55 which matched no subsystem's evaluated operating point.
  // The per-subsystem evaluated points are listed under the slider.
  const [anomalyThreshold, setAnomalyThreshold] = useState(() =>
    mlAnomalyDetectorService.getEffectiveFallbackThreshold('ADCS'));
  const [activeTab, setActiveTab] = useState<'monitor' | 'evaluation'>('monitor');
  const handleThresholdChange = (value: number) => {
    setAnomalyThreshold(value);
    mlAnomalyDetectorService.setFallbackThreshold(value);
  };
  // The evaluated ONNX operating point (per-subsystem train-time thresholds).
  // Catalog/statuses are static metadata — memoized once so the 10 Hz parent
  // re-renders (and the 1 Hz status tick) do not re-derive the whole table.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const modelCatalog = useMemo(() => mlAnomalyDetectorService.getModelCatalog(), []);
  // ML metadata honesty (A12 follow-up): the top-level metadata block is the source of
  // truth for what the corpus/validation actually establish. The old footer claimed
  // "Verified Against NASA KDD Benchmark" — surface the metadata's own wording instead.
  const mlTopMeta = (mlTrainedModelsMetadata as unknown as {
    metadata?: { trainingSource?: string; validationStandard?: string; retrainedOn?: string };
  }).metadata;
  const validationCorpusLabel =
    mlTopMeta?.validationStandard ?? 'NASA Telemanom + ESA OPSSAT-AD channels';
  // H2 (A12): metadata-derived training-sample total (sum of the four detectors'
  // trainingSamples) — replaces the stale hardcoded '19,663' header figure.
  const totalTrainingSamples = useMemo(() =>
    Object.values(modelCatalog).reduce(
      (s: number, m: any) => s + (typeof m?.trainingSamples === 'number' ? m.trainingSamples : 0), 0),
  [modelCatalog]);
  // L1 (A12): card baseline labels derived from metadata trainedChannel[0] (e.g. A-1 / E-1 / F-1)
  // instead of hardcoded strings that did not match the actual training channels.
  const baselineLabelFor = (sub: string): string => {
    const ch = getTrainedChannelId(modelCatalog, sub);
    return ch ? `NASA ${ch} Baseline` : 'NASA Telemanom Baseline';
  };
  const onnxOperatingPoints = useMemo(() =>
    Object.entries(modelCatalog)
      .map(([sub, meta]: [string, any]) => ({ sub, threshold: meta.threshold as number | undefined }))
      .filter(p => typeof p.threshold === 'number'),
  [modelCatalog]);

  /**
   * The evaluation dates the table below actually mixes.
   *
   * The caption over that table used to read `Computed {ADCS.evaluation.computedAt}`
   * — ONE model's date, presented as the date for every row. That is false: in
   * the shipped metadata ADCS and SENSOR_SOLAR carry 2026-09-05, POWER_EPS carries
   * 2026-09-21, and THERMAL carries 2026-10-08 — THREE distinct evaluation dates.
   * An operator reading one date above four rows
   * reasonably concludes they were evaluated together; they were not, and the
   * row order gives no hint which one differs.
   *
   * `models/ml/mlMetadataHonesty.ts` declares this exact hazard and ships
   * `distinctEvaluationDates` for it. This now USES that module rather than
   * re-deriving the rule: two implementations of one honesty contract would drift,
   * and only one of them was tested.
   */
  const evaluationDates = useMemo(() =>
    distinctEvaluationDates(
      Object.fromEntries(
        Object.entries(modelCatalog).map(([sub, meta]) => [
          sub,
          (meta as { evaluation?: MlEvaluationBlock })?.evaluation,
        ]),
      ),
    ).map((d: string) => d.slice(0, 10)),
  [modelCatalog]);
  /**
   * Dedupe AGAIN at DAY granularity, which is the granularity this caption shows.
   *
   * `distinctEvaluationDates` compares full timestamps, so two evaluations on the
   * same calendar day at different clock times count as two. Fine for the module's
   * purpose; wrong for a caption that prints `YYYY-MM-DD`, because "2 different
   * dates" beside two rows both reading `2026-09-05` is itself a false statement
   * — the operator cannot see the difference being claimed.
   *
   * Caught by this component's own pin (`names the date SPREAD…`), which went red
   * the moment the module replaced the local implementation: the module reported a
   * longer list than the caption could justify.
   */
  const evaluationDays = useMemo(() => [...new Set(evaluationDates)].sort(), [evaluationDates]);
  /** One day if every model agrees; null when they do not (or none is dated). */
  const sharedEvaluationDate = evaluationDays.length === 1 ? evaluationDays[0] : null;
  const isAboveThreshold = (r: MLInferenceResult | null): boolean =>
    !!r && (r.inferenceMode === 'z-score' ? r.anomalyScore >= anomalyThreshold : r.isAnomaly);

  const [federatedStatus, setFederatedStatus] = useState<string | null>(null);
  const [federatedBusy, setFederatedBusy] = useState(false);
  // ── ADV-05: room-scoped federated rounds ─────────────────────────────────
  const [roundStatus, setRoundStatus] = useState<string | null>(null);
  const [roundBusy, setRoundBusy] = useState(false);
  const [roundAccounting, setRoundAccounting] = useState<Awaited<ReturnType<typeof federatedLearningService.fetchRoundAccounting>>>(null);

  const joinedRoomId = getJoinedRoomId();

  const refreshRoundAccounting = async () => {
    if (!joinedRoomId) return;
    const acc = await federatedLearningService.fetchRoundAccounting(joinedRoomId);
    setRoundAccounting(acc);
  };

  // Fetch the round accounting when the modal opens (not only after the
  // seat's own action) so other seats' contributions and the latest receipt
  // are visible immediately.
  React.useEffect(() => {
    void refreshRoundAccounting();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinedRoomId]);

  const handleRoundContribute = async () => {
    if (!joinedRoomId || !ringBufferRef.current) return;
    setRoundBusy(true);
    setRoundStatus('Training locally on the ring window (L2-clipped, privacy-noised — not formal DP) and contributing to the room round…');
    try {
      const ack = await federatedLearningService.trainAndContributeToRound(ringBufferRef.current, joinedRoomId);
      if (ack) {
        setRoundStatus(`Contribution accepted into ${ack.roundId} — ${ack.contributions} seat(s) contributed. Label: ${FEDERATED_ROUND_DISCLAIMER}.`);
      } else {
        setRoundStatus('Contribution not accepted — the ring has fewer than 50 samples; keep the window running and retry.');
      }
      await refreshRoundAccounting();
    } catch (e) {
      setRoundStatus(e instanceof RoundError ? e.message : `Contribution failed: ${String(e)}`);
      await refreshRoundAccounting();
    } finally {
      setRoundBusy(false);
    }
  };

  const handleRoundClose = async () => {
    if (!joinedRoomId) return;
    setRoundBusy(true);
    try {
      const outcome = await federatedLearningService.closeRound(joinedRoomId);
      if (outcome.ok) {
        const r = outcome.receipt as { result?: { roundId: string; participants: string[]; totalSamples: number }; digest?: string };
        setRoundStatus(`Round ${r.result?.roundId} closed — ${r.result?.participants.length} participant(s), ${r.result?.totalSamples} samples, digest ${r.digest?.slice(0, 16)}… signed.`);
      } else {
        setRoundStatus(`Close failed: ${outcome.error}`);
      }
      await refreshRoundAccounting();
    } finally {
      setRoundBusy(false);
    }
  };

  const handleFederatedTrain = async () => {
    setFederatedBusy(true);
    const liveRing = ringBufferRef.current;
    const collected = liveRing.getCount();
    if (collected < 50) {
      setFederatedStatus(`Need 50+ samples — currently ${collected} collected`);
      setFederatedBusy(false);
      return;
    }
    // Cap the window at 200 of the most recent real frames from the in-memory 600-frame ring.
    // The underlying service still uses ring.getCount()/getFrame() to compute the weight delta,
    // so a thin view that exposes only the last N frames is sufficient.
    const cap = Math.min(200, collected);
    const start = collected - cap;
    // K4-18: TelemetryRingBuffer's signature is (capacity, channels), so the SECOND
    // arg is the CHANNEL COUNT, not a capacity. 32 is the fixed telemetry vector
    // width shared by the live ring (twinStore.ts:183 `new TelemetryRingBuffer(600,
    // 32)`); each copied frame carries exactly 32 channels, so the window must be
    // sized at 32 too or `push` truncates it. The old
    // `liveRing.getCapacity() ? 32 : 32` was degenerate (both branches 32) AND read
    // the wrong property — a 600-frame capacity used as if it sized the channels.
    const windowRing = new TelemetryRingBuffer(cap, 32);
    for (let i = 0; i < cap; i++) {
      const frame = liveRing.getFrame(start + i);
      if (!frame) continue;
      // Copy into a plain array so the view owns its data and isn't a live alias of the source ring.
      windowRing.push(frame.timeSec, Array.from(frame.values));
    }
    setFederatedStatus(`Training local on ${windowRing.getCount()} real ring frames (privacy noise σ=1e-4, not formal differential privacy)…`);
    try {
      const update = await federatedLearningService.trainLocal(windowRing, 'adcs', 1e-4);
      if (!update) {
        setFederatedStatus(`Local training produced no update on ${windowRing.getCount()} real ring frames — keep the window running and retry`);
        return;
      }
      setFederatedStatus(`Local weight delta computed on ${update.samples} real ring frames (privacy noise σ=${update.noiseSigma}, not formal differential privacy) → sending to aggregator…`);
      const global = await federatedLearningService.sendUpdate(update);
      if (global) {
        // M3 (A12): the demo global model is seeded with priors and aggregated by the
        // demo endpoint — disclose that in the version line instead of implying a
        // production-grade global model update.
        setFederatedStatus(`global model v${global.version} (seeded priors, demo aggregate) updated — ${Object.keys(global.subsystems).length} subsystems aggregated`);
      } else {
        // Audit fix (H-7/H-8 honest no-op): no live aggregator attached (or server
        // unreachable / token unavailable) — keep the local delta locally and tell the
        // operator explicitly that nothing was uploaded.
        setFederatedStatus(`No federated aggregator attached — local delta retained (${update.samples} samples, privacy noise σ=${update.noiseSigma}, not formal differential privacy). Start the OrbitDeck aggregator service to upload.`);
      }
    } catch (e) {
      if (e instanceof FederatedAuthError) {
        // REVIEW-1 fix: the aggregator rejected the update as unauthenticated even after a
        // fresh-token retry — distinct from the offline no-op above, so don't misreport it.
        setFederatedStatus('Federated update requires authentication (sign in as an operator)');
      } else {
        setFederatedStatus(`Federated error: ${String(e)}`);
      }
    } finally {
      setFederatedBusy(false);
    }
  };

  // Run real-time ML inference against the live digital twin state vector
  // Uses true ONNX IsolationForest when sessions are loaded; z-score fallback otherwise.
  // C-1 fix: interval must NOT depend on `state` — parent re-renders at 10Hz (fresh object identity
  // every 100ms), which tore down the 400ms interval before it ever fired → cards stuck NOMINAL.
  // Read live values through a ref instead; interval created once on mount.
  const stateRef = useRef(state);
  // BUG-01 / K4-46: mirror `state` into the ref in a layout effect, NEVER during
  // render — a render-phase write can commit a torn snapshot into the 400 ms
  // inference interval below under concurrent rendering. This is the identical
  // fix ccsds/CCSDSPacketInspectorModal.tsx:69-72 applies (no dep array: run after
  // every commit so the ref always holds the latest rendered state).
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  const busyRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    const interval = setInterval(async () => {
      if (cancelled || busyRef.current) return;
      const s = stateRef.current;
      // D-44 remainder: solarArrays is a runtime-variable array, so `solarArrays[0].powerWatts`
      // threw inside this async 400 ms callback (an unhandled rejection that lost the whole
      // detection tick) whenever the array was momentarily empty. Same `?.` idiom used for the
      // other vector members. Feeding a fabricated 0 W into the EPS model would mis-detect, so
      // skip this tick cleanly and let the next one run once telemetry is populated — no
      // catch-all, nothing swallowed.
      const array1PowerW = s.solarArrays[0]?.powerWatts;
      if (array1PowerW === undefined) return;
      busyRef.current = true;
      try {
        // PERF-02: ALL subsystem vectors of this detection tick in ONE worker RPC
        // (evaluateTelemetryVectorsBatch posts a single 'batch' message; the
        // worker answers per-item). Was: 3 sequential awaited round-trips per tick.
        // 1. Build the per-subsystem telemetry vectors
        const rw2 = s.reactionWheels.find(w => w.id === 2);
        const adcsVector = [
          rw2 ? rw2.currentDrawAmps : 0.38,
          rw2 ? rw2.temperatureC : 24.1,
          s.attitude.ratesDegS[0],
          s.attitude.ratesDegS[1],
          s.attitude.ratesDegS[2],
          rw2 ? rw2.speedRpm : 1800
        ];
        // NEW-POSCELL: cell #2 by its declared id — index 1 was correct only by seed order.
        const cell2 = s.battery.cells.find((c) => c.id === 2);
        const epsVector = [
          s.battery.busVoltageV,
          s.battery.totalCurrentAmps,
          cell2 ? cell2.voltageV : 4.12,
          cell2 ? cell2.temperatureC : 21.8,
          s.battery.stateOfChargePct,
          array1PowerW
        ];
        // NEW-POSCELL: named nodes by ThermalNodeId, not pack position. The fallback
        // values are the physicsEngine nominal seeds of those named nodes
        // (OBC 28.5, BAT 21.6, PAYLOAD 18.2, RW_BOX 23.5, TX_S_BAND 34.2) — kept as the
        // fail-to-nominal seed, never re-derived from an array index.
        const thermalVector = [
          s.thermalNodes.find((n) => n.id === 'OBC')?.temperatureC ?? 28.5,
          s.thermalNodes.find((n) => n.id === 'BAT')?.temperatureC ?? 21.6,
          s.thermalNodes.find((n) => n.id === 'PAYLOAD')?.temperatureC ?? 18.2,
          s.thermalNodes.find((n) => n.id === 'RW_BOX')?.temperatureC ?? 23.5,
          s.thermalNodes.find((n) => n.id === 'TX_S_BAND')?.temperatureC ?? 34.2,
          s.spaceWeather.atmosphericDensityKgM3 * 1e12
        ];
        // 2. One batched inference round-trip for the whole tick
        const results = await mlAnomalyDetectorService.evaluateTelemetryVectorsBatch([
          { subsystem: 'ADCS', telemetryValues: adcsVector },
          { subsystem: 'POWER_EPS', telemetryValues: epsVector },
          { subsystem: 'THERMAL', telemetryValues: thermalVector },
        ]);
        if (!cancelled) {
          setAdcsResult(results.get('ADCS') ?? null);
          setEpsResult(results.get('POWER_EPS') ?? null);
          setThermalResult(results.get('THERMAL') ?? null);
        }
      } finally {
        busyRef.current = false;
      }
    }, 400);

    return () => { cancelled = true; clearInterval(interval); };
  }, []);

  // Report true inference engine status. PERF-02: ONNX runs in the inference worker
  // only (the main thread never loads the WASM runtime); statuses flip from 'z-score'
  // to 'onnx-isolation-forest' when the worker reports each session live
  // ('sessionInfo') — which lands asynchronously AFTER initialize() resolves, since
  // the init pre-warms are fire-and-forget (the worker fetches the ~26.5 MB runtime
  // + models off-thread). Poll the status map briefly so the badge reflects the true
  // engine as worker sessions come live (after that, the 400 ms interval's result
  // updates re-render this component anyway).
  // getModelStatuses() is a live, mutable read (worker flips sessions loaded
  // asynchronously) so it is intentionally NOT useMemo-fixed to first render —
  // the 1 Hz statusPoll tick below re-reads it via setTick. Memoizing it once
  // would freeze the engine badge at mount and never show ONNX going live.
  const engineStatuses = mlAnomalyDetectorService.getModelStatuses();
  const onnxLoaded = engineStatuses.filter(s => s.mode === 'onnx-isolation-forest' && s.loaded).length;
  const [engineReady, setEngineReady] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    // WAVE-3: this promise had NO `.catch` and no unmount guard. A rejected
    // `initialize()` was an unhandled rejection, and the badge stayed pinned to
    // "Loading ONNX engines in worker…" for the whole session with no way to
    // tell a slow load from a permanently failed one. An unmount during init
    // also called setState on a dead component.
    let cancelled = false;
    mlAnomalyDetectorService.initialize()
      .then(() => {
        if (cancelled) return;
        setEngineReady(true);
        setTick(t => t + 1);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.warn('[MLAnomalyMonitor] ONNX init failed — showing the statistical fallback', err);
        setEngineReady(false);
        setTick(t => t + 1);
      });
    const statusPoll = setInterval(() => setTick(t => t + 1), 1000);
    const statusPollStop = setTimeout(() => clearInterval(statusPoll), 4000);
    return () => {
      cancelled = true;
      clearInterval(statusPoll);
      clearTimeout(statusPollStop);
    };
  }, []);
  // Honest three-state badge: loading (worker inits in flight) / live / fallback.
  const workerStillLoading = mlAnomalyDetectorService.initInFlight;
  const engineBadge = engineReady
    ? (onnxLoaded > 0
        ? `ONNX IsolationForest (worker) — ${onnxLoaded}/4 engines live`
        : workerStillLoading
          ? 'Loading ONNX engines in worker… (fetching runtime + models)'
          : 'Z-Score Baseline (ONNX worker unavailable)')
    : 'Starting ONNX engines (worker)…';

  // Remount key for the ErrorBoundary retry: initialising the ONNX worker
  // involves a fetch + WASM instantiate that can fail transiently on a
  // throttled network; bumping the key remounts the tree and re-runs the
  // initialize effect, which is the retry contract.
  const [attemptKey, setAttemptKey] = useState(0);
  const retry = () => setAttemptKey((k) => k + 1);

  return (
    <ErrorBoundary key={attemptKey} fallback={
      <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center text-mcc-text font-mono text-xs p-4">
        <div className="bg-mcc-panel border border-mcc-line-strong text-center p-6 max-w-md w-full">
          <div id={headingId} className="text-mcc-caution font-bold mb-1">NASA ML Anomaly Monitor Unavailable</div>
          <div className="text-mcc-dim mb-3">ONNX session initialization failed. Telemetry + 3D viewer are still active.</div>
          <div className="flex flex-wrap items-center gap-2 justify-center">
            <button
              type="button"
              onClick={retry}
              className="px-3 py-1.5 bg-mcc-info hover:bg-mcc-info/90 text-mcc-void font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close NASA ML anomaly monitor (error state)"
              className="px-3 py-1.5 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text border border-mcc-line-strong font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    }>
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel border border-mcc-line-strong max-w-5xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-4 border-b border-mcc-line flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 bg-mcc-info/15 border border-mcc-info/40 text-mcc-info shrink-0">
              <BrainCircuit className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={headingId} className="text-sm font-bold text-mcc-text">
                  NASA FLIGHT DATA TRAINED MACHINE LEARNING ANOMALY DETECTOR
                </h2>
                {/* W59 (A11Y-3): this badge is a LIVE status, not decoration. It changes
                    on its own, with no user action: "Starting ONNX engines…" →
                    "ONNX IsolationForest (worker) — 4/4 engines live", or →
                    "Z-Score Baseline (ONNX worker unavailable)". That last transition is
                    the one that matters operationally — the same anomaly score means
                    something different once the trained model is gone and a window
                    heuristic is answering — and it happens on a worker timeout, silently.
                    Without a status region a screen-reader user is never told, which is
                    exactly how the co-pilot's equivalent badge already behaves (see
                    AICoPilotModal.tsx: "an operator-visible claim, so it is a status
                    region and screen readers hear it change"). */}
                <span
                  role="status"
                  className={`border text-[10px] px-2 py-0.5 rounded-full font-bold ${onnxLoaded > 0 ? 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/40' : 'bg-mcc-caution/15 text-mcc-caution border-mcc-caution/40'}`}
                >
                  {engineBadge}
                </span>
              </div>
              <p className="text-[11px] text-mcc-dim mt-0.5">
                Trained on {totalTrainingSamples.toLocaleString()} samples · NASA Telemanom + ESA OPSSAT-AD channels · Real-Time Multivariate Inference
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            aria-label="Close NASA ML anomaly monitor"
            className="text-mcc-dim hover:text-mcc-text p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* ENH-08: Monitor / Evaluation tab bar */}
        <div className="bg-mcc-panel border-b border-mcc-line px-4 sm:px-6 pt-3 flex flex-wrap items-center gap-2">
          <button
            onClick={() => setActiveTab('monitor')}
            aria-pressed={activeTab === 'monitor'}
            className={`px-3.5 py-1.5 text-[11px] font-bold flex items-center space-x-1.5 border-b-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
              activeTab === 'monitor'
                ? 'border-mcc-accent text-mcc-text bg-mcc-panel2'
                : 'border-transparent text-mcc-dim hover:text-mcc-text'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Real-Time Monitor</span>
          </button>
          <button
            onClick={() => setActiveTab('evaluation')}
            aria-pressed={activeTab === 'evaluation'}
            className={`px-3.5 py-1.5 text-[11px] font-bold flex items-center space-x-1.5 border-b-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
              activeTab === 'evaluation'
                ? 'border-mcc-accent text-mcc-text bg-mcc-panel2'
                : 'border-transparent text-mcc-dim hover:text-mcc-text'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Evaluation Evidence</span>
          </button>
        </div>

        {/* Content Body */}
        {activeTab === 'monitor' && (
        <div className="p-4 sm:p-6 flex-1 overflow-y-auto space-y-4 bg-mcc-void/60 text-mcc-text">
          {/* Operator-adjustable anomaly threshold (ENH-08: real z-score fallback control) */}
          <div className="bg-mcc-panel p-3 border border-mcc-line flex items-center gap-3 flex-wrap">
            <label htmlFor="ml-anomaly-threshold" className="text-[11px] font-bold text-mcc-text shrink-0 flex items-center space-x-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-mcc-info" />
              <span>ANOMALY THRESHOLD</span>
            </label>
            <input
              id="ml-anomaly-threshold"
              type="range"
              min={0.3}
              max={0.8}
              step={0.05}
              value={anomalyThreshold}
              onChange={(e) => handleThresholdChange(Number(e.target.value))}
              className="flex-1 min-w-[120px] h-2 bg-mcc-panel2 appearance-none cursor-pointer accent-mcc-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
              aria-label="Anomaly detection threshold (z-score fallback mode)"
            />
            <span className="text-[11px] font-bold text-mcc-info w-12 text-right shrink-0 tabular-nums">
              {(anomalyThreshold * 100).toFixed(0)}%
            </span>
            <span className="text-[10px] text-mcc-dim shrink-0">
              affects <strong>z-score fallback mode</strong> only{onnxLoaded === 0 ? ' (fallback is ACTIVE — no ONNX engines)' : ` (ONNX live in worker: ${onnxLoaded}/4 engines use their evaluated train-time thresholds)`}
            </span>
            {onnxOperatingPoints.length > 0 && (
              <span className="text-[10px] text-mcc-faint shrink-0 basis-full">
                ONNX evaluated operating points:{' '}
                {onnxOperatingPoints.map(p => `${p.sub} @ ${(p.threshold! * 100).toFixed(1)}%`).join(' · ')}
              </span>
            )}
          </div>

          {/* Real-Time ML Subsystem Inference Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {/* ADCS ML Detector */}
            <div className={`p-4 rounded-xl border shadow-sm space-y-2.5 ${
              adcsResult?.isAnomaly
                ? 'bg-mcc-critical/15 border-mcc-critical/50 ring-2 ring-mcc-critical/30'
                : 'bg-mcc-panel border-mcc-line'
            }`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-mcc-text flex items-center space-x-1.5">
                  <Activity className="w-4 h-4 text-mcc-info" />
                  <span>ADCS Attitude Model</span>
                </span>
                <span className={`px-2 py-0.5 text-[10px] font-bold uppercase border ${
                  !adcsResult
                    ? 'bg-mcc-panel2 text-mcc-dim border-mcc-line'
                    : adcsResult.isAnomaly
                    ? 'bg-mcc-critical/15 text-mcc-critical border-mcc-critical/40 animate-pulse'
                    : 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/40'
                }`}>
                  {verdictFor(adcsResult)}
                </span>
              </div>

              <div className="space-y-1 text-[11px] text-mcc-dim">
                <div className="flex justify-between">
                  <span>Anomaly Score:</span>
                  <strong className={!adcsResult ? 'text-mcc-dim' : isAboveThreshold(adcsResult) ? 'text-mcc-critical font-bold' : 'text-mcc-nominal'}>
                    {scoreTextFor(adcsResult)}
                  </strong>
                </div>
                <div className="w-full h-2 bg-mcc-void border border-mcc-line overflow-hidden">
                  {/* W59 (NAN-3): the fill is only rendered for a REAL result — see
                      `barWidthFor`. An absent reading leaves the track empty. */}
                  {adcsResult && (
                    <div
                      className={`h-full transition-all duration-300 ${
                        adcsResult.isAnomaly ? 'bg-mcc-critical' : 'bg-mcc-nominal'
                      }`}
                      style={{ width: barWidthFor(adcsResult) }}
                    />
                  )}
                </div>
                <div className="text-[10px] text-mcc-faint pt-1">
                  Display confidence — uncalibrated (heuristic, not probability-calibrated): <strong className="text-mcc-text">{confidenceFor(adcsResult)}</strong> ({baselineLabelFor('ADCS')})
                </div>
              </div>
            </div>

            {/* EPS Power ML Detector */}
            <div className={`p-4 rounded-xl border shadow-sm space-y-2.5 ${
              epsResult?.isAnomaly
                ? 'bg-mcc-critical/15 border-mcc-critical/50 ring-2 ring-mcc-critical/30'
                : 'bg-mcc-panel border-mcc-line'
            }`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-mcc-text flex items-center space-x-1.5">
                  <Zap className="w-4 h-4 text-mcc-caution" />
                  <span>EPS Power Model</span>
                </span>
                <span className={`px-2 py-0.5 text-[10px] font-bold uppercase border ${
                  !epsResult
                    ? 'bg-mcc-panel2 text-mcc-dim border-mcc-line'
                    : epsResult.isAnomaly
                    ? 'bg-mcc-critical/15 text-mcc-critical border-mcc-critical/40 animate-pulse'
                    : 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/40'
                }`}>
                  {verdictFor(epsResult)}
                </span>
              </div>

              <div className="space-y-1 text-[11px] text-mcc-dim">
                <div className="flex justify-between">
                  <span>Anomaly Score:</span>
                  <strong className={!epsResult ? 'text-mcc-dim' : isAboveThreshold(epsResult) ? 'text-mcc-critical font-bold' : 'text-mcc-nominal'}>
                    {scoreTextFor(epsResult)}
                  </strong>
                </div>
                <div className="w-full h-2 bg-mcc-void border border-mcc-line overflow-hidden">
                  {/* W59 (NAN-3): see `barWidthFor` — no fill is drawn without a result. */}
                  {epsResult && (
                    <div
                      className={`h-full transition-all duration-300 ${
                        epsResult.isAnomaly ? 'bg-mcc-critical' : 'bg-mcc-nominal'
                      }`}
                      style={{ width: barWidthFor(epsResult) }}
                    />
                  )}
                </div>
                <div className="text-[10px] text-mcc-faint pt-1">
                  Display confidence — uncalibrated (heuristic, not probability-calibrated): <strong className="text-mcc-text">{confidenceFor(epsResult)}</strong> ({baselineLabelFor('POWER_EPS')})
                </div>
              </div>
            </div>

            {/* Thermal Model */}
            <div className={`p-4 rounded-xl border shadow-sm space-y-2.5 ${
              thermalResult?.isAnomaly
                ? 'bg-mcc-critical/15 border-mcc-critical/50 ring-2 ring-mcc-critical/30'
                : 'bg-mcc-panel border-mcc-line'
            }`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-mcc-text flex items-center space-x-1.5">
                  <Flame className="w-4 h-4 text-mcc-critical" />
                  <span>Thermal Control Model</span>
                </span>
                <span className={`px-2 py-0.5 text-[10px] font-bold uppercase border ${
                  !thermalResult
                    ? 'bg-mcc-panel2 text-mcc-dim border-mcc-line'
                    : thermalResult.isAnomaly
                    ? 'bg-mcc-critical/15 text-mcc-critical border-mcc-critical/40 animate-pulse'
                    : 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/40'
                }`}>
                  {verdictFor(thermalResult)}
                </span>
              </div>

              <div className="space-y-1 text-[11px] text-mcc-dim">
                <div className="flex justify-between">
                  <span>Anomaly Score:</span>
                  <strong className={!thermalResult ? 'text-mcc-dim' : isAboveThreshold(thermalResult) ? 'text-mcc-critical font-bold' : 'text-mcc-nominal'}>
                    {scoreTextFor(thermalResult)}
                  </strong>
                </div>
                <div className="w-full h-2 bg-mcc-void border border-mcc-line overflow-hidden">
                  {/* W59 (NAN-3): see `barWidthFor` — no fill is drawn without a result. */}
                  {thermalResult && (
                    <div
                      className={`h-full transition-all duration-300 ${
                        thermalResult.isAnomaly ? 'bg-mcc-critical' : 'bg-mcc-nominal'
                      }`}
                      style={{ width: barWidthFor(thermalResult) }}
                    />
                  )}
                </div>
                <div className="text-[10px] text-mcc-faint pt-1">
                  Display confidence — uncalibrated (heuristic, not probability-calibrated): <strong className="text-mcc-text">{confidenceFor(thermalResult)}</strong> ({baselineLabelFor('THERMAL')})
                </div>
              </div>
            </div>
          </div>

          {/* Model Training Details Matrix */}
          <div className="space-y-2">
            <span className="font-bold text-mcc-text block text-xs">
              Trained Machine Learning Models Catalog & NASA Dataset Split
            </span>

            <div className="bg-mcc-panel border border-mcc-line overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-mcc-panel2 text-mcc-dim border-b border-mcc-line">
                  <tr>
                    <th className="p-3">Subsystem Model</th>
                    <th className="p-3">Algorithm Architecture</th>
                    <th className="p-3">Training Samples (NASA + ESA)</th>
                    <th className="p-3">Isolation Threshold</th>
                    <th className="p-3">ONNX Engine</th>
                    <th className="p-3">Model Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-mcc-line">
                  {Object.entries(modelCatalog).map(([sub, meta]: [string, any]) => {
                    const status = engineStatuses.find(s => s.subsystem === sub);
                    // K4-17: the "retrained on real data" claim is only honest when a
                    // model's OWN metadata substantiates it. Per-model evaluation.computedAt
                    // is that evidence; absent it, render an explicit unverified state
                    // (the top-level metadata.retrainedOn does NOT prove THIS model).
                    const retrainedAt = meta.evaluation?.computedAt as string | undefined;
                    return (
                    <tr key={sub}>
                      <td className="p-3 font-bold text-mcc-info">{sub}</td>
                      <td className="p-3 text-mcc-dim">{meta.modelType}</td>
                      <td className="p-3 text-mcc-text font-bold">{meta.trainingSamples?.toLocaleString() ?? '—'} frames</td>
                      <td className="p-3 text-mcc-dim">{meta.threshold?.toFixed(4) ?? '—'}</td>
                      <td className="p-3">
                        <span className={`text-[10px] font-bold px-2 py-0.5 border ${status?.mode === 'onnx-isolation-forest' && status.loaded ? 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/40' : 'bg-mcc-caution/15 text-mcc-caution border-mcc-caution/40'}`}>
                          {status?.mode === 'onnx-isolation-forest' && status.loaded ? 'ONNX LIVE (worker)' : 'Z-SCORE FALLBACK'}
                        </span>
                      </td>
                      <td className="p-3 text-mcc-dim">
                        {retrainedAt ? (
                          <span
                            className="flex items-center space-x-1 text-mcc-nominal font-bold"
                            title={`Real-data retrain evaluated ${retrainedAt}`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>RETRAINED ON REAL DATA · {retrainedAt.slice(0, 10)}</span>
                          </span>
                        ) : (
                          <span
                            className="flex items-center space-x-1 text-mcc-caution font-bold"
                            title="No per-model evaluation record in metadata — real-data retrain not verified for this model"
                          >
                            <span>UNVERIFIED</span>
                          </span>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 4.3 Federated Learning — weightDelta only (never raw telemetry), L2-clipped
            and noised client-side. W59/ISS-06: this comment previously opened with
            "GDPR," which is a compliance claim the code does not support and which
            contradicted the honesty label rendered directly below this block. The
            noise is a fixed-magnitude heuristic, not a DP mechanism — there is no
            sensitivity bound and no (ε, δ) budget — and operators are identifiable
            in round accounting. Non-private, and now labelled as such here too. */}
          <div className="p-4 bg-mcc-panel border border-mcc-info/40 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-mcc-text flex items-center space-x-1.5">
                <BrainCircuit className="w-4 h-4 text-mcc-info" />
                <span>FEDERATED LEARNING (ROOM-SCOPED ROUNDS) — 4.3</span>
              </span>
              <span className="text-[10px] px-2 py-0.5 bg-mcc-info/15 border border-mcc-info/40 text-mcc-info rounded-full font-bold">privacy noise (σ=1e-4, not formal differential privacy) • real ring window (≤200 frames)</span>
            </div>
            <p className="text-[11px] text-mcc-dim">
              Browser computes a mean-delta contribution (lightweight local update) on the most recent ≤200 real telemetry frames from the shared 600-frame in-memory ring, sends <code className="mcc-inset px-1 text-mcc-text">weightDelta[6]</code> + privacy noise (σ=1e-4, not formal differential privacy), not raw Pixxel telemetry. Global model improves via <code className="mcc-inset px-1 text-mcc-text">POST /api/ml/federated/weightUpdate</code> without exposing proprietary data. Moat via Chronos/TimesFM/MOMENT synthesis (Global Landscape Report.md:195).
            </p>
            {/* M3 (A12): the honest privacy label is rendered visibly in the panel. */}
            <p className="text-[10px] text-mcc-info bg-mcc-panel2 border border-mcc-info/30 px-2 py-1">
              Privacy label: {FEDERATED_PRIVACY_DISCLAIMER}.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleFederatedTrain}
                disabled={federatedBusy}
                className={`px-3 py-1.5 text-[11px] font-bold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${federatedBusy ? 'bg-mcc-panel2 text-mcc-faint border-mcc-line cursor-not-allowed' : 'bg-mcc-info hover:bg-mcc-info/90 text-mcc-void border-mcc-info'}`}
              >
                {federatedBusy ? 'Training…' : 'Train Local Delta & Contribute'}
              </button>
              <span className="text-[10px] text-mcc-dim">Client: {(typeof localStorage !== 'undefined' && localStorage.getItem('orbitdeck_federated_client_id')) || 'ephemeral'} • 5-min window</span>
            </div>
            {federatedStatus && <pre className="p-2 mcc-inset text-mcc-nominal text-[10px] overflow-auto max-h-20 whitespace-pre-wrap break-words">{federatedStatus}</pre>}
          </div>

          {/* ─── ADV-05: room-scoped federated rounds ─── */}
          <div className="p-4 bg-mcc-panel border border-mcc-nominal/40 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-mcc-text flex items-center space-x-1.5">
                <BrainCircuit className="w-4 h-4 text-mcc-nominal" />
                <span>FEDERATED ROUNDS (ROOM-SCOPED) — ADV-05</span>
              </span>
              <span className="text-[10px] px-2 py-0.5 bg-mcc-nominal/15 border border-mcc-nominal/40 text-mcc-nominal rounded-full font-bold">{FEDERATED_ROUND_DISCLAIMER}</span>
            </div>
            <p className="text-[11px] text-mcc-dim">
              Each seat trains on its own ring window and contributes a clipped, noised weight delta to the
              room's open round; the instructor/host closes the round and the gateway aggregates with
              deterministic FedAvg (sorted-operatorId order — reproducible) and signs the receipt with the
              gateway's RS256 key. Honesty label: authenticated participants, non-private updates — still
              NOT formal differential privacy (no DP budget accounting); formal DP is out of scope.
            </p>
            {!joinedRoomId ? (
              <p className="text-[11px] text-mcc-dim">
                Not in a mission room — join a room from the Room console to participate in fleet rounds.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={handleRoundContribute}
                    disabled={roundBusy}
                    className={`px-3 py-1.5 text-[11px] font-bold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${roundBusy ? 'bg-mcc-panel2 text-mcc-faint border-mcc-line cursor-not-allowed' : 'bg-mcc-nominal hover:bg-mcc-nominal/90 text-mcc-void border-mcc-nominal'}`}
                  >
                    {roundBusy ? 'Working…' : `Contribute to room round (${joinedRoomId})`}
                  </button>
                  {/* Shown to every seat — the gateway enforces instructor/host
                      authorization on close and the error surfaces in the
                      status line; hiding it locally would require a role
                      probe the room layer does not expose. */}
                  <button
                    onClick={handleRoundClose}
                    disabled={roundBusy}
                    className="px-3 py-1.5 text-[11px] font-bold border border-mcc-nominal/40 bg-mcc-panel2 hover:bg-mcc-line text-mcc-nominal transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent disabled:opacity-50"
                    title="Instructor/host seats may close the round; the gateway enforces the role"
                  >
                    Close round
                  </button>
                </div>
                {roundAccounting?.openRound && (
                  <div className="text-[10px] text-mcc-dim bg-mcc-panel2 border border-mcc-nominal/30 p-2">
                    <strong className="text-mcc-text">Open round {roundAccounting.openRound.roundId}</strong> — {roundAccounting.openRound.contributions.length} contribution(s):
                    <ul className="list-disc pl-4">
                      {roundAccounting.openRound.contributions.map((c) => (
                        <li key={c.operatorId}>
                          {c.operatorId} · {c.subsystem} · {c.samples} samples · T+{Math.round((Date.now() - c.receivedAt) / 1000)}s ago
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {roundAccounting?.latestReceipt && (
                  <div className="text-[10px] text-mcc-dim bg-mcc-panel2 border border-mcc-nominal/30 p-2">
                    <strong className="text-mcc-text">Last closed round {roundAccounting.latestReceipt.result.roundId}</strong> —
                    participants: {roundAccounting.latestReceipt.result.participants.join(', ')} ·
                    {roundAccounting.latestReceipt.result.totalSamples} samples ·
                    digest {roundAccounting.latestReceipt.digest.slice(0, 16)}… ·
                    signed ({roundAccounting.latestReceipt.algorithm})
                  </div>
                )}
                {roundStatus && <pre className="p-2 mcc-inset text-mcc-nominal text-[10px] overflow-auto max-h-20 whitespace-pre-wrap break-words">{roundStatus}</pre>}
              </>
            )}
          </div>
        </div>
        )}

        {/* ─── ENH-08: Evaluation Evidence tab ───
            Renders the per-channel precision/recall/F1 tables that already live in
            mlTrainedModelsMetadata.json (computed against the NASA Telemanom labeled
            test split on 2026-09-05 for ADCS and SENSOR_SOLAR, 2026-09-21 for
            POWER_EPS, and 2026-10-08 for THERMAL) — the exact evidence evaluators ask for. */}
        {activeTab === 'evaluation' && (
        <div className="p-4 sm:p-6 flex-1 overflow-y-auto space-y-5 bg-mcc-void/60 text-mcc-text">
          <div className="bg-mcc-panel p-4 border border-mcc-line space-y-2">
            <span className="font-bold text-mcc-text block text-xs flex items-center space-x-1.5">
              <BarChart3 className="w-4 h-4 text-mcc-info" />
              <span>Subsystem-Level Operating Points — NASA Telemanom Labeled Test Split</span>
            </span>
            <p className="text-[10px] text-mcc-dim">
              {sharedEvaluationDate ? (
                <>Computed {sharedEvaluationDate} against the test split with the labeled-anomaly</>
              ) : (
                /* The models were NOT all evaluated on one date, so no single
                   "computed <date>" is true. Name the spread and say the rows
                   differ, rather than printing one model's date above all four. */
                <>Computed on {evaluationDays.length > 1
                  ? `${evaluationDays.length} different dates (${evaluationDays.join(', ')}) — each row's date is its own`
                  : 'no recorded date'} against the test split with the labeled-anomaly</>
              )}{' '}
              ground truth ({String(modelCatalog.ADCS?.evaluation?.dataset ?? 'NASA Telemanom test split')}). The operating threshold is a
              train-time percentile of the model's own train scores — the monitor's threshold slider cannot move it (by design).
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-mcc-panel2 text-mcc-dim border-b border-mcc-line">
                  <tr>
                    <th className="p-2.5">Subsystem Model</th>
                    <th className="p-2.5">Operating Threshold</th>
                    <th className="p-2.5">Point P / R / F1</th>
                    <th className="p-2.5">Event-Level R</th>
                    <th className="p-2.5">Labeled Events Detected</th>
                    <th className="p-2.5">Scored Points</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-mcc-line">
                  {Object.entries(modelCatalog).map(([sub, meta]: [string, any]) => {
                    const ev = meta.evaluation;
                    if (!ev) return null;
                    const pt = ev.pointLevel ?? {};
                    const evt = ev.eventLevel ?? {};
                    return (
                      <tr key={sub}>
                        <td className="p-2.5 font-bold text-mcc-info">{sub}</td>
                        <td className="p-2.5 text-mcc-text font-bold">
                          {typeof ev.thresholdUsed === 'number' ? (ev.thresholdUsed * 100).toFixed(1) + '%' : '—'}
                        </td>
                        <td className="p-2.5 text-mcc-dim">
                          {/* Guard each field individually: a record with only
                              precision present (or a missing recall/f1) must not
                              crash on `(undefined * 100).toFixed` — show — for
                              the absent fields instead. */}
                          {`${typeof pt.precision === 'number' ? `${(pt.precision * 100).toFixed(1)}%` : '—'} / ${typeof pt.recall === 'number' ? `${(pt.recall * 100).toFixed(1)}%` : '—'} / ${typeof pt.f1 === 'number' ? `${(pt.f1 * 100).toFixed(1)}%` : '—'}`}
                        </td>
                        <td className="p-2.5 text-mcc-dim">
                          {evt.recall != null ? `${(evt.recall * 100).toFixed(1)}%` : '—'}
                        </td>
                        <td className="p-2.5 text-mcc-dim">
                          {evt.labeledEventsDetected != null ? `${evt.labeledEventsDetected}/${evt.labeledEvents}` : '—'}
                        </td>
                        <td className="p-2.5 text-mcc-faint">
                          {pt.totalPoints != null ? pt.totalPoints.toLocaleString() : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Per-channel tables (one collapsible block per subsystem) */}
          {Object.entries(modelCatalog).map(([sub, meta]: [string, any]) => {
            const perChannel = meta.evaluation?.perChannel;
            if (!perChannel || typeof perChannel !== 'object') return null;
            const channels = Object.entries(perChannel) as Array<[string, any]>;
            if (!channels.length) return null;
            return (
              <div key={sub} className="bg-mcc-panel border border-mcc-line overflow-hidden">
                <div className="bg-mcc-panel2 px-3 py-2 border-b border-mcc-line font-bold text-mcc-text text-[11px]">
                  {sub} — Per-Channel Evaluation ({channels.length} Telemanom channels)
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[10px]">
                    <thead className="bg-mcc-panel2/60 text-mcc-dim border-b border-mcc-line">
                      <tr>
                        <th className="p-2">Channel</th>
                        <th className="p-2">Precision</th>
                        <th className="p-2">Recall</th>
                        <th className="p-2">F1</th>
                        <th className="p-2">PR-AUC</th>
                        <th className="p-2">Labeled Events Hit</th>
                        <th className="p-2">Values</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-mcc-line">
                      {channels.map(([ch, m]) => (
                        <tr key={ch} className={typeof m?.recall === 'number' && m.recall >= 0.5 ? 'bg-mcc-nominal/10' : undefined}>
                          <td className="p-2 font-bold text-mcc-text">{ch}</td>
                          <td className="p-2 text-mcc-dim">{typeof m?.precision === 'number' ? `${(m.precision * 100).toFixed(1)}%` : '—'}</td>
                          <td className="p-2 text-mcc-dim">{typeof m?.recall === 'number' ? `${(m.recall * 100).toFixed(1)}%` : '—'}</td>
                          <td className="p-2 text-mcc-dim">{typeof m?.f1 === 'number' ? `${(m.f1 * 100).toFixed(1)}%` : '—'}</td>
                          <td className="p-2 text-mcc-dim">{typeof m?.prAuc === 'number' ? m.prAuc.toFixed(3) : '—'}</td>
                          <td className="p-2 text-mcc-dim">
                            {m?.labeledEventsDetected != null ? `${m.labeledEventsDetected}/${(m.labeledEvents ?? []).length}` : '—'}
                          </td>
                          <td className="p-2 text-mcc-faint">{m?.numValues?.toLocaleString() ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}

          <div className="p-3 bg-mcc-caution/10 border border-mcc-caution/40 text-[10px] text-mcc-text space-y-1.5">
            <p><strong className="text-mcc-caution">Reading this honestly (MLF-5):</strong> these are the evaluated NASA Telemanom channels the models were
            trained on — {modelCatalog.ADCS?.trainedChannelId ?? 'A-1'} for the ADCS family, etc. The live monitor feeds RW-2 current /
            bus voltage / node temperatures (a family-level mapping, not 1:1), so live-console scores are not directly comparable to these
            table values.</p>
            <p><strong className="text-mcc-caution">Point-level precision is low by design</strong> at the contamination-calibrated operating threshold: the
            IsolationForest flags ~contamination fraction of ALL points, so a point-level threshold sweep trades precision for recall.
            Event-level recall ({String(modelCatalog.ADCS?.evaluation?.eventLevel?.labeledEventsDetected ?? 0)}/{String(modelCatalog.ADCS?.evaluation?.eventLevel?.labeledEvents ?? 0)} labeled events caught on ADCS)
            is the operationally meaningful figure — an alert that fires anywhere inside a real anomaly window counts.</p>
          </div>
        </div>
        )}

        {/* Footer */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-3.5 border-t border-mcc-line flex flex-wrap items-center justify-between gap-2 text-[10px] text-mcc-dim">
          <span>Inference Standard: Scikit-Learn Model Weights Transpiled to WebAssembly / TypeScript</span>
          <div className="flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-mcc-nominal shrink-0" />
            <span className="text-mcc-text font-bold">Empirical Anomaly Detection · Validation standard (metadata.json): {validationCorpusLabel}</span>
          </div>
        </div>
      </div>
    </div>
    </ErrorBoundary>
  );
};
