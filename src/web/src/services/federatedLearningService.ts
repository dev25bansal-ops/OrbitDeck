import { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';
import { getApiToken, clearApiToken } from './apiAuth';
import { deadlineSignal } from './httpDeadline';

/**
 * W59: deadline on every federated aggregator call.
 *
 * `sendUpdate` is called on a timer by the ML modal and `trainAndContributeToRound`
 * by the room round flow; `fetchRoundAccounting` by the round panel's poll. All
 * three were bare `fetch()` against a gateway that also hosts the room socket, so
 * a gateway that accepted the connection and stopped answering left each caller
 * awaiting forever — and `sendUpdate`'s 401 retry then never ran, so the
 * token-recovery path was unreachable exactly when the gateway was unhealthy.
 *
 * Minted PER ATTEMPT, never hoisted: `sendUpdate` re-POSTs the identical body
 * after a 401/403, and a hoisted (already-spent) signal would make that retry
 * fail for a reason that has nothing to do with auth.
 */
const FEDERATED_TIMEOUT_MS = 10_000;

/**
 * 4.3 Federated Learning Anomaly Detection — demo-grade, privacy-noised weight deltas.
 *
 * WEB-B15 (honesty fix): the noise added here is PRIVACY-NOISE, NOT formal differential
 * privacy — there is no sensitivity analysis and no per-update budget accounting, and the
 * delta is a client-computed aggregate. Do not present it as DP.
 * What IS done: the delta vector is L2-clipped to unit norm (bounding any single channel's
 * influence) BEFORE Gaussian noise is added, so the noise magnitude σ is meaningful
 * relative to a bounded signal.
 * A12/M4 (honesty refresh): "unauthenticated" was STALE — since REVIEW-1/SRV-M6 every
 * path authenticates its sender: the demo global-model path (POST weightUpdate) carries a
 * JWT Bearer token (apiAuth), and room-scoped rounds carry a room-scoped seat token whose
 * operatorId the gateway stamps into round accounting (see FEDERATED_ROUND_DISCLAIMER).
 * The two aggregation paths are labelled separately: the demo global model is a
 * seeded-prior aggregate for demonstration, not a production fleet model.
 *
 * WEB-B14 (baseline fix): the "global means" baseline used to be hardcoded literals that
 * did not match the actual ring channels (SOC off ~6, pressure off ~13 → 2/6 deltas were
 * permanent garbage). The baseline is now a running per-channel EMA of this client's own
 * recent window means — a LOCAL-ONLY BASELINE UNTIL A REAL AGGREGATOR EXISTS — so the
 * delta is a genuine drift signal instead of a fixed offset.
 *
 * Browser trains local model on ringBuffer window, sends weight Float64Array delta
 * (not raw telemetry) to POST /api/ml/federated/weightUpdate.
 * Addresses Global Landscape Report.md:195 moat via Chronos/TimesFM/MOMENT synthesis.
 */

export const FEDERATED_PRIVACY_DISCLAIMER =
  'privacy-noise (NOT formal differential privacy — no sensitivity clipping or budget accounting); ' +
  'contributions are JWT-authenticated client-computed deltas — room-scoped rounds identify ' +
  'operators in accounting, and the demo global-model path is a separately-labelled ' +
  'seeded-prior aggregate';

/**
 * ADV-05: room-scoped rounds upgrade the honesty label — contributions are
 * AUTHENTICATED (JWT operatorId) and the round accounting identifies every
 * participant. Updates remain NON-PRIVATE (no DP budget accounting); formal
 * differential privacy is out of scope.
 */
export const FEDERATED_ROUND_DISCLAIMER =
  'authenticated participants, non-private updates (operators are identifiable in round accounting; no formal differential privacy)';

/**
 * W59: the shape `fetchRoundAccounting` resolves to. Named so the guarded
 * `res.json()` cast in that method names a real thing instead of repeating an
 * inline structural type — a duplicated inline type is exactly how the two
 * silently drift.
 */
export interface FederatedRoundAccounting {
  openRound: {
    roundId: string;
    openedAt: number;
    contributions: Array<{
      operatorId: string;
      subsystem: string;
      samples: number;
      receivedAt: number;
    }>;
  } | null;
  latestReceipt: {
    result: {
      roundId: string;
      participants: string[];
      totalSamples: number;
      closedAt: number;
      federatedMeans: Record<string, number[]>;
    };
    digest: string;
    signature: string;
    algorithm: string;
  } | null;
  disclaimer: string;
}

/** ADV-05: a round-path rejection with the SERVER's reason (rate limit,
 *  not-a-seat, room gone) preserved for the UI — never collapsed. */
export class RoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoundError';
  }
}

