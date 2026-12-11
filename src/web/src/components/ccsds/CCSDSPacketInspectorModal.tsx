import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { SatelliteState } from '../../types/satellite';
import {
  Terminal, Filter, CheckCircle2, AlertTriangle, X
} from 'lucide-react';
import { ErrorBoundary } from '../ErrorBoundary';
import { ModalErrorPanel, DialogShell } from '../layout/ModalChrome';
// NEW-CCS-1: the RW-2 fault gate is the single exported predicate (K1-15,
// saraswatiToolUseService.ts:118). Imported here rather than re-stated: the local
// 2-clause copy dropped `frictionCoeff > 0.03` and so under-flagged ADCS anomalies.
import { isRw2Fault } from '../../services/saraswatiToolUseService';
// W60 (CCS-THRESH): the engineering-values panel's red/green verdicts and the EPS arm of
// the anomaly gate used to carry PRIVATE copies of thresholds the twin classifies with.
// All of them are read here instead, so the panel cannot disagree with the fault model it
// is reporting on. See the block comment at the RW-2 Current Draw row for what had drifted.
import { ADCS_FAULT_TRIP_CURRENT_AMPS, isFodBatteryWarning } from '@shared/fodThresholds';
import { THRESHOLDS } from '../../sim/physicsEngine';
// W59: the two pure CCSDS frame rules (CRC-16-CCITT, the §4.2.2 per-APID
// sequence counter) moved to the sibling `ccsdsFrameRules.ts` so this module
// exports only its component. They were also re-exported here at first, which
// re-triggers `react(only-export-components)` rather than silencing it — the
// two suites now import them from their real home.
import { crc16Ccitt, formatApid, nextSequenceCount, PACKET_CONSTRAINT_LABEL, PAYLOAD_ILLUSTRATIVE_NOTE, UNSUPPORTED_SCOPE_NOTE } from './ccsdsFrameRules';
// G2: the APID map comes from the active profile's `packets:` block when one
// is declared; otherwise the bundled `DEFAULT_PACKET_TABLE` below is used
// byte-identically (absence of a profile IS the default, D3 pattern).
import {
  getActivePacketTable,
  getProfileRevision,
  subscribeProfileChanged,
} from '../../data/channelResolver';
import type { ProfilePacketApid, ProfilePacketTable } from '../../data/spacecraftProfile';
// G2 residual (drift): the generated user-data octet count is DEFINED in
// spacecraftProfile.ts alongside the ancillaryOctets validator bound — this
// modal imports that one constant and never restates the literal, so the
// bound and the frames cannot drift apart.
import { GENERATED_USER_DATA_OCTETS } from '../../data/spacecraftProfile';

// An unreadable telemetry value is not a zero and must not be rendered or styled as healthy.
const formatFinite = (value: number | null | undefined, digits: number): string =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—';

const isFiniteDisplayValue = (value: unknown): boolean =>
  typeof value === 'string' && value !== '—' && Number.isFinite(Number(value));

// Hoisted (module-scope) — previously rebuilt inside every 400 ms tick.
//
// G2: the former hardcoded 7-entry `APIDS` const is now the bundled
// `DEFAULT_PACKET_TABLE`, typed as a `ProfilePacketTable` and gaining the
// `type`/`secondaryHeader` fields every entry carries. All seven are
// telemetry with a 6-octet time-code secondary header — exactly today's
// emission — so with no profile `packets:` block the fallback is
// byte-identical. `sub` is the inspector-local telemetry-verdict arm (which
// twin signal, if any, backs the anomaly gate); it is NOT part of the
// profile schema.
const DEFAULT_PACKET_TABLE: ProfilePacketTable = {
  apids: [
    { name: 'ADCS_ATTITUDE_ESTIMATION', apid: '0x101', apidValue: 0x101, type: 'telemetry', secondaryHeader: 'timecode' },
    { name: 'ADCS_WHEEL_TELEMETRY', apid: '0x102', apidValue: 0x102, type: 'telemetry', secondaryHeader: 'timecode' },
    { name: 'EPS_BUS_VOLTAGE_CURRENT', apid: '0x201', apidValue: 0x201, type: 'telemetry', secondaryHeader: 'timecode' },
    { name: 'EPS_BATTERY_CELL_MATRIX', apid: '0x202', apidValue: 0x202, type: 'telemetry', secondaryHeader: 'timecode' },
    { name: 'THERMAL_NODAL_STATUS', apid: '0x301', apidValue: 0x301, type: 'telemetry', secondaryHeader: 'timecode' },
    { name: 'RF_DOWNLINK_BER_SNR', apid: '0x401', apidValue: 0x401, type: 'telemetry', secondaryHeader: 'timecode' },
    { name: 'PROPULSION_PRESSURE_RCS', apid: '0x501', apidValue: 0x501, type: 'telemetry', secondaryHeader: 'timecode' },
  ],
};

/**
 * The inspector-local verdict arm for a BUNDLED packet entry. Identity, not
 * name: only the actual `DEFAULT_PACKET_TABLE` entry objects borrow a twin
 * gate. A profile-declared entry is a different object even when it reuses a
 * bundled name/APID, so it matches no arm and is honestly unverified
 * (`hasAnomaly === null`, subsystem PAYLOAD) rather than borrowing another
 * packet's gate. The `Map`/`Set` pair is also prototype-safe: a profile
 * packet named `constructor` or `__proto__` cannot resolve through
 * `Object.prototype` to a non-arm value (the pre-fix plain-object lookup
 * returned the `Object` constructor / prototype object for such names,
 * which then crashed the detail panel as an invalid React child).
 */
