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
  switch (subsystem) {
    case 'adcs': {
      const wheels = state.reactionWheels ?? [];
      const active = wheels.filter(w => w.isActive);
      const pool = active.length ? active : wheels;
      if (pool.some(w => isBad(w.status))) return 'faulted';
      if (pool.some(w => isWarn(w.status) || (typeof w.health === 'number' && w.health < 70))) return 'degraded';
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
      if (nodes.some(n => isWarn(n.status))) return 'degraded';
      return 'nominal';
    }
    case 'comms': {
      if (isBad(state.battery?.status) && !state.rf?.carrierLock) return 'faulted';
      if (!state.rf?.carrierLock || (typeof state.rf?.snrDb === 'number' && state.rf.snrDb < 3)) return 'degraded';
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
      if (health < 60 || alarms > 0) return 'faulted';
      if (health < 85) return 'degraded';
      return 'nominal';
    }
    default: {
      const health = state.globalHealth ?? 100;
      const alarms = state.activeAlarmsCount ?? 0;
      if (health < 60 || alarms > 0) return 'faulted';
      if (health < 85) return 'degraded';
      return 'nominal';
    }
  }
}