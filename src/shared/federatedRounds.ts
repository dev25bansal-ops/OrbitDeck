/**
 * ADV-05: Federated anomaly detection — room-scoped rounds contract.
 *
 * A round: seats in a mission room train locally on their own ring buffers
 * (see src/web/src/services/federatedLearningService.ts — L2-clipped, noisy
 * deltas, NEVER raw telemetry), contribute them to the gateway through the
 * authenticated weightUpdate path, and the gateway aggregates with
 * deterministic FedAvg when the round closes.
 *
 * HONESTY CONTRACT (upgraded from the demo stub's labels, still not formal
 * differential privacy): participants are AUTHENTICATED operators (JWT
 * operatorId), updates are NON-PRIVATE (the operator can be identified from
 * the round accounting; there is no sensitivity analysis or per-update
 * budget accounting). This module deliberately contains no DP machinery —
 * formal DP is out of scope and any such claim would be dishonest.
 *
 * Determinism: FedAvg sums contributions in sorted-operatorId order and the
 * aggregation uses no randomness, so a round over the same contribution set
 * is bit-reproducible — asserted by tests. The canonical-JSON receipt
 * digest follows the AAR certificate-hash pattern (persistence.ts): stable
 * key ordering, no wall-clock inside the hashed payload.
 */

export type FederatedSubsystem = 'adcs' | 'eps' | 'thermal' | 'sensor_solar';

/**
 * Canonical subsystem allowlist (architecture pass: the server validated
 * against inline literals duplicated in two routes — they can now only
 * drift from this list by failing the depth tests).
 */
export const FEDERATED_SUBSYSTEMS: readonly FederatedSubsystem[] = [
  'adcs',
  'eps',
  'thermal',
  'sensor_solar',
];

/** One seat's contribution to a round (never raw telemetry). */
export interface RoundContribution {
  /** Gateway-stamped operator id (JWT) — authenticated participant. */
  operatorId: string;
  /** Client-reported sample count behind the delta (1..10000, validated). */
  samples: number;
  subsystem: FederatedSubsystem;
  /** Length-6 weight delta, L2-clipped to unit norm + client privacy noise. */
  weightDelta: number[];
  /** Wall-clock when the gateway ACCEPTED the contribution (ms). */
  receivedAt: number;
}

/** The aggregated result of a closed round. */
export interface RoundResult {
  roundId: string;
  roomId: string;
  /** Contribution operatorIds in AGGREGATION order (sorted). */
  participants: string[];
  /** Per-subsystem weighted means — the FedAvg output. */
  federatedMeans: Partial<Record<FederatedSubsystem, number[]>>;
  totalSamples: number;
  closedAt: number;
}

/** Median of an ASCENDING-sorted numeric array. Even counts take the mean of
 *  the two middle elements (the upper element alone biases the estimator
 *  upward); an empty array is 0, which is unreachable here because every
 *  subsystem bucket holds at least one contribution. Pure function of the
 *  sorted values, so it stays deterministic for any arrival order. */
