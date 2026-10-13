/**
 * W59 — FDIR checklist auto-binding extracted out of FDIRChecklistPanel.tsx.
 *
 * WHY THIS FILE EXISTS: `getSubsystemHealth` is a PURE function of
 * (SubsystemType, SatelliteState) — no React, no JSX, no component state — yet
 * it was exported from the panel's `.tsx`, which tripped
 * `react/only-export-components`: Fast Refresh only hot-patches a module whose
 * exports are all components, so editing the checklist markup forced a full
 * reload of the FDIR chunk. The band TYPE it returns moved with it, because a
 * type exported alongside it from the same module would otherwise keep the
 * component module's public surface half-moved and make the next reader hunt
 * for which file owns the contract.
 *
 * Both symbols are re-exported from FDIRChecklistPanel.tsx, so every existing
 * importer (including suites that import them only to assert on them) keeps
 * its current path. The body below is the original implementation verbatim —
 * this split is a move, not a rewrite.
 */

import type {
  ComponentStatus,
  SatelliteState,
  SubsystemType,
} from '../../types/satellite';

export type SubsystemHealthBand = 'nominal' | 'degraded' | 'faulted';

/**
 * §3.A — FDIR checklist auto-binding: derive a per-subsystem health band from the live
 * twin state, mirroring the conventions used by the AAR's subsystemIntegrityPcts
 * (useSatelliteState.ts:226-231): adcs ← active reaction wheels, eps ← battery, thermal ←
 * thermal-node limit excursions, comms ← RF carrier lock. payload/obc/propulsion fall
 * back to the twin-wide globalHealth proxy since no dedicated per-component telemetry
 * is aggregated for them in SatelliteState.
 */
export function getSubsystemHealth(subsystem: SubsystemType, state: SatelliteState): SubsystemHealthBand {
  if (!state) return 'faulted';

  const isBad = (s?: ComponentStatus) => s === 'critical' || s === 'emergency' || s === 'offline';
  const isWarn = (s?: ComponentStatus) => s === 'warning' || s === 'recovering';
  /**
   * A channel value that is a NUMBER but not FINITE (NaN / ±Inf) is UNREADABLE,
   * not healthy. Every `value < limit` / `value > limit` comparison against it is
   * false, so without this guard a missing or corrupt reading rolls straight into
   * 'nominal' — optimistic fabrication: the rollup certifies a subsystem healthy on
   * the strength of a reading it could not actually read. `typeof NaN === 'number'`
   * is true, so a bare type check does NOT catch it. The AAR's own integrity grid
   * refuses to do this (hasUnreadableIntegrity / fmtPct → '—'), and the twin's
   * honesty contract says absent telemetry must never masquerade as a measurement.
   * Non-finite is therefore a 'degraded' (cannot certify nominal) signal.
   */
  const isUnreadable = (v: unknown) => typeof v === 'number' && !Number.isFinite(v);
  switch (subsystem) {
    case 'adcs': {
      const wheels = state.reactionWheels ?? [];
      const active = wheels.filter(w => w.isActive);
      const pool = active.length ? active : wheels;
      if (pool.some(w => isBad(w.status))) return 'faulted';
      // A non-finite wheel health (a channel with no usable reading) cannot certify
      // nominal — `NaN < 70` is false, so it must be caught explicitly, not by the
      // floor comparison. See isUnreadable above.
      if (pool.some(w => isWarn(w.status) || isUnreadable(w.health) || (typeof w.health === 'number' && w.health < 70))) return 'degraded';
      return 'nominal';
    }
    case 'eps': {
      if (isBad(state.battery?.status)) return 'faulted';
      const cells = state.battery?.cells ?? [];
      if (isWarn(state.battery?.status) || cells.some(c => isWarn(c.status) || isBad(c.status))) return 'degraded';
      return 'nominal';
    }
    case 'thermal': {
      const nodes = state.thermalNodes ?? [];
      if (nodes.some(n => isBad(n.status) || (typeof n.temperatureC === 'number' && typeof n.maxTempLimitC === 'number' && n.temperatureC > n.maxTempLimitC) || (typeof n.temperatureC === 'number' && typeof n.minTempLimitC === 'number' && n.temperatureC < n.minTempLimitC))) return 'faulted';
      // A non-finite temperature reading can't be certified in-limits (NaN > limit and
      // NaN < limit are both false), so it degrades rather than nominating.
      if (nodes.some(n => isWarn(n.status) || isUnreadable(n.temperatureC))) return 'degraded';
      return 'nominal';
    }
    case 'comms': {
      if (isBad(state.battery?.status) && !state.rf?.carrierLock) return 'faulted';
      // A non-finite SNR (a channel with no usable reading) can't be certified above the
      // 3 dB margin, so it degrades — `NaN < 3` is false and would otherwise pass it.
      if (!state.rf?.carrierLock || isUnreadable(state.rf?.snrDb) || (typeof state.rf?.snrDb === 'number' && state.rf.snrDb < 3)) return 'degraded';
      return 'nominal';
    }
    // payload / obc / propulsion: fall back to the twin-wide health scalar when no dedicated
    // telemetry is aggregated on SatelliteState.
    case 'propulsion': {
      if (state.propulsion) {
        if (isBad(state.propulsion.status)) return 'faulted';
        if (isWarn(state.propulsion.status)) return 'degraded';
        return 'nominal';
      }
      const health = state.globalHealth ?? 100;
      const alarms = state.activeAlarmsCount ?? 0;
      // A non-finite global health (the twin can produce one — see isUnreadable) is a
      // missing reading, not a 100: `NaN < 60` / `NaN < 85` are both false, so without
      // this it certifies nominal on a value that was never read.
      if (isUnreadable(health)) return 'degraded';
      if (health < 60 || alarms > 0) return 'faulted';
      if (health < 85) return 'degraded';
      return 'nominal';
    }
    default: {
      const health = state.globalHealth ?? 100;
      const alarms = state.activeAlarmsCount ?? 0;
      // Same non-finite guard as the propulsion proxy: a missing global health is not a 100.
      if (isUnreadable(health)) return 'degraded';
      if (health < 60 || alarms > 0) return 'faulted';
      if (health < 85) return 'degraded';
      return 'nominal';
    }
  }
}