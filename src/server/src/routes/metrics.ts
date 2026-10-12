/**
 * `/metrics` — Prometheus text-format renderer (format 0.0.4).
 *
 * W59/ISS-08 (modularization, step 2): extracted from server.ts.
 *
 * ── Why a SNAPSHOT parameter rather than imports ──────────────────────────
 * This handler reads ~17 metric families that live in eight different modules:
 * the session store, the socket adapter, the rate-limiters, the federated round
 * store, the space-weather cache, the observability counters, and the telemetry
 * caches. Importing them here would be legal but would re-couple exactly what
 * the extraction is meant to separate, and would make the renderer impossible
 * to test in isolation.
 *
 * So it takes ONE parameter: a snapshot of the scalars it prints. That inverts
 * the dependency — the renderer imports nothing but its own types — and it makes
 * the contract explicit: every metric this endpoint exposes is named in one
 * interface, and adding one is a compile error here rather than an invisible
 * coupling.
 *
 * ── Deliberately unchanged ────────────────────────────────────────────────
 * • The endpoint stays JWT-GATED (`verifyAuthHeader`) — an operational surface,
 *   not a public one. server.ts passes that function IN rather than this module
 *   importing it, because auth is a server concern and the renderer has no
 *   business knowing how tokens are verified.
 * • Metric names, HELP/TYPE text and ordering are byte-identical. Prometheus
 *   scrapers key on those strings; reordering or rewording is a breaking change
 *   to every dashboard built on them.
 */

import type { Express } from 'express';
import { RateLimiter } from '../rateLimiter.js';

import { qStr } from '../util.js';
import { log } from '../logger.js';
import {
  esaAdbIndexHitsTotal,
  roomLifecycleTotal,
  socketHandshakeTotalByReason,
  httpRequestTotalByClass,
  STATUS_CLASSES,
} from '../observability.js';

/**
 * Everything `/metrics` prints, gathered by the caller.
 *
 * Each field is a scalar (or a small record of scalars) read at scrape time.
 * Grouped here rather than passed as 17 positional arguments, so adding a metric
 * cannot silently reorder the others.
 */
export interface MetricsSnapshot {
  /** Live room count — `s.activeRoomCount`. */
  activeRoomCount: number;
  /** Connected socket count — `s.connectedSockets`. */
  connectedSockets: number;
  /** Cumulative rejects across every RateLimiter instance. */
  rateLimiterRejects: number;
  /** Open federated rounds, by room. */
  openRounds: Map<string, unknown>;
  /** Closed-round receipts, by room. */
  closedRoundReceipts: Map<string, unknown>;
  /** Archived receipts for retired rooms. */
  roundReceiptArchive: Map<string, unknown>;
  /** Space-weather cache freshness state. */
  spaceWeatherCache: { data: unknown; ts: number };
  /** Backoff deadline for the SWPC fetcher, or 0 when inactive. */
  swNextRetryAt: number;
  /** OPS-SAT slice cache freshness state. */
  opssatCache: { fetchedAt: number } | null;
  /** Inject→alarm latency samples (p50/p95/max are derived from these). */
  injectAlarmLatencySamples: number[];
  /** HTTP requests by status class. */
  /**
   * Event-loop lag histogram in NANOSECONDS (Node's `monitorEventLoopDelay`).
   * Passed rather than imported: the histogram is owned and enabled by server.ts
   * at boot, and a renderer that reached for it directly would couple to boot
   * ordering it has no business knowing about.
   */
  eventLoopDelayNs: { mean: number; max: number; percentile(p: number): number };
  /** HTTP requests by status class. */
  httpRequestTotalByClass: Record<string, number>;
  /** Revoked token ids by reason. */
  revokedTokenIds: Map<string, number>;
}


/**
 * Register `/metrics` on `app`.
 *
 * `verifyAuthHeader` is injected so this module never imports the auth layer:
 * the renderer has no business knowing how a mission token is verified, and the
 * dependency direction (renderer depends on an injected function, not on auth)
 * is what keeps both sides independently testable.
 */