const BUNDLED_PACKET_VERDICT_ARM: ReadonlyMap<string, 'ADCS' | 'EPS' | 'THERMAL' | 'COMMS' | 'PROP'> = new Map([
  ['ADCS_ATTITUDE_ESTIMATION', 'ADCS'],
  ['ADCS_WHEEL_TELEMETRY', 'ADCS'],
  ['EPS_BUS_VOLTAGE_CURRENT', 'EPS'],
  ['EPS_BATTERY_CELL_MATRIX', 'EPS'],
  ['THERMAL_NODAL_STATUS', 'THERMAL'],
  ['RF_DOWNLINK_BER_SNR', 'COMMS'],
  ['PROPULSION_PRESSURE_RCS', 'PROP'],
]);

const BUNDLED_PACKET_ENTRIES: ReadonlySet<ProfilePacketApid> = new Set(DEFAULT_PACKET_TABLE.apids);

/** Verdict arm for a resolved entry; non-bundled (profile-declared) entries are unverified. */
const verdictArmFor = (entry: ProfilePacketApid): 'ADCS' | 'EPS' | 'THERMAL' | 'COMMS' | 'PAYLOAD' | 'PROP' =>
  BUNDLED_PACKET_ENTRIES.has(entry) ? (BUNDLED_PACKET_VERDICT_ARM.get(entry.name) ?? 'PAYLOAD') : 'PAYLOAD';

/**
 * Ingest cadence: one generated packet per tick (see the interval below).
 * GENERATED_USER_DATA_OCTETS is imported from spacecraftProfile.ts — the
 * single definition the ancillaryOctets validator bound also reads.
 */
const INGEST_TICK_MS = 400;

/**
 * Secondary-header octet count for a resolved entry, per policy (timecode 6
 * and/or `ancillaryOctets`). THE one expression of this arithmetic: the tick
 * generator's secHdrLen derives from it alone.
 */
const secondaryHeaderOctetsForEntry = (entry: ProfilePacketApid): number =>
  (entry.secondaryHeader === 'timecode' || entry.secondaryHeader === 'both' ? 6 : 0) +
  (entry.secondaryHeader === 'ancillary' || entry.secondaryHeader === 'both' ? (entry.ancillaryOctets ?? 0) : 0);

const packBcd = (value: number): number => {
  if (!Number.isInteger(value) || value < 0 || value > 99) {
    throw new Error(`CCSDS time code: ${value} does not fit two packed BCD digits`);
  }
  return ((Math.floor(value / 10) << 4) | (value % 10)) & 0xFF;
};

type PacketState = Pick<SatelliteState, 'attitude' | 'battery' | 'propulsion'>;
type PacketWheel = { currentDrawAmps?: number; temperatureC?: number } | undefined;
type ParsedValues = Record<string, string>;

const buildParsedValues = (state: PacketState, rw2: PacketWheel): ParsedValues => ({
  subsystem: '',
  rollRate: formatFinite(state.attitude.ratesDegS[0], 4),
  pitchRate: formatFinite(state.attitude.ratesDegS[1], 4),
  busVoltageV: formatFinite(state.battery.busVoltageV, 2),
  rw2CurrentA: formatFinite(rw2?.currentDrawAmps, 3),
  rw2TempC: formatFinite(rw2?.temperatureC, 1),
  batterySocPct: formatFinite(state.battery.stateOfChargePct, 1),
  tankPressureBar: formatFinite(state.propulsion.tankPressureBar, 1),
});

interface PacketRowProps {
  pkt: CCSDSPacket;
  isSelected: boolean;
  onSelect: (pkt: CCSDSPacket) => void;
  /** Roving tabindex: only the selected row is a Tab stop; arrows move selection. */
  tabIndex: number;
  onMove: (index: number) => void;
  index: number;
}

