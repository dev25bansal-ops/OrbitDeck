import React, { useSyncExternalStore } from 'react';
import { subscribeBackdrop, getBackdropSnapshot } from './neighbourhoodBackdropLoader';

/**
 * Neighbourhood backdrop badge (viewer header, next to the render-quality
 * line). Reads the loader store via useSyncExternalStore — the
 * BusIntegrityBadge pattern — and renders NOTHING while the backdrop is
 * simply off-by-flag (the default): the label only appears when the pilot
 * is armed or has something honest to report. Live states always carry
 * "estimated backdrop — not twin truth".
 */
export const NeighbourhoodBackdropBadge: React.FC = React.memo(function NeighbourhoodBackdropBadge() {
  const snap = useSyncExternalStore(subscribeBackdrop, getBackdropSnapshot, getBackdropSnapshot);
  if (snap.status === 'off' && snap.offReason === 'flag-off') return null;
  return <span className="text-mcc-dim">{snap.badge}</span>;
});
