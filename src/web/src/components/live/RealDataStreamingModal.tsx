import React, { useId, useRef, useState, useEffect } from 'react';
import { liveTelemetryService, LiveStreamData, FleetTle, EsaAdbCatalog, EsaAdbTaxonomy, probeDatasetPresence, DatasetPresence } from '../../services/liveTelemetryService';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import {
  Database, CheckCircle2,
  Satellite, SunMedium, X, Activity, Wind, Radio, HardDriveDownload
} from 'lucide-react';

interface EsaFrame {
  channel: string;
  timestamp: string;
  value: number;
  isAnomaly: boolean;
}

/**
 * Share of fully-tagged types in one shape bucket, as a whole percent.
 *
 * Returns an em dash rather than 0 when there is nothing to divide: a zero
 * denominator means the taxonomy failed to load or is empty, and rendering
 * `0%` there would read as "no multivariate anomalies exist" — the opposite
 * of the truth — instead of "we do not know".
 */
function coveragePct(part: number, total: number): string {
  if (!Number.isFinite(total) || total <= 0) return '—';
  return String(Math.round((part / total) * 100));
}

interface DatasetSummary {
  opssat?: { available: boolean; totalRows: number; source: string; doi: string; license: string };
  nasa?: { available: boolean; totalRows: number; source: string; reference: string; license: string };
}

interface TelemanomSummary {
  totalChannels: number;
  totalAnomalySequences: number;
  spacecrafts: string[];
  channels: string[];
}

interface RealDataStreamingModalProps {
  onClose: () => void;
}

/**
 * K4-16: `getNextEsaTelemetryFrame()` never rejects. Every failure path resolves a frame whose
 * `channel` carries an in-band sentinel and whose `timestamp` is a locally generated wall clock
 * (services/liveTelemetryService.ts:421 and :433 → 'NODATA', :442 → 'ERROR'). Only a real corpus
 * row (":435-440") carries the OPS-SAT acquisition time.
 *
 * Those sentinels are the sole failure signal this component can see, so they — not `esaFeed`
 * nullness — decide the ingest status. Gating on nullness alone would print
 * "Frame Verified · Backend Stream Active" on the very first ERROR/NODATA tick, because after one
 * 500 ms poll `esaFeed` is non-null even with the backend down.
 *
 * Staleness IS now modelled, but the signal lives in the SERVICE, not here: the
 * reader stamps the last good OPS-SAT page (`opssatCacheSetAtMs`) and exposes
 * `opssatCacheIsFresh()` (a TTL gate, `CACHED_VALUE_TTL_MS`). The component reads
 * that verdict rather than comparing the mission-time CSV timestamp against
 * `Date.now()` — that comparison would false-negative on a healthy stream, which
 * is exactly the K4-16 prohibition. An expired verdict reuses the existing
 * 'Ingest Stale' vocabulary (liveHeaderBadge) instead of inventing a new state.
 */
const OPSSAT_NO_ROWS_CHANNEL = 'NODATA';
const OPSSAT_REQUEST_FAILED_CHANNEL = 'ERROR';

/**
 * W59: the OPS-SAT poll was started from a bare `setInterval(async () => …, 500)`
 * with NO in-flight guard, and `getNextEsaTelemetryFrame()` awaits real network
 * I/O (`AbortSignal.timeout(8_000)`, liveTelemetryService.ts:36/:406/:456).
 *
 * WHY THAT IS A LEAK, NOT A NIT. A 500 ms interval against an 8 s timeout
 * admits up to 16 overlapping requests. Each of them runs
 * `opssatFrameIndex++` (liveTelemetryService.ts:424) AFTER its own await, so on
 * a cold cache the operator sees frames 1, 3, 5, 7 … and the corpus is walked
 * at ~4x the authored cadence; worse, each concurrent response independently
 * trips the cycle-end `refreshOpssatCache()` (`:426-428`), stacking up to 16
 * overlapping page fetches on the cache refresh. The service's own in-flight
 * guard (`opssatRefreshInFlight`, `:453`) dedupes the REFRESH but NOT the frame
 * poll — the cursor advance at `:424` is still raced.
 *
 * FIX: self-scheduling `setTimeout` gated on an in-flight flag. The next tick is
 * only armed once the previous one has settled, so exactly one request is ever
 * outstanding and the 500 ms period is measured from completion rather than
 * stacked. Same shape as the `adbInterval` fix below.
 */
const OPSSAT_POLL_MS = 500;
const ESA_ADB_POLL_MS = 700;
const STREAM_POLL_MS = 30000;

/**
 * W59: the header badge used to read "Live External Ingest Active" on the strength of
 * `liveStreams` being non-null ALONE. `loadStreams()` (below) leaves the previous value in
 * place whenever a poll answers null — it calls `setStreamError(...)` and nothing else — and
 * the module's own comment (see the K4-16 header) records that `fetchLiveStreams` collapses
 * EVERY failure into null. So after the backend died, the badge stayed green forever: an
 * operator watching a frozen NOAA/CelesTrak cache was told "Live External Ingest Active".
 *
 * That is the same class of defect as W59/ISS-04 in SpaceWeatherHUDModal, which already
 * distinguishes live / stale / datasets-missing / connecting. Here the component's own
 * signal is `streamError`, so that is what the badge must consult: `liveStreams && !streamError`
 * is the only combination this file can actually claim.
 *
 * SECOND HALF OF THE SAME DEFECT, found while writing the spec. The pre-fix badge had a
 * THREE-arm ternary — live / `isLoading` / "Backend Stream Unavailable" — and `isLoading` is
 * cleared by the CORPUS-METADATA request, not by the stream poll. So in the window where
 * corpus metadata had resolved but the first `Promise.all` stream poll was still outstanding,
 * the badge fell through to the red "Backend Stream Unavailable" arm: it declared a dead
 * backend while the request was demonstrably still in flight. A pending request and a failed
 * one are different facts and the badge has to be able to say so.
 *
 * `streamPollSettled` is the missing signal — it is set on the FIRST completion of `loadStreams`
 * (payload or not), which is the only moment the component actually knows anything about the
 * stream poll. Four honest states fall out of it plus the two existing signals.
 *
 * FIFTH INPUT — OPS-SAT cache staleness. A dead OPS-SAT backend does NOT null out `liveStreams`
 * (that feed is NOAA/CelesTrak, a separate poll), so the four states above cannot see an
 * OPS-SAT-only outage: the frozen 200-row cache keeps producing REAL (non-sentinel) rows and the
 * badge stays "Live External Ingest Active" for the whole outage. The service now carries the
 * one missing clock — `opssatCacheSetAtMs` behind `opssatCacheIsFresh()`, stamped when a good
 * page lands and TTL-gated on `CACHED_VALUE_TTL_MS` — and that verdict arrives here as
 * `esaCacheStale`. When it trips, the badge takes the EXISTING 'Ingest Stale — last poll failed'
 * arm (same text and tone as the stream-error arm, a distinct title naming the expired OPS-SAT
 * cache) rather than a new state string. The frozen rows keep being SERVED — the outage test
 * (liveTelemetryService.outage.test.ts) pins "Keeping the stale cache is the right degrade" —
 * only the badge stops calling them live.
 */