const PacketRow = React.memo(({ pkt, isSelected, onSelect, tabIndex, onMove, index }: PacketRowProps) => (
  <tr key={pkt.packetId} tabIndex={tabIndex} data-packet-id={pkt.packetId} aria-label={`Inspect packet ${pkt.apidName}, APID ${formatApid(pkt.apid)}, sequence ${pkt.sequenceCount}${pkt.hasAnomaly ? ', anomaly' : ''}${pkt.crcPassed ? '' : ', CRC failed'}${isSelected ? ', selected' : ''}`}
    onClick={() => onSelect(pkt)}
    onKeyDown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(pkt); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); onMove(index + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); onMove(index - 1); }
    }}
    className={`cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent ${isSelected ? 'bg-mcc-info/15 text-mcc-text' : 'text-mcc-dim hover:bg-mcc-panel2'}`}>
    <td className={`border-l-2 px-2 py-2.5 font-mono tabular-nums whitespace-nowrap text-mcc-text ${isSelected ? 'border-mcc-info' : 'border-transparent'}`}>{pkt.timestamp}</td>
    <td className="px-2 py-2.5 font-mono tabular-nums text-mcc-text whitespace-nowrap">{formatApid(pkt.apid)}</td>
    <td className="px-2 py-2.5 [overflow-wrap:anywhere] font-mono text-xs text-mcc-dim">{pkt.apidName}</td>
    <td className="px-2 py-2.5 font-mono tabular-nums whitespace-nowrap">#{pkt.sequenceCount}</td>
    <td className="px-2 py-2.5 whitespace-nowrap">
      {!pkt.crcPassed ? (<span className="text-mcc-critical flex items-center gap-1 font-semibold"><AlertTriangle className="size-3.5" aria-hidden="true" /><span>CRC FAIL</span></span>)
        : pkt.hasAnomaly === null ? (<span className="text-mcc-caution font-semibold">UNVERIFIED</span>)
        : pkt.hasAnomaly ? (<span className="text-mcc-critical flex items-center gap-1 font-semibold"><AlertTriangle className="size-3.5" aria-hidden="true" /><span>ANOMALY</span></span>)
        : (<span className="text-mcc-nominal flex items-center gap-1 font-semibold"><CheckCircle2 className="size-3.5" aria-hidden="true" /><span>VALID</span></span>)}
    </td>
  </tr>
));

interface CCSDSPacket {
  packetId: string;
  timestamp: string;
  apid: number;
  apidName: string;
  subsystem: 'ADCS' | 'EPS' | 'THERMAL' | 'COMMS' | 'PAYLOAD' | 'PROP';
  /** G2: packet type bit of the resolved table entry (telemetry 0 / telecommand 1). */
  packetType: 'telemetry' | 'telecommand';
  /** G2: secondary-header policy of the resolved table entry. */
  secondaryHeader: ProfilePacketApid['secondaryHeader'];
  sequenceCount: number;
  packetLength: number;
  hexDump: string;
  parsedValues: Record<string, any>;
  /** null means this synthetic packet has no matching telemetry verdict. */
  hasAnomaly: boolean | null;
  telemetryVerified: boolean;
  crcHex: string;
  crcPassed: boolean;
}

interface CCSDSPacketInspectorModalProps {
  state: SatelliteState;
  onClose: () => void;
}

