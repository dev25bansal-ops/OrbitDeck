/**
 * W59/ISS-08 (modularization): the observability counters.
 *
 * Extracted from server.ts as the smallest possible step toward splitting out
 * `/metrics`. Two properties make this a good first observability seam:
 *
 *  1. **No outgoing dependencies.** The counters are plain objects plus two tiny
 *     recorder functions; nothing here reads a session, a socket or a clock.
 *  2. **It is a leaf in the dependency graph but not in USAGE** — `/metrics`
 *     reads these, and the ESA-ADB index in routes/telemetry.ts writes one. So
 *     it is imported by two very different modules, which is exactly what a
 *     shared counter module is for.
 *
 * `/metrics` itself stays in server.ts for now: it assembles a Prometheus text
 * document from ~17 metric families that span sessions, sockets, rate limiters,
 * the federated round store and the space-weather cache. Moving the RENDERER
 * would mean passing a snapshot of all of those in as a parameter; moving the
 * COUNTERS (this file) is the part that actually reduces coupling.
 */

/** ESA-ADB byte-index cache hit/miss counters (ENH-05). */
export const esaAdbIndexHitsTotal = { hit: 0, miss: 0 };

export function recordEsaAdbIndexLookup(hit: boolean): void {
  if (hit) esaAdbIndexHitsTotal.hit += 1;
  else esaAdbIndexHitsTotal.miss += 1;
}

/** Room lifecycle counters (ENH-05). */
export const roomLifecycleTotal: Record<'created' | 'ended' | 'expired', number> = {
  created: 0,
  ended: 0,
  expired: 0,
};

/** Socket-handshake failures by reason, for the handshake-failure gauge. */
export const socketHandshakeTotalByReason: Record<string, number> = {};

/** Injects a socket-handshake failure reason. */
export function recordHandshakeFailure(reason: string): void {
  socketHandshakeTotalByReason[reason] = (socketHandshakeTotalByReason[reason] ?? 0) + 1;
}

/** HTTP request counts by response status class (2xx / 3xx / 4xx / 5xx). */
export const httpRequestTotalByClass: Record<string, number> = {};

/** The status classes reported, in the fixed order the metric emits them. */
export const STATUS_CLASSES = ['2xx', '3xx', '4xx', '5xx'] as const;