function liveHeaderBadge(
  liveStreams: LiveStreamData | null,
  streamError: string | null,
  streamPollSettled: boolean,
  esaCacheStale: boolean,
): { text: string; tone: string; title: string } {
  if (!streamPollSettled) {
    return {
      text: 'Connecting to Backend…',
      tone: 'bg-amber-50 text-amber-800 border-amber-300',
      title: 'Waiting for the first live-stream poll to return.',
    };
  }
  if (esaCacheStale) {
    // The OPS-SAT cache has been frozen past CACHED_VALUE_TTL_MS — its rows are still on
    // screen and still being served, but no refresh has landed within the TTL. Reuse the
    // existing stale vocabulary; do not invent a fifth badge state.
    return {
      text: 'Ingest Stale — last poll failed',
      tone: 'bg-amber-50 text-amber-800 border-amber-300',
      title: 'The OPS-SAT telemetry cache is frozen — no successful refresh within the TTL.',
    };
  }
  if (liveStreams && !streamError) {
    return {
      text: 'Live External Ingest Active',
      tone: 'bg-emerald-50 text-emerald-800 border-emerald-300',
      title: 'NOAA SWPC / CelesTrak streams are updating on the 30 s poll.',
    };
  }
  if (liveStreams) {
    // Non-null payload AND a live stream error: the last good sample is still on
    // screen but is no longer updating. Say so rather than showing stale data green.
    return {
      text: 'Ingest Stale — last poll failed',
      tone: 'bg-amber-50 text-amber-800 border-amber-300',
      title: 'The values below are the LAST successful poll and are no longer updating.',
    };
  }
  return {
    text: 'Backend Stream Unavailable',
    tone: 'bg-rose-50 text-rose-800 border-rose-300',
    title: 'The live-stream poll completed and returned no payload.',
  };
}

/** W59: label the close control — a bare <X/> icon exposes no accessible name. */
const CLOSE_LABEL = 'Close real-time telemetry feeds';

type EsaIngestState = 'awaiting-first-frame' | 'no-rows' | 'request-failed' | 'frame-received';

/** The four ingest states the feed contract can actually support. */
function esaIngestState(frame: EsaFrame | null): EsaIngestState {
  if (!frame) return 'awaiting-first-frame';
  if (frame.channel === OPSSAT_NO_ROWS_CHANNEL) return 'no-rows';
  if (frame.channel === OPSSAT_REQUEST_FAILED_CHANNEL) return 'request-failed';
  return 'frame-received';
}

/** Scoped to the last request — the feed exposes no continuity signal to claim more than that. */
const ESA_INGEST_STATUS: Record<EsaIngestState, string> = {
  'awaiting-first-frame': 'no frame requested yet · backend ingest unconfirmed',
  'no-rows': 'no usable OPS-SAT row · last request returned NODATA (dataset absent or cache empty)',
  'request-failed': 'last backend frame request failed (ERROR) · OPS-SAT ingest unavailable',
  'frame-received': 'last request accepted · corpus telemetry in calibrated physical units',
};

/** Absent dataset reads as a designed state; a failed request reads as a fault; nothing yet is pending. */
function esaStreamTint(state: EsaIngestState, presence: DatasetPresence | null): string {
  if (state === 'frame-received') return 'bg-emerald-500 animate-pulse';
  if (presence?.probed && !presence.opssat) return 'bg-slate-300';
  if (state === 'no-rows' || state === 'request-failed') return 'bg-rose-500';
  return 'bg-amber-500';
}

/** Only a real corpus frame has a sync time worth printing; a sentinel's timestamp is the local clock. */
function esaSyncTimestamp(frame: EsaFrame | null): string {
  return frame && esaIngestState(frame) === 'frame-received' ? frame.timestamp : '—';
}

/** K4-47: name the source and the cause — a rejection handler that records nothing is still a swallow. */
function formatFeedFailure(source: string, cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return `${source} failed: ${detail}`;
}

/** Deduped so a 500 ms / 30 s poller cannot grow the list without bound. */
function appendUniqueDiagnostic(existing: string[], message: string): string[] {
  return existing.includes(message) ? existing : [...existing, message];
}

// Bail-out helpers (poll guard — provenance copy untouched)
const sameEsaFrame = (a: EsaFrame | null | undefined, b: EsaFrame | null | undefined) =>
  a === b || (!!a && !!b && a.channel === b.channel && a.timestamp === b.timestamp && a.value === b.value && a.isAnomaly === b.isAnomaly);
const sameAdbFrame = (a: { channel: string; timestamp: string; value: number } | null | undefined, b: { channel: string; timestamp: string; value: number } | null | undefined) =>
  a === b || (!!a && !!b && a.channel === b.channel && a.timestamp === b.timestamp && a.value === b.value);

interface EsaFrameCardProps { feed: EsaFrame | null; ingest: EsaIngestState; frameCount: number; presence: DatasetPresence | null; isLoading: boolean; syncTs: string; channelLabel: string; channelStateLabel: string; liveFrame: EsaFrame | null; datasetRows?: string; }

