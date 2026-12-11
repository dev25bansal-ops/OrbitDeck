/**
 * ADV-02: Mission Theater — synchronized session replay for the room.
 *
 * Fetches the room's hash-chained session journal (events + 1 Hz mirror
 * samples) from the gateway, verifies the chain (evidence property), and
 * scrubs the mirror timeline: channel chart + event markers (injects,
 * uplinks, clears, seat changes) + the raw event log. All seats replay the
 * SAME recording (prefilled from the seat's joined room), which is what
 * makes debriefs synchronized.
 *
 * Journal lifetime: in-memory v1 — a journal survives room teardown in a
 * bounded gateway-side archive (64 rooms, FIFO), and a gateway restart
 * clears both live journals and the archive.
 *
 * D-43: dialog chrome (role="dialog", aria-modal, accessible name, focus
 * trap, Escape) comes from the shared <Modal> primitive that ModalSlot wraps
 * around this component — this file owns its visual overlay root only. A
 * second <Modal> here produced a twin dialog with the same name.
 */
import React from 'react';
import { X } from 'lucide-react';
import '../aar/evidence-report.css';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, ReferenceLine,
} from 'recharts';
import { getRoomScopedApiToken, getJoinedRoomId } from '../../services/socketService';
import { verifyJournalChain, verifySignedJournal, type RoomJournal, type JournalEvent } from '@shared/missionJournal';
import { DialogHeader, DialogShell } from '../layout/ModalChrome';

const JWK_IMPORT = (key: { kty?: string; n?: string; e?: string; alg?: string; use?: string }): JsonWebKey => ({
  ...key,
  ext: true,
});

async function fetchJournalPublicKey(signal?: AbortSignal): Promise<string | null> {
  const res = await fetch('/.well-known/jwks.json', signal ? { signal } : undefined);
  if (!res.ok) return null;
  const data = (await res.json()) as { keys?: Array<{ kty?: string; n?: string; e?: string; alg?: string; use?: string }> };
  const jwk = data.keys?.find((key) => key.alg === 'RS256' && key.use === 'sig');
  if (!jwk?.kty || !jwk.n || !jwk.e) return null;
  return JSON.stringify(JWK_IMPORT(jwk));
}

/** Shared frozen empty arrays — stability for memo deps, no per-render `?? []` allocation. */
const EMPTY_MIRRORS: RoomJournal['mirrors'] = [];
const EMPTY_EVENTS: RoomJournal['events'] = [];

const CHANNELS: Array<{ key: string; label: string; color: string }> = [
  { key: 'rw2CurrentAmps', label: 'RW-2 current (A)', color: 'var(--color-mcc-info)' },
  { key: 'globalHealth', label: 'Global health', color: 'var(--color-mcc-crew)' },
  { key: 'socPct', label: 'SoC (%)', color: 'var(--color-mcc-caution)' },
];

/**
 * W59 (THEATER-3): the CONSEQUENCE of a failed verification, chosen from WHY it failed.
 *
 * The reason string was already branch-aware (W59/JOURNAL-1 taught this panel to
 * distinguish `gateway-key-unavailable` from `bad-signature`), but the sentence wrapped
 * around it was not — every `ok: false` verdict was reported as "this recording is
 * incomplete or has been altered. Do not use as evidence."
 *
 * That is wrong for two of the reasons, and wrong in the worst possible direction. When
 * the gateway's JWKS cannot be fetched and the journal carries a signature,
 * `verifyJournalChain` recomputes the chain, CONFIRMS the head matches, and then fails
 * closed on the signature it cannot check (`gateway-key-unavailable`, per K6-04). Nothing
 * was altered. Yet the panel told the operator this recording had been altered.
 *
 * The shared verifier's own comment names this as the one thing it exists to prevent:
 * "a signature we could not check is NOT a tampered chain. Falling through to the default
 * accused an intact journal of having been altered". So the accusation is confined to the
 * reasons where an intact chain has actually been ruled out (`tampered`, `bad-signature`,
 * `malformed`, `unsigned-head`), and the two "cannot verify HERE" reasons get a
 * consequence that is equally strict — do not use as evidence — without the libel.
 *
 * Both arms refuse the session for evidence use. Only the claim about what happened to
 * the recording differs, and it is now one the verification actually supports.
 */
