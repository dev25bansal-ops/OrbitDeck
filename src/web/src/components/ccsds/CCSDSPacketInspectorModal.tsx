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
  hasAnomaly: boolean;
  crcHex: string;
  crcPassed: boolean;
}

// I15: CRC-16-CCITT (poly 0x1021 = x16+x12+x5+1) for CCSDS frame validation per CCSDS 133.0-B-2 §4
export function crc16Ccitt(bytes: number[]): number {
  let crc = 0xFFFF;
  for (const b of bytes) {
    crc ^= (b << 8);
    for (let i = 0; i < 8; i++) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xFFFF;
      else crc = (crc << 1) & 0xFFFF;
    }
  }
  return crc & 0xFFFF;
}

// FEAT-13: CCSDS 133.0-B-2 §4.2.2 requires the packet sequence count to be a per-APID
// monotonically incrementing counter (14-bit, wraps at 16384) — not random values.
// `counters` maps APID → next count; exported for unit testing.
export function nextSequenceCount(counters: Map<number, number>, apid: number): number {
  const current = counters.get(apid) ?? 0;
  const count = current & 0x3FFF;
  counters.set(apid, (count + 1) & 0x3FFF);
  return count;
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

  // C-2 fix: interval must not depend on `state` — parent re-renders 10Hz (fresh identity),
  // which tore down the 400ms interval before it ever fired → packet table stayed empty.
  // Read live values through a ref; recreate only on isPaused.
  // BUG-01: the ref is written in useLayoutEffect (never during render) so a
  // concurrent re-render cannot commit a torn snapshot into the interval below.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });

  // Generate synthetic but realistic CCSDS Space Packet Protocol (SPP) frames based on live satellite state
  useEffect(() => {
    if (isPaused) return;

    const interval = setInterval(() => {
      const now = new Date();
      const timeStr = now.toTimeString().split(' ')[0] + '.' + now.getMilliseconds().toString().padStart(3, '0');
      const state = stateRef.current;

      const apids = [
        { apid: 0x101, name: 'ADCS_ATTITUDE_ESTIMATION', sub: 'ADCS' as const },
        { apid: 0x102, name: 'ADCS_WHEEL_TELEMETRY', sub: 'ADCS' as const },
        { apid: 0x201, name: 'EPS_BUS_VOLTAGE_CURRENT', sub: 'EPS' as const },
        { apid: 0x202, name: 'EPS_BATTERY_CELL_MATRIX', sub: 'EPS' as const },
        { apid: 0x301, name: 'THERMAL_NODAL_STATUS', sub: 'THERMAL' as const },
        { apid: 0x401, name: 'RF_DOWNLINK_BER_SNR', sub: 'COMMS' as const },
        { apid: 0x501, name: 'PROPULSION_PRESSURE_RCS', sub: 'PROP' as const },
      ];

      const chosen = apids[Math.floor(Math.random() * apids.length)];
      const rw2 = state.reactionWheels.find(w => w.id === 2);
      // NEW-CCS-1: one gate, shared with the SARASWATI tools. The local copy this replaces
      // was `rw2 && (amps > 0.6 || temp > 35)` — `boolean | undefined`, hence the
      // `Boolean(...)` wrapper; the exported predicate is strict `boolean`, so the wrapper
      // is gone. The EPS branch still yields `boolean | undefined` and is still collapsed
      // once, at `hasAnomaly: Boolean(hasAnomaly)` below — unchanged.
      // NEW-POSCELL: cell #2 by its declared id; absent cell fails CLOSED.
      const cell2 = state.battery.cells.find((c) => c.id === 2);
      const hasAnomaly = (chosen.sub === 'ADCS' && isRw2Fault(rw2)) || (chosen.sub === 'EPS' && ((cell2?.temperatureC ?? 0) > 40));

      // Construct CCSDS primary header (6 bytes) + secondary header (6 bytes time) + payload — I15: real framing
      const version = 0; // 3 bits
      const type = 0; // 0 = TM
      const secHdrFlag = 1; // secondary header present
      const apid = chosen.apid & 0x7FF; // 11 bits
      const packetIdField = ((version & 0x7) << 13) | ((type & 0x1) << 12) | ((secHdrFlag & 0x1) << 11) | apid;
      const seqFlags = 3; // 3 = unsegmented
      const seqCount = nextSequenceCount(seqCountersRef.current, chosen.apid); // FEAT-13: monotonic per-APID counter (was Math.random)
      const seqField = ((seqFlags & 0x3) << 14) | seqCount;
      // Packet length = (secondary hdr (6) + user data (14) + PECF CRC (2) - 1) per CCSDS 133.0-B-2 §4.1.4
      const userDataLen = 14;
      const pktLen = 6 + userDataLen + 2 - 1; // 21 octets including 2-octet PECF
      const headerBytes = [
        (packetIdField >> 8) & 0xFF, packetIdField & 0xFF,
        (seqField >> 8) & 0xFF, seqField & 0xFF,
        (pktLen >> 8) & 0xFF, pktLen & 0xFF,
      ];
      const timeBytes = [
        (now.getHours() & 0xFF), (now.getMinutes() & 0xFF), (now.getSeconds() & 0xFF),
        (now.getMilliseconds() >> 8) & 0xFF, now.getMilliseconds() & 0xFF, 0x00,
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
        packetId: `PKT-${Date.now().toString().slice(-6)}`,
        timestamp: timeStr,
        apid: chosen.apid,
        apidName: chosen.name,
        subsystem: chosen.sub,
        sequenceCount: seqCount,
        packetLength: allBytes.length,
        hexDump: hexBytes.join(' '),
        crcHex,
        crcPassed,
        parsedValues: {
          subsystem: chosen.sub,
          rollRate: state.attitude.ratesDegS[0].toFixed(4),
          pitchRate: state.attitude.ratesDegS[1].toFixed(4),
          busVoltageV: state.battery.busVoltageV.toFixed(2),
          rw2CurrentA: rw2?.currentDrawAmps.toFixed(3),
          rw2TempC: rw2?.temperatureC.toFixed(1),
          batterySocPct: state.battery.stateOfChargePct.toFixed(1),
          tankPressureBar: state.propulsion.tankPressureBar.toFixed(1),
        },
        hasAnomaly: Boolean(hasAnomaly),
      };

      setPackets(prev => [newPkt, ...prev.slice(0, 40)]);
    }, 400);

    return () => clearInterval(interval);
  }, [isPaused]);

  const filteredPackets = useMemo(() => {
    if (selectedApid === 'ALL') return packets;
    return packets.filter(p => p.apid === selectedApid);
  }, [packets, selectedApid]);

  const displayPacket = activePacket || filteredPackets[0] || null;

  return (
    <ErrorBoundary fallback={
      <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center text-slate-100 font-mono text-xs">
        <div className="text-center p-4">
          <div className="text-amber-300 font-bold mb-1">CCSDS Packet Inspector Unavailable</div>
          <div className="text-slate-400">CCSDS decoder state error. Telemetry + 3D viewer are still active.</div>
        </div>
      </div>
    }>
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-6xl w-full h-[88vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Header */}
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-emerald-100 border border-emerald-300 rounded-xl text-emerald-700 shadow-sm">
              <Terminal className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-slate-900">
                  CCSDS 133.0-B-2 SPACE PACKET PROTOCOL (SPP) TELEMETRY STREAM INSPECTOR
                </h2>
                <span className="bg-emerald-50 text-emerald-800 border border-emerald-300 text-[10px] px-2 py-0.5 rounded-full font-bold">
                  APID Ingest Live
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Binary Frame De-commutator · Transfer Frame Secondary Header · Real-Time Engineering Unit Calibrations
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={() => setIsPaused(!isPaused)}
              className={`px-3.5 py-1.5 rounded-lg text-[11px] font-bold border transition shadow-sm ${
                isPaused
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              {isPaused ? 'Resume Ingest' : 'Pause Stream'}
            </button>
            <button
              onClick={onClose}
              className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Filter Toolbar */}
        <div className="bg-slate-100/70 px-6 py-2.5 border-b border-slate-200 flex items-center justify-between text-[11px]">
          <div className="flex items-center space-x-2">
            <Filter className="w-3.5 h-3.5 text-slate-500" />
            <span className="text-slate-700 font-bold">APID Filter:</span>
            <select
              value={selectedApid}
              onChange={(e) => setSelectedApid(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}
              className="bg-white border border-slate-300 text-sky-800 px-3 py-1 rounded-lg text-[11px] font-bold focus:outline-none shadow-sm"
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

          <div className="flex items-center space-x-3 text-[10px] text-slate-500 font-semibold">
            <span>Decoded Packets: <strong className="text-slate-800">{packets.length}</strong></span>
            <span>Data Rate: <strong className="text-emerald-700">2.048 Mbps</strong></span>
            <span>Framing: <strong className="text-sky-800">CCSDS TM/TC</strong></span>
          </div>
        </div>

        {/* 2-Column Inspector Grid */}
        <div className="flex-1 flex overflow-hidden">
          {/* Column 1: Live Packet Stream Table */}
          <div className="w-7/12 border-r border-slate-200 overflow-y-auto p-4 space-y-1 bg-slate-50/50">
            <table className="w-full text-left text-[11px]">
              <thead className="text-slate-500 font-bold border-b border-slate-200 sticky top-0 bg-slate-100">
                <tr>
                  <th className="p-2">TIME (UTC)</th>
                  <th className="p-2">APID</th>
                  <th className="p-2">PACKET NAME</th>
                  <th className="p-2">SEQ #</th>
                  <th className="p-2">STATUS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPackets.map(pkt => {
                  const isSelected = displayPacket?.packetId === pkt.packetId;
                  return (
                    <tr
                      key={pkt.packetId}
                      onClick={() => setActivePacket(pkt)}
                      className={`cursor-pointer transition ${
                        isSelected
                          ? 'bg-sky-100/90 text-sky-900 font-bold shadow-sm'
                          : pkt.hasAnomaly
                          ? 'bg-rose-50 hover:bg-rose-100 text-rose-900'
                          : 'hover:bg-white text-slate-700'
                      }`}
                    >
                      <td className="p-2 text-slate-500 font-mono">{pkt.timestamp}</td>
                      <td className="p-2 font-bold text-sky-700">0x{pkt.apid.toString(16).toUpperCase()}</td>
                      <td className="p-2 truncate max-w-[180px] font-semibold">{pkt.apidName}</td>
                      <td className="p-2 text-slate-400">#{pkt.sequenceCount}</td>
                      <td className="p-2">
                        {!pkt.crcPassed ? (
                          <span className="text-rose-700 text-[10px] flex items-center space-x-1 font-bold">
                            <AlertTriangle className="w-3 h-3" />
                            <span>CRC FAIL</span>
                          </span>
                        ) : pkt.hasAnomaly ? (
                          <span className="text-rose-600 text-[10px] flex items-center space-x-1 font-bold animate-pulse">
                            <AlertTriangle className="w-3 h-3" />
                            <span>ANOMALY</span>
                          </span>
                        ) : (
                          <span className="text-emerald-700 text-[10px] flex items-center space-x-1 font-bold">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            <span>VALID</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Column 2: Detailed Packet Inspector & Hex Dump */}
          <div className="w-5/12 p-5 overflow-y-auto space-y-4 bg-white text-[11px]">
            {displayPacket ? (
              <>
                {/* Packet Metadata */}
                <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2.5 shadow-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 text-xs">{displayPacket.apidName}</span>
                    <span className="bg-white px-2 py-0.5 rounded-md text-[10px] text-slate-600 font-bold border border-slate-200">
                      APID: 0x{displayPacket.apid.toString(16).toUpperCase()}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[10px] text-slate-600">
                    <div>Subsystem: <strong className="text-slate-900">{displayPacket.subsystem}</strong></div>
                    <div>Sequence Count: <strong className="text-slate-900">#{displayPacket.sequenceCount}</strong></div>
                    <div>Packet Length: <strong className="text-slate-900">{displayPacket.packetLength} Bytes</strong></div>
                    <div>CRC-16 (x<sup>16</sup>+x<sup>12</sup>+x<sup>5</sup>+1): <strong className={displayPacket.crcPassed ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>{displayPacket.crcHex} ({displayPacket.crcPassed ? 'PASSED' : 'FAILED'})</strong></div>
                  </div>
                </div>

                {/* Hex Byte Dump */}
                <div className="space-y-1.5">
                  <span className="font-bold text-slate-600 block text-[10px] uppercase">
                    Raw Binary Hex Payload (CCSDS Telemetry Frame)
                  </span>
                  <div className="bg-slate-900 p-3 rounded-lg border border-slate-800 font-mono text-[11px] text-amber-300 break-all leading-relaxed shadow-inner">
                    {displayPacket.hexDump}
                  </div>
                </div>

                {/* Calibrated Engineering Units */}
                <div className="space-y-1.5">
                  <span className="font-bold text-slate-600 block text-[10px] uppercase">
                    Calibrated Engineering Telemetry Parameters
                  </span>
                  <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2 text-[11px] shadow-sm">
                    <div className="flex justify-between">
                      <span className="text-slate-600">RW-2 Current Draw:</span>
                      <span className={`font-bold ${
                        Number(displayPacket.parsedValues.rw2CurrentA) > 0.6 ? 'text-rose-600 animate-pulse' : 'text-emerald-700'
                      }`}>
                        {displayPacket.parsedValues.rw2CurrentA} A
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">RW-2 Bearing Temp:</span>
                      <span className={`font-bold ${
                        Number(displayPacket.parsedValues.rw2TempC) > 35 ? 'text-rose-600' : 'text-emerald-700'
                      }`}>
                        {displayPacket.parsedValues.rw2TempC} °C
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">28V Regulated Bus Voltage:</span>
                      <span className="text-sky-800 font-bold">{displayPacket.parsedValues.busVoltageV} V</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Battery State of Charge:</span>
                      <span className="text-emerald-700 font-bold">{displayPacket.parsedValues.batterySocPct}%</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">RCS Tank Transducer Pressure:</span>
                      <span className="text-slate-800 font-bold">{displayPacket.parsedValues.tankPressureBar} Bar</span>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="h-full flex items-center justify-center text-slate-400">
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