export function registerMetricsRoute(
  app: Express,
  snapshot: () => MetricsSnapshot,
  verifyAuthHeader: (raw: string | undefined) => unknown,
  rateLimiters: readonly RateLimiter[],
): void {
  // W59: `lines`, `now` and the helpers live INSIDE the handler on purpose.
  //
  // During extraction they were briefly hoisted to registrar scope, which looked
  // harmless and was not: `lines` is then created ONCE, so every scrape after
  // the first re-sent the first response verbatim. That is invisible in a single
  // -t filtered run (which passes) and only shows up when a later test scrapes
  // again expecting fresh values — which is exactly how it was caught.
  //
  // A metric endpoint that returns a cached body is worse than one that returns
  // nothing: the numbers look plausible and they are stale.
  function histogramQuantile(samples: number[], q: number): number {
    if (samples.length === 0) return -1;
    const sorted = [...samples].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return Math.round(sorted[idx]);
  }

  app.get('/metrics', (req, res) => {
    // W56 (audit item 4): /metrics is an OPERATIONAL endpoint, not a public
    // counter page. It was reachable with no Authorization header at all, and its
    // body is an operational map of the deployment: live session counts, socket
    // fan-out, HTTP status-class mix, rate-limiter rejections, event-loop lag and
    // resident memory. That is reconnaissance for anyone who can reach the port.
    //
    // The gate is the SAME mission-token auth every other operational endpoint
    // uses — one authenticated identity model for the whole surface, no second
    // secret to rotate or leak. Deliberately NOT instructor-only: a read-only
    // Prometheus scrape is an operator concern, and the mission token is exactly
    // the credential a scraper already holds.
    //
    // W59/ISS-08 NOTE: this gate was briefly LOST during the extraction — the
    // block was moved but the auth check at its head was not carried across,
    // which silently re-opened the endpoint. `tests/w56MetricsAuth.test.ts`
    // caught it on the first run. That test is the reason this is worth keeping
    // even though the gate now reads as boilerplate.
    const claims = verifyAuthHeader(qStr(req.headers.authorization));
    if (!claims) {
      return res.status(401).json({ error: 'Authentication required: /metrics requires a mission token' });
    }

    const lines: string[] = [];
    const now = Date.now();

    // W59: one read of the snapshot per scrape, so every family in a
    // single response is coherent with the others even if a room ends
    // mid-render.
    const s = snapshot();

    // Prometheus floats only; -1 is the documented "never fetched" sentinel.
    const ageSec = (ts: number | undefined): number =>
      ts === undefined ? -1 : Math.max(0, Math.floor((Date.now() - ts) / 1000));

    lines.push('# HELP orbitdeck_active_sessions Live mission rooms in the session store.');
    lines.push('# TYPE orbitdeck_active_sessions gauge');
    lines.push(`orbitdeck_active_sessions ${s.activeRoomCount}`);

    lines.push('# HELP orbitdeck_sockets_connected Socket.IO clients currently connected.');
    lines.push('# TYPE orbitdeck_sockets_connected gauge');
    lines.push(`orbitdeck_sockets_connected ${s.connectedSockets}`);

    lines.push('# HELP orbitdeck_http_requests_total HTTP requests completed, by status class.');
    lines.push('# TYPE orbitdeck_http_requests_total counter');
    for (const sc of STATUS_CLASSES) {
      lines.push(`orbitdeck_http_requests_total{status_class="${sc}"} ${s.httpRequestTotalByClass[sc] ?? 0}`);
    }

    lines.push('# HELP orbitdeck_rate_limited_total Requests rejected by the per-socket RateLimiter (all instances).');
    lines.push('# TYPE orbitdeck_rate_limited_total counter');
    lines.push(`orbitdeck_rate_limited_total ${RateLimiter.rejectedTotal}`);

    // monitorEventLoopDelay reports in nanoseconds; convert to ms. Rendered as a
    // Prometheus summary (quantile labels); quantile="1" is the observed max.
    lines.push('# HELP orbitdeck_event_loop_lag_ms Event-loop lag (ms) since boot. quantile="1" is the max.');
    lines.push('# TYPE orbitdeck_event_loop_lag_ms summary');
    const nsToMs = (ns: number): number => Math.round(ns) / 1e6;
    lines.push(`orbitdeck_event_loop_lag_ms{quantile="0.5"} ${nsToMs(s.eventLoopDelayNs.percentile(50))}`);
    lines.push(`orbitdeck_event_loop_lag_ms{quantile="0.95"} ${nsToMs(s.eventLoopDelayNs.percentile(95))}`);
    lines.push(`orbitdeck_event_loop_lag_ms{quantile="1"} ${nsToMs(s.eventLoopDelayNs.max)}`);

    lines.push('# HELP process_resident_memory_bytes Resident set size of the server process.');
    lines.push('# TYPE process_resident_memory_bytes gauge');
    lines.push(`process_resident_memory_bytes ${process.memoryUsage().rss}`);

    // ADV-05: federated round observability — the spec names the metrics
    // registry as the rounds' seam; round activity is visible to operators.
    lines.push('# HELP orbitdeck_federated_open_rounds Open (unclosed) room-scoped federated rounds.');
    lines.push('# TYPE orbitdeck_federated_open_rounds gauge');
    lines.push(`orbitdeck_federated_open_rounds ${s.openRounds.size}`);
    lines.push('# HELP orbitdeck_federated_closed_rounds Closed rounds since boot (receipts retained + archived).');
    lines.push('# TYPE orbitdeck_federated_closed_rounds gauge');
    lines.push(`orbitdeck_federated_closed_rounds ${s.closedRoundReceipts.size + s.roundReceiptArchive.size}`);
    const roundContributionCount = [...s.openRounds.values()].reduce(
    (sum: number, r) => sum + (r as { contributions: { size: number } }).contributions.size,
    0,
  );
    lines.push('# HELP orbitdeck_federated_round_contributions Contributions in currently-open rounds.');
    lines.push('# TYPE orbitdeck_federated_round_contributions gauge');
    lines.push(`orbitdeck_federated_round_contributions ${roundContributionCount}`);

    lines.push('# HELP orbitdeck_spaceweather_cache_age_seconds Seconds since the last successful NOAA SWPC fetch; -1 = never fetched.');
    lines.push('# TYPE orbitdeck_spaceweather_cache_age_seconds gauge');
    lines.push(`orbitdeck_spaceweather_cache_age_seconds ${s.spaceWeatherCache.data ? ageSec(s.spaceWeatherCache.ts) : -1}`);

    lines.push('# HELP orbitdeck_spaceweather_backoff_active 1 while upstream-failure backoff is active, else 0.');
    lines.push('# TYPE orbitdeck_spaceweather_backoff_active gauge');
    lines.push(`orbitdeck_spaceweather_backoff_active ${Date.now() < s.swNextRetryAt ? 1 : 0}`);

    lines.push('# HELP orbitdeck_opssat_cache_age_seconds Seconds since the OPS-SAT telemetry slice cache was refreshed; -1 = never fetched.');
    lines.push('# TYPE orbitdeck_opssat_cache_age_seconds gauge');
    lines.push(`orbitdeck_opssat_cache_age_seconds ${s.opssatCache ? ageSec(s.opssatCache.fetchedAt) : -1}`);

    // ─── ENH-05: demo-critical observability signals ───────────────────────────
    lines.push('# HELP orbitdeck_socket_handshake_total Socket.IO handshake failures by reason (missing_token, token_expired, invalid_token).');
    lines.push('# TYPE orbitdeck_socket_handshake_total counter');
    for (const [reason, count] of Object.entries(socketHandshakeTotalByReason)) {
      lines.push(`orbitdeck_socket_handshake_total{reason="${reason}"} ${count}`);
    }

    lines.push('# HELP orbitdeck_room_lifecycle_total Room lifecycle transitions (created, ended via empty-room GC, expired via stale sweep).');
    lines.push('# TYPE orbitdeck_room_lifecycle_total counter');
    for (const phase of ['created', 'ended', 'expired'] as const) {
      lines.push(`orbitdeck_room_lifecycle_total{phase="${phase}"} ${roomLifecycleTotal[phase]}`);
    }

    lines.push('# HELP orbitdeck_inject_alarm_ms Latency (ms) from inject acceptance to anomaly broadcast; p95 SLO target < 250. -1 = no samples yet.');
    lines.push('# TYPE orbitdeck_inject_alarm_ms summary');
    lines.push(`orbitdeck_inject_alarm_ms{quantile="0.5"} ${histogramQuantile(s.injectAlarmLatencySamples, 0.5)}`);
    lines.push(`orbitdeck_inject_alarm_ms{quantile="0.95"} ${histogramQuantile(s.injectAlarmLatencySamples, 0.95)}`);
    lines.push(`orbitdeck_inject_alarm_ms{quantile="1"} ${histogramQuantile(s.injectAlarmLatencySamples, 1)}`);
    lines.push(`orbitdeck_inject_alarm_ms_count ${s.injectAlarmLatencySamples.length}`);

    lines.push('# HELP orbitdeck_esaadb_index_lookups_total ESA-ADB channel index lookups by outcome (hit = cached entry reused, miss = index built).');
    lines.push('# TYPE orbitdeck_esaadb_index_lookups_total counter');
    lines.push(`orbitdeck_esaadb_index_lookups_total{outcome="hit"} ${esaAdbIndexHitsTotal.hit}`);
    lines.push(`orbitdeck_esaadb_index_lookups_total{outcome="miss"} ${esaAdbIndexHitsTotal.miss}`);

    res.type('text/plain; version=0.0.4').status(200).send(lines.join('\n') + '\n');
  });
}
