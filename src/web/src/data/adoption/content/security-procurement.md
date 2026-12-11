# Security review: what your IT and security team will ask

## Why this matters to you

A security team reviewing OrbitDeck for deployment will not be satisfied with "it is open source". They will ask what listens on the network, what authenticates, what is reachable from where, and what happens when a secret is missing. Most of those answers are good and specific. A few are honest gaps you should know before the review rather than during it.

## What you need

- `deploy/nginx.conf` — the reverse proxy configuration, which is where most of the network posture lives.
- `docker-compose.yml` — the service topology, environment variables and volume mounts.
- `src/server/src/auth.ts` — token issuance, expiry and the signing-key handling.

## What the shipped posture actually is

**TLS.** Inside the container nginx listens on 443 (TLS 1.2 and 1.3, HSTS with a one-year max-age) and, for the demo only, on plaintext 80; by default compose publishes only host 8443→443, and plaintext host 8080 exists only under `docker compose --profile demo`. `X-Frame-Options: DENY` is sent. The image ships a self-signed certificate so the TLS listener always starts; a production deployment mounts a real chain over `/etc/nginx/certs/`. The comment in `deploy/nginx.conf` is explicit that port 80 is DEMO-ONLY and must not be exposed on a public network in a shared deployment.

**Headers.** `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, and a `Permissions-Policy` that denies geolocation and camera while allowing microphone for self. A `Content-Security-Policy` is **declared** in `deploy/nginx.conf` (line 75, and repeated in each `location`) — a minimal policy: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' ws: wss:; img-src 'self' data: blob:; style-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`. The `script-src 'wasm-unsafe-eval'` and `worker-src blob:` allowances exist because the app loads an ONNX runtime from a blob worker and evaluates WASM. The file's own `TODO(CSP-VERIFY)` comment marks the policy **config-only and unverified in a real browser** — the Docker daemon was down when it was written, so a `docker build` + `curl -I` + browser console pass is still required before the policy can be called a proven control. Treat it as a written policy, not a tested one.

**Authentication.** The API requires a JWT. The server supports HS256 via `JWT_SECRET` or RS256 via `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY`, and — this is the important one — it **fail-closes at boot in production** if neither is provided. There is no path where the server comes up in production with authentication silently disabled.

**Token lifecycle.** Anonymous tokens are minted per request, held in browser memory only, and expire after 90 minutes.

**Attack-surface reduction.** The `server` service publishes no host port; reachability is only through the nginx proxy. `GET /metrics` is proxied but allow-listed to loopback and RFC-1918 ranges, with everything else denied. `client_max_body_size` is capped at 128k, above the API's own 16k global and 96k scoped JSON limits so express still produces typed 413s.

**WebSocket handling.** The `/socket.io/` location sets `Connection` from a mapped value — `upgrade` for real handshakes, `close` for plain long-polling — rather than hard-coding `upgrade`, which would break polling clients.

## Step by step

1. **Give your security team the compose file and nginx config first.** They encode the topology; a verbal description will be wrong somewhere.

2. **Decide your TLS story before deployment.** The self-signed certificate is a development convenience. Mount a real chain and either drop the port-80 mapping or turn it into a redirect.

3. **Set a real secret and keep it out of the image.** `TOKEN_REGISTRATION_SECRET` is required and compose refuses to start without it. The committed development keypair under `src/server/keys/` is excluded from the Docker build context deliberately.

4. **Decide RS256 if you are federating.** For a single deployment HS256 is simpler; for anything that needs key discovery, RS256 with the well-known JWKS endpoint is the shipped path.

5. **Ask about the CSP yourself.** A CSP header ships in the nginx configuration, but its `TODO(CSP-VERIFY)` comment says it has not been exercised in a real browser yet. A scanner will see the header; your team should know it is config-only until someone runs the build-and-curl check before the report lands.

## Honest limits

**The Content-Security-Policy is declared but unverified.** `deploy/nginx.conf:75` (and each `location` block) sets a CSP header built for the WASM and blob-worker requirements, but its `TODO(CSP-VERIFY)` comment records that the policy is config-only: the Docker daemon was down when it was edited, so no `docker build`/`curl -I`/browser-console pass has confirmed it yet. A team that needs a proven CSP must run that verification against their own build.

**There is no third-party security audit and no certification.** The repository shows its security work — fail-closed authentication, header hygiene, allow-listed metrics, body caps — but none of it has been independently reviewed.

**The development keypair exists in the repo.** It is excluded from the Docker build context, but if you build the server outside Docker you must confirm it is not bundled. Treat any committed key as compromised by definition.

**Rate limiting and session storage depend on deployment choices.** The server supports Redis-backed sessions when `REDIS_URL` is set and in-memory sessions otherwise; an in-memory deployment loses sessions on restart, which is a availability property your team should know.

**Guest access is off by default and must stay off in a shared network.** The `ALLOW_GUEST` flag exists; enabling it on a publicly reachable deployment is a decision your security team should make explicitly, not inherit.

**No statement is made here about your regulatory obligations.** This is a description of the code's behaviour, not a compliance claim.

## Worked example: the first four questions a reviewer will ask

*What ports are open?* By default only nginx on host 8443 (HTTPS → container 443); plaintext 8080 exists only under `--profile demo`, and the API gateway on 4000 is reachable solely through the proxy, never published directly. *How is identity established?* JWT, HS256 or RS256, fail-closed if unconfigured. *Where are secrets?* Environment variables supplied at runtime; the committed keypair is excluded from the image. *What is the CSP?* A minimal policy is declared in `deploy/nginx.conf:75`, still marked config-only and unverified in a browser per its `TODO(CSP-VERIFY)` comment, and here is the reason it is scoped the way it is. Answering those four from the files, rather than from memory, is most of a successful first review.