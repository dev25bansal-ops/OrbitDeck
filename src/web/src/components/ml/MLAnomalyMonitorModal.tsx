import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { SatelliteState } from '../../types/satellite';
import { mlAnomalyDetectorService, getTrainedChannelId, MLInferenceResult } from '../../services/mlAnomalyDetectorService';
import { federatedLearningService, FederatedAuthError, FEDERATED_PRIVACY_DISCLAIMER, FEDERATED_ROUND_DISCLAIMER, RoundError } from '../../services/federatedLearningService';
import { getJoinedRoomId } from '../../services/socketService';
import { twinStore } from '../../state/twinStore';
import { TelemetryRingBuffer } from '../../utils/telemetryRingBuffer';
import {
  aggregateEventQualityF05,
  aggregateNormalizedScore,
  faultCoversSubsystem,
  scoreAlarmHistory,
  WATCH_HISTORY_CAP,
  type AlarmSample,
  type EventAwareScore,
} from './eventAwareScoring';
import { ErrorBoundary } from '../ErrorBoundary';
import { DialogShell, ModalErrorPanel } from '../layout/ModalChrome';
import mlTrainedModelsMetadata from '../../data/mlTrainedModelsMetadata.json';
import {
  distinctEvaluationDates,
  type MlEvaluationBlock,
} from '../../../../models/ml/mlMetadataHonesty';
import {
  BrainCircuit, CheckCircle2, Activity, X, BarChart3, SlidersHorizontal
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

/**
 * Q13: a subsystem whose monitored input is absent from the twin state is
 * WITHHELD from inference entirely — no vector is built for it, so no verdict
 * exists for it. The reason names the missing input (e.g. "RW-2 absent") and
 * renders in this card in place of a score. This is distinct from "NOT
 * EVALUATED" (no tick has run yet): here the state says the hardware is not
 * present, so waiting for the next tick cannot produce a reading.
 */
const insufficientDataFor = (
  subsystem: 'ADCS' | 'POWER_EPS' | 'THERMAL',
  state: SatelliteState,
): string | null => {
  if (subsystem === 'ADCS') {
    return state.reactionWheels.some((w) => w.id === 2) ? null : 'RW-2 absent';
  }
  if (subsystem === 'POWER_EPS') {
    return state.battery.cells.some((c) => c.id === 2) ? null : 'cell 2 absent';
  }
  const present = new Set(state.thermalNodes.map((n) => n.id));
  const missing = (['OBC', 'BAT', 'PAYLOAD', 'RW_BOX', 'TX_S_BAND'] as const)
    .filter((id) => !present.has(id));
  return missing.length > 0 ? `${missing.join(', ')} absent` : null;
};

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

  // ─── Event-aware live scoring (display layer; ESA-ADB / Huet et al.) ──────
  // The live tab previously showed only instantaneous verdicts — no quality
  // number, but also no defence against alarm-spam looking responsive in a
  // debrief. Each detection tick appends one sample per evaluated subsystem:
  // the detector's verdict (isAnomaly, or the slider line in z-score mode —
  // the same decision isAboveThreshold renders) and whether a KNOWN twin
  // fault currently perturbs that subsystem (twinStore ledger +
  // FAULT_SUBSYSTEMS). scoreAlarmHistory groups contiguous ticks into
  // events and normalizes fault coverage against random firing at the
  // same duty cycle, so always-alarm scores 0 by construction and nominal
  // spam is taxed via the false-alarm figures. Pure display: no model,
  // threshold, or verdict changes. History resets when the modal closes
  // (component unmount) — it measures THIS watch session, stated in copy.
  //
  // Tick identity (defect 4): the snapshot carries no inference-beat
  // number — `missionTimeSeconds` is sim-warp time and `timestamp`
  // refreshes on parent renders — so a tick is the count of COMPLETED
  // inference batches attempted by THIS modal. A beat skipped before its
  // batch (array absent / busy / empty request set) records no sample and
  // compresses the clock: two fault samples separated only by skipped
  // beats fuse into one true event (sample contiguity, a242). That
  // compression is disclosed in the panel copy and pinned deliberately in
  // eventAwareScoring.test.ts ("fusion is a DELIBERATE, pinned contract").
  //
  // Rolling window (defect 5): each subsystem's history is capped at
  // WATCH_HISTORY_CAP samples (9,000 × 400 ms ≈ 1 h). Once truncation has
  // occurred the panel discloses "last 9,000 samples of this watch
  // session" — sticky, so the disclosure survives later beats.
  //
  // Rescore skip (defect 6): scoreAlarmHistory rescans the full history,
  // so refreshEventScores skips any subsystem whose inputs are unchanged
  // since its last score (same sample count and same last sample) and
  // reuses the previous score object. A skipped beat stall is exactly
  // what made the full-history rescans fire in a burst.
  const tickIndexRef = useRef(0);
  const alarmHistoryRef = useRef<Record<'ADCS' | 'POWER_EPS' | 'THERMAL', AlarmSample[]>>({
    ADCS: [], POWER_EPS: [], THERMAL: [],
  });
  const [eventScores, setEventScores] = useState<Record<'ADCS' | 'POWER_EPS' | 'THERMAL', EventAwareScore | null>>({
    ADCS: null, POWER_EPS: null, THERMAL: null,
  });
  // Sticky truncation latch (defect 5): set the first time any subsystem's
  // history is spliced at the cap; rendered as the rolling-window disclosure.
  const cappedRef = useRef(false);
  const [historyCapped, setHistoryCapped] = useState(false);
  // Per-subsystem last-score cache (defect 6): keyed on (sample count, last
  // sample identity). A beat that records no sample for a subsystem leaves
  // both unchanged, so its previous score is reused verbatim.
  const scoreCacheRef = useRef<Record<'ADCS' | 'POWER_EPS' | 'THERMAL', {
    count: number; last: AlarmSample | null; score: EventAwareScore | null;
  }>>({
    ADCS: { count: -1, last: null, score: null },
    POWER_EPS: { count: -1, last: null, score: null },
    THERMAL: { count: -1, last: null, score: null },
  });
  // Stable recorders (empty deps): the 400 ms interval is created once on
  // mount and must not capture per-render closures. The slider line is read
  // through a ref for the same reason; refs never stale.
  const thresholdRef = useRef(anomalyThreshold);
  thresholdRef.current = anomalyThreshold;
  // Ground truth is CAPTURED at telemetry-snapshot time (defect 3): the
  // caller reads `twinStore.twin.getActiveFaults()` synchronously with the
  // snapshot `s` it already captured — BEFORE awaiting the async inference
  // batch — and passes the captured fault types here. A fault that STARTS
  // mid-inference must not retroactively pair this tick's nominal verdicts
  // with `faultActive: true`; the next tick's snapshot captures it instead.
  const recordEventSample = React.useCallback((
    subsystem: 'ADCS' | 'POWER_EPS' | 'THERMAL',
    r: MLInferenceResult | null,
    activeFaultTypes: readonly string[],
  ) => {
    if (!r) return;
    const alarmed = r.inferenceMode === 'z-score' ? r.anomalyScore >= thresholdRef.current : r.isAnomaly;
    alarmHistoryRef.current[subsystem].push({
      tick: tickIndexRef.current,
      alarmed,
      faultActive: faultCoversSubsystem(activeFaultTypes, subsystem),
    });
    // Bound the watch-session history (400 ms ticks → days of open panel).
    // At the cap this becomes a rolling window (defect 5): oldest samples
    // drop, and the first drop latches the rendered disclosure.
    const hist = alarmHistoryRef.current[subsystem];
    if (hist.length > WATCH_HISTORY_CAP) {
      hist.splice(0, hist.length - WATCH_HISTORY_CAP);
      if (!cappedRef.current) {
        cappedRef.current = true;
        setHistoryCapped(true);
      }
    }
  }, []);
  const refreshEventScores = React.useCallback(() => {
    // The beat clock advances once per completed inference batch (defect 4):
    // samples recorded by THIS batch carry the pre-increment index, the next
    // batch carries the next. Advanced here — the single join point after a
    // batch resolves — rather than inside recordEventSample, so no subsystem
    // can double-advance it within one beat.
    tickIndexRef.current += 1;
    const scoreFor = (sub: 'ADCS' | 'POWER_EPS' | 'THERMAL'): EventAwareScore | null => {
      const hist = alarmHistoryRef.current[sub];
      const last = hist.length > 0 ? hist[hist.length - 1] : null;
      const cached = scoreCacheRef.current[sub];
      // Unchanged inputs since this subsystem's last score (defect 6): same
      // sample count AND same last sample — reuse the score object. A beat
      // that recorded no sample for this subsystem (withheld/skipped)
      // leaves both untouched, so the full-history rescan is skipped.
      if (cached.count === hist.length && cached.last === last) return cached.score;
      const score = scoreAlarmHistory(hist);
      scoreCacheRef.current[sub] = { count: hist.length, last, score };
      return score;
    };
    setEventScores({
      ADCS: scoreFor('ADCS'),
      POWER_EPS: scoreFor('POWER_EPS'),
      THERMAL: scoreFor('THERMAL'),
    });
  }, []);
  const normalizedHeadline = aggregateNormalizedScore(
    [eventScores.ADCS, eventScores.POWER_EPS, eventScores.THERMAL]
      .map((s) => ({ normalizedScore: s?.normalizedScore ?? null })),
  );
  // Precision-weighted headline (F0.5): the game-proof figure. Coverage
  // normalization alone ties a partial spammer with a precise detector
  // at 1.0; F0.5 prices every alarm tick, so nominal spam collapses it.
  // Every subsystem that OBSERVED a true event contributes — including a
  // faulted-but-silent one at 0 (effectiveEventQualityF05) — so a missed
  // fault drags the headline down instead of vanishing from the mean.
  // Null only when NO subsystem has seen a true event yet.
  const eventQualityHeadline = aggregateEventQualityF05([
    eventScores.ADCS,
    eventScores.POWER_EPS,
    eventScores.THERMAL,
  ]);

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
        // Q13: a subsystem whose monitored input is absent (RW-2, cell 2, one of
        // the five thermal nodes) is omitted from the batch rather than fed the
        // nominal seed values it used to get — an anomaly verdict computed from an
        // invented wheel/cell/node is worse than no verdict. Present subsystems
        // build byte-identical vectors to before; the service's per-item batch
        // contract (one result per request) is unchanged, and the 26-slot ONNX
        // featurization inside the service only ever sees present vectors.
        // Ground truth for THIS tick, captured synchronously with the
        // telemetry snapshot `s` — BEFORE the async inference batch below
        // (defect 3). A fault that starts mid-inference belongs to the NEXT
        // tick's snapshot; pairing it with this tick's pre-fault verdicts
        // would credit a detection the detector never made.
        const capturedFaultTypes = twinStore.twin.getActiveFaults().map((f) => f.type);
        const rw2 = s.reactionWheels.find(w => w.id === 2);
        const cell2 = s.battery.cells.find((c) => c.id === 2);
        const thermalNodesPresent = (['OBC', 'BAT', 'PAYLOAD', 'RW_BOX', 'TX_S_BAND'] as const)
          .every((id) => s.thermalNodes.some((n) => n.id === id));

        const requests: Array<{ subsystem: 'ADCS' | 'POWER_EPS' | 'THERMAL'; telemetryValues: number[] }> = [];
        if (rw2) {
          requests.push({
            subsystem: 'ADCS',
            telemetryValues: [
              rw2.currentDrawAmps,
              rw2.temperatureC,
              s.attitude.ratesDegS[0],
              s.attitude.ratesDegS[1],
              s.attitude.ratesDegS[2],
              rw2.speedRpm,
            ],
          });
        }
        if (cell2) {
          requests.push({
            subsystem: 'POWER_EPS',
            telemetryValues: [
              s.battery.busVoltageV,
              s.battery.totalCurrentAmps,
              cell2.voltageV,
              cell2.temperatureC,
              s.battery.stateOfChargePct,
              array1PowerW,
            ],
          });
        }
        if (thermalNodesPresent) {
          // NEW-POSCELL: named nodes by ThermalNodeId, not pack position.
          requests.push({
            subsystem: 'THERMAL',
            telemetryValues: [
              s.thermalNodes.find((n) => n.id === 'OBC')!.temperatureC,
              s.thermalNodes.find((n) => n.id === 'BAT')!.temperatureC,
              s.thermalNodes.find((n) => n.id === 'PAYLOAD')!.temperatureC,
              s.thermalNodes.find((n) => n.id === 'RW_BOX')!.temperatureC,
              s.thermalNodes.find((n) => n.id === 'TX_S_BAND')!.temperatureC,
              s.spaceWeather.atmosphericDensityKgM3 * 1e12,
            ],
          });
        }

        // 2. One batched inference round-trip for the present subsystems only.
        //    A withheld subsystem's card is cleared to null so a verdict from an
        //    earlier tick (when the hardware was present) cannot linger on screen
        //    pretending to be live; insufficientDataFor() labels why instead.
        if (requests.length > 0) {
          const results = await mlAnomalyDetectorService.evaluateTelemetryVectorsBatch(requests);
          if (!cancelled) {
            const adcsR = rw2 ? results.get('ADCS') ?? null : null;
            const epsR = cell2 ? results.get('POWER_EPS') ?? null : null;
            const thermalR = thermalNodesPresent ? results.get('THERMAL') ?? null : null;
            setAdcsResult(adcsR);
            setEpsResult(epsR);
            setThermalResult(thermalR);
            // Event-aware live samples (one per evaluated subsystem this
            // tick). Withheld subsystems record nothing — no verdict, no
            // sample — matching the cards' INSUFFICIENT DATA honesty.
            // Ground truth is the state captured with the snapshot above,
            // not a fresh ledger read after the await (defect 3).
            recordEventSample('ADCS', adcsR, capturedFaultTypes);
            recordEventSample('POWER_EPS', epsR, capturedFaultTypes);
            recordEventSample('THERMAL', thermalR, capturedFaultTypes);
            refreshEventScores();
          }
        } else if (!cancelled) {
          setAdcsResult(null);
          setEpsResult(null);
          setThermalResult(null);
        }
      } finally {
        busyRef.current = false;
      }
    }, 400);

    return () => { cancelled = true; clearInterval(interval); };
  }, [recordEventSample, refreshEventScores]);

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
      <ModalErrorPanel
        title="ML anomaly monitor"
        message="Model engine unavailable. ONNX session initialization failed. Telemetry and the 3D viewer are still active."
        onClose={onClose}
        onRetry={retry}
      />
    }>
    <DialogShell size="xl" className="h-[min(88dvh,60rem)] flex flex-col overflow-hidden text-[13px]">
        <header className="od-dialog-header shrink-0 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 sm:px-6 py-4">
          <div>
            <p className="flex items-center gap-2 font-medium text-mcc-dim"><BrainCircuit className="size-4" aria-hidden="true" /> Telemetry analysis</p>
            <h2 className="mt-1 text-xl sm:text-2xl font-semibold">ML anomaly monitor</h2>
            <p className="mt-1 text-mcc-dim">{totalTrainingSamples.toLocaleString()} training samples across NASA Telemanom and ESA OPS-SAT channels.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close NASA ML anomaly monitor" className="od-icon-button">
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-mcc-line px-4 sm:px-6 py-3">
          <div role="group" aria-label="Anomaly monitor views" className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setActiveTab('monitor')} aria-pressed={activeTab === 'monitor'} className={`od-control ${activeTab === 'monitor' ? 'od-control-primary' : ''}`}>
              <Activity className="size-4" aria-hidden="true" /> <span>Real-Time Monitor</span>
            </button>
            <button type="button" onClick={() => setActiveTab('evaluation')} aria-pressed={activeTab === 'evaluation'} className={`od-control ${activeTab === 'evaluation' ? 'od-control-primary' : ''}`}>
              <BarChart3 className="size-4" aria-hidden="true" /> <span>Evaluation Evidence</span>
            </button>
          </div>
          <span role="status" className={`font-semibold ${onnxLoaded > 0 ? 'text-mcc-nominal' : engineReady && !workerStillLoading ? 'text-mcc-caution' : 'text-mcc-dim'}`}>
            {engineBadge}
          </span>
        </div>

        {/* Content Body */}
        {activeTab === 'monitor' && (
        <div className="p-4 sm:p-6 flex-1 min-h-0 overflow-y-auto space-y-6 bg-mcc-void text-mcc-text [overflow-wrap:anywhere]">
          <section aria-label="Subsystem inference" className="space-y-3">
            <h3 className="text-base font-semibold">Subsystem inference</h3>
            <div className="grid md:grid-cols-3 rounded-lg overflow-hidden border border-mcc-line bg-mcc-panel divide-y md:divide-y-0 md:divide-x divide-mcc-line">
              {([
                { id: 'ADCS', name: 'ADCS Attitude Model', result: adcsResult },
                { id: 'POWER_EPS', name: 'EPS Power Model', result: epsResult },
                { id: 'THERMAL', name: 'Thermal Control Model', result: thermalResult },
              ] as const).map(({ id, name, result }) => {
                // Q13: an absent monitored input withholds this subsystem's verdict
                // (the tick never sent it to inference). Label the insufficiency
                // honestly instead of the generic not-yet-evaluated state.
                const insufficient = insufficientDataFor(id, state);
                return (
                <article key={id} aria-label={name} className="min-w-0 p-4 space-y-3">
                  <div>
                    <h4 className="font-semibold">{name}</h4>
                    <span className={`mt-1 inline-block font-semibold ${insufficient ? 'text-mcc-dim' : !result ? 'text-mcc-dim' : result.isAnomaly ? 'text-mcc-critical' : 'text-mcc-nominal'}`}>
                      {insufficient ? 'INSUFFICIENT DATA' : verdictFor(result)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-mcc-dim">Anomaly Score:</span>
                    <strong className={`font-mono tabular-nums text-lg ${insufficient || !result ? 'text-mcc-dim' : isAboveThreshold(result) ? 'text-mcc-critical' : 'text-mcc-nominal'}`}>
                      {insufficient ? ABSENT_READING : scoreTextFor(result)}
                    </strong>
                  </div>
                  <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-mcc-void border border-mcc-line">
                    {!insufficient && result && <div className={`h-full ${result.isAnomaly ? 'bg-mcc-critical' : 'bg-mcc-nominal'}`} style={{ width: barWidthFor(result) }} />}
                  </div>
                  <p className="border-t border-mcc-line pt-3 text-mcc-dim">
                    {insufficient ? (
                      <>Insufficient data — {insufficient}: no inference run for this subsystem. </>
                    ) : (
                      <>Display confidence — uncalibrated (heuristic, not probability-calibrated): </>
                    )}
                    <strong className="font-mono text-mcc-text">{insufficient ? ABSENT_READING : confidenceFor(result)}</strong> ({baselineLabelFor(id)})
                  </p>
                </article>
                );
              })}
            </div>
          </section>

          {/* Event-aware live detection (this watch session). Per-event —
              not per-point — because per-point accuracy rewards always-on
              alarming. Headline is precision-weighted F0.5 (every alarm
              tick priced), beside the chance-normalized coverage and the
              nominal false-alarm tax, so spam cannot hide behind any one
              number. Absent (—) until a known fault event occurs. */}
          <section aria-label="Event-aware detection this session" className="rounded-lg bg-mcc-panel border border-mcc-line p-4 space-y-3">
            <h3 className="text-base font-semibold">Event-aware detection — this watch session</h3>
            <p className="text-mcc-dim">
              Grouped by fault event, not by point: a known fault counts once, detected only when an alarm
              fires <strong className="text-mcc-text">inside</strong> the fault itself. <strong className="text-mcc-text">Event quality (F0.5)</strong> weights
              precision over recall — every alarm tick counts for or against you, so alarming everywhere
              collapses it toward 0 while precise firing approaches 1. The chance-normalized coverage
              (0&nbsp;=&nbsp;no better than random firing at the same alarm rate) and nominal false alarms
              are shown beside it; no single number is quoted alone.
            </p>
            <p className="text-mcc-dim">
              Clock: ticks are <strong className="text-mcc-text">completed inference batches</strong> (the 400 ms beat), not
              sim time — a skipped beat (busy, absent input, empty batch) records no sample and compresses
              the clock, so two fault observations separated only by skipped beats count as one event until a
              quiet tick is actually observed between them. Ticks watched counts evaluated samples per
              subsystem.{historyCapped ? <> History is capped: this panel scores the <strong className="text-mcc-text">last {WATCH_HISTORY_CAP.toLocaleString('en-US')} samples of this watch session</strong> per subsystem — earlier samples have been dropped, so an ongoing event is re-based onto the retained window.</> : null}
            </p>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="rounded-md bg-mcc-panel2 border border-mcc-line p-3">
                <span className="text-mcc-dim">Event quality F0.5 (precision-weighted)</span>
                <strong className="block font-mono tabular-nums text-xl text-mcc-text">
                  {eventQualityHeadline === null ? ABSENT_READING : eventQualityHeadline.toFixed(2)}
                </strong>
                <span className="text-mcc-dim">
                  {eventQualityHeadline === null
                    ? 'No known fault event observed yet in this session — nothing to credit.'
                    : `Mean across subsystems that observed a fault event (a silent missed fault counts 0, it is not dropped) · chance-normalized coverage ${normalizedHeadline === null ? ABSENT_READING : normalizedHeadline.toFixed(2)} (chance = 0).`}
                </span>
              </div>
              {([
                { id: 'ADCS' as const, name: 'ADCS' },
                { id: 'POWER_EPS' as const, name: 'EPS' },
                { id: 'THERMAL' as const, name: 'THERMAL' },
              ]).map(({ id, name }) => {
                const s = eventScores[id];
                return (
                  <div key={id} className="rounded-md bg-mcc-panel2 border border-mcc-line p-3 space-y-1">
                    <strong className="text-mcc-text">{name}</strong>
                    {s === null || s.trueEvents === 0 ? (
                      <p className="text-mcc-dim">
                        No fault event yet ({s?.samples ?? 0} ticks watched) — detected — · missed —
                        {/* #7: the nominal false-alarm tax renders even with no
                            true event yet — spam before the first fault is
                            still spam, and the card must not hide it. */}
                        {s !== null && s.falseAlarmsPerHour !== null ? <> · false alarms {s.falseAlarmsPerHour.toFixed(1)}/nominal-hr</> : null}
                        {s !== null && s.nominalAlarmRate !== null && s.nominalAlarmRate > 0 ? <> · nominal alarm rate {(s.nominalAlarmRate * 100).toFixed(0)}%</> : null}
                      </p>
                    ) : (
                      <p className="text-mcc-text" style={{ overflowWrap: 'anywhere' }}>
                        {s.detectedEvents}/{s.trueEvents} events detected · {s.missedEvents} missed
                        {s.eventQualityF05 !== null ? <> · event quality {s.eventQualityF05.toFixed(2)}</> : null}
                        {s.normalizedScore !== null ? <> · chance-normalized {s.normalizedScore.toFixed(2)}</> : null}
                        {s.falseAlarmsPerHour !== null ? <> · false alarms {s.falseAlarmsPerHour.toFixed(1)}/nominal-hr</> : null}
                        {s.nominalAlarmRate !== null && s.nominalAlarmRate > 0 ? <> · nominal alarm rate {(s.nominalAlarmRate * 100).toFixed(0)}%</> : null}
                        {s.meanLeadTicks !== null ? <> · mean lead {(s.meanLeadTicks * 0.4).toFixed(1)}s</> : null}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section aria-label="Fallback threshold" className="rounded-lg bg-mcc-panel border border-mcc-line p-4 space-y-3">
            <div className="grid sm:grid-cols-[minmax(0,1fr)_minmax(12rem,20rem)] gap-3 sm:gap-6 sm:items-center">
              <div>
                <label htmlFor="ml-anomaly-threshold" className="flex items-center gap-2 font-semibold">
                  <SlidersHorizontal className="size-4" aria-hidden="true" /> Anomaly threshold
                </label>
                <p className="mt-1 text-mcc-dim">
                  affects <strong>z-score fallback mode</strong> only{onnxLoaded === 0 ? ' (fallback is ACTIVE — no ONNX engines)' : ` (ONNX live in worker: ${onnxLoaded}/4 engines use their evaluated train-time thresholds)`}
                </p>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <input
                  id="ml-anomaly-threshold"
                  type="range"
                  min={0.3}
                  max={0.8}
                  step={0.05}
                  value={anomalyThreshold}
                  onChange={(e) => handleThresholdChange(Number(e.target.value))}
                  className="w-full min-w-0 h-8 cursor-pointer accent-mcc-accent"
                  aria-label="Anomaly detection threshold (z-score fallback mode)"
                />
                <output htmlFor="ml-anomaly-threshold" className="font-mono tabular-nums font-semibold text-mcc-text">{(anomalyThreshold * 100).toFixed(0)}%</output>
              </div>
            </div>
            {onnxOperatingPoints.length > 0 && (
              <p className="border-t border-mcc-line pt-3 text-mcc-dim">
                ONNX evaluated operating points:{' '}
                <span className="font-mono tabular-nums">{onnxOperatingPoints.map(p => `${p.sub} @ ${(p.threshold! * 100).toFixed(1)}%`).join(' · ')}</span>
              </p>
            )}
          </section>

          {/* Model Training Details Matrix */}
          <section className="space-y-3" aria-label="Trained model catalog">
            <h3 className="text-base font-semibold">Trained model catalog</h3>
            <p className="text-mcc-dim">Validation standard: {validationCorpusLabel}</p>
            <div className="rounded-lg bg-mcc-panel border border-mcc-line overflow-x-auto" role="region" aria-label="Trained model catalog table" tabIndex={0}>
              <table className="w-full min-w-[42rem] text-left text-[13px] [overflow-wrap:normal]">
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
                      <td className="p-3 font-mono tabular-nums text-mcc-text">{meta.trainingSamples?.toLocaleString() ?? '—'} frames</td>
                      <td className="p-3 font-mono tabular-nums text-mcc-dim">{meta.threshold?.toFixed(4) ?? '—'}</td>
                      <td className="p-3">
                        <span className={`inline-block rounded-md px-2 py-1 border font-semibold ${status?.mode === 'onnx-isolation-forest' && status.loaded ? 'bg-mcc-nominal/15 text-mcc-nominal border-mcc-nominal/40' : 'bg-mcc-caution/15 text-mcc-caution border-mcc-caution/40'}`}>
                          {status?.mode === 'onnx-isolation-forest' && status.loaded ? 'ONNX LIVE (worker)' : 'Z-SCORE FALLBACK'}
                        </span>
                      </td>
                      <td className="p-3 text-mcc-dim">
                        {retrainedAt ? (
                          <span
                            className="flex items-center space-x-1 text-mcc-nominal font-bold"
                            title={`Real-data retrain evaluated ${retrainedAt}`}
                          >
                            <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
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
          </section>

          {/* 4.3 Federated Learning — weightDelta only (never raw telemetry), L2-clipped
            and noised client-side. W59/ISS-06: this comment previously opened with
            "GDPR," which is a compliance claim the code does not support and which
            contradicted the honesty label rendered directly below this block. The
            noise is a fixed-magnitude heuristic, not a DP mechanism — there is no
            sensitivity bound and no (ε, δ) budget — and operators are identifiable
            in round accounting. Non-private, and now labelled as such here too. */}
          <section aria-label="Federated learning" className="rounded-lg bg-mcc-panel border border-mcc-line p-4 space-y-3">
            <h3 className="text-base font-semibold">Federated learning (room-scoped rounds)</h3>
            <p className="text-mcc-dim">
              The browser computes a local update from up to 200 recent telemetry frames in the in-memory ring. It sends <code className="text-mcc-text">weightDelta[6]</code> with noise, not the raw telemetry.
            </p>
            {/* M3 (A12): the honest privacy label is rendered visibly in the panel. */}
            <p className="rounded-md bg-mcc-panel2 border-l-2 border-l-mcc-caution p-3 text-mcc-text">
              Privacy label: {FEDERATED_PRIVACY_DISCLAIMER}.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleFederatedTrain}
                disabled={federatedBusy}
                className="od-control od-control-primary max-w-full whitespace-normal [overflow-wrap:anywhere]"
              >
                {federatedBusy ? 'Training…' : 'Train Local Delta & Contribute'}
              </button>
              <span className="text-mcc-dim">Client: {(typeof localStorage !== 'undefined' && localStorage.getItem('orbitdeck_federated_client_id')) || 'ephemeral'} • 5-min window</span>
            </div>
            {federatedStatus && <p role="status" className="p-3 mcc-inset text-mcc-text text-[13px] overflow-auto max-h-28 whitespace-pre-wrap [overflow-wrap:anywhere]">{federatedStatus}</p>}
          </section>

          <section aria-label="Mission room rounds" className="rounded-lg bg-mcc-panel border border-mcc-line p-4 space-y-3">
            <h3 className="text-base font-semibold">Mission room rounds</h3>
            <p className="rounded-md bg-mcc-panel2 border-l-2 border-l-mcc-caution p-3 text-mcc-text">Privacy label: <span>{FEDERATED_ROUND_DISCLAIMER}</span>.</p>
            <p className="text-mcc-dim">
              Each seat trains on its own ring window and sends a clipped, noised weight update to the open round.
              An instructor or host can close it; the gateway aggregates updates in operator ID order and signs the receipt with RS256.
              There is no formal differential privacy or privacy budget accounting.
            </p>
            {!joinedRoomId ? (
              <p className="text-mcc-dim">
                Not in a mission room — join a room from the Room console to participate in fleet rounds.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={handleRoundContribute}
                    disabled={roundBusy}
                    className="od-control od-control-primary max-w-full whitespace-normal [overflow-wrap:anywhere]"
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
                    className="od-control"
                    title="Instructor/host seats may close the round; the gateway enforces the role"
                  >
                    Close round
                  </button>
                </div>
                {roundAccounting?.openRound && (
                  <div className="text-mcc-dim mcc-inset p-3">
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
                  <div className="text-mcc-dim mcc-inset p-3">
                    <strong className="text-mcc-text">Last closed round {roundAccounting.latestReceipt.result.roundId}</strong> —
                    participants: {roundAccounting.latestReceipt.result.participants.join(', ')} ·
                    {roundAccounting.latestReceipt.result.totalSamples} samples ·
                    digest {roundAccounting.latestReceipt.digest.slice(0, 16)}… ·
                    signed ({roundAccounting.latestReceipt.algorithm})
                  </div>
                )}
                {roundStatus && <p role="status" className="p-3 mcc-inset text-mcc-text text-[13px] overflow-auto max-h-28 whitespace-pre-wrap [overflow-wrap:anywhere]">{roundStatus}</p>}
              </>
            )}
          </section>
        </div>
        )}

        {/* ─── ENH-08: Evaluation Evidence tab ───
            Renders the per-channel precision/recall/F1 tables that already live in
            mlTrainedModelsMetadata.json (computed against the NASA Telemanom labeled
            test split on 2026-09-05 for ADCS and SENSOR_SOLAR, 2026-09-21 for
            POWER_EPS, and 2026-10-08 for THERMAL) — the exact evidence evaluators ask for. */}
        {activeTab === 'evaluation' && (
        <div className="p-4 sm:p-6 flex-1 min-h-0 overflow-y-auto space-y-6 bg-mcc-void text-mcc-text [overflow-wrap:anywhere]">
          <section className="space-y-3" aria-label="Evaluation operating points">
            <h3 className="text-base font-semibold">Subsystem operating points</h3>
            <p className="text-mcc-dim">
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
            <div className="overflow-x-auto rounded-lg border border-mcc-line bg-mcc-panel" role="region" aria-label="Subsystem operating points table" tabIndex={0}>
              <table className="w-full min-w-[42rem] text-left text-[13px] [overflow-wrap:normal]">
                <thead className="bg-mcc-panel2 text-mcc-dim border-b border-mcc-line">
                  <tr>
                    <th className="p-2.5">Subsystem Model</th>
                    <th className="p-2.5">Operating Threshold</th>
                    <th className="p-2.5">Point P / R / F1 (per-point — gameable, see note)</th>
                    <th className="p-2.5">Event P / R / F1 (per-event)</th>
                    <th className="p-2.5">Labeled Events Detected</th>
                    <th className="p-2.5">False Alarm Events</th>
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
                          {/* Event P/R/F1 from the SAME evaluation block —
                              previously only event recall was shown, which a
                              suppress-nothing detector maximizes for free.
                              Guard each field: absent stays absent. */}
                          {`${typeof evt.precision === 'number' ? `${(evt.precision * 100).toFixed(1)}%` : '—'} / ${typeof evt.recall === 'number' ? `${(evt.recall * 100).toFixed(1)}%` : '—'} / ${typeof evt.f1 === 'number' ? `${(evt.f1 * 100).toFixed(1)}%` : '—'}`}
                        </td>
                        <td className="p-2.5 text-mcc-dim">
                          {evt.labeledEventsDetected != null ? `${evt.labeledEventsDetected}/${evt.labeledEvents}` : '—'}
                        </td>
                        <td className="p-2.5 text-mcc-dim">
                          {typeof evt.predictedEvents === 'number' && typeof evt.predictedEventsTruePositives === 'number'
                            ? String(evt.predictedEvents - evt.predictedEventsTruePositives)
                            : '—'}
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
          </section>

          <h3 className="text-base font-semibold">Channel-level evidence</h3>
          {/* Per-channel tables (one collapsible block per subsystem) */}
          {Object.entries(modelCatalog).map(([sub, meta]: [string, any]) => {
            const perChannel = meta.evaluation?.perChannel;
            if (!perChannel || typeof perChannel !== 'object') return null;
            const channels = Object.entries(perChannel) as Array<[string, any]>;
            if (!channels.length) return null;
            return (
              <details key={sub} className="rounded-lg bg-mcc-panel border border-mcc-line [&[open]>summary]:border-b">
                <summary tabIndex={0} className="cursor-pointer rounded-t-lg bg-mcc-panel2 px-4 py-3 border-mcc-line font-semibold">
                  {sub} — Per-Channel Evaluation ({channels.length} Telemanom channels)
                </summary>
                <div className="overflow-x-auto" role="region" aria-label={`${sub} per-channel metrics table`} tabIndex={0}>
                  <table className="w-full min-w-[40rem] text-left text-[13px] [overflow-wrap:normal]">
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
                          <td className="p-2 font-mono tabular-nums text-mcc-dim">{typeof m?.precision === 'number' ? `${(m.precision * 100).toFixed(1)}%` : '—'}</td>
                          <td className="p-2 font-mono tabular-nums text-mcc-dim">{typeof m?.recall === 'number' ? `${(m.recall * 100).toFixed(1)}%` : '—'}</td>
                          <td className="p-2 font-mono tabular-nums text-mcc-dim">{typeof m?.f1 === 'number' ? `${(m.f1 * 100).toFixed(1)}%` : '—'}</td>
                          <td className="p-2 font-mono tabular-nums text-mcc-dim">{typeof m?.prAuc === 'number' ? m.prAuc.toFixed(3) : '—'}</td>
                          <td className="p-2 text-mcc-dim">
                            {m?.labeledEventsDetected != null ? `${m.labeledEventsDetected}/${(m.labeledEvents ?? []).length}` : '—'}
                          </td>
                          <td className="p-2 text-mcc-faint">{m?.numValues?.toLocaleString() ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            );
          })}

          <div className="p-4 rounded-lg bg-mcc-panel border-l-2 border-l-mcc-caution text-mcc-dim space-y-2">
            <p><strong className="text-mcc-caution">Interpreting these metrics:</strong> these are the evaluated NASA Telemanom channels the models were
            trained on — {modelCatalog.ADCS?.trainedChannelId ?? 'A-1'} for the ADCS family, etc. The live monitor feeds RW-2 current /
            bus voltage / node temperatures (a family-level mapping, not 1:1), so live-console scores are not directly comparable to these
            table values.</p>
            <p><strong className="text-mcc-caution">Read event-wise, not point-wise.</strong> Point-level figures reward
            firing everywhere: an always-alarm detector covers every labeled point. The per-event columns
            price that in — event precision counts alarm events overlapping NO labeled event (the False
            Alarm Events column), and event F1 combines it with recall. Judge the detector on the event
            columns; treat the point column as a calibration diagnostic, not quality. (ADCS: {String(modelCatalog.ADCS?.evaluation?.eventLevel?.labeledEventsDetected ?? 0)}/{String(modelCatalog.ADCS?.evaluation?.eventLevel?.labeledEvents ?? 0)} labeled events caught.)</p>
          </div>
        </div>
        )}

    </DialogShell>
    </ErrorBoundary>
  );
};