/**
 * REVIEW-1 fix: thrown by sendUpdate when the aggregator still rejects the update as
 * unauthenticated (401/403) after a fresh-token retry. Lets the UI distinguish an auth
 * failure from the offline no-op (null return) path.
 */
export class FederatedAuthError extends Error {
  constructor(status: number) {
    super(`Federated update rejected with HTTP ${status} after token refresh`);
    this.name = 'FederatedAuthError';
  }
}

export interface FederatedUpdate {
  clientId: string;
  modelVersion: number;
  subsystem: 'adcs' | 'eps' | 'thermal' | 'sensor_solar';
  weightDelta: number[]; // mean delta per feature (length 6), L2-clipped to norm ≤ 1.0 + privacy noise (WEB-B15)
  samples: number; // WEB-B16: contributing frames only
  /**
   * W59 (ISS-15): the magnitude of the Gaussian noise added to the delta.
   *
   * RENAMED from `dpSigma`, and the rename is the point. The old name asserted a
   * guarantee this code does not provide: there is no epsilon, no delta, no
   * sensitivity analysis, and no budget accounting anywhere in this repo, so the
   * noise confers no formal differential privacy at all. `noiseSigma` says only
   * what the number is — the standard deviation of a perturbation — which is what a
   * reader is entitled to assume. The wire-protocol field name changed with it
   * (client, server and shared contracts together); see `MAX_NOISE_SIGMA` below.
   *
   * WHAT IT IS: a heuristic magnitude bound chosen so the perturbation is small
   * relative to the unit-norm signal it rides on.
   *
   * WHAT IT IS NOT: a differential privacy parameter. A real Gaussian mechanism is
   * only DP under (ε, δ) once a SENSITIVITY bound is established — the maximum L1
   * distance between the outputs of two adjacent datasets — and σ is then chosen
   * from that bound and an (ε, δ) pair. Neither input exists here: `weightDelta` is
   * a client-computed aggregate over a local window, not a statistic of a bounded
   * per-record contribution, so its sensitivity is unestablished and unbounded. The
   * L2 clip bounds the norm of the SIGNAL, which is a different and much weaker
   * property, and there is no budget accounting across updates, so repeated rounds
   * compose without any composition theorem being applied.
   *
   * Two further properties a real mechanism would require and this lacks: the draw
   * uses `Math.random()`, which is NOT a CSPRNG (see `gaussianNoise`); and each
   * client re-uses one σ forever, so even with a sensitivity bound the composition
   * across a user's lifetime of rounds is unaccounted for.
   *
   * This is a DOCUMENTATION fix, deliberately. Implementing genuine DP here is a
   * product decision, not a bug fix — the operator-facing labels
   * (`FEDERATED_PRIVACY_DISCLAIMER`, `FEDERATED_ROUND_DISCLAIMER`) already tell the
   * truth, and they must not be weakened to match the old field name.
   */
  noiseSigma: number;
  timestamp: string;
  /**
   * ADV-03: idempotency key for this contribution. `sendUpdate` re-POSTs the
   * identical body after a 401/403, and the gateway's handler is a
   * NON-idempotent accumulate (`featureMeans = newMeans; samples += samples;
   * version += 1` in src/server/src/server.ts, with write-through persistence).
   * A retry that lands twice applies the same delta at two different learning
   * rates and inflates `global.samples`.
   *
   * The gateway now CONSUMES this key: `POST /api/ml/federated/weightUpdate`
   * requires it, keys a bounded FIFO ack cache on
   * `${operatorId}:${contributionId}`, and replays the prior acknowledgement on
   * a repeat without re-applying. Keying on operatorId as well means one seat
   * cannot shadow another's acknowledgement. The room round path is idempotent
   * by construction because it is keyed on `operatorId` — that is the
   * asymmetry this key closed.
   */
  contributionId: string;
}