const UNCHECKABLE_REASONS: ReadonlySet<string> = new Set([
  'gateway-key-unavailable',
  'webcrypto-unavailable',
  // S1-3: a paginated window cannot re-derive the whole-chain head — the chain
  // was not CHECKED, which must never be reported as ALTERED.
  'events-truncated',
]);

const verdictConsequence = (reason: string | null): string =>
  reason && UNCHECKABLE_REASONS.has(reason)
    ? 'the signature could not be checked in this browser context, so the recording is unverified — do not use as evidence.'
    : 'this recording is incomplete or has been altered. Do not use as evidence.';

/**
 * MISSION-COMP audit (check a): a recharts series must hand a NON-FINITE sample an honest
 * gap (null), never a point. `?? null` alone only maps ABSENT (undefined) to a gap — a
 * present NaN in the mirror channels survives it (`NaN ?? null === NaN`) and recharts plots
 * that as a spike. That is the exact NaN→gap contract the mcc wave already pinned on the
 * StripChart (a different component). A finite value passes through unchanged, so a
 * well-formed recording renders identically. (The gateway's own JSON transport sanitizes
 * NaN→null, but this component's contract must hold for ANY source, not only that one.)
 */
const finiteOrGap = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * MISSION-COMP audit (check c): the scrub/tick/tooltip mission-time labels format a sampled
 * `t`, which is unsigned and finite in a well-formed recording. A non-finite or negative `t`
 * must not print the malformed `T+NaN` / `T+-5` a raw `Number(v).toFixed` produces. Same
 * clamp/placeholder policy as the debrief modal's stamp helpers; `digits` because the tick
 * prints whole seconds and the tooltip one decimal.
 */
const fmtTPlusSec = (seconds: number, digits: number): string =>
  Number.isFinite(seconds) ? `T+${Math.max(0, seconds).toFixed(digits)}` : 'T+—';

/**
 * MISSION-COMP audit (check c): the scrub readout's `T+<n> s` stamp. Same unsigned clamp /
 * non-finite placeholder as `fmtTPlusSec`, but already carries the trailing " s".
 */
const fmtScrubSec = (seconds: number): string =>
  Number.isFinite(seconds) ? `${Math.max(0, seconds).toFixed(0)} s` : '— s';

/** P2 (theater): one chart row; the append-only cache below stores these. */
type ChartRow = { t: number; rw2CurrentAmps: number | null; globalHealth: number | null; socPct: number | null };
const toChartRow = (m: RoomJournal['mirrors'][number]): ChartRow => ({
  t: m.t,
  rw2CurrentAmps: finiteOrGap(m.channels.rw2CurrentAmps ?? null),
  globalHealth: finiteOrGap(m.channels.globalHealth ?? null),
  socPct: finiteOrGap(m.channels.socPct ?? null),
});

/** Guard non-finite / out-of-range timestamps — `new Date(NaN).toISOString()` and `|ts| > 8.64e15` throw RangeError. */
const MAX_DATE_MS = 8.64e15;
const fmtEvent = (e: JournalEvent): string => {
  const what = e.faultType ?? e.commandName ?? '';
  let timePart = '--:--:--';
  if (Number.isFinite(e.ts) && Math.abs(e.ts) <= MAX_DATE_MS) {
    try {
      timePart = new Date(e.ts).toISOString().slice(11, 19);
    } catch {
      timePart = '--:--:--';
    }
  }
  return `${timePart} · ${e.actor} (${e.role}) ${e.kind}${what ? ` ${what}` : ''}`;
};

/**
 * P2 (theater): the event journal extracted to React.memo, keyed on
 * `journal.events` identity. During scrub playback `journal` is referentially
 * stable, so the (potentially long) log no longer re-renders every frame tick.
 */