function medianSorted(values: number[]): number {
  const len = values.length;
  if (len === 0) return 0;
  const mid = Math.floor(len / 2);
  return len % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

/**
 * L2-clip a weight delta to the unit sphere — the canonical form the
 * `RoundContribution.weightDelta` contract documents ("L2-clipped to unit
 * norm"). Non-finite components become 0 rather than propagating a NaN that
 * would poison the whole subsystem mean and the signed receipt.
 *
 * A zero (or empty) vector is returned unchanged: its norm is already within
 * the bound, and dividing by a zero norm would manufacture NaNs.
 */
export function l2ClipUnit(v: readonly number[]): number[] {
  let sumSquares = 0;
  for (const x of v) {
    const c = Number.isFinite(x) ? x : 0;
    sumSquares += c * c;
  }
  const norm = Math.sqrt(sumSquares);
  if (!(norm > 1)) return v.map((x) => (Number.isFinite(x) ? x : 0));
  return v.map((x) => (Number.isFinite(x) ? x / norm : 0));
}

/**
 * True when a weight delta already satisfies the unit-norm bound.
 *
 * The epsilon absorbs floating-point accumulation: a vector that was clipped
 * in a different runtime can land a few ULPs above 1.0, and rejecting that
 * would make the round fail for a value that is mathematically in bounds.
 */
export function weightDeltaNormIsBounded(v: readonly number[]): boolean {
  let sumSquares = 0;
  for (const x of v) {
    if (!Number.isFinite(x)) return false;
    sumSquares += x * x;
  }
  return Math.sqrt(sumSquares) <= 1 + 1e-9;
}

/** FedAvg over normalized feature-space deltas, deterministic by construction.
 *  Weighted by sample count; contributions are summed in SORTED-operatorId
 *  order (floating-point addition order matters for bit-reproducibility).
 *  Samples are client-reported, so the influence of any single seat is
 *  bounded: each contribution's effective weight is capped at the MEDIAN
 *  contribution's samples ×4 — for even counts the median is the mean of the
 *  two middle claims (a 10 000-sample claim cannot dominate four honest
 *  50-sample seats; medians are order-independent, so determinism survives
 *  the cap).
 *  Returns the per-subsystem weighted mean delta (same length as each
 *  contribution's weightDelta). */
export function aggregateRound(
  contributions: RoundContribution[]
): { federatedMeans: Partial<Record<FederatedSubsystem, number[]>>; totalSamples: number } {
  const sorted = [...contributions].sort((a, b) =>
    a.operatorId < b.operatorId ? -1 : a.operatorId > b.operatorId ? 1 : 0
  );
  for (const c of sorted) {
    if (typeof c.samples !== 'number' || !Number.isFinite(c.samples) || c.samples < 1) {
      throw new Error(
        `aggregateRound: invalid sample count ${c.samples} for ${c.operatorId} — must be a positive finite number`,
      );
    }
  }
  // Per-subsystem sample cap: median × 4 over the SORTED list (medians are
  // independent of arrival order — determinism holds).
  const computeCapped = (list: RoundContribution[]): Map<string, number> => {
    const capMap = new Map<string, number>();
    const bySub = new Map<FederatedSubsystem, number[]>();
    for (const c of list) {
      const arr = bySub.get(c.subsystem) ?? [];
      arr.push(c.samples);
      bySub.set(c.subsystem, arr);
    }
    for (const [subsystem, samples] of bySub) {
      const s = [...samples].sort((a, b) => a - b);
      capMap.set(subsystem, medianSorted(s) * 4);
    }
    return capMap;
  };
  const capBySubsystem = computeCapped(sorted);
  const bySubsystem = new Map<FederatedSubsystem, RoundContribution[]>();
  for (const c of sorted) {
    const list = bySubsystem.get(c.subsystem) ?? [];
    list.push(c);
    bySubsystem.set(c.subsystem, list);
  }
  const federatedMeans: Partial<Record<FederatedSubsystem, number[]>> = {};
  let totalSamples = 0;
  for (const [subsystem, list] of bySubsystem) {
    const width = list[0].weightDelta.length;
    // FED-1: `width` was taken from the first contribution with NO length
    // check. A later, shorter `weightDelta` made `c.weightDelta[i]` undefined,
    // so `sums[i] += undefined` produced NaN — poisoning the whole subsystem's
    // federatedMeans, which then flows into `roundResultCanonical` and the
    // SIGNED round receipt. The HTTP route validates length 6, but this is a
    // pure exported function and must not rely on a caller remembering.
    for (const c of list) {
      if (c.weightDelta.length !== width) {
        throw new Error(
          `aggregateRound: weightDelta width mismatch for ${c.operatorId} — got ${c.weightDelta.length}, expected ${width}`,
        );
      }
      // FED-2: the "L2-clipped to unit norm" contract documented at the top of
      // this file was enforced ONLY client-side, so the server accepted an
      // arbitrary delta (e.g. [10,10,10,10,10,10], norm ~24.5) from a buggy or
      // compromised client. One such contribution dominates the FedAvg mean
      // arbitrarily, and the result is written into the SIGNED round receipt.
      // Enforce the norm here so a bad contribution can never silently skew a
      // round even if a future caller forgets to clip. Call sites should clip
      // with `l2ClipUnit` BEFORE submitting; this is the defensive backstop.
      if (!weightDeltaNormIsBounded(c.weightDelta)) {
        throw new Error(
          `aggregateRound: weightDelta L2 norm exceeds the unit-norm bound for ${c.operatorId} — clip with l2ClipUnit first`,
        );
      }
    }
    const sums = new Array<number>(width).fill(0);
    let weights = 0;
    const cap = capBySubsystem.get(subsystem) ?? 0;
    for (const c of list) {
      const w = Math.min(c.samples, Math.max(1, cap));
      for (let i = 0; i < width; i++) sums[i] += c.weightDelta[i] * w;
      weights += w;
      // The RAW sample count, not the capped weight `w`. The median×4 cap exists
      // to stop one operator dominating the MEAN; it must not silently deflate
      // the sample total that is reported in the signed receipt.
      totalSamples += c.samples;
    }
    federatedMeans[subsystem] = weights > 0 ? sums.map((s) => s / weights) : new Array<number>(width).fill(0);
  }
  return { federatedMeans, totalSamples };
}

/** Canonical-JSON round digest (the receipt's hashed bytes). Key order is
 *  insertion-stable by construction; NO wall-clock fields inside. */
export function roundResultCanonical(r: {
  roundId: string;
  roomId: string;
  participants: string[];
  federatedMeans: Partial<Record<FederatedSubsystem, number[]>>;
  totalSamples: number;
}): string {
  // Sort mean arrays' subsystem keys so two identical rounds on different
  // insertion orders hash the same.
  const subsystems = Object.keys(r.federatedMeans).sort();
  const orderedMeans: Record<string, number[]> = {};
  for (const k of subsystems) orderedMeans[k] = r.federatedMeans[k as FederatedSubsystem]!;
  return JSON.stringify({
    roundId: r.roundId,
    roomId: r.roomId,
    participants: r.participants,
    federatedMeans: orderedMeans,
    totalSamples: r.totalSamples,
  });
}

/** Round accounting entry — what each participant's UI renders. */
export interface RoundReceipt {
  result: RoundResult;
  /** Hex digest of roundResultCanonical(result). */
  digest: string;
  /** RS256 signature over the digest bytes (base64) — the gateway signs. */
  signature: string;
  /** Signing algorithm, for verification routing. */
  algorithm: 'RS256' | 'HS256';
}