export const CCSDSPacketInspectorModal: React.FC<CCSDSPacketInspectorModalProps> = ({
  state,
  onClose,
}) => {
  const [selectedApid, setSelectedApid] = useState<number | 'ALL'>('ALL');
  const [packets, setPackets] = useState<CCSDSPacket[]>([]);
  const [activePacket, setActivePacket] = useState<CCSDSPacket | null>(null);
  const [isPaused, setIsPaused] = useState<boolean>(false);

  // FEAT-13: per-APID sequence counters (monotonic, wraps at 16384 per CCSDS 14-bit field).
  // Module lifetime of the modal generation run — survives pause/resume, resets on remount.
  const seqCountersRef = useRef<Map<number, number>>(new Map());
  const pktCounterRef = useRef(0);
  const lastFrameRef = useRef<string>('');
  // frameNonce is bumped on every accepted (non-duplicate) tick — see the
  // setFrameNonce call where the frameKey duplicate check gates it — but the
  // counter itself is never read anywhere in this component (no dependency,
  // render, or effect consumes it). Retained as-is; removing dead state is a
  // code change, out of scope for a comment pass.
  const [frameNonce, setFrameNonce] = useState(0);

  // C-2 fix: interval must not depend on `state` — parent re-renders 10Hz (fresh identity),
  // which tore down the 400ms interval before it ever fired → packet table stayed empty.
  // Read live values through a ref; recreate only on isPaused.
  // BUG-01: the ref is written in useLayoutEffect (never during render) so a
  // concurrent re-render cannot commit a torn snapshot into the interval below.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });

  // G2: subscribe to profile changes so the packet table (and its filter
  // options) follow a mid-session profile swap. The resolved table is read
  // through a ref inside the tick too, so the interval never depends on it
  // (same C-2 discipline as `stateRef` above). The revision is captured
  // (not discarded) so the reconcile effect below can key on it.
  const profileRevision = useSyncExternalStore(subscribeProfileChanged, getProfileRevision);
  const packetTableRef = useRef<ProfilePacketTable>(getActivePacketTable() ?? DEFAULT_PACKET_TABLE);
  useLayoutEffect(() => {
    packetTableRef.current = getActivePacketTable() ?? DEFAULT_PACKET_TABLE;
  });

  // Generates synthetic CCSDS Space Packet Protocol (SPP) frames from selected live-state fields.
  useEffect(() => {
    if (isPaused) return;

    const interval = setInterval(() => {
      const now = new Date();
      const timeStr = now.toISOString().slice(11, 23);
      const state = stateRef.current;

      const resolvedTable = packetTableRef.current;
      const chosen = resolvedTable.apids[Math.floor(Math.random() * resolvedTable.apids.length)];
      const sub = verdictArmFor(chosen);
      const rw2 = state.reactionWheels.find(w => w.id === 2);
      const cell2 = state.battery.cells.find((c) => c.id === 2);
      const telemetryVerified = sub === 'ADCS'
        ? Boolean(rw2) &&
          [
            state.attitude.ratesDegS[0], state.attitude.ratesDegS[1],
            rw2?.currentDrawAmps, rw2?.temperatureC,
          ].every((value) => typeof value === 'number' && Number.isFinite(value))
        : sub === 'EPS'
          ? cell2 !== undefined &&
            [state.battery.busVoltageV, cell2.temperatureC, state.battery.stateOfChargePct]
              .every((value) => typeof value === 'number' && Number.isFinite(value))
          : false;
      const hasAnomaly = !telemetryVerified
        ? null
        : sub === 'ADCS'
          ? isRw2Fault(rw2)
          : sub === 'EPS'
            ? isFodBatteryWarning(cell2!.temperatureC)
            : null;

      // Construct CCSDS primary header (6 bytes) + secondary header (policy-driven, G2) + payload — I15: real framing
      const version = 0; // 3 bits
      const typeBit = chosen.type === 'telecommand' ? 1 : 0; // G2: type bit from the resolved entry
      const hasTimecode = chosen.secondaryHeader === 'timecode' || chosen.secondaryHeader === 'both';
      const hasAncillary = chosen.secondaryHeader === 'ancillary' || chosen.secondaryHeader === 'both';
      const secHdrFlag = chosen.secondaryHeader === 'none' ? 0 : 1; // G2: policy-driven secondary-header flag
      const apid = chosen.apidValue & 0x7FF; // 11 bits
      const packetIdField = ((version & 0x7) << 13) | ((typeBit & 0x1) << 12) | ((secHdrFlag & 0x1) << 11) | apid;
      const seqFlags = 3; // 3 = unsegmented
      const seqCount = nextSequenceCount(seqCountersRef.current, chosen.apidValue); // FEAT-13: monotonic per-APID counter (was Math.random)
      const seqField = ((seqFlags & 0x3) << 14) | seqCount;
      // W59 (CCS-LEN): CCSDS 133.0-B-2 §4.1.4 defines the Packet Data Length field as the
      // number of octets in the packet DATA field, minus one — and for a TM frame that
      // field is the SECONDARY header plus the user data, and nothing else. The primary header
      // (6) is explicitly excluded, and so is the frame CRC (2), which in TM sits outside the
      // Space Packet. The old expression added both:
      //
      //   const pktLen = 6 + userDataLen + 2 - 1;   // 21 — commented "21 octets including 2-octet PECF"
      //
      // So every frame DECLARED 22 octets while carrying 28: the field was 6 too high and the
      // comment restated the wrong number back to the reader. A decoder honouring the field
      // truncates a 28-octet frame at 22, losing the tail of the user data — and it does so
      // silently, on the modal whose entire job is showing a correct binary frame. The
      // inspector's own "Packet Length: N Bytes" column was also the TOTAL frame size, so the
      // two numbers on screen contradicted each other.
      //
      // Correct value: (secondary header 6 + user data) - 1 = 19.
      // G2: the secondary-header length is now policy-driven per entry —
      // `(timecode ? 6 : 0) + (ancillary ? ancillaryOctets : 0)`. For the
      // bundled default (timecode, no ancillary) this is still exactly 6,
      // so `pktLen` stays 19 and the fallback frame stays 28 octets.
      const userDataLen = GENERATED_USER_DATA_OCTETS;
      const secHdrLen = secondaryHeaderOctetsForEntry(chosen);
      const crcLen = 2;
      const pktLen = secHdrLen + userDataLen - 1;
      // The octets actually emitted, so the declared field and the rendered "Packet Length"
      // column are derived from ONE expression and cannot disagree again.
      const frameLen = 6 + secHdrLen + userDataLen + crcLen; // 28 octets on the wire
      const headerBytes = [
        (packetIdField >> 8) & 0xFF, packetIdField & 0xFF,
        (seqField >> 8) & 0xFF, seqField & 0xFF,
        (pktLen >> 8) & 0xFF, pktLen & 0xFF,
      ];
      // W59 (CCS-TIME): the secondary-header time code is packed as CCSDS 133.0-B-2 §4.2.2
      // defines it — each field a packed BCD byte, most significant byte first. The
      // previous code wrote the raw `Date` component values instead:
      //
      //   (now.getHours() & 0xFF), (now.getMinutes() & 0xFF), (now.getSeconds() & 0xFF)
      //
      // so 14:23:58.789 packed to `0e 17 3a 03 15 00`: 23 became 0x17 (23 decimal, not the
      // nibbles 2:3 that BCD requires), and 58 became 0x3a, whose upper nibble collides with
      // the low nibble. Two operator-visible faults follow:
      //   - the hex dump — the entire surface this modal exists to show — cannot be
      //     decoded back to a time by any CCSDS decoder, or by a human reading the bytes;
      //   - because the true BCD value of the same field always occupies one octet, the frame
      //     a decoder builds from these bytes desynchronises from the real wall clock, so the
      //     displayed timestamps and the frame bytes cannot both be right.
      //
      // `packBcd` is fail-closed: it throws on a value that cannot be two packed BCD
      // digits rather than emitting a malformed frame for the CRC to bless. Every field
      // here is provably in range (hours ≤ 23, minutes/seconds ≤ 59, ms ≤ 999), so a throw would be a
      // genuine invariant break, not a data condition.
      // Match the UTC timestamp shown in the packet table, regardless of browser zone.
      // G2: the time code is emitted only when the entry's policy carries one
      // (timecode|both); `none`/`ancillary` entries emit no time octets. The
      // ancillary octets (when the policy carries them) follow the time code
      // as illustrative filler — no layout machinery, same honesty as the
      // user-data filler below.
      const timeBytes: number[] = hasTimecode
        ? [
            packBcd(now.getUTCHours()),
            packBcd(now.getUTCMinutes()),
            packBcd(now.getUTCSeconds()),
            (now.getMilliseconds() >> 8) & 0xFF,
            now.getMilliseconds() & 0xFF,
            0x00,
          ]
        : [];
      const ancillaryBytes: number[] = [];
      if (hasAncillary) {
        for (let i = 0; i < (chosen.ancillaryOctets ?? 0); i++) {
          ancillaryBytes.push(Math.floor(Math.random() * 256));
        }
      }
      // G1 (payload honesty): the user-data octets below are random filler and the
      // engineering values are read separately from twin state — decoded hex will
      // NOT yield the displayed values. That is stated in-product
      // (PAYLOAD_ILLUSTRATIVE_NOTE below) rather than hidden. A profile-declared
      // encoder is the G2-scale follow-up; ccsdsFrameRules.ts has no layout machinery.
      const payloadBytes: number[] = [];
      for (let i = 0; i < userDataLen; i++) {
        payloadBytes.push(Math.floor(Math.random() * 256));
      }
      // Inject anomaly signature into payload if fault active (so hex dump correlates)
      if (hasAnomaly && payloadBytes.length >= 2) {
        payloadBytes[0] = Math.min(255, payloadBytes[0] | 0xF0);
      }
      // G0: these last two octets are an ILLUSTRATIVE trailer, not a frame check.
      // An SPP packet has no frame check field; the FECF belongs to the TM/TC
      // transfer frame (132.0/232.0), which this surface does not model. The
      // value is still a genuine CRC-16-CCITT over the packet octets, and the
      // 2% corruption roll below still exercises the CRC FAIL verdict honestly
      // as a trailer-integrity check — but it must not be read as FECF validation.
      const frameBytes = [...headerBytes, ...timeBytes, ...ancillaryBytes, ...payloadBytes];
      const crc = crc16Ccitt(frameBytes);
      let crcBytes = [(crc >> 8) & 0xFF, crc & 0xFF];
      // Simulate 2% corrupted frames for HIL testing (flips a bit in CRC)
      if (Math.random() < 0.02) {
        crcBytes[1] ^= 0xFF;
      }
      const allBytes = [...frameBytes, ...crcBytes];

      // M-1 fix: verify transmitted CRC (last 2 bytes) vs recomputed over allBytes.slice(0,-2)
      // Before: verifyCrc=crc16Ccitt(frameBytes), crcPassed=verifyCrc===crc always true → real corruption undetected
      const transmittedCrc = (allBytes[allBytes.length - 2] << 8) | allBytes[allBytes.length - 1];
      const computedCrc = crc16Ccitt(allBytes.slice(0, -2));
      const crcPassed = computedCrc === transmittedCrc;
      const crcHex = `0x${transmittedCrc.toString(16).padStart(4, '0').toUpperCase()}` + (crcPassed ? '' : ' (CORRUPT)');
      const hexBytes = allBytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase());

      const newPkt: CCSDSPacket = {
        packetId: `PKT-${(++pktCounterRef.current).toString().padStart(6, '0')}`,
        timestamp: timeStr,
        apid: chosen.apidValue,
        apidName: chosen.name,
        subsystem: sub,
        packetType: chosen.type,
        secondaryHeader: chosen.secondaryHeader,
        sequenceCount: seqCount,
        // W59 (CCS-LEN): the TOTAL octets on the wire (primary header + secondary header
        // + user data + frame CRC). `allBytes.length` computed the same number, but as a
        // COUNT OF AN ARRAY while the header field above is a spec-derived constant —
        // two independent expressions of one idea, which is how the field and the frame
        // drifted apart in the first place. Both now read `frameLen`, and the test suite
        // asserts (packetLengthField + 1) + primaryHeader + crc === this value, so the two
        // cannot disagree without turning the suite red.
        packetLength: frameLen,
        hexDump: hexBytes.join(' '),
        crcHex,
        crcPassed,
        parsedValues: { ...buildParsedValues(state, rw2), subsystem: sub },
        hasAnomaly,
        telemetryVerified,

      };

      // Bail out of state churn when the generated frame bytes are identical to the last tick.
      const frameKey = hexBytes.join(' ') + '|' + chosen.apidValue + '|' + seqCount;
      if (frameKey === lastFrameRef.current) return;
      lastFrameRef.current = frameKey;
      // frameNonce bump: written here on every accepted tick, never read (see the
      // declaration comment above).
      setFrameNonce(n => n + 1);
      setPackets(prev => [newPkt, ...prev.slice(0, 40)]);
    }, INGEST_TICK_MS);

    return () => clearInterval(interval);
  }, [isPaused]);

  // G2: the resolved APID table — the active profile's `packets:` block, or
  // the bundled default when none is declared. Re-derived per render off the
  // profile revision subscription above; both the generator (via
  // `packetTableRef`) and the filter options read this one source.
  const resolvedTable = getActivePacketTable() ?? DEFAULT_PACKET_TABLE;

  // G2 honesty (screen-wide): the Scope line and the unsupported-scope note
  // must describe the RESOLVED table, not the bundled default. Once any
  // entry is a telecommand, "Telemetry packets only" and "TC packets not
  // represented" claims are false everywhere on screen — header, scope
  // note and the detail suffix alike — so both global labels are derived
  // from the table contents here (modal-local; the shared constants in
  // ccsdsFrameRules.ts stay the bundled-default wording and their pins).
  const hasTelecommandInTable = resolvedTable.apids.some((entry) => entry.type === 'telecommand');
  const packetConstraintLabel = hasTelecommandInTable
    ? 'Telemetry and telecommand packets (types 0/1) · unsegmented only (flags 11)'
    : PACKET_CONSTRAINT_LABEL;
  const unsupportedScopeNote = hasTelecommandInTable
    ? 'Not represented: TM/TC transfer frames (CCSDS 132.0/232.0), SDLS (355.0), USLP (732.1), segmented packets.'
    : UNSUPPORTED_SCOPE_NOTE;

  // Selection reconciliation on a mid-session profile swap: the revision
  // bump re-renders this modal with a new resolved table, but `selectedApid`,
  // `packets` and `activePacket` are component state from the OLD table —
  // left alone, the filter select goes blank (its value names no option)
  // and packets generated under the old table's policies keep showing as
  // if they belonged to the new spacecraft. On a revision change, reset a
  // filter APID the new table does not carry back to 'ALL' and drop the
  // stale stream/selection; the tick refills from the new table next tick.
  // The ref guard makes the mount pass a no-op (revision already current).
  const lastReconciledRevisionRef = useRef(profileRevision);
  useEffect(() => {
    if (lastReconciledRevisionRef.current === profileRevision) return;
    lastReconciledRevisionRef.current = profileRevision;
    const nextTable = getActivePacketTable() ?? DEFAULT_PACKET_TABLE;
    if (selectedApid !== 'ALL' && !nextTable.apids.some((entry) => entry.apidValue === selectedApid)) {
      setSelectedApid('ALL');
    }
    setActivePacket(null);
    setPackets([]);
  }, [profileRevision, selectedApid]);

  const filteredPackets = useMemo(() => {
    if (selectedApid === 'ALL') return packets;
    return packets.filter(p => p.apid === selectedApid);
  }, [packets, selectedApid]);

  const displayPacket = (activePacket && (selectedApid === 'ALL' || activePacket.apid === selectedApid))
    ? activePacket
    : filteredPackets[0] || null;

  // Clear/validate activePacket when APID filter changes.
  useEffect(() => {
    if (activePacket && selectedApid !== 'ALL' && activePacket.apid !== selectedApid) {
      setActivePacket(null);
    }
  }, [selectedApid, activePacket]);

  // Roving tabindex: ArrowUp/Down moves selection + focus to the adjacent row.
  // Focus is moved in the commit after selection lands (the row's tabindex flips
  // in the same render), so it must target the post-render DOM node. The lookup
  // is scoped to THIS modal's table wrapper and keyed by packet id — a global
  // `tbody tr` index breaks when dialogs stack over other tables or the packet
  // stream regenerates between keydown and the next frame (reviewer finding #5).
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const moveSelection = (index: number) => {
    const target = filteredPackets[Math.max(0, Math.min(index, filteredPackets.length - 1))];
    if (!target) return;
    setActivePacket(target);
    const packetId = target.packetId;
    requestAnimationFrame(() => {
      tableScrollRef.current
        ?.querySelector<HTMLElement>(`tr[data-packet-id="${packetId}"]`)
        ?.focus();
    });
  };

  return (
    <ErrorBoundary fallback={
      <ModalErrorPanel
        title="CCSDS SPP Packet Visualiser Unavailable"
        message="SPP packet visualiser state error. Telemetry + 3D viewer are still active."
        onClose={onClose}
      />
    }>
      <DialogShell size="2xl" className="h-[88dvh] flex flex-col overflow-hidden text-[13px]">
          <header className="od-dialog-header flex shrink-0 items-start justify-between gap-3 px-4 sm:px-6 py-4">
            <div className="min-w-0">
              <p className="flex items-center gap-2 font-medium text-mcc-dim">
                <Terminal className="size-4 shrink-0" aria-hidden="true" /> Synthetic SPP packets
              </p>
              <h2 className="mt-1 text-xl sm:text-2xl font-semibold leading-tight text-mcc-text">CCSDS Space Packet Protocol (SPP) packet visualiser</h2>
              <p className="mt-1 text-mcc-dim">Visualises synthetic CCSDS 133.0-B-2 Space Packets only — not TM/TC transfer frames. State fields are illustrative, not decoded from payload bytes.</p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close CCSDS packet visualiser" className="od-icon-button shrink-0">
              <X className="size-5" aria-hidden="true" />
            </button>
          </header>

          <div className="flex-1 min-h-0 min-w-0 overflow-y-auto bg-mcc-void lg:flex lg:flex-col lg:overflow-hidden">
            <div className="px-4 sm:px-6 py-3.5 border-b border-mcc-line bg-mcc-panel flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between lg:shrink-0">
              <div className="flex min-w-0 w-full flex-col gap-1.5 sm:max-w-sm sm:flex-row sm:items-center">
                <span className="inline-flex shrink-0 items-center gap-2 font-semibold text-mcc-dim" id="ccsds-apid-filter-label"><Filter className="size-4" aria-hidden="true" />APID Filter:</span>
                <select
                  // W59 (A11Y-4): the "APID Filter" text is a bare `<span>`, NOT a `<label for>`.
                  // A sibling span is not programmatically associated with the control, so this
                  // select had no accessible name at all — a screen-reader user heard "combo box"
                  // with nothing indicating that changing it filters the packet table. It is also
                  // the only way to narrow the stream: it silently drops every packet whose APID
                  // does not match, so an operator who cannot tell what it filters is filtering
                  // the evidence blind. `aria-labelledby` names it from the visible text, so the
                  // name and the rendered label can never drift apart.
                  aria-labelledby="ccsds-apid-filter-label"
                  value={selectedApid}
                  onChange={(e) => setSelectedApid(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}
                  className="mcc-inset text-mcc-text min-h-9 w-full min-w-0 px-3 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
                >
                  <option value="ALL">All APIDs (Multi-Channel Ingest)</option>
                  {resolvedTable.apids.map((entry) => (
                    <option key={entry.apidValue} value={entry.apidValue}>
                      {formatApid(entry.apidValue)} - {entry.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => setIsPaused(!isPaused)}
                className={`od-control ${isPaused ? 'od-control-primary' : ''}`}
              >
                {isPaused ? 'Resume Ingest' : 'Pause Stream'}
              </button>
            </div>

            <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1 lg:flex-row">
              <section aria-label="Packet stream" className="w-full lg:w-7/12 min-w-0 flex flex-col bg-mcc-void border-b lg:border-b-0 lg:border-r border-mcc-line">
                <div className="px-4 sm:px-6 pt-4 pb-3 flex flex-col gap-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="text-lg font-semibold text-mcc-text">Packet stream</h2>
                    <span className={isPaused ? 'text-mcc-caution' : 'text-mcc-dim'}>{isPaused ? 'Paused' : 'Running'}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-mcc-dim">
                    <span>Generated Packets: <strong className="font-mono tabular-nums text-mcc-text">{packets.length}</strong></span>
                    <span>Data rate (latest packet): <strong className="font-semibold text-mcc-text">{displayPacket ? `Synthetic frame rate: ${Math.round(displayPacket.packetLength * 8 * 1000 / INGEST_TICK_MS)} bps` : '— no packets yet'}</strong></span>
                    <span>Scope: <strong className="font-semibold text-mcc-text">SPP packets only — {packetConstraintLabel}</strong></span>
                  </div>
                  <p className="text-mcc-dim">{unsupportedScopeNote}</p>
                </div>
                <div ref={tableScrollRef} role="region" aria-label="CCSDS packet table" tabIndex={0} className="min-w-0 max-h-[min(36dvh,18rem)] lg:max-h-none lg:flex-1 overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent">
                  <table className="min-w-[29rem] w-full table-fixed text-left">
                    <thead className="sticky top-0 bg-mcc-panel2 text-mcc-text font-semibold">
                      <tr>
                        <th scope="col" className="w-[6.75rem] px-2 py-2.5">Time (UTC)</th>
                        <th scope="col" className="w-16 px-2 py-2.5">APID</th>
                        <th scope="col" className="px-2 py-2.5">Packet name</th>
                        <th scope="col" className="w-16 px-2 py-2.5">Seq. #</th>
                        <th scope="col" className="w-28 px-2 py-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-mcc-line">
                      {filteredPackets.map((pkt, index) => (
                        <PacketRow
                          key={pkt.packetId}
                          pkt={pkt}
                          index={index}
                          isSelected={displayPacket?.packetId === pkt.packetId}
                          tabIndex={displayPacket?.packetId === pkt.packetId ? 0 : -1}
                          onSelect={setActivePacket}
                          onMove={moveSelection}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
                {filteredPackets.length === 0 && <p className="px-4 sm:px-6 py-3 text-mcc-dim">No packets for this filter.</p>}
              </section>

              <section aria-label="Selected packet details" className="w-full lg:w-5/12 min-w-0 p-4 sm:p-6 space-y-5 bg-mcc-panel lg:overflow-y-auto">
                <h2 className="text-lg font-semibold text-mcc-text">Selected packet</h2>
                {displayPacket ? (
                  <>
                    {/* Packet Metadata */}
                    <div className="mcc-inset p-4 space-y-3">
                      <div>
                        <p className="font-mono text-xs text-mcc-dim">APID: {formatApid(displayPacket.apid)}</p>
                        <h3 className="mt-1 font-mono font-semibold text-mcc-text text-[13px] [overflow-wrap:anywhere]">{displayPacket.apidName}</h3>
                      </div>
                      <div className="grid grid-cols-1 gap-2 text-mcc-dim border-t border-mcc-line pt-3">
                        <div>Subsystem: <strong className="text-mcc-text">{displayPacket.subsystem}</strong></div>
                        <div>Sequence Count: <strong className="font-mono tabular-nums text-mcc-text">#{displayPacket.sequenceCount}</strong></div>
                        {/* W59 (CCS-LEN): the label names WHICH length. §4.1.4's packet data length is
                            19; this column is the 28 octets on the wire. Two different numbers for
                            two different things, and the old label gave no way to tell them apart. */}
                        <div>Packet Type: <strong className="text-mcc-text">{displayPacket.packetType === 'telecommand' ? 'Telecommand (1)' : 'Telemetry (0)'}{displayPacket.packetType === 'telecommand' ? ' — SPP packet only; no TC transfer frame (CLTU) modelled' : hasTelecommandInTable ? ' — SPP packet only; telecommand packets also in this table' : ' — fixed; TC packets not represented'}</strong></div>
                        <div>Segmentation: <strong className="text-mcc-text">Unsegmented (grouping flags 11) — fixed; segmented packets not represented</strong></div>
                        <div>Frame Length: <strong className="font-mono tabular-nums text-mcc-text">{displayPacket.packetLength} Bytes</strong>
                          <span className="block text-mcc-dim font-normal">(incl. 6-octet primary header + 2-octet illustrative trailer — not a frame check)</span>
                        </div>
                        <div>Illustrative trailer CRC-16 (x<sup>16</sup>+x<sup>12</sup>+x<sup>5</sup>+1; no FECF in an SPP packet): <strong className={displayPacket.crcPassed ? 'text-mcc-nominal font-mono font-semibold' : 'text-mcc-critical font-mono font-semibold'}>{displayPacket.crcHex} ({displayPacket.crcPassed ? 'PASSED' : 'FAILED'})</strong></div>
                      </div>
                    </div>

                    {/* Hex Byte Dump — G0/G1: named packet bytes, not frame bytes; the
                        payload portion is random filler (see PAYLOAD_ILLUSTRATIVE_NOTE). */}
                    <div className="space-y-1.5">
                      <h3 className="font-semibold text-mcc-text text-base">Packet bytes <span className="font-normal text-[13px] text-mcc-dim">(hex)</span></h3>
                      <div className="mcc-inset p-3 font-mono text-xs tabular-nums text-mcc-text leading-relaxed">
                        {displayPacket.hexDump}
                      </div>
                      <p className="text-mcc-dim">{PAYLOAD_ILLUSTRATIVE_NOTE}</p>
                    </div>

                    {/* Calibrated Engineering Units — G1: these are twin-state values,
                        not a decoding of the hex above; the payload is illustrative. */}
                    <div className="space-y-1.5">
                      <h3 className="font-semibold text-mcc-text text-base">Engineering telemetry <span className="font-normal text-[13px] text-mcc-dim">(twin state — not decoded from payload bytes)</span></h3>
                      <div className="mcc-inset px-3.5 divide-y divide-mcc-line text-mcc-dim [&>div]:py-2">
                        <div className="flex justify-between gap-2">RW-2 Current Draw: <strong className={`font-mono tabular-nums font-semibold ${
              displayPacket.telemetryVerified && isFiniteDisplayValue(displayPacket.parsedValues.rw2CurrentA) &&
              Number(displayPacket.parsedValues.rw2CurrentA) > ADCS_FAULT_TRIP_CURRENT_AMPS
                ? 'text-mcc-critical'
                : displayPacket.telemetryVerified && isFiniteDisplayValue(displayPacket.parsedValues.rw2CurrentA)
                  ? 'text-mcc-nominal'
                  : 'text-mcc-dim'
                        }`}>
                          {displayPacket.parsedValues.rw2CurrentA} A
                        </strong></div>
                        <div className="flex justify-between gap-2">RW-2 Bearing Temp: <strong className={`font-mono tabular-nums font-semibold ${
                          displayPacket.telemetryVerified && isFiniteDisplayValue(displayPacket.parsedValues.rw2TempC) &&
                          Number(displayPacket.parsedValues.rw2TempC) > THRESHOLDS.rw2Temp.critC
                            ? 'text-mcc-critical'
                            : displayPacket.telemetryVerified && isFiniteDisplayValue(displayPacket.parsedValues.rw2TempC)
                              ? 'text-mcc-nominal'
                              : 'text-mcc-dim'
                        }`}>
                          {displayPacket.parsedValues.rw2TempC} °C
                        </strong></div>
                        <div className="flex justify-between gap-2">
                          <span className="text-mcc-dim">28V Regulated Bus Voltage:</span>
                          <span className="text-mcc-text font-mono tabular-nums font-semibold">{displayPacket.parsedValues.busVoltageV} V</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-mcc-dim">Battery State of Charge:</span>
                          <span className="text-mcc-text font-mono tabular-nums font-semibold">{displayPacket.parsedValues.batterySocPct}%</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-mcc-dim">RCS Tank Transducer Pressure:</span>
                          <span className="text-mcc-text font-mono tabular-nums font-semibold">{displayPacket.parsedValues.tankPressureBar} Bar</span>
                        </div>
                        {!displayPacket.telemetryVerified && (
                          <div className="text-mcc-caution font-semibold">Telemetry unavailable or invalid — no health verdict.</div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="mcc-inset p-4 text-mcc-dim">
                    Select a packet to inspect its packet bytes
                  </div>
                )}
              </section>
            </div>
          </div>
        </DialogShell>
    </ErrorBoundary>
  );
};
