// @vitest-environment node
/**
 * THE SHIPPED CSP MUST NOT BRICK THE SHIPPED BUNDLE.
 *
 * THE DEFECT THIS PINS. OrbitDeck has two Content-Security-Policy sources:
 * the Express server (`CSP_DIRECTIVES` in src/server/src/server.ts, pinned by
 * cspMediaSrc.test.ts) and the nginx reverse proxy in deploy/nginx.conf, which
 * is what actually serves index.html in docker-compose (Dockerfile target
 * `web`). The nginx copies drifted and were STRICTER in two ways that break
 * the product:
 *
 *   1. No `media-src` allowance for https://images-assets.nasa.gov — the
 *      landing page's NASA footage falls back to default-src 'self' and is
 *      refused. (The server CSP carries this allowance; the proxy's did not.)
 *   2. `style-src 'self'` with no 'unsafe-inline' — the bundle ships ~70 React
 *      `style={{...}}` props (progress bars, charts, dynamic geometry). A
 *      CSP-blocked inline style fails silently as an unstyled element, so the
 *      product renders broken with no console-visible page error in some
 *      browsers.
 *
 * WHY A SOURCE GUARD. Booting docker-compose is not available in every gate
 * run, and the two policies must agree on the directives the product depends
 * on regardless. This asserts directive-level agreement, not byte equality
 * (nginx's policy is the minimal WASM/worker surface and may legitimately
 * diverge on directives the app never uses).
 *
 * WHAT IT DOES NOT PROVE. That a browser honours the served header — that is
 * the Playwright header check in the verification plan. This is the fence
 * that stops the two copies drifting silently again.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The hosts the product fetches, mirroring CSP_DIRECTIVES in
 * src/server/src/server.ts (that constant is pinned by the server's
 * cspMediaSrc.test.ts; this test cannot import across the package boundary
 * because the web tsconfig does not include src/server). If the server CSP
 * gains a required host, add it here too — the two guards then meet.
 */
const REQUIRED_HOSTS: Record<string, string[]> = {
  'default-src': [],
  'media-src': ['https://images-assets.nasa.gov'],
  'img-src': ['https://images-assets.nasa.gov'],
  'connect-src': ['https://services.swpc.noaa.gov', 'https://api.wheretheiss.at'],
};

const NGINX = resolve(__dirname, '../../../../deploy/nginx.conf');

/** Every CSP directive line nginx serves (four copies: 443 root, two
 *  re-declaring locations, and the plaintext 80 demo server). */
function nginxPolicies(): string[] {
  const src = readFileSync(NGINX, 'utf8');
  return [...src.matchAll(/add_header\s+Content-Security-Policy\s+"([^"]+)"/g)].map((m) => m[1]);
}

/** Parse a policy string into directive -> space-separated values. */
function directives(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    out.set(tokens[0], tokens.slice(1));
  }
  return out;
}

/** kebab-case the server's camelCase directive names. */
function serverPolicy(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [name, hosts] of Object.entries(REQUIRED_HOSTS)) out.set(name, [...hosts]);
  return out;
}

describe('the nginx-served CSP matches the server CSP where the product depends on it', () => {
  it('nginx serves at least one policy (guard against a silent regex no-op)', () => {
    expect(nginxPolicies().length).toBeGreaterThanOrEqual(3);
  });

  it('every nginx policy allows the NASA host for media AND poster images', () => {
    for (const policy of nginxPolicies()) {
      const d = directives(policy);
      const media = d.get('media-src') ?? d.get('default-src') ?? [];
      expect(
        media.includes('https://images-assets.nasa.gov'),
        `policy lacks media-src for NASA footage: ${policy.slice(0, 80)}…`,
      ).toBe(true);
      // The <video poster> attribute loads under img-src.
      const img = d.get('img-src') ?? d.get('default-src') ?? [];
      expect(
        img.includes('https://images-assets.nasa.gov'),
        `policy blocks the NASA poster image: ${policy.slice(0, 80)}…`,
      ).toBe(true);
    }
  });

  it("every nginx policy permits inline styles ('unsafe-inline'), as the server CSP does", () => {
    for (const policy of nginxPolicies()) {
      const style = directives(policy).get('style-src') ?? [];
      expect(
        style.includes("'unsafe-inline'"),
        `policy blocks React inline style props: ${policy.slice(0, 80)}…`,
      ).toBe(true);
    }
  });

  it('no host the product depends on is dropped from nginx', () => {
    // Explicit host allowlists are feature dependencies (NASA footage/poster,
    // telemetry feeds). Scheme wildcards ('https:', 'data:', 'blob:') are
    // policy posture: nginx being STRICTER there is acceptable, so only
    // tokens that name a host are compared. nginx may add hosts, never drop one.
    const isHost = (v: string): boolean => v.startsWith('https://');
    const server = serverPolicy();
    for (const policy of nginxPolicies()) {
      const d = directives(policy);
      for (const [name, required] of server) {
        const served = d.get(name) ?? d.get('default-src') ?? [];
        for (const allowed of required.filter(isHost)) {
          expect(
            served.includes(allowed),
            `nginx ${name} drops host ${allowed} (policy: ${policy.slice(0, 80)}…)`,
          ).toBe(true);
        }
      }
    }
  });
});