export interface GlobalModel {
  version: number;
  subsystems: Record<string, { featureMeans: number[]; featureScales: number[]; samples: number }>;
  updatedAt: string;
}

export interface ClippedDelta {
  delta: number[];
  originalNorm: number;
  wasClipped: boolean;
  maxNorm: number;
}

/**
 * WEB-B15: L2-clip a delta vector to `maxNorm` (default 1.0) before adding privacy noise,
 * so the noise σ is meaningful relative to a bounded signal. Non-finite entries are zeroed
 * first (a NaN delta must never reach the network layer).
 */
export function clipDeltaL2(delta: number[], maxNorm = 1.0): ClippedDelta {
  const safe = delta.map(v => (Number.isFinite(v) ? v : 0));
  const originalNorm = Math.sqrt(safe.reduce((s, v) => s + v * v, 0));
  if (originalNorm <= maxNorm || originalNorm === 0) {
    return { delta: safe, originalNorm, wasClipped: false, maxNorm };
  }
  const scale = maxNorm / originalNorm;
  return { delta: safe.map(v => v * scale), originalNorm, wasClipped: true, maxNorm };
}

function gaussianNoise(sigma: number): number {
  // Box-Muller
  const u1 = Math.random();
  const u2 = Math.random();
  const z = Math.sqrt(-2 * Math.log(Math.max(1e-9, u1))) * Math.cos(2 * Math.PI * u2);
  return z * sigma;
}

/** ADV-03: a fresh idempotency key per contribution. Uses crypto when
 *  available and falls back to a time+random composite. */
function newContributionId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `fed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// D-47 part 3: the client id is a per-session (memory-only) pseudonym. The
// previous implementation persisted `orbitdeck_federated_client_id` in
// localStorage — a permanent identifier surviving across sessions and browser
// profiles, written with no disclosure or consent surface anywhere in the
// product. A stable id is NOT functionally required: it only labels this
// session's own weight deltas, nothing server-side keys off it, and round
// accounting identifies participants by the operatorId from their seat token,
// not by this id. So the id is regenerated per page load and never stored.
// The legacy key, if a pre-fix build wrote one, is removed best-effort on
// every service construction (idempotent), and never re-written.
const LEGACY_CLIENT_ID_KEY = 'orbitdeck_federated_client_id';
let sessionClientId: string | null = null;

function getClientId(): string {
  // Best-effort AND idempotent: remove the id persisted by pre-fix builds.
  // Repeated no-ops are cheap and also catch a key restored mid-session.
  try {
    localStorage.removeItem(LEGACY_CLIENT_ID_KEY);
  } catch {
    // Storage unavailable or blocked — the id is memory-only either way.
  }
  if (!sessionClientId) {
    sessionClientId = `client_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
  return sessionClientId;
}

export class FederatedLearningService {
  private clientId: string;
  private modelVersion = 0;
  // WEB-B14: running per-channel EMA of this client's own window means — local-only baseline
  // until a real aggregator exists — keyed by subsystem.
  private baselineMeans: Map<string, number[]> = new Map();
  private static BASELINE_EMA_ALPHA = 0.2;

  /**
   * ADV-03: hard ceiling on the noise sigma. The gateway accepts
   * `noiseSigma <= 1`, which permits a post-noise L2 norm of ~2.65 against a
   * documented unit-norm influence bound that `aggregateRound` does not
   * re-clip. 1e-3 keeps the noise meaningful for aggregation while making the
   * influence bound hold by construction.
   *
   * W59 (ISS-15): renamed from `MAX_DP_SIGMA`. This is an INFLUENCE bound — it
   * keeps one seat from dominating an aggregate by noise scale, nothing more. It is
   * not a privacy parameter and carries no (ε, δ) meaning; see the long note on
   * `FederatedUpdate.noiseSigma` for why no such bound can be derived here.
   */
  private static MAX_NOISE_SIGMA = 1e-3;

