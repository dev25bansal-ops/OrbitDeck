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
    const sums = new Array<number>(width).fill(0);
    let weights = 0;
    const cap = capBySubsystem.get(subsystem) ?? 0;
    for (const c of list) {
      const w = Math.min(c.samples, Math.max(1, cap));
      for (let i = 0; i < width; i++) sums[i] += c.weightDelta[i] * w;
      weights += w;
      totalSamples += w;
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
