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
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, ReferenceLine,
} from 'recharts';
import { getRoomScopedApiToken, getJoinedRoomId } from '../../services/socketService';
import { verifyJournalChain, verifySignedJournal, type RoomJournal, type JournalEvent } from '@shared/missionJournal';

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
  { key: 'rw2CurrentAmps', label: 'RW-2 current (A)', color: '#8884d8' },
  { key: 'globalHealth', label: 'Global health', color: '#82ca9d' },
  { key: 'socPct', label: 'SoC (%)', color: '#ffc658' },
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
    <fieldset style={{ border: '1px solid rgba(128,128,128,.35)', borderRadius: 8, padding: 10, maxHeight: 180, overflowY: 'auto' }}>
      <legend style={{ fontSize: 12, opacity: 0.8 }}>Event journal ({events.length})</legend>
      {events.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, opacity: 0.7 }}>No events recorded.</p>
      ) : (
        <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.7 }}>
          {events.map((e, i) => (
            // P2: index fallback when the journal entry carries no `seq`.
            <li key={e.seq ?? i}>{fmtEvent(e)}</li>
          ))}
        </ol>
      )}
    </fieldset>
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

  // P2: binary-search upper-bound on the (time-ordered) event journal —
  // count = first event with ts > playhead, then slice once.
  const eventsUpToNow = React.useMemo(() => {
    const evs = journal?.events ?? EMPTY_EVENTS;
    if (!current) return EMPTY_EVENTS;
    const upto = current.wallClockMs;
    let lo = 0;
    let hi = evs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const ev = evs[mid];
      if (ev && ev.ts <= upto) lo = mid + 1;
      else hi = mid;
    }
    return lo === evs.length ? evs : evs.slice(0, lo);
  }, [journal, current]);

  // W62 (perf): precomputed O(1) anchor lookup — previously `mirrors.find(m => m.wallClockMs >= e.ts)`
  // ran inside every event's ReferenceLine render, i.e. O(n*m) per draw. Now a single
  // O(n) build + binary search per event. `mirrors` is time-ordered by construction.
  const anchorIndex = React.useMemo(() => {
    const arr = mirrors.map((m) => m.wallClockMs);
    return (ts: number): number | undefined => {
      let lo = 0;
      let hi = arr.length - 1;
      let found: number | undefined;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid] >= ts) { found = mid; hi = mid - 1; }
        else lo = mid + 1;
      }
      return found !== undefined ? mirrors[found]?.t : mirrors[mirrors.length - 1]?.t;
    };
  }, [mirrors]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-[880px] w-full max-h-[88vh] overflow-y-auto shadow-2xl">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 860, padding: '0 16px 16px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, opacity: 0.8 }}>
            The room's recorded session: journaled mutations + 1 Hz mirror samples, hash-chained for evidence.
          </span>
          <button type="button" onClick={onClose} aria-label="Close mission theater"
            style={{ border: '1px solid rgba(128,128,128,.4)', borderRadius: 6, padding: '2px 10px', fontSize: 12 }}>
            Close ✕
          </button>
        </div>

        {/* ── Load ──────────────────────────────────────────────────────── */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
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
            placeholder="room id (e.g. room-demo-1)"
            style={{ flex: '1 1 220px', padding: '6px 10px', borderRadius: 6, border: '1px solid rgba(128,128,128,.4)' }}
          />
          <button type="button" onClick={load} disabled={loading || !roomId.trim()} style={{ padding: '6px 16px', fontWeight: 600 }}>
            {loading ? 'Loading…' : 'LOAD JOURNAL'}
          </button>
        </div>

        {error && (
          <p style={{ margin: 0, color: '#b91c1c', fontSize: 13 }} role="alert">{error}</p>
        )}

        {!journal && !loading && !error && (
          <p style={{ margin: 0, fontSize: 13, opacity: 0.7 }} role="note">
            NO DATA — no session journal loaded. Enter a room id and LOAD JOURNAL to replay its recording.
          </p>
        )}

        {journal && chainOk === false && (
          <p style={{ margin: 0, color: '#b91c1c', fontSize: 13, fontWeight: 600 }} role="alert">
            {/* W59 (THEATER-3): the consequence sentence is chosen from the reason, so a
                session that could not be CHECKED is not reported as one that was
                ALTERED. See `verdictConsequence`. */}
            ⚠ Journal chain verification FAILED ({chainReason ?? 'the sealed chain does not match the published head'}) — {verdictConsequence(chainReasonCode)}
          </p>
        )}

        {journal && (
          <>
            <div style={{ display: 'flex', gap: 16, fontSize: 13, flexWrap: 'wrap' }}>
              <span>Room <strong>{journal.roomId}</strong></span>
              <span>Scenario <strong>{journal.scenarioId}</strong></span>
              <span>{journal.events.length} events · {journal.mirrors.length} samples</span>
              {chainOk === true && gatewayKeyMissing && (
                <span style={{ color: '#b45309', fontWeight: 600 }}>
                  ⚠ chain intact — gateway signature NOT checked (public key unavailable)
                </span>
              )}
              {chainOk === true && !gatewayKeyMissing && <span style={{ color: '#15803d', fontWeight: 600 }}>✓ chain verified</span>}
            </div>

            {journal.events.length === 0 && mirrors.length === 0 && (
              <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }} role="note">
                NO DATA — this recording contains no events and no mirror samples.
              </p>
            )}

            {mirrors.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>
                No mirror samples recorded — the room had no HOST PHYSICS session (events below are still the
                authoritative journal).
              </p>
            ) : (
              <>
                {/* ── Scrub bar ───────────────────────────────────────── */}
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <button type="button" onClick={() => setPlaying((p) => !p)} disabled={mirrors.length < 2}
                    style={{ padding: '4px 12px' }}>
                    {playing ? '⏸ Pause' : '▶ Play'}
                  </button>
                  <input
                    type="range" min={0} max={Math.max(0, mirrors.length - 1)} value={safeFrame}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setFrame(Number.isFinite(v) ? Math.min(Math.max(0, Math.floor(v)), Math.max(0, mirrors.length - 1)) : 0);
                      setPlaying(false);
                    }}
                    style={{ flex: 1 }}
                    aria-label="Scrub mission timeline"
                  />
                  <span style={{ fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
                    T+{current ? fmtScrubSec(current.t) : '— s'} ({safeFrame + 1}/{mirrors.length})
                  </span>
                </div>

                {/* ── Chart ───────────────────────────────────────────── */}
                <div style={{ height: 240 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData} margin={{ top: 6, right: 16, bottom: 0, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                      <XAxis dataKey="t" tick={{ fontSize: 11 }} tickFormatter={(v) => fmtTPlusSec(Number(v), 0)} />
                      <YAxis tick={{ fontSize: 11 }} width={44} />
                      <Tooltip contentStyle={{ fontSize: 12 }} labelFormatter={(v) => `${fmtTPlusSec(Number(v), 1)} s`} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      {eventsUpToNow.map((e, i) => {
                        // Clamp markers to the sampled window: events before the
                        // first sample (e.g. the session-start event, which always
                        // precedes hosting) anchor at the first sample's t; events
                        // after the last sample anchor at the last. Without this,
                        // ReferenceLine x={undefined} silently drops the marker.
                        const anchorT = anchorIndex(e.ts);
                        if (typeof anchorT !== 'number') return null;
                        return (
                          <ReferenceLine
                            key={e.seq ?? i}
                            x={anchorT}
                            stroke={e.kind === 'inject' ? '#dc2626' : e.kind === 'clear' ? '#16a34a' : e.kind === 'session' ? '#0ea5e9' : '#7c3aed'}
                            strokeDasharray="4 4"
                            label={{ value: e.kind, fontSize: 10, position: 'top' }}
                          />
                        );
                      })}
                      {CHANNELS.map((c) => (
                        <Line key={c.key} type="monotone" dataKey={c.key} name={c.label} dot={false} stroke={c.color} strokeWidth={2} />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </>
            )}

            {/* ── Event log ───────────────────────────────────────────── */}
            <EventLog events={journal.events} />
          </>
        )}
        </div>
      </div>
    </div>
  );
};