  constructor() {
    try {
      this.clientId = getClientId();
    } catch {
      this.clientId = `client_${Math.random().toString(36).slice(2, 8)}`;
    }
  }

  /**
   * Train local model on ring buffer and compute weight delta.
   * weightDelta = (current window means) − (running local baseline, WEB-B14), L2-clipped
   * to unit norm and privacy-noised (WEB-B15). Real IsolationForest would send tree splits.
   */
  async trainLocal(
    ring: TelemetryRingBuffer,
    subsystem: FederatedUpdate['subsystem'] = 'adcs',
    noiseSigma = 1e-4,
  ): Promise<FederatedUpdate | null> {
    const count = ring.getCount();
    if (count < 50) {
      console.warn(`[Federated] Need 50+ samples, have ${count} — skipping`);
      return null;
    }
    // Collect channel means over ring (channel 0=alt, 3=roll, 6=rw1, 7=rw2, 8=rw2Temp, 9=busV, 10=soc, 11=pressure)
    const channelIndices = [6, 7, 8, 9, 10, 11];
    const sums = new Array(6).fill(0);
    const contribs = new Array(6).fill(0); // WEB-B16: count only CONTRIBUTING frames per channel
    let framesUsed = 0;
    for (let i = 0; i < count; i++) {
      const f = ring.getFrame(i);
      if (!f) continue; // defensive: gap in the ring
      framesUsed++;
      for (let c = 0; c < channelIndices.length; c++) {
        const v = f.values[channelIndices[c]];
        // WEB-B16: a missing/NaN channel value must not be averaged in as 0 (it used to drag
        // means toward zero — e.g. SOC ~91 averaged with fake zeros).
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        sums[c] += v;
        contribs[c]++;
      }
    }
    if (framesUsed === 0) {
      console.warn('[Federated] No contributing frames in window — skipping');
      return null;
    }
    // WEB-B16: divide by contributing frames only, per channel.
    const means: number[] = sums.map((s, c) => (contribs[c] > 0 ? s / contribs[c] : NaN));

    // WEB-B14: local-only baseline (EMA of previous window means) until a real aggregator exists.
    // The very first window initializes the baseline, so its delta is 0 by construction; later
    // deltas are genuine drift of recent telemetry vs this client's own running mean.
    const key = String(subsystem);
    let baseline = this.baselineMeans.get(key);
    if (!baseline) {
      baseline = means.map(m => (Number.isFinite(m) ? m : 0));
      this.baselineMeans.set(key, baseline);
    }
    const rawDelta = means.map((m, i) =>
      Number.isFinite(m) && Number.isFinite(baseline![i]) ? m - baseline![i] : 0,
    );
    // WEB-B15: L2-clip the delta (norm ≤ 1.0) BEFORE noise. The ordering is
    // correct and load-bearing: clip-then-noise is what the aggregate expects.
    const { delta: clipped } = clipDeltaL2(rawDelta, 1.0);
    // ADV-03: the sigma came straight from the caller and the server's own cap
    // (noiseSigma <= 1) permits a post-noise norm of ~2.65, while
    // `aggregateRound` in @shared/federatedRounds does NOT re-clip — the
    // documented "unit norm" influence bound is enforced ONLY here. Clamp to a
    // genuinely small value and re-clip, so one client cannot dominate the
    // round regardless of what it asks for.
    const effectiveSigma = Math.min(Math.max(noiseSigma, 0), FederatedLearningService.MAX_NOISE_SIGMA);
    const noisyRaw = clipped.map(d => d + gaussianNoise(effectiveSigma));
    const { delta: noisyDelta } = clipDeltaL2(noisyRaw, 1.0);
    // Advance the baseline EMA toward the current window AFTER computing the delta
    // (channels with no contributing data this window keep their previous baseline).
    const alpha = FederatedLearningService.BASELINE_EMA_ALPHA;
    this.baselineMeans.set(
      key,
      baseline.map((b, i) => (Number.isFinite(means[i]) ? b + alpha * (means[i] - b) : b)),
    );

    return {
      clientId: this.clientId,
      modelVersion: this.modelVersion,
      subsystem,
      weightDelta: noisyDelta,
      samples: framesUsed, // WEB-B16: contributing frames only
      noiseSigma: effectiveSigma,
      timestamp: new Date().toISOString(),
      // ADV-03: one id per contribution, reused verbatim by the 401/403 retry
      // so a duplicate POST is recognisable as the same contribution.
      contributionId: newContributionId(),
    };
  }

