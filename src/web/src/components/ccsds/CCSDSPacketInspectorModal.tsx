import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { SatelliteState } from '../../types/satellite';
import {
  Terminal, Filter, CheckCircle2, AlertTriangle, X
} from 'lucide-react';
import { ErrorBoundary } from '../ErrorBoundary';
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
import { crc16Ccitt, nextSequenceCount } from './ccsdsFrameRules';

// An unreadable telemetry value is not a zero and must not be rendered or styled as healthy.
const formatFinite = (value: number | null | undefined, digits: number): string =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—';

const isFiniteDisplayValue = (value: unknown): boolean =>
  typeof value === 'string' && value !== '—' && Number.isFinite(Number(value));

// Hoisted (module-scope) — previously rebuilt inside every 400 ms tick.
const APIDS = [
  { apid: 0x101, name: 'ADCS_ATTITUDE_ESTIMATION', sub: 'ADCS' as const },
  { apid: 0x102, name: 'ADCS_WHEEL_TELEMETRY', sub: 'ADCS' as const },
  { apid: 0x201, name: 'EPS_BUS_VOLTAGE_CURRENT', sub: 'EPS' as const },
  { apid: 0x202, name: 'EPS_BATTERY_CELL_MATRIX', sub: 'EPS' as const },
  { apid: 0x301, name: 'THERMAL_NODAL_STATUS', sub: 'THERMAL' as const },
  { apid: 0x401, name: 'RF_DOWNLINK_BER_SNR', sub: 'COMMS' as const },
  { apid: 0x501, name: 'PROPULSION_PRESSURE_RCS', sub: 'PROP' as const },
] as const;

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
}

const PacketRow = React.memo(({ pkt, isSelected, onSelect }: PacketRowProps) => (
  <tr key={pkt.packetId} tabIndex={0} aria-selected={isSelected} aria-label={`Inspect packet ${pkt.apidName}, APID 0x${pkt.apid.toString(16).toUpperCase()}, sequence ${pkt.sequenceCount}${pkt.hasAnomaly ? ', anomaly' : ''}${pkt.crcPassed ? '' : ', CRC failed'}`}
    onClick={() => onSelect(pkt)}
    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(pkt); } }}
    className={`cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-accent ${isSelected ? 'bg-mcc-info/15 text-mcc-text font-bold' : pkt.hasAnomaly ? 'bg-mcc-critical/10 hover:bg-mcc-critical/20 text-mcc-text' : 'hover:bg-mcc-panel2 text-mcc-dim hover:text-mcc-text'}`}>
                    <td className="p-2 text-mcc-text font-mono whitespace-nowrap">{pkt.timestamp}</td>
    <td className="p-2 font-bold text-mcc-info whitespace-nowrap">0x{pkt.apid.toString(16).toUpperCase()}</td>
    <td className="p-2 truncate max-w-[180px] font-semibold text-mcc-text">{pkt.apidName}</td>
                    <td className="p-2 text-mcc-faint whitespace-nowrap">#{pkt.sequenceCount}</td>
                    <td className="p-2 whitespace-nowrap">
      {!pkt.crcPassed ? (<span className="text-mcc-critical text-[10px] flex items-center space-x-1 font-bold"><AlertTriangle className="w-3 h-3" /><span>CRC FAIL</span></span>)
        : pkt.hasAnomaly === null ? (<span className="text-mcc-caution text-[10px] font-bold">UNVERIFIED</span>)
        : pkt.hasAnomaly ? (<span className="text-mcc-critical text-[10px] flex items-center space-x-1 font-bold animate-pulse"><AlertTriangle className="w-3 h-3" /><span>ANOMALY</span></span>)
        : (<span className="text-mcc-nominal text-[10px] flex items-center space-x-1 font-bold"><CheckCircle2 className="w-3 h-3 text-mcc-nominal" /><span>VALID</span></span>)}
    </td>
  </tr>
));

interface CCSDSPacket {
  packetId: string;
  timestamp: string;
  apid: number;
  apidName: string;
  subsystem: 'ADCS' | 'EPS' | 'THERMAL' | 'COMMS' | 'PAYLOAD' | 'PROP';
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

