# Security review: what your IT and security team will ask

## Why this matters to you

A security team reviewing OrbitDeck for deployment will not be satisfied with "it is open source". They will ask what listens on the network, what authenticates, what is reachable from where, and what happens when a secret is missing. Most of those answers are good and specific. A few are honest gaps you should know before the review rather than during it.

## What you need

- `deploy/nginx.conf` — the reverse proxy configuration, which is where most of the network posture lives.
- `docker-compose.yml` — the service topology, environment variables and volume mounts.
- `src/server/src/auth.ts` — token issuance, expiry and the signing-key handling.

## What the shipped posture actually is

**TLS.** nginx listens on both 80 and 443 with TLS 1.2 and 1.3, HSTS with a one-year max-age, and `X-Frame-Options: DENY`. The image ships a self-signed certificate so the TLS listener always starts; a production deployment mounts a real chain over `/etc/nginx/certs/`. The comment in `deploy/nginx.conf` is explicit that port 80 is kept for the demo and should not be exposed to a public network in a shared deployment.

**Headers.** `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, and a `Permissions-Policy` that denies geolocation and camera while allowing microphone for self. There is deliberately **no** Content-Security-Policy: the app loads an ONNX runtime from a blob worker and evaluates WASM, so a correct policy needs `script-src 'wasm-unsafe-eval'` and `worker-src blob:`, and the file states that locking one in without a browser check risks breaking the console.

**Authentication.** The API requires a JWT. The server supports HS256 via `JWT_SECRET` or RS256 via `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY`, and — this is the important one — it **fail-closes at boot in production** if neither is provided. There is no path where the server comes up in production with authentication silently disabled.

**Token lifecycle.** Anonymous tokens are minted per request, held in browser memory only, and expire after 90 minutes.

**Attack-surface reduction.** The `server` service publishes no host port; reachability is only through the nginx proxy. `GET /metrics` is proxied but allow-listed to loopback and RFC-1918 ranges, with everything else denied. `client_max_body_size` is capped at 128k, above the API's own 16k global and 96k scoped JSON limits so express still produces typed 413s.

**WebSocket handling.** The `/socket.io/` location sets `Connection` from a mapped value — `upgrade` for real handshakes, `close` for plain long-polling — rather than hard-coding `upgrade`, which would break polling clients.

## Step by step

1. **Give your security team the compose file and nginx config first.** They encode the topology; a verbal description will be wrong somewhere.

2. **Decide your TLS story before deployment.** The self-signed certificate is a development convenience. Mount a real chain and either drop the port-80 mapping or turn it into a redirect.

3. **Set a real secret and keep it out of the image.** `TOKEN_REGISTRATION_SECRET` is required and compose refuses to start without it. The committed development keypair under `src/server/keys/` is excluded from the Docker build context deliberately.

4. **Decide RS256 if you are federating.** For a single deployment HS256 is simpler; for anything that needs key discovery, RS256 with the well-known JWKS endpoint is the shipped path.

5. **Ask about the CSP yourself.** The absence of a CSP header is a deliberate, documented choice, not an oversight — but it is also the first thing a scanner will flag, and your team should know the reason before the report lands.

## Honest limits

**There is no Content-Security-Policy.** This is documented and intentional given the WASM and blob-worker requirements, and it still means the deployment has no CSP protection. A team that requires one has to write and test it against the app.

**There is no third-party security audit and no certification.** The repository shows its security work — fail-closed authentication, header hygiene, allow-listed metrics, body caps — but none of it has been independently reviewed.

**The development keypair exists in the repo.** It is excluded from the Docker build context, but if you build the server outside Docker you must confirm it is not bundled. Treat any committed key as compromised by definition.

**Rate limiting and session storage depend on deployment choices.** The server supports Redis-backed sessions when `REDIS_URL` is set and in-memory sessions otherwise; an in-memory deployment loses sessions on restart, which is a availability property your team should know.

**Guest access is off by default and must stay off in a shared network.** The `ALLOW_GUEST` flag exists; enabling it on a publicly reachable deployment is a decision your security team should make explicitly, not inherit.

**No statement is made here about your regulatory obligations.** This is a description of the code's behaviour, not a compliance claim.

## Worked example: the first four questions a reviewer will ask

*What ports are open?* Only nginx — 80 and 443 — with the API reachable solely through it. *How is identity established?* JWT, HS256 or RS256, fail-closed if unconfigured. *Where are secrets?* Environment variables supplied at runtime; the committed keypair is excluded from the image. *What is the CSP?* There isn't one, and here is the reason, in `deploy/nginx.conf`. Answering those four from the files, rather than from memory, is most of a successful first review.