/**
 * P3 spatial seat model (display-only).
 *
 * Maps a multiplayer room seat (host / trainee / observer / instructor) to a
 * spatial standpoint around the volumetric satellite display. The SRD has no
 * tracked controllers in this viewer; seats are NAMED standpoints with a
 * position + look-at offset, so the follower 3D frame can show where each
 * seat sits relative to the satellite without any new uplink — the seat
 * manifest arrives on the existing `session_state_update` / mirror stream.
 *
 * Deterministic + allocation-free: results are written into caller-provided
 * vectors via out params so the frame loop never allocates (the
 * earthFrameLoopContract pattern). All functions are pure.
 */

export type SeatRole = 'instructor' | 'trainee' | 'observer' | 'host';

export interface SeatStandpoint {
  /** Display name for the seat label. */
  label: string;
  /** Offset from the satellite root in world units (SRD volume ~1 m). */
  position: [number, number, number];
  /** Look-at offset relative to the satellite root. */
  lookAt: [number, number, number];
  /** Suggested camera distance so the seat label stays inside the volume. */
  radius: number;
}

export const SPATIAL_SEATS: Record<SeatRole, SeatStandpoint> = {
  host:       { label: 'HOST (physics)',   position: [0.42, 0.06, 0.30],  lookAt: [0, 0, 0],      radius: 0.55 },
  instructor: { label: 'INSTRUCTOR',       position: [-0.42, 0.06, 0.30], lookAt: [0, 0, 0],      radius: 0.55 },
  trainee:    { label: 'TRAINEE',          position: [0.00, 0.10, -0.46], lookAt: [0, 0, 0],      radius: 0.60 },
  observer:   { label: 'OBSERVER',         position: [0.00, 0.16, 0.48],  lookAt: [0, 0, 0],      radius: 0.65 },
};

/** Resolve a role to its standpoint; unknown roles fall back to observer (read-only, outermost). */
export function seatStandpointFor(role: string | undefined): SeatStandpoint {
  if (role === 'instructor' || role === 'trainee' || role === 'host') return SPATIAL_SEATS[role];
  return SPATIAL_SEATS.observer;
}

/**
 * Write the world position of a seat standpoint into `out` (3 array).
 * Returns the same array for chaining; never allocates.
 */
export function seatWorldPosition(role: string | undefined, anchor: readonly [number, number, number], out: [number, number, number]): [number, number, number] {
  const s = seatStandpointFor(role);
  out[0] = anchor[0] + s.position[0];
  out[1] = anchor[1] + s.position[1];
  out[2] = anchor[2] + s.position[2];
  return out;
}

/** Assert a standpoint sits inside the SRD 0.34 x 0.14 m content volume envelope. */
export function isWithinVolume(s: SeatStandpoint, halfExtents: readonly [number, number]): boolean {
  return Math.abs(s.position[0]) <= halfExtents[0] + 1e-9
    && Math.abs(s.position[1]) <= halfExtents[1] + 1e-9;
}
