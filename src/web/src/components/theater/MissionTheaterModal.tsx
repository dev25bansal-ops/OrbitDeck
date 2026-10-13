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

async function fetchJournalPublicKey(): Promise<string | null> {
  const res = await fetch('/.well-known/jwks.json');
  if (!res.ok) return null;
  const data = (await res.json()) as { keys?: Array<{ kty?: string; n?: string; e?: string; alg?: string; use?: string }> };
  const jwk = data.keys?.find((key) => key.alg === 'RS256' && key.use === 'sig');
  if (!jwk?.kty || !jwk.n || !jwk.e) return null;
  return JSON.stringify(JWK_IMPORT(jwk));
}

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

  const load = async () => {
    if (!roomId.trim()) return;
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
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId.trim())}/journal`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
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
      const data = (await res.json()) as RoomJournal;
      // JOURNAL-1: the old code routed on the PRESENCE of `chainHeadSig`:
      //   signed   -> verifySignedJournal(data, key ?? '')
      //   unsigned -> verifyJournalChain(data)   // no key => `return { ok: true }`
      // The gateway signs on EVERY export (server.ts), so a stripped or absent
      // signature silently downgraded the check to chain-only and the badge
      // read "chain verified" — the one thing verifySignedJournal exists to
      // prevent. A missing key is a KEY problem, not a signature verdict.
      const publicKey = await fetchJournalPublicKey();
      const verdict = publicKey
        ? await verifySignedJournal(data, publicKey)
        : await verifyJournalChain(data);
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
      setJournal(data);
      setFrame(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  // Playback: 10 frames/s over the 1 Hz samples (10× scrub speed).
  React.useEffect(() => {
    if (!playing || !journal || journal.mirrors.length === 0) return;
    const id = window.setInterval(() => {
      setFrame((f) => {
        if (f >= journal.mirrors.length - 1) {
          setPlaying(false);
          return f;
        }
        return f + 1;
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [playing, journal]);

  const mirrors = journal?.mirrors ?? [];
  const current = mirrors[Math.min(frame, Math.max(0, mirrors.length - 1))];

  const chartData = React.useMemo(
    () =>
      mirrors.slice(0, frame + 1).map((m) => ({
        t: m.t,
        rw2CurrentAmps: finiteOrGap(m.channels.rw2CurrentAmps ?? null),
        globalHealth: finiteOrGap(m.channels.globalHealth ?? null),
        socPct: finiteOrGap(m.channels.socPct ?? null),
      })),
    [mirrors, frame]
  );

  const eventsUpToNow = React.useMemo(() => {
    if (!current) return [];
    return (journal?.events ?? []).filter((e) => e.ts <= current.wallClockMs);
  }, [journal, current]);

  const fmtEvent = (e: JournalEvent): string => {
    const what = e.faultType ?? e.commandName ?? '';
    return `${new Date(e.ts).toISOString().slice(11, 19)} · ${e.actor} (${e.role}) ${e.kind}${what ? ` ${what}` : ''}`;
  };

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
                    type="range" min={0} max={Math.max(0, mirrors.length - 1)} value={frame}
                    onChange={(e) => { setFrame(Number(e.target.value)); setPlaying(false); }}
                    style={{ flex: 1 }}
                    aria-label="Scrub mission timeline"
                  />
                  <span style={{ fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
                    T+{current ? fmtScrubSec(current.t) : '— s'} ({frame + 1}/{mirrors.length})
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
                      {eventsUpToNow.map((e) => {
                        // Clamp markers to the sampled window: events before the
                        // first sample (e.g. the session-start event, which always
                        // precedes hosting) anchor at the first sample's t; events
                        // after the last sample anchor at the last. Without this,
                        // ReferenceLine x={undefined} silently drops the marker.
                        const nextSample = mirrors.find((m) => m.wallClockMs >= e.ts);
                        const anchorT = nextSample?.t ?? mirrors[mirrors.length - 1]?.t;
                        if (typeof anchorT !== 'number') return null;
                        return (
                          <ReferenceLine
                            key={e.seq}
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
            <fieldset style={{ border: '1px solid rgba(128,128,128,.35)', borderRadius: 8, padding: 10, maxHeight: 180, overflowY: 'auto' }}>
              <legend style={{ fontSize: 12, opacity: 0.8 }}>Event journal ({journal.events.length})</legend>
              {journal.events.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, opacity: 0.7 }}>No events recorded.</p>
              ) : (
                <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.7 }}>
                  {journal.events.map((e) => (
                    <li key={e.seq}>{fmtEvent(e)}</li>
                  ))}
                </ol>
              )}
            </fieldset>
          </>
        )}
        </div>
      </div>
    </div>
  );
};