const EsaFrameCard = React.memo(function EsaFrameCard({ feed, ingest, frameCount, presence, isLoading, syncTs, channelLabel, channelStateLabel, liveFrame, datasetRows }: EsaFrameCardProps) {
  void isLoading;
  return (
    <div className="space-y-2">
      <span className="font-bold text-slate-900 block text-xs">Live ESA OPS-SAT Telemetry De-commutator Stream (Zenodo DOI: 10.5281/zenodo.12588358)</span>
      <div className="bg-slate-900 p-4 rounded-xl border border-slate-800 font-mono text-[10px] text-emerald-400 space-y-1 overflow-x-auto shadow-inner">
        <div>[ESA-INGEST-STREAM] Sync Timestamp: {syncTs}</div>
        <div>[ESA-INGEST-STREAM] Spacecraft: ESA OPS-SAT (3U CubeSat In-Orbit Anomaly Lab)</div>
        <div>[ESA-INGEST-STREAM] Transducer: Channel {channelLabel} | Engineering Value: {liveFrame ? liveFrame.value.toFixed(6) : '—'}</div>
        <div>[ESA-INGEST-STREAM] Anomaly Label: {liveFrame ? (liveFrame.isAnomaly ? 'ANOMALOUS (1)' : 'Nominal (0)') : '—'}</div>
        {datasetRows && <div>[ESA-INGEST-STREAM] Dataset: {datasetRows}</div>}
        <div>[ESA-INGEST-STREAM] Status: {ESA_INGEST_STATUS[ingest]}{feed ? ` · frames:${frameCount}` : ''}{presence?.probed && !presence.opssat ? ' · dataset absent' : ''}</div>
      </div>
    </div>
  );
});

interface AdbCardProps {
  catalog: EsaAdbCatalog;
  frame: { channel: string; timestamp: string; value: number } | null;
  labels: { totalLabels: number; rows: { ID: string; Channel: string; StartTime: string; EndTime: string }[] } | null;
  taxonomy: EsaAdbTaxonomy | null;
}

const AdbCard = React.memo(function AdbCard({ catalog, frame, labels, taxonomy }: AdbCardProps) {
  // Labels for the channel currently being walked — the ones an operator
  // watching that trace would actually care about.
  const channelLabels = React.useMemo(
    () => (labels && frame ? labels.rows.filter((r) => r.Channel === frame.channel) : []),
    [labels, frame],
  );
  return (
    <div className="space-y-2">
      <span className="font-bold text-slate-900 block text-xs">ESA Anomaly Dataset — Mission 1 Telemetry Stream (Zenodo DOI: 10.5281/zenodo.12528696)</span>
      <div className="grid grid-cols-4 gap-2.5">
        <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-center"><div className="text-[9px] text-slate-500 font-bold">MISSION CHANNELS</div><div className="text-sm font-extrabold text-sky-700">{catalog.totalChannels}</div></div>
        <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-center"><div className="text-[9px] text-slate-500 font-bold">TOTAL SAMPLES</div><div className="text-sm font-extrabold text-indigo-700">{catalog.totalRows.toLocaleString()}</div></div>
        <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-center"><div className="text-[9px] text-slate-500 font-bold">LIVE CHANNEL</div><div className="text-sm font-extrabold text-emerald-700">{frame?.channel || '—'}</div></div>
        <div className="p-2.5 bg-white rounded-lg border border-slate-200 text-center"><div className="text-[9px] text-slate-500 font-bold">ENGINEERING VALUE</div><div className="text-sm font-extrabold text-amber-700">{frame ? frame.value.toPrecision(6) : '—'}</div></div>
      </div>
      <div className="bg-slate-900 p-3 rounded-xl border border-slate-800 font-mono text-[9px] text-emerald-400 space-y-0.5">
        <div>[ESA-ADB-STREAM] Mission 1 (2004) · License: {catalog.license}</div>
        <div>[ESA-ADB-STREAM] Channel {frame?.channel || '—'} @ {frame?.timestamp || '—'} → value {frame ? frame.value : '—'}</div>
        <div className="text-slate-500">Anomalous intervals: labels.csv · Channels stored: datasets/raw/esa_adb/csv/channels/</div>
      </div>
      {/* Ground-truth annotations. Labelled as HISTORY, not training data:
          these record what happened on ESA's spacecraft, not a response an
          operator gave and not a fault injected for a drill. */}
      <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2" data-testid="esa-adb-labels">
        {labels ? (
          <>
            <div className="text-[10px] font-bold text-slate-700">
              GROUND-TRUTH ANOMALY LABELS — {labels.totalLabels.toLocaleString()} intervals (Mission 1)
            </div>
            <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
              Real annotated events from ESA's spacecraft — history, not a rehearsal score.
            </div>
            {frame ? (
              channelLabels.length > 0 ? (
                <ul className="mt-1.5 space-y-0.5">
                  {channelLabels.slice(0, 3).map((r, i) => (
                    <li key={`${r.ID}-${i}`} className="text-[10px] text-amber-800 font-mono">
                      {r.ID} · {r.StartTime.slice(0, 10)} → {r.EndTime.slice(0, 10)}
                    </li>
                  ))}
                  {channelLabels.length > 3 && (
                    <li className="text-[10px] text-slate-500">+{channelLabels.length - 3} more on {frame.channel}</li>
                  )}
                </ul>
              ) : (
                <div className="mt-1 text-[10px] text-slate-500">
                  No annotated intervals on {frame.channel}.
                </div>
              )
            ) : (
              <div className="mt-1 text-[10px] text-slate-500">Waiting for the channel walk to select a channel…</div>
            )}
          </>
        ) : (
          <div className="text-[10px] text-slate-500">Anomaly labels unavailable from the backend.</div>
        )}
      </div>
      {/* THE MODELLING GAP, MEASURED. Until now the adoption guide stated in
          prose that "78% of ESA's anomalies are multivariate subsequences" and
          nothing in the product showed it. Here the ratio is computed from
          anomaly_types.csv, so it cannot drift from the dataset, and it sits
          next to the seven faults an operator can actually rehearse — which is
          the honest answer to "how much of what really went wrong can I drill". */}
      <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2" data-testid="esa-adb-coverage">
        {taxonomy ? (
          <>
            <div className="text-[10px] font-bold text-slate-700">
              WHAT ACTUALLY FAILED vs WHAT YOU CAN REHEARSE
            </div>
            <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
              {taxonomy.totalTypes} published anomaly types ({taxonomy.source}). The twin rehearses{' '}
              <span className="font-bold text-slate-700">{SUPPORTED_FAULT_TYPES.length} single-component faults</span>.
            </div>
            <div className="grid grid-cols-2 gap-1.5 mt-1.5">
              <div className="bg-white rounded border border-slate-200 px-2 py-1">
                <div className="text-[9px] text-slate-500 font-bold">MULTIVARIATE SUBSEQUENCE</div>
                <div className="flex items-baseline gap-1">
                  <span className="text-sm font-extrabold text-rose-700">
                    {coveragePct(taxonomy.shape.multivariateSubsequence, taxonomy.fullyTagged)}%
                  </span>
                  <span className="text-[9px] text-slate-500">
                    ({taxonomy.shape.multivariateSubsequence} of {taxonomy.fullyTagged})
                  </span>
                </div>
              </div>
              <div className="bg-white rounded border border-slate-200 px-2 py-1">
                <div className="text-[9px] text-slate-500 font-bold">UNIVARIATE SUBSEQUENCE</div>
                <div className="flex items-baseline gap-1">
                  <span className="text-sm font-extrabold text-amber-700">
                    {coveragePct(taxonomy.shape.univariateSubsequence, taxonomy.fullyTagged)}%
                  </span>
                  <span className="text-[9px] text-slate-500">
                    ({taxonomy.shape.univariateSubsequence} of {taxonomy.fullyTagged})
                  </span>
                </div>
              </div>
            </div>
            <div className="text-[10px] text-slate-500 leading-snug mt-1.5">
              <span className="text-rose-700 font-bold">The rose share is the gap.</span>{' '}
              Those events span several channels over time; each shipped fault drives one
              component. Stating it here is the point — a rehearsal plan that assumes
              coverage is the expensive mistake.
            </div>
          </>
        ) : (
          <div className="text-[10px] text-slate-500">Anomaly taxonomy unavailable from the backend.</div>
        )}
      </div>
    </div>
  );
});