  /**
   * Send delta to server (do not send raw telemetry).
   * WEB-B15: the payload carries privacy-noise, NOT formal differential privacy (see module docstring).
   *
   * REVIEW-1 fix: the endpoint requires a JWT (SRV-M6). Mint a token once per session
   * (apiAuth.getApiToken — trainee role, no registration secret needed) and attach it as
   * a Bearer header; on 401/403 clear the cached token and retry ONCE with a fresh one.
   * If token minting fails (e.g. server offline) the historical offline no-op is kept:
   * return null and retry on the next window. A 401/403 that persists after the fresh-token
   * retry throws FederatedAuthError so the UI can distinguish auth failure from offline.
   */
  async sendUpdate(update: FederatedUpdate): Promise<GlobalModel | null> {
    // W59: the signal is minted INSIDE `post`, so the 401/403 retry below is a
    // genuinely fresh request rather than a replay onto a spent abort signal.
    const post = (token: string) => fetch('/api/ml/federated/weightUpdate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(update),
      signal: deadlineSignal(FEDERATED_TIMEOUT_MS),
    });
    try {
      const token = await getApiToken();
      if (!token) {
        console.warn('[Federated] No mission token available — aggregator treated as unavailable, will retry next window');
        return null;
      }
      let res = await post(token);
      if (res.status === 401 || res.status === 403) {
        // Stale/expired token — drop the cache, mint fresh, retry once.
        clearApiToken();
        const fresh = await getApiToken();
        if (!fresh) return null; // mint failed (offline) — offline no-op
        res = await post(fresh);
      }
      if (res.status === 401 || res.status === 403) {
        throw new FederatedAuthError(res.status);
      }
      if (!res.ok) {
        console.warn('[Federated] Server rejected update', res.status);
        return null;
      }
      // W59: guarded. `.json()` rejects on a truncated body or an HTML error
      // page from a proxying gateway, and the old bare await turned that into the
      // generic "Network error reaching the federated round endpoint" — losing
      // the one distinction the UI needs (server-said-no vs we-could-not-read).
      const global = (await res.json().catch(() => null)) as GlobalModel | null;
      if (!global || typeof global.version !== 'number') {
        console.warn('[Federated] Aggregator returned an unreadable body on a 2xx — treating as unavailable.');
        return null;
      }
      this.modelVersion = global.version;
      console.log(`[Federated] Global model v${global.version} updated with ${update.samples} local samples (privacy-noise σ=${update.noiseSigma}; not formal DP)`);
      return global;
    } catch (e) {
      if (e instanceof FederatedAuthError) throw e; // surfaced to the UI, not swallowed as "offline"
      console.warn('[Federated] Network error, will retry next window', e);
      return null;
    }
  }

  /**
   * One-shot: train + send. Call every ~5 min or on 600-sample window.
   */
  async trainAndSend(ring: TelemetryRingBuffer, subsystem: FederatedUpdate['subsystem'] = 'adcs'): Promise<GlobalModel | null> {
    const update = await this.trainLocal(ring, subsystem);
    if (!update) return null;
    return this.sendUpdate(update);
  }

  // ── ADV-05: room-scoped federated rounds ─────────────────────────────────
  // Rounds run over the ENH-07 room layer: seats contribute their (already
  // L2-clipped, privacy-noised) deltas to a room round; the instructor/host
  // closes it; the gateway runs deterministic FedAvg and signs the receipt.
  // The seat-identity token (room-scoped) carries the operatorId the gateway
  // stamps into the round accounting.

  /** Train locally and contribute to the room's open round.
   *  Returns the acceptance ack, null when offline/insufficient samples,
   *  or throws a RoundError carrying the SERVER's rejection reason so the UI
   *  can distinguish rate-limit (429) from dis-seating (403) from room-gone
   *  (404) — never collapsed into one generic string. */
  async trainAndContributeToRound(
    ring: TelemetryRingBuffer,
    roomId: string,
    subsystem: FederatedUpdate['subsystem'] = 'adcs',
    noiseSigma = 1e-4,
  ): Promise<{ roundId: string; contributions: number } | null> {
    const update = await this.trainLocal(ring, subsystem, noiseSigma);
    if (!update) return null;
    const { getRoomScopedApiToken } = await import('./socketService');
    const token = await getRoomScopedApiToken();
    if (!token) {
      throw new RoundError('No seat token available — join the room from the Room console first');
    }
    try {
      const res = await fetch('/api/ml/federated/roundContribution', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          roomId,
          subsystem: update.subsystem,
          weightDelta: update.weightDelta,
          samples: update.samples,
          noiseSigma: update.noiseSigma,
        }),
        signal: deadlineSignal(FEDERATED_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new RoundError(`${body.error ?? `HTTP ${res.status}`} (${res.status})`);
      }
      // W59: guarded — an unreadable 202 is a RoundError, not a bare SyntaxError
      // that the catch below would relabel as a network error.
      const ack = (await res.json().catch(() => null)) as {
        roundId: string;
        contributions: number;
      } | null;
      if (!ack || typeof ack.roundId !== 'string') {
        throw new RoundError('Round contribution accepted but its acknowledgement could not be read');
      }
      console.log(`[Federated] Contributed to ${ack.roundId} (${ack.contributions} contribution(s) — ${FEDERATED_ROUND_DISCLAIMER})`);
      return ack;
    } catch (e) {
      if (e instanceof RoundError) throw e;
      throw new RoundError('Network error reaching the federated round endpoint');
    }
  }

  /** Round accounting + latest receipt for the seat's room. */
  async fetchRoundAccounting(roomId: string): Promise<FederatedRoundAccounting | null> {
    const { getRoomScopedApiToken } = await import('./socketService');
    const token = await getRoomScopedApiToken();
    if (!token) return null;
    try {
      const res = await fetch(`/api/ml/federated/rounds/${encodeURIComponent(roomId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: deadlineSignal(FEDERATED_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      // W59: guarded. A bare `await res.json()` here threw out of the function on a
      // malformed 200, so the round panel's poll got an unhandled rejection rather
      // than the documented `null` — and `null` is what the caller already treats as
      // "accounting unavailable, keep the last view".
      return (await res.json().catch(() => null)) as FederatedRoundAccounting | null;
    } catch (err) {
      // W59: warn-with-context. This is the module's one SILENT path and it stays
      // silent deliberately — the round panel polls this on an interval, and a
      // reachable aggregator that has no open round answers 404 constantly, so a
      // warning per tick would train the console to ignore the one that matters.
      // The error is still attached so a developer can tell which failure it was.
      console.debug('[Federated] Round accounting unavailable:', err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  /** Close the room's open round (instructor/host seat). Returns the signed
   *  receipt or an error message. */
  async closeRound(roomId: string): Promise<{ ok: true; receipt: unknown } | { ok: false; error: string }> {
    const { getRoomScopedApiToken } = await import('./socketService');
    const token = await getRoomScopedApiToken();
    if (!token) return { ok: false, error: 'No seat token available' };
    try {
      const res = await fetch(`/api/ml/federated/closeRound/${encodeURIComponent(roomId)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: deadlineSignal(FEDERATED_TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; [k: string]: unknown };
      if (!res.ok) return { ok: false, error: body.error ?? `HTTP ${res.status}` };
      return { ok: true, receipt: body };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}

export const federatedLearningService = new FederatedLearningService();