const EventLog = React.memo(function EventLog({ events }: { events: RoomJournal['events'] }) {
  return (
    <section className="evidence-section space-y-3">
      <h3 className="evidence-section-title">Event journal ({events.length})</h3>
      {events.length === 0 ? (
        <p className="evidence-note text-mcc-dim">No events recorded — nothing was logged for this session.</p>
      ) : (
        <div className="max-h-56 overflow-y-auto rounded-lg border border-mcc-line bg-mcc-void" role="region" aria-label="Recorded events" tabIndex={0}>
          <ol className="list-decimal divide-y divide-mcc-line ps-10 text-[13px] leading-relaxed text-mcc-dim marker:text-mcc-faint">
            {events.map((e, i) => (
              // P2: index fallback when the journal entry carries no `seq`.
              <li key={e.seq ?? i} className="px-3 py-2 tabular-nums">{fmtEvent(e)}</li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
});

interface TheaterProps {
  onClose: () => void;
  /** Room id to load (defaults to the room input below). */
  initialRoomId?: string;
}

export const MissionTheaterModal: React.FC<TheaterProps> = ({ onClose, initialRoomId }) => {
  const [roomId, setRoomId] = React.useState(initialRoomId ?? getJoinedRoomId() ?? '');
  const [journal, setJournal] = React.useState<RoomJournal | null>(null);
  const [chainOk, setChainOk] = React.useState<boolean | null>(null);
  const [chainReason, setChainReason] = React.useState<string | null>(null);
  // W59 (THEATER-3): the RAW verifier reason, kept beside the operator-facing `chainReason`
  // prose. The consequence sentence is chosen from THIS, not from the prose, because the
  // prose is a sentence fragment and the verdict classes are a small closed set of machine
  // strings — matching on prose would make the two branch in different places forever.
  const [chainReasonCode, setChainReasonCode] = React.useState<string | null>(null);
  // JOURNAL-1: the gateway's public key could not be fetched, so the signature
  // was NOT checked. Distinct from "signature invalid" — the badge must never
  // read as a pass in this state.
  const [gatewayKeyMissing, setGatewayKeyMissing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [frame, setFrame] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  // P2 (theater): a load token + AbortController so a second LOAD (or unmount)
  // is never clobbered by a slower first fetch resolving late, and no setState
  // lands after unmount.
  const loadSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => {
    loadSeqRef.current += 1;
    abortRef.current?.abort();
  }, []);

  const load = async () => {
    if (!roomId.trim()) return;
    const seq = (loadSeqRef.current += 1);
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const stale = () => ctrl.signal.aborted || loadSeqRef.current !== seq;
    setLoading(true);
    setError(null);
    setJournal(null);
    setChainOk(null);
    setChainReason(null);
    setChainReasonCode(null);
    setGatewayKeyMissing(false);
    setPlaying(false);
    try {
      // Seat-identity token: journal reads are membership-gated on the
      // operatorId this console joined the room with.
      const token = await getRoomScopedApiToken();
      if (stale()) return;
      // S1-3 pagination: the route pages (default 200, max 1000) and a
      // TRUNCATED window cannot re-derive the full-chain head — the verifier
      // would accuse an intact journal. Request the max page and, if the
      // server still reports truncation, present that honestly instead of
      // running a whole-chain check on a window.
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId.trim())}/journal?limit=1000`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const detail = body?.error ?? `Journal fetch failed (HTTP ${res.status})`;
        throw new Error(
          res.status === 403
            ? `${detail} — join this room from the Room console first (journals are readable by the mission's seats only)`
            : detail
        );
      }
      const data = (await res.json()) as RoomJournal & {
        total?: number;
        eventsTruncated?: boolean;
      };
      if (!Array.isArray(data.mirrors) || !Array.isArray(data.events)) {
        throw new Error('Journal payload is malformed: missing mirrors or events arrays.');
      }
      // S1-3: a truncated page is a WINDOW of the journal; the chain head it
      // carries cannot be re-derived from the window, so a whole-chain
      // verdict would be a false "tampered" accusation. Say what is true.
      if (data.eventsTruncated === true) {
        // The banner renders only alongside a loaded journal; store the window
        // so the operator sees the data AND the honest verdict together.
        setJournal(data);
        setChainOk(false);
        setChainReasonCode('events-truncated');
        setChainReason(
          `this view shows the newest ${data.events.length} of ${data.total ?? '?'} events — ` +
          'the chain head cannot be verified from a partial window',
        );
        return;
      }
      // JOURNAL-1: the old code routed on the PRESENCE of `chainHeadSig`:
      //   signed   -> verifySignedJournal(data, key ?? '')
      //   unsigned -> verifyJournalChain(data)   // no key => `return { ok: true }`
      // The gateway signs on EVERY export (server.ts), so a stripped or absent
      // signature silently downgraded the check to chain-only and the badge
      // read "chain verified" — the one thing verifySignedJournal exists to
      // prevent. A missing key is a KEY problem, not a signature verdict.
      const publicKey = await fetchJournalPublicKey(ctrl.signal);
      if (stale()) return;
      const verdict = publicKey
        ? await verifySignedJournal(data, publicKey)
        : await verifyJournalChain(data);
      if (stale()) return;
      if (!publicKey) setGatewayKeyMissing(true);
      setChainOk(verdict.ok);
      setChainReasonCode(verdict.ok ? null : verdict.reason ?? null);
      if (!verdict.ok && verdict.reason) {
        setChainReason(
          verdict.reason === 'webcrypto-unavailable'
            ? 'no secure-context crypto available in this browser context'
            : verdict.reason === 'malformed'
              ? 'journal payload is malformed'
              : verdict.reason === 'bad-signature'
                ? 'the gateway signature is invalid'
                : verdict.reason === 'unsigned-head'
                  ? 'the journal is not gateway-signed'
                  : verdict.reason === 'gateway-key-unavailable'
                    // K6-04: a signature we could not check is NOT a tampered chain.
                    // Falling through to the default accused an intact journal of having
                    // been altered, which is the one thing verifySignedJournal exists to prevent.
                    ? 'the gateway signing key was unavailable, so the signature could not be checked'
                    : 'a sealed entry was altered, dropped, or inserted'
        );
      }
      if (stale()) return;
      setJournal(data);
      setFrame(0);
    } catch (e) {
      // An aborted fetch surfaces as an AbortError — expected on re-load or
      // unmount, never an operator-facing error. Stale loads stay silent too.
      if (stale()) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!stale()) setLoading(false);
    }
  };

  // Playback: 10 frames/s over the 1 Hz samples (10× scrub speed).
  // P2: setPlaying used to run INSIDE the setFrame updater — a side effect
  // during state computation (double-invoked under StrictMode). The timer
  // now only clamps/advances; a separate effect retires playback at the end.
  React.useEffect(() => {
    if (!playing || !journal || journal.mirrors.length === 0) return;
    const last = journal.mirrors.length - 1;
    const id = window.setInterval(() => {
      setFrame((f) => Math.min(f + 1, last));
    }, 100);
    return () => window.clearInterval(id);
  }, [playing, journal]);
  React.useEffect(() => {
    if (playing && journal && journal.mirrors.length > 0 && frame >= journal.mirrors.length - 1) {
      setPlaying(false);
    }
  }, [playing, frame, journal]);

  const mirrors = journal?.mirrors ?? EMPTY_MIRRORS;
  // P2: clamp the scrub position with Number.isFinite — a NaN/absent frame
  // must read as frame 0, never propagate into every derived label.
  const safeFrame = Number.isFinite(frame) ? Math.min(Math.max(0, frame), Math.max(0, mirrors.length - 1)) : 0;
  const current = mirrors[safeFrame];

  // P2: append-only chart cache — a forward-only playhead appends new rows to
  // a useRef array instead of re-slicing + re-mapping the whole prefix each
  // tick (O(n²) over playback). A new journal or a backwards scrub rebuilds.
  const chartCacheRef = React.useRef<{ src: RoomJournal['mirrors']; rows: ChartRow[] } | null>(null);
  const chartData = React.useMemo(() => {
    const want = Math.min(safeFrame + 1, mirrors.length);
    const cache = chartCacheRef.current;
    if (!cache || cache.src !== mirrors || want < cache.rows.length) {
      const rows = mirrors.slice(0, want).map(toChartRow);
      chartCacheRef.current = { src: mirrors, rows };
      return rows;
    }
    for (let i = cache.rows.length; i < want; i += 1) {
      const m = mirrors[i];
      if (!m) break;
      cache.rows.push(toChartRow(m));
    }
    return cache.rows;
  }, [mirrors, safeFrame]);

  // P2: binary-search upper-bound on the event journal, keyed on SEQ — the
  // journal's one true order (a single shared per-room counter, the order
  // the verifier seals). `ts`/`wallClockMs` are hashed payload fields with
  // no monotonicity guarantee: a gateway clock step-back makes later
  // entries carry SMALLER wall times, and a wall-time cut then returns a
  // non-prefix (future-seq events leak in early; already-shown markers
  // vanish while scrubbing forward). `ev.seq <= current.seq` is always a
  // true prefix. seq is monotonic in `journal.events` (verifier-enforced),
  // so the binary search is sound in seq space.
  const eventsUpToNow = React.useMemo(() => {
    const evs = journal?.events ?? EMPTY_EVENTS;
    if (!current) return EMPTY_EVENTS;
    const uptoSeq = current.seq;
    let lo = 0;
    let hi = evs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const ev = evs[mid];
      if (ev && ev.seq <= uptoSeq) lo = mid + 1;
      else hi = mid;
    }
    return lo === evs.length ? evs : evs.slice(0, lo);
  }, [journal, current]);

  // W62 (perf): precomputed O(1) anchor lookup — previously
  // `mirrors.find(...)` ran inside every event's ReferenceLine render, i.e.
  // O(n*m) per draw. Now a single O(n) build + binary search per event,
  // keyed on SEQ (monotonic in `mirrors` by the same shared counter). The
  // old wallClockMs search assumed time-ordered mirrors "by construction" —
  // false under a clock step, which put the marker at the wrong
  // mission-time anchor. Semantics preserved: an event anchors at the
  // mission `t` of the first mirror sampled at/after it (clamped to the
  // first sample before the window, last sample after it).
  const anchorIndex = React.useMemo(() => {
    const arr = mirrors.map((m) => m.seq);
    return (seq: number): number | undefined => {
      let lo = 0;
      let hi = arr.length - 1;
      let found: number | undefined;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid] >= seq) { found = mid; hi = mid - 1; }
        else lo = mid + 1;
      }
      return found !== undefined ? mirrors[found]?.t : mirrors[mirrors.length - 1]?.t;
    };
  }, [mirrors]);

  return (
    <DialogShell size="lg" className="flex max-h-[92dvh] flex-col overflow-hidden">
        <DialogHeader
          paddingX="7"
          title={(
            <div className="min-w-0 space-y-1">
              <p className="evidence-kicker">Room recordings</p>
              <h2 className="evidence-heading">Mission theater</h2>
              <p className="text-sm text-mcc-dim">Replay journaled events and 1 Hz mirror samples from the room gateway.</p>
            </div>
          )}
          actions={(
            <button type="button" onClick={onClose} aria-label="Close mission theater" className="od-icon-button shrink-0">
              <X className="size-5" aria-hidden="true" />
            </button>
          )}
        />
        <div className="evidence-body space-y-5">
          <div className="grid min-w-0 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
            <label className="grid min-w-0 gap-1 font-semibold text-mcc-dim">
              Recorded room ID
            <input
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              // W59 (A11Y-3): the room-id field carried ONLY a `placeholder`. A placeholder is
              // not an accessible name: it is not in the accessibility tree as a name, and a
              // screen reader announces this field as "edit text, blank" — with the one string
              // that WOULD have told an operator what to type hidden from the accessibility
              // tree entirely. This field is the ONLY way to open a recorded session (the
              // LOAD JOURNAL button stays disabled until it is non-empty), so an unnamed field
              // here means an unopenable evidence artifact for a screen-reader or voice-control
              // operator. `aria-label` names it permanently; the placeholder is kept because it
              // is still the better instruction text and labelling does not require removing it.
              aria-label="Room ID to load a recorded session journal for"
              placeholder="Enter a room id"
              className="evidence-field w-full font-mono font-normal"
              />
            </label>
            <button type="button" onClick={load} disabled={loading || !roomId.trim()} className="od-control od-control-primary">
              {loading ? 'Loading…' : 'LOAD JOURNAL'}
            </button>
          </div>

          {error && (
            <p className="evidence-note text-mcc-critical" role="alert">{error}</p>
          )}

          {!journal && !loading && !error && (
            <p className="evidence-note text-mcc-dim" role="note">
              NO DATA — no session journal loaded. Enter a room id and LOAD JOURNAL to replay its recording.
            </p>
          )}

          {journal && chainOk === false && (
            <p className={`evidence-note ${chainReasonCode && UNCHECKABLE_REASONS.has(chainReasonCode) ? 'text-mcc-caution' : 'text-mcc-critical'}`} role="alert">
              {/* W59 (THEATER-3): the consequence sentence is chosen from the reason, so a
                  session that could not be CHECKED is not reported as one that was
                  ALTERED. See `verdictConsequence`. */}
              ⚠ Journal chain verification FAILED ({chainReason ?? 'the sealed chain does not match the published head'}) — {verdictConsequence(chainReasonCode)}
            </p>
          )}

          {journal && (
            <>
              <section className="space-y-3" aria-label="Journal overview">
                {chainOk === true && gatewayKeyMissing && (
                  <p className="evidence-note text-mcc-caution">
                    ⚠ chain intact — gateway signature NOT checked (public key unavailable)
                  </p>
                )}
                {chainOk === true && !gatewayKeyMissing && <p className="evidence-note text-mcc-nominal">✓ chain verified</p>}
                <dl className="evidence-metrics">
                  <div><dt>Room</dt><dd className="evidence-value">{journal.roomId}</dd></div>
                  <div><dt>Scenario</dt><dd className="evidence-value">{journal.scenarioId}</dd></div>
                  <div><dt>Journal events</dt><dd className="evidence-value text-lg">{journal.events.length}</dd></div>
                  <div><dt>Mirror samples</dt><dd className="evidence-value text-lg">{journal.mirrors.length}</dd></div>
                </dl>
              </section>

              {journal.events.length === 0 && mirrors.length === 0 && (
                <p className="evidence-note text-mcc-dim" role="note">
                  NO DATA — this recording contains no events and no mirror samples.
                </p>
              )}

              {mirrors.length === 0 ? (
                <p className="text-mcc-dim">
                  No mirror samples recorded — the room had no HOST PHYSICS session (events below are still the
                  authoritative journal).
                </p>
              ) : (
                <section className="evidence-section space-y-3">
                  <h3 className="evidence-section-title">Replay timeline</h3>
                  {/* ── Scrub bar ───────────────────────────────────────── */}
                  <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
                    <button type="button" onClick={() => setPlaying((p) => !p)} disabled={mirrors.length < 2}
                      className="od-control">
                      {playing ? '⏸ Pause' : '▶ Play'}
                    </button>
                    <input
                      type="range" min={0} max={Math.max(0, mirrors.length - 1)} value={safeFrame}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setFrame(Number.isFinite(v) ? Math.min(Math.max(0, Math.floor(v)), Math.max(0, mirrors.length - 1)) : 0);
                        setPlaying(false);
                      }}
                      className="evidence-range"
                      aria-label="Scrub mission timeline"
                    />
                    <span className="evidence-value col-span-2 text-[13px] text-mcc-dim sm:col-span-1">
                      T+{current ? fmtScrubSec(current.t) : '— s'} ({safeFrame + 1}/{mirrors.length})
                    </span>
                  </div>

                  {/* ── Chart ───────────────────────────────────────────── */}
                  <div className="evidence-plot">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={chartData} margin={{ top: 6, right: 16, bottom: 0, left: 0 }}>
                        <CartesianGrid stroke="var(--color-mcc-line)" strokeDasharray="3 3" />
                        <XAxis dataKey="t" tick={{ fontSize: 12, fill: 'var(--color-mcc-dim)' }} tickFormatter={(v) => fmtTPlusSec(Number(v), 0)} />
                        <YAxis tick={{ fontSize: 12, fill: 'var(--color-mcc-dim)' }} width={44} />
                        <Tooltip contentStyle={{ fontSize: 12 }} labelFormatter={(v) => `${fmtTPlusSec(Number(v), 1)} s`} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        {eventsUpToNow.map((e, i) => {
                          // Clamp markers to the sampled window: events before the
                          // first sample (e.g. the session-start event, which always
                          // precedes hosting) anchor at the first sample's t; events
                          // after the last sample anchor at the last. Without this,
                          // ReferenceLine x={undefined} silently drops the marker.
                          const anchorT = anchorIndex(e.seq);
                          if (typeof anchorT !== 'number') return null;
                          return (
                            <ReferenceLine
                              key={e.seq ?? i}
                              x={anchorT}
                              stroke={e.kind === 'inject' ? 'var(--color-mcc-critical)' : e.kind === 'clear' ? 'var(--color-mcc-nominal)' : e.kind === 'session' ? 'var(--color-mcc-info)' : 'var(--color-mcc-crew)'}
                              strokeDasharray="4 4"
                              label={{ value: e.kind, fontSize: 12, fill: 'var(--color-mcc-faint)', position: 'top' }}
                            />
                          );
                        })}
                        {CHANNELS.map((c) => (
                          <Line key={c.key} type="monotone" dataKey={c.key} name={c.label} dot={false} stroke={c.color} strokeWidth={2} />
                        ))}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </section>
              )}

              {/* ── Event log ───────────────────────────────────────────── */}
              <EventLog events={journal.events} />
            </>
          )}
        </div>
      </DialogShell>
  );
};