interface StreamCardsProps { liveStreams: LiveStreamData | null; fleetTles: FleetTle[] | null; }

const StreamCards = React.memo(function StreamCards({ liveStreams, fleetTles }: StreamCardsProps) {
  return (
    <div className="grid grid-cols-5 gap-2.5">
      <div className={`p-2.5 rounded-lg border text-center ${liveStreams?.kp ? 'bg-emerald-50 border-emerald-300' : 'bg-slate-100 border-slate-200'}`}><Activity className={`w-4 h-4 mx-auto ${liveStreams?.kp ? 'text-emerald-600' : 'text-slate-400'}`} /><div className="text-[9px] text-slate-500 font-bold mt-1">GEOMAG Kp</div><div className="text-sm font-extrabold text-sky-800">{liveStreams?.kp?.latest?.kp?.toFixed(2) ?? '—'}</div><div className="text-[8px] text-slate-600">NOAA SWPC</div></div>
      <div className={`p-2.5 rounded-lg border text-center ${liveStreams?.xray ? 'bg-emerald-50 border-emerald-300' : 'bg-slate-100 border-slate-200'}`}><SunMedium className={`w-4 h-4 mx-auto ${liveStreams?.xray ? 'text-emerald-600' : 'text-slate-400'}`} /><div className="text-[9px] text-slate-500 font-bold mt-1">SOLAR X-RAY</div><div className="text-sm font-extrabold text-amber-700">{liveStreams?.xray?.latest?.fluxClass ?? '—'}</div><div className="text-[8px] text-slate-600">GOES-18 1-8Å</div></div>
      <div className={`p-2.5 rounded-lg border text-center ${liveStreams?.solarWind ? 'bg-emerald-50 border-emerald-300' : 'bg-slate-100 border-slate-200'}`}><Wind className={`w-4 h-4 mx-auto ${liveStreams?.solarWind ? 'text-emerald-600' : 'text-slate-400'}`} /><div className="text-[9px] text-slate-500 font-bold mt-1">SOLAR WIND</div><div className="text-sm font-extrabold text-emerald-700">{liveStreams?.solarWind?.latest?.speed?.toFixed(0) ?? '—'} <span className="text-[9px]">km/s</span></div><div className="text-[8px] text-slate-600">NASA WIND RTSW</div></div>
      <div className={`p-2.5 rounded-lg border text-center ${liveStreams?.f107 ? 'bg-emerald-50 border-emerald-300' : 'bg-slate-100 border-slate-200'}`}><Radio className={`w-4 h-4 mx-auto ${liveStreams?.f107 ? 'text-emerald-600' : 'text-slate-400'}`} /><div className="text-[9px] text-slate-500 font-bold mt-1">F10.7 FLUX</div><div className="text-sm font-extrabold text-indigo-700">{liveStreams?.f107?.latest?.flux?.toFixed(0) ?? '—'} <span className="text-[9px]">sfu</span></div><div className="text-[8px] text-slate-600">NOAA SWPC</div></div>
      <div className={`p-2.5 rounded-lg border text-center ${fleetTles ? 'bg-emerald-50 border-emerald-300' : 'bg-slate-100 border-slate-200'}`}><Satellite className={`w-4 h-4 mx-auto ${fleetTles ? 'text-emerald-600' : 'text-slate-400'}`} /><div className="text-[9px] text-slate-500 font-bold mt-1">FLEET TLEs</div><div className="text-sm font-extrabold text-slate-800">{fleetTles?.length ?? '—'}</div><div className="text-[8px] text-slate-600">CelesTrak GP</div></div>
    </div>
  );
});