  // Generates synthetic CCSDS Space Packet Protocol (SPP) frames from selected live-state fields.
  useEffect(() => {
    if (isPaused) return;

    const interval = setInterval(() => {
      const now = new Date();
      const timeStr = now.toISOString().slice(11, 23);
      const state = stateRef.current;

      const chosen = APIDS[Math.floor(Math.random() * APIDS.length)];
      const rw2 = state.reactionWheels.find(w => w.id === 2);
      const cell2 = state.battery.cells.find((c) => c.id === 2);
      const telemetryVerified = chosen.sub === 'ADCS'
        ? Boolean(rw2) &&
          [
            state.attitude.ratesDegS[0], state.attitude.ratesDegS[1],
            rw2?.currentDrawAmps, rw2?.temperatureC,
          ].every((value) => typeof value === 'number' && Number.isFinite(value))
        : chosen.sub === 'EPS'
          ? cell2 !== undefined &&
            [state.battery.busVoltageV, cell2.temperatureC, state.battery.stateOfChargePct]
              .every((value) => typeof value === 'number' && Number.isFinite(value))
          : false;
      const hasAnomaly = !telemetryVerified
        ? null
        : chosen.sub === 'ADCS'
          ? isRw2Fault(rw2)
          : chosen.sub === 'EPS'
            ? isFodBatteryWarning(cell2!.temperatureC)
            : null;

      // Construct CCSDS primary header (6 bytes) + secondary header (6 bytes time) + payload — I15: real framing
      const version = 0; // 3 bits
      const type = 0; // 0 = TM
      const secHdrFlag = 1; // secondary header present
      const apid = chosen.apid & 0x7FF; // 11 bits
      const packetIdField = ((version & 0x7) << 13) | ((type & 0x1) << 12) | ((secHdrFlag & 0x1) << 11) | apid;
      const seqFlags = 3; // 3 = unsegmented
      const seqCount = nextSequenceCount(seqCountersRef.current, chosen.apid); // FEAT-13: monotonic per-APID counter (was Math.random)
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
      const userDataLen = 14;
      const secHdrLen = 6;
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
      const timeBytes = [
        packBcd(now.getHours()),
        packBcd(now.getMinutes()),
        packBcd(now.getSeconds()),
        (now.getMilliseconds() >> 8) & 0xFF,
        now.getMilliseconds() & 0xFF,
        0x00,
      ];
      const payloadBytes: number[] = [];
      for (let i = 0; i < userDataLen; i++) {
        payloadBytes.push(Math.floor(Math.random() * 256));
      }
      // Inject anomaly signature into payload if fault active (so hex dump correlates)
      if (hasAnomaly && payloadBytes.length >= 2) {
        payloadBytes[0] = Math.min(255, payloadBytes[0] | 0xF0);
      }
      const frameBytes = [...headerBytes, ...timeBytes, ...payloadBytes];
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
        apid: chosen.apid,
        apidName: chosen.name,
        subsystem: chosen.sub,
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
        parsedValues: { ...buildParsedValues(state, rw2), subsystem: chosen.sub },
        hasAnomaly,
        telemetryVerified,

      };

      // Bail out of state churn when the generated frame bytes are identical to the last tick.
      const frameKey = hexBytes.join(' ') + '|' + chosen.apid + '|' + seqCount;
      if (frameKey === lastFrameRef.current) return;
      lastFrameRef.current = frameKey;
      setFrameNonce(n => n + 1);
      setPackets(prev => [newPkt, ...prev.slice(0, 40)]);
    }, 400);

    return () => clearInterval(interval);
  }, [isPaused]);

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

  return (
    <ErrorBoundary fallback={
      <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center text-mcc-text font-mono text-xs p-4">
        <div className="bg-mcc-panel border border-mcc-line-strong text-center p-4">
          <div className="text-mcc-caution font-bold mb-1">CCSDS Packet Inspector Unavailable</div>
          <div className="text-mcc-dim">CCSDS decoder state error. Telemetry + 3D viewer are still active.</div>
        </div>
      </div>
    }>
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
        <h1 className="sr-only">CCSDS Packet Inspector</h1>
      <div className="bg-mcc-panel border border-mcc-line-strong text-mcc-text max-w-6xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-4 border-b border-mcc-line flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 bg-mcc-nominal/15 border border-mcc-nominal/40 text-mcc-nominal shrink-0">
              <Terminal className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-mcc-text">
                  CCSDS 133.0-B-2 SPACE PACKET PROTOCOL (SPP) TELEMETRY STREAM INSPECTOR
                </h2>
                <span className="bg-mcc-nominal/15 text-mcc-nominal border border-mcc-nominal/40 text-[12px] leading-tight px-2 py-0.5 font-bold">
                  Synthetic TM Stream
                </span>
              </div>
              <p className="text-[12px] leading-tight text-mcc-dim mt-0.5">
                Synthetic CCSDS TM/SPP frames · state fields are illustrative, not decoded from payload bytes
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsPaused(!isPaused)}
              className={`px-3.5 py-1.5 text-[12px] leading-tight font-bold border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
                isPaused
                  ? 'bg-mcc-caution text-mcc-void border-mcc-caution'
                  : 'bg-mcc-panel text-mcc-text border-mcc-line-strong hover:bg-mcc-line'
              }`}
            >
              {isPaused ? 'Resume Ingest' : 'Pause Stream'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close CCSDS packet inspector"
              className="text-mcc-dim hover:text-mcc-text p-1.5 border border-transparent hover:border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Filter Toolbar */}
        <div className="bg-mcc-panel2/60 px-4 sm:px-6 py-2.5 border-b border-mcc-line flex flex-wrap items-center justify-between gap-2 text-[12px] leading-tight shrink-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Filter className="w-3.5 h-3.5 text-mcc-dim shrink-0" />
            <span className="text-mcc-dim font-bold" id="ccsds-apid-filter-label">APID Filter:</span>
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
              className="mcc-inset text-mcc-text px-3 py-1 text-[12px] leading-tight font-bold max-w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <option value="ALL">All APIDs (Multi-Channel Ingest)</option>
              <option value={0x101}>0x101 - ADCS Attitude Rates</option>
              <option value={0x102}>0x102 - ADCS Reaction Wheels</option>
              <option value={0x201}>0x201 - EPS Bus PDU Status</option>
              <option value={0x202}>0x202 - EPS Battery Matrix</option>
              <option value={0x301}>0x301 - Thermal Nodal Network</option>
              <option value={0x401}>0x401 - S-Band RF Link Telemetry</option>
              <option value={0x501}>0x501 - Propulsion Cold-Gas RCS</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-tight text-mcc-dim font-semibold">
            <span>Decoded Packets: <strong className="text-mcc-text">{packets.length}</strong></span>
            <span>Data Rate: <strong className="text-mcc-nominal">Synthetic frame rate: 560 bps</strong></span>
            <span>Framing: <strong className="text-mcc-info">CCSDS TM/SPP only</strong></span>
          </div>
        </div>

        {/* 2-Column Inspector Grid */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Column 1: Live Packet Stream Table */}
          <div className="w-full lg:w-7/12 flex-1 lg:flex-initial min-h-0 border-b lg:border-b-0 lg:border-r border-mcc-line overflow-auto p-4 bg-mcc-void">
            <table className="w-full text-left text-[12px] leading-tight">
              <thead className="text-mcc-dim font-bold border-b border-mcc-line sticky top-0 bg-mcc-panel2">
                <tr>
                  <th className="p-2">TIME (UTC)</th>
                  <th className="p-2">APID</th>
                  <th className="p-2">PACKET NAME</th>
                  <th className="p-2">SEQ #</th>
                  <th className="p-2">STATUS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mcc-line/60">
                {filteredPackets.map(pkt => (
                  <PacketRow key={pkt.packetId} pkt={pkt} isSelected={displayPacket?.packetId === pkt.packetId} onSelect={setActivePacket} />
                ))}
              </tbody>
            </table>
          </div>

          {/* Column 2: Detailed Packet Inspector & Hex Dump */}
          <div className="w-full lg:w-5/12 flex-1 lg:flex-initial min-h-0 p-4 sm:p-5 overflow-y-auto space-y-4 bg-mcc-panel text-[12px] leading-tight">
            {displayPacket ? (
              <>
                {/* Packet Metadata */}
                <div className="p-4 bg-mcc-panel2 border border-mcc-line space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-mcc-text text-xs">{displayPacket.apidName}</span>
                    <span className="mcc-inset px-2 py-0.5 text-[12px] leading-tight text-mcc-info font-bold">
                      APID: 0x{displayPacket.apid.toString(16).toUpperCase()}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[12px] leading-tight text-mcc-dim">
                    <div>Subsystem: <strong className="text-mcc-text">{displayPacket.subsystem}</strong></div>
                    <div>Sequence Count: <strong className="text-mcc-text">#{displayPacket.sequenceCount}</strong></div>
                    {/* W59 (CCS-LEN): the label names WHICH length. §4.1.4's packet data length is
                        19; this column is the 28 octets on the wire. Two different numbers for
                        two different things, and the old label gave no way to tell them apart. */}
                    <div>Frame Length: <strong className="text-mcc-text">{displayPacket.packetLength} Bytes</strong>
                      <span className="text-mcc-dim font-normal">(incl. 6-octet primary header + 2-octet frame CRC)</span>
                    </div>
                    <div>CRC-16 (x<sup>16</sup>+x<sup>12</sup>+x<sup>5</sup>+1): <strong className={displayPacket.crcPassed ? 'text-mcc-nominal font-bold' : 'text-mcc-critical font-bold'}>{displayPacket.crcHex} ({displayPacket.crcPassed ? 'PASSED' : 'FAILED'})</strong></div>
                  </div>
                </div>

                {/* Hex Byte Dump */}
                <div className="space-y-1.5">
                  <span className="font-bold text-mcc-dim block text-[12px] leading-tight uppercase">
                    Raw Binary Hex Payload (CCSDS Telemetry Frame)
                  </span>
                  <div className="mcc-inset p-3 font-mono text-[12px] text-mcc-caution break-all leading-relaxed">
                    {displayPacket.hexDump}
                  </div>
                </div>

                {/* Calibrated Engineering Units */}
                <div className="space-y-1.5">
                  <span className="font-bold text-mcc-dim block text-[12px] leading-tight uppercase">
                    Calibrated Engineering Telemetry Parameters
                  </span>
                  <div className="bg-mcc-panel2 p-3.5 border border-mcc-line space-y-2 text-[12px] leading-tight text-mcc-dim">
                    <div>RW-2 Current Draw: <strong className={`font-bold ${
          displayPacket.telemetryVerified && isFiniteDisplayValue(displayPacket.parsedValues.rw2CurrentA) &&
          Number(displayPacket.parsedValues.rw2CurrentA) > ADCS_FAULT_TRIP_CURRENT_AMPS
            ? 'text-mcc-critical animate-pulse motion-reduce:animate-none'
            : displayPacket.telemetryVerified && isFiniteDisplayValue(displayPacket.parsedValues.rw2CurrentA)
              ? 'text-mcc-nominal'
              : 'text-mcc-dim'
                    }`}>
                      {displayPacket.parsedValues.rw2CurrentA} A
                    </strong></div>
                    <div>RW-2 Bearing Temp: <strong className={`font-bold ${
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
                      <span className="text-mcc-info font-bold">{displayPacket.parsedValues.busVoltageV} V</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-mcc-dim">Battery State of Charge:</span>
                      <span className="text-mcc-nominal font-bold">{displayPacket.parsedValues.batterySocPct}%</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-mcc-dim">RCS Tank Transducer Pressure:</span>
                      <span className="text-mcc-text font-bold">{displayPacket.parsedValues.tankPressureBar} Bar</span>
                    </div>
                    {!displayPacket.telemetryVerified && (
                      <div className="text-mcc-caution font-semibold">Telemetry unavailable or invalid — no health verdict.</div>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="h-full flex items-center justify-center text-mcc-dim">
                Select a telemetry packet to inspect binary framing
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
    </ErrorBoundary>
  );
};