export const RealDataStreamingModal: React.FC<RealDataStreamingModalProps> = ({
  onClose,
}) => {
  const headingId = useId();
  const [esaFeed, setEsaFeed] = useState<EsaFrame | null>(null);
  const [datasetSummary, setDatasetSummary] = useState<DatasetSummary | null>(null);
  const [telemanomSummary, setTelemanomSummary] = useState<TelemanomSummary | null>(null);
  const [liveStreams, setLiveStreams] = useState<LiveStreamData | null>(null);
  const [fleetTles, setFleetTles] = useState<FleetTle[] | null>(null);
  const [esaFrameCount, setEsaFrameCount] = useState(0);
  const [esaAdbCatalog, setEsaAdbCatalog] = useState<EsaAdbCatalog | null>(null);
  const [esaAdbFrame, setEsaAdbFrame] = useState<{ channel: string; timestamp: string; value: number } | null>(null);
  /**
   * ESA-ADB ground-truth anomaly labels.
   *
   * The whole pipeline for these already existed — `labels.csv` on disk, the
   * `/api/telemetry/esaadb-labels` route (3,589 rows), and a typed
   * `fetchEsaAdbLabels()` client method — and nothing called it. The modal said
   * "Anomalous intervals: labels.csv" without ever showing one. This is the
   * missing last step, not a new capability.
   *
   * These are annotations of what ACTUALLY happened on ESA's spacecraft, not
   * faults injected for training and not a scored operator response. The card
   * says so, so nobody reads this as rehearsal evidence.
   */
  const [esaAdbLabels, setEsaAdbLabels] = useState<{
    totalLabels: number;
    rows: { ID: string; Channel: string; StartTime: string; EndTime: string }[];
  } | null>(null);
  /** Published shape of what actually failed — drives the coverage panel. */
  const [esaAdbTaxonomy, setEsaAdbTaxonomy] = useState<EsaAdbTaxonomy | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // W59: has the FIRST live-stream poll completed (payload or not)? Distinct from
  // `isLoading`, which tracks the corpus-metadata request. Without it the header
  // badge cannot tell "poll still in flight" from "poll came back empty" and had to
  // guess — see the liveHeaderBadge doc comment.
  const [streamPollSettled, setStreamPollSettled] = useState(false);
  // K4-47: feed faults kept per source, never cleared, always rendered — an error that no poll
  // cycle can overwrite and that no render path ignores.
  const [feedDiagnostics, setFeedDiagnostics] = useState<string[]>([]);
  // ENH-09: boot-time dataset presence probe (cached session-wide).
  const [presence, setPresence] = useState<DatasetPresence | null>(null);
  const presenceProbeDone = presence !== null;
  const lastOpssatRef = useRef<EsaFrame | null>(null);
  const lastAdbRef = useRef<{ channel: string; timestamp: string; value: number } | null>(null);

  useEffect(() => {
    let mounted = true;
    // K4-47: `probeDatasetPresence()` resolves `probed:false` instead of rejecting
    // (liveTelemetryService.ts:700-702), so this chain has no reachable rejection today.
    // The handler is still required: it is what keeps the chain honest if the reader ever
    // starts propagating, and it replaces "nothing happens" with a visible fault.
    probeDatasetPresence()
      .then(result => {
        if (mounted) setPresence(result);
      })
      .catch((cause: unknown) => {
        if (!mounted) return;
        setFeedDiagnostics(prev => appendUniqueDiagnostic(prev, formatFeedFailure('Dataset presence probe', cause)));
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    // W59: `mounted` gates every state write below, including diagnostic paths
    // reached from a rejected request after the modal has already closed.
    let mounted = true;
    const recordFault = (source: string) => (cause: unknown) => {
      if (!mounted) return;
      setFeedDiagnostics(prev => appendUniqueDiagnostic(prev, formatFeedFailure(source, cause)));
    };

    // Load dataset metadata on mount. Do not replace missing backend data with hardcoded "verified" figures.
    liveTelemetryService.getCorpusMetadata().then(meta => {
      if (!mounted) return;
      if (meta.esa?.available) {
        setDatasetSummary({ opssat: meta.esa as DatasetSummary['opssat'] });
      }
      if (meta.nasa) {
        setTelemanomSummary(meta.nasa as TelemanomSummary);
      }
      setIsLoading(false);
    }).catch(() => {
      if (!mounted) return;
      setStreamError('Unable to reach the telemetry backend. Start the OrbitDeck session service on port 4000.');
      setIsLoading(false);
    });

    // Load ESA-ADB catalog (76 channels of Mission-1 telemetry)
    liveTelemetryService.fetchEsaAdbCatalog().then(cat => {
      if (!mounted) return;
      if (cat) {
        setEsaAdbCatalog(cat);
        return;
      }
      // K4-47 third site: the reader resolves null for both a non-OK answer and a throw
      // (liveTelemetryService.ts:553-559). Without this the whole ESA-ADB section just
      // disappears — indistinguishable from an environment that has no such section.
      setFeedDiagnostics(prev => appendUniqueDiagnostic(prev,
        'ESA-ADB catalog request returned no catalog · backend answered without data'));
    }).catch(recordFault('ESA-ADB catalog request'));

    // ESA-ADB ground-truth anomaly labels — the pipeline existed end to end and
    // was never called from here. Failure is non-fatal: the channel stream is
    // still useful without the annotations, so this only records a diagnostic.
    liveTelemetryService.fetchEsaAdbLabels().then(labels => {
      if (!mounted) return;
      if (labels) setEsaAdbLabels(labels);
    }).catch(recordFault('ESA-ADB labels request'));

    // ESA-ADB anomaly taxonomy — the published shape of what failed, so the
    // coverage panel states the modelling gap from the dataset and not from a
    // number typed into the component. Non-fatal for the same reason as above.
    liveTelemetryService.fetchEsaAdbTaxonomy().then(taxonomy => {
      if (!mounted) return;
      if (taxonomy) setEsaAdbTaxonomy(taxonomy);
    }).catch(recordFault('ESA-ADB taxonomy request'));

    // Poll unified live streams every 30s (backend already caches from NOAA/CelesTrak)
    const loadStreams = async () => {
      const [streams, tles] = await Promise.all([
        liveTelemetryService.fetchLiveStreams(),
        liveTelemetryService.fetchFleetTles(),
      ]);
      if (!mounted) return;
      // W59: the poll HAS answered — that is the fact the header badge needs, and it
      // is true whether the payload was null or not. Recorded before the branch below
      // so a null payload still counts as "settled" rather than "still connecting".
      setStreamPollSettled(true);
      if (streams) {
        setLiveStreams(streams);
        setStreamError(null);
      } else {
        setStreamError('Live NOAA/CelesTrak stream cache is unavailable. Check the session service stream health endpoint.');
      }
      if (tles) setFleetTles(tles);
    };
    // K4-47 fourth site: `loadStreams()` was fire-and-forget from both the mount call and
    // setInterval, so anything thrown inside the poll body died with the discarded promise.
    const runStreamPoll = () => {
      loadStreams()
        .catch(recordFault('Live stream poll'))
        .finally(() => {
          // W59: a REJECTED poll has also answered. Without this the badge would sit
          // on "Connecting to Backend…" forever after a throwing endpoint — the exact
          // silent-hang shape K4-47 was raised to remove. Recorded in `.finally` so
          // it covers the payload-null path AND the throw path with one statement.
          if (mounted) setStreamPollSettled(true);
        });
    };
    runStreamPoll();
    const streamInterval = setInterval(runStreamPoll, STREAM_POLL_MS);

    // Stream real OPS-SAT frames from backend API at 2 Hz.
    // W59: self-scheduling timeout INSTEAD of setInterval (rationale at OPSSAT_POLL_MS).
    //
    // NOTE there is no separate in-flight boolean here: arming the successor from the
    // promise's own `.finally()` is what serialises the loop. While the reader is
    // pending no timer exists, so a tick cannot fire on top of it. A flag would have
    // been write-only state — removing it and re-running the overlap spec confirmed
    // the specs fail on the setInterval shape and pass without the flag.
    let opssatTimer: ReturnType<typeof setTimeout> | undefined;
    const pollOpssat = () => {
      opssatTimer = setTimeout(() => {
        if (!mounted) return;
        liveTelemetryService.getNextEsaTelemetryFrame()
          .then(frame => {
            if (mounted) {
              if (sameEsaFrame(frame, lastOpssatRef.current)) return;
              lastOpssatRef.current = frame;
              setEsaFeed(frame);
              if (esaIngestState(frame) === 'frame-received') setEsaFrameCount(c => c + 1);
            }
          })
          .catch(cause => {
            // Unreachable under today's contract (the reader hands back an ERROR sentinel rather
            // than rejecting), but a dropped promise is exactly where the next swallowed
            // feed failure would hide.
            recordFault('OPS-SAT frame poll')(cause);
          })
          .finally(() => {
            if (mounted) pollOpssat();
          });
      }, OPSSAT_POLL_MS);
    };
    pollOpssat();

    // Stream ESA-ADB Mission-1 frames (76 channels) alongside OPSSAT — same shape.
    let adbTimer: ReturnType<typeof setTimeout> | undefined;
    const pollAdb = () => {
      adbTimer = setTimeout(() => {
        if (!mounted) return;
        liveTelemetryService.getNextEsaAdbFrame()
          .then(frame => {
            if (mounted && frame && !sameAdbFrame(frame, lastAdbRef.current)) {
              lastAdbRef.current = frame;
              setEsaAdbFrame(frame);
            }
          })
          .catch(cause => {
            recordFault('ESA-ADB frame poll')(cause);
          })
          .finally(() => {
            if (mounted) pollAdb();
          });
      }, ESA_ADB_POLL_MS);
    };
    pollAdb();

    return () => {
      mounted = false;
      clearTimeout(opssatTimer);
      clearTimeout(adbTimer);
      clearInterval(streamInterval);
    };
  }, []);

  const esaIngest = esaIngestState(esaFeed);
  // A sentinel frame is non-null but carries no reading; `liveFrame` is the only value the
  // inspector may present as telemetry.
  const liveFrame = esaIngest === 'frame-received' ? esaFeed : null;
  const esaChannelLabel = esaFeed?.channel ?? '—';
  const esaChannelStateLabel = esaIngest === 'awaiting-first-frame'
    ? (isLoading ? 'Connecting...' : 'No frame received yet')
    : '—';
  // FIFTH INPUT — OPS-SAT cache staleness. The reader stamps `opssatCacheSetAtMs` on every good
  // page landing; this reads that gate so the header can distinguish "OPS-SAT frozen" from
  // "NOAA/CelesTrak stream stale". Same TTL as Kp/X-ray (`CACHED_VALUE_TTL_MS`).
  const esaCacheStale = !liveTelemetryService.opssatCacheIsFresh();
  const liveHeader = liveHeaderBadge(liveStreams, streamError, streamPollSettled, esaCacheStale);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-5xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-emerald-100 border border-emerald-300 rounded-xl text-emerald-700 shadow-sm">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 id={headingId} className="text-sm font-bold text-slate-900">
                  REAL-TIME TELEMETRY FEEDS & PUBLIC ON-ORBIT DATA ASSETS
                </h2>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${
                    liveHeader.tone
                  }`}
                  title={liveHeader.title}
                >
                  {liveHeader.text}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Direct Ingestion: NOAA Space Weather Prediction Center · ESA OPS-SAT Ground Truth · NASA JPL Telemanom
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            aria-label={CLOSE_LABEL}
            title={CLOSE_LABEL}
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 flex-1 overflow-y-auto space-y-4 bg-slate-50/50 text-slate-700">
          {streamError && (
            <div role="alert" className="p-3 bg-amber-50 border border-amber-300 text-amber-900 rounded-lg text-[11px] flex items-start space-x-2">
              <Activity className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div><strong>Data source status:</strong> {streamError}</div>
            </div>
          )}
          {/* K4-47: request-level faults are persistent and per source — a successful 30 s poll
              no longer wipes a probe/catalog failure, and nothing is shown while unseen. */}
          {feedDiagnostics.length > 0 && (
            <div role="alert" className="p-3 bg-rose-50 border border-rose-300 text-rose-900 rounded-lg text-[11px] space-y-1">
              <div className="flex items-center space-x-2">
                <Activity className="w-4 h-4 text-rose-700 shrink-0" />
                <strong>Feed request faults this session:</strong>
              </div>
              <ul className="list-disc pl-5 space-y-0.5">
                {feedDiagnostics.map(message => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </div>
          )}
          {/* ENH-09: designed dataset-absent state — distinct from a backend failure.
              The probe ran (server answered), so this is a known environment:
              show the exact install command instead of a broken table. */}
          {presence?.probed && (!presence.opssat || !presence.telemanom || !presence.esaadb) && (
            <div className="p-3.5 bg-sky-50 border border-sky-300 rounded-xl space-y-2.5">
              <div className="flex items-center space-x-2 text-sky-900 font-bold text-[11px]">
                <HardDriveDownload className="w-4 h-4 text-sky-700" />
                <span>DATASETS NOT INSTALLED — this environment is missing archived telemetry corpora</span>
              </div>
              <p className="text-[10px] text-slate-600">
                {[
                  !presence.opssat ? 'ESA OPS-SAT segments' : null,
                  !presence.telemanom ? 'NASA JPL Telemanom' : null,
                  !presence.esaadb ? 'ESA-ADB Mission 1' : null,
                ].filter(Boolean).join(', ')}{' '}
                will show no data. Install per <span className="font-mono font-bold">docs/installation.md §5</span>:
              </p>
              <pre className="p-2.5 bg-slate-900 text-emerald-300 rounded-lg text-[10px] overflow-x-auto whitespace-pre-wrap">python tools/convert_esaadb.py --download</pre>
              <p className="text-[10px] text-emerald-700 font-bold">
                Live space-weather feeds (NOAA Kp / X-ray / solar wind / F10.7 / CelesTrak TLEs) need no datasets and stay fully live below.
              </p>
            </div>
          )}
          {/* ENH-09: probe couldn't run (server down) — the generic error path stays honest. */}
          {presence && !presence.probed && !isLoading && !streamError && (
            <div role="alert" className="p-3 bg-amber-50 border border-amber-300 text-amber-900 rounded-lg text-[11px] flex items-start space-x-2">
              <Activity className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div><strong>Dataset probe unavailable:</strong> the session service did not answer, so dataset presence is unknown. Start the backend on port 4000.</div>
            </div>
          )}
          {/* Stream Health Status — ENH-09: indicators reflect the presence probe,
              not just backend reachability, so absent datasets read as a designed state. */}
          <div className="grid grid-cols-3 gap-3.5">
            <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-sky-800 font-bold text-[11px] flex items-center space-x-1.5">
                  <Activity className="w-3.5 h-3.5 text-emerald-600" />
                  <span>OPS-SAT Stream</span>
                </span>
                <span className={`w-2 h-2 rounded-full ${esaStreamTint(esaIngest, presence)}`} />
              </div>
              <div className="text-[10px] text-slate-600">
                Frames received: <strong className="text-slate-900">{presence && !presence.opssat ? '— (not installed)' : esaFrameCount}</strong>
              </div>
              <div className="text-[10px] text-slate-600">
                {/* K4-47: 'Connecting...' used to be permanent once metadata resolved and no
                    frame ever arrived; it is now bounded by the mount-time request window. */}
                Channel: <strong className="text-sky-700">{esaFeed?.channel || (presence?.probed && !presence.opssat ? 'dataset absent' : esaChannelStateLabel)}</strong>
              </div>
            </div>

            <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-indigo-800 font-bold text-[11px] flex items-center space-x-1.5">
                  <Database className="w-3.5 h-3.5 text-indigo-600" />
                  <span>NASA Telemanom</span>
                </span>
                <span className={`w-2 h-2 rounded-full ${telemanomSummary ? 'bg-emerald-500 animate-pulse' : presence?.probed ? 'bg-slate-300' : 'bg-amber-500'}`} />
              </div>
              <div className="text-[10px] text-slate-600">
                Channels: <strong className="text-slate-900">{telemanomSummary?.totalChannels ?? (presence?.probed ? '— (not installed)' : '—')}</strong>
              </div>
              <div className="text-[10px] text-slate-600">
                Anomaly sequences: <strong className="text-rose-700">{telemanomSummary?.totalAnomalySequences ?? '—'}</strong>
              </div>
            </div>

            <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-amber-800 font-bold text-[11px] flex items-center space-x-1.5">
                  <SunMedium className="w-3.5 h-3.5 text-amber-500" />
                  <span>NOAA Live (Kp / X-Ray)</span>
                </span>
                <span className={`w-2 h-2 rounded-full ${liveStreams?.kp ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
              </div>
              <div className="text-[10px] text-slate-600">
                Kp Index: <strong className="text-sky-700">{liveStreams?.kp?.latest?.kp?.toFixed(1) ?? '—'}</strong>
                <span className="text-slate-600 ml-1">({liveStreams?.kp?.latest?.timestamp?.slice(11, 16) || '—'}Z)</span>
              </div>
              <div className="text-[10px] text-slate-600">
                X-Ray: <strong className="text-amber-700">{liveStreams?.xray?.latest?.fluxClass ?? '—'}-Class</strong>
                <span className="text-slate-600 ml-1">GOES-18</span>
              </div>
            </div>
          </div>

          {/* All 5 Agency Live Streams Grid */}
          <StreamCards liveStreams={liveStreams} fleetTles={fleetTles} />

          {/* Fleet TLE Registry */}
          {fleetTles && fleetTles.length > 0 && (
            <div className="space-y-2">
              <span className="font-bold text-slate-900 block text-xs">
                Live CelesTrak NORAD Two-Line Element Registry (SGP4-Ready)
              </span>
              <div className="bg-slate-900 p-3.5 rounded-xl border border-slate-800 font-mono text-[9px] text-emerald-400 space-y-1.5 overflow-x-auto shadow-inner">
                {fleetTles.slice(0, 3).map(sat => (
                  <div key={sat.noradId}>
                    <div className="text-sky-300 font-bold">{sat.name} <span className="text-slate-500">(NORAD #{sat.noradId})</span></div>
                    <div>{sat.line1}</div>
                    <div>{sat.line2}</div>
                  </div>
                ))}
                <div className="text-slate-500">Epoch fetched: {fleetTles[0]?.fetchedAt} · {fleetTles.length} satellites tracked</div>
              </div>
            </div>
          )}

          {/* ESA-ADB Mission 1 Live Stream */}
          {esaAdbCatalog ? (
            <AdbCard catalog={esaAdbCatalog} frame={esaAdbFrame} labels={esaAdbLabels} taxonomy={esaAdbTaxonomy} />
          ) : (
            /* NOT-INSTALLED state. Before this, the whole ESA-ADB section was
               `{catalog && <AdbCard/>}` — absent data made it vanish entirely,
               so a visitor could not tell "this product has no real-flight
               replay" from "this install has not loaded the dataset". Those are
               very different messages for a builder evaluating the product, and
               the honest one is the second. The dataset is real and public
               (CC BY 3.0 IGO); what is missing is a local conversion that is
               deliberately gated behind sandboxed unpickling — see
               docs/competitive-research-2026-11-29.md round 17. */
            <div className="space-y-2" data-testid="esa-adb-not-installed">
              <span className="font-bold text-slate-900 block text-xs">
                ESA Anomaly Dataset — Mission 1 Telemetry Stream (Zenodo DOI: 10.5281/zenodo.12528696)
              </span>
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 space-y-1">
                <div className="text-[11px] font-bold text-amber-800">Dataset not installed on this deployment</div>
                <p className="text-[10.5px] leading-snug text-slate-700">
                  This panel replays annotated real flight telemetry from an ESA mission
                  (CC&nbsp;BY&nbsp;3.0&nbsp;IGO, three missions, 11.6&nbsp;GB). Nothing is wrong with it —
                  the archive simply has not been converted on this machine.
                </p>
                <p className="text-[10.5px] leading-snug text-slate-600">
                  The live OPS-SAT, NASA Telemanom, NOAA and CelesTrak feeds above are real and
                  working now. This one is a separate, larger dataset.
                </p>
              </div>
            </div>
          )}

          {/* Live ESA OPS-SAT Frame Inspector */}
          <EsaFrameCard feed={esaFeed} ingest={esaIngest} frameCount={esaFrameCount} presence={presence} isLoading={isLoading} syncTs={esaSyncTimestamp(esaFeed)} channelLabel={esaChannelLabel} channelStateLabel={esaChannelStateLabel} liveFrame={liveFrame} datasetRows={datasetSummary?.opssat ? `${datasetSummary.opssat.totalRows?.toLocaleString() ?? '?'} total rows | License: ${datasetSummary.opssat.license || '—'}` : undefined} />

          {/* Verified Public Datasets Table */}
          <div className="space-y-2">
            <span className="font-bold text-slate-900 block text-xs">
              Verified Public Datasets & Ground Truth Telemetry Corpus
            </span>

            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-slate-100/80 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="p-3">Dataset Name</th>
                    <th className="p-3">Operating Agency</th>
                    <th className="p-3">Ground Truth</th>
                    <th className="p-3">DOI / Reference</th>
                    <th className="p-3">Backend Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="p-3 font-bold text-sky-700">OPS-SAT Segments</td>
                    <td className="p-3 text-slate-800">European Space Agency (ESA)</td>
                    <td className="p-3 text-emerald-700 font-bold">
                      {datasetSummary?.opssat?.totalRows?.toLocaleString() ?? (presence?.probed ? 'Not installed' : 'Unavailable')} segments
                    </td>
                    <td className="p-3 text-slate-500 font-mono">{datasetSummary?.opssat?.doi || '—'}</td>
                    <td className="p-3">
                      <span className={`flex items-center space-x-1 font-bold ${datasetSummary?.opssat ? 'text-emerald-600' : 'text-slate-400'}`}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{datasetSummary?.opssat ? 'BACKEND AVAILABLE' : presence?.probed ? 'NOT INSTALLED' : 'UNAVAILABLE'}</span>
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3 font-bold text-sky-700">NASA JPL Telemanom</td>
                    <td className="p-3 text-slate-800">NASA Jet Propulsion Laboratory</td>
                    <td className="p-3 text-emerald-700 font-bold">
                      {telemanomSummary?.totalAnomalySequences ?? (presence?.probed ? 'Not installed' : 'Unavailable')} labeled sequences
                    </td>
                    <td className="p-3 text-slate-500 font-mono">—</td>
                    <td className="p-3">
                      <span className={`flex items-center space-x-1 font-bold ${telemanomSummary ? 'text-emerald-600' : 'text-slate-400'}`}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{telemanomSummary ? 'BACKEND AVAILABLE' : presence?.probed ? 'NOT INSTALLED' : 'UNAVAILABLE'}</span>
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3 font-bold text-sky-700">NOAA Space Weather</td>
                    <td className="p-3 text-slate-800">NOAA Space Weather Prediction Center</td>
                    <td className="p-3 text-emerald-700 font-bold">Live real-time 1-min cadence</td>
                    <td className="p-3 text-slate-500 font-mono">—</td>
                    <td className="p-3">
                      <span className={`flex items-center space-x-1 font-bold ${liveStreams ? 'text-emerald-600' : 'text-slate-400'}`}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{liveStreams ? 'LIVE' : 'UNAVAILABLE'}</span>
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Dataset Detail Cards */}
          {datasetSummary && (
            <div className="grid grid-cols-2 gap-3.5">
              <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-sm space-y-2">
                <span className="font-bold text-sky-800 block text-xs">ESA OPS-SAT Detail</span>
                <div className="text-[10px] text-slate-600 space-y-1">
                  <div>Source: <strong className="text-slate-900">{datasetSummary.opssat?.source || 'Unavailable'}</strong></div>
                  <div>Total segments: <strong className="text-slate-900">{datasetSummary.opssat?.totalRows?.toLocaleString() ?? 'Unavailable'}</strong></div>
                  <div>License: <strong className="text-emerald-700">{datasetSummary.opssat?.license || '—'}</strong></div>
                  <div>DOI: <strong className="text-slate-500 font-mono">{datasetSummary.opssat?.doi || '—'}</strong></div>
                </div>
              </div>
              {telemanomSummary && (
                <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-sm space-y-2">
                  <span className="font-bold text-indigo-800 block text-xs">NASA Telemanom Detail</span>
                  <div className="text-[10px] text-slate-600 space-y-1">
                    <div>Spacecraft: <strong className="text-slate-900">{telemanomSummary.spacecrafts?.length ? telemanomSummary.spacecrafts.join(', ') : '— (none reported)'}</strong></div>
                    <div>Channels: <strong className="text-slate-900">{telemanomSummary.totalChannels}</strong></div>
                    <div>Anomaly sequences: <strong className="text-rose-700">{telemanomSummary.totalAnomalySequences}</strong></div>
                    <div>License: <strong className="text-emerald-700">—</strong></div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bg-slate-50 px-6 py-3.5 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-500">
          {/* W59: was "Compliant with Creative Commons Attribution 4.0 (CC-BY-4.0) Open Data
              Mandate". No artifact in this repo establishes compliance with any open-data
              mandate, and the licences displayed immediately above are per-dataset fields
              echoed from the backend (they default to a hardcoded 'CC-BY-4.0' when the feed
              omits them, at the OPS-SAT detail card and the dataset-summary line) — so the
              footer asserted a blanket claim over values the code itself is willing to invent.
              Same disposition K4-14 applied to the rulebook badge: state the provenance the
              repo can support instead. The right-hand span's "No Synthetic Interpolation" IS
              supported and is kept. */}
          <span>Dataset licences as reported by the source feeds · see each dataset card for terms</span>
          <div className="flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span className="text-slate-800 font-bold">Live Agency Feeds · No Synthetic Interpolation</span>
          </div>
        </div>
      </div>
    </div>
  );
};
