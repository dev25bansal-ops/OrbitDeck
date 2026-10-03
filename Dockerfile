# =============================================================================
# OrbitDeck multi-stage build (post-restructure layout: src/web, src/server, src/shared)
#
# HONEST TOPOLOGY NOTE — READ BEFORE CHANGING:
# src/server/src/server.ts does NOT serve static files. There is no
# express.static, no res.sendFile and no index.html handling anywhere under
# src/server/src — the HTTP surface is exactly /api/*, /socket.io/*, /metrics
# and /.well-known/jwks.json. A single "final stage serves server + built web
# statics" image would therefore bake in statics that nothing ever serves.
# This Dockerfile instead produces two targets that docker-compose.yml wires:
#
#   --target server  node:20-alpine runtime running dist/server/src/server.js
#                    on :4000
#   --target web     nginx:alpine serving the vite bundle and reverse-proxying
#                    /api/, /socket.io/, /metrics and /.well-known/ to the
#                    `server` service (see deploy/nginx.conf)
#
# SERVER BUILD LAYOUT (A14/H1) — verified against src/server/tsconfig.json,
# package.json "main" and the on-disk dist/:
#   rootDir: ".." (= src/) + include: ["src/**/*", "../shared/**/*.ts"]
#   ⇒ tsc emits src/server/dist/server/src/*.js AND src/server/dist/shared/*.js.
# The server imports the shared contract via '../../shared/*.js', so the build
# stage must mirror the repo tree (src/server and src/shared as siblings under
# a common parent) and the FULL dist (server/ + shared/) must ship. Copying
# only src/server/src, or only a flat dist/server.js, yields a
# module-not-found crash at boot.
#
# Datasets (datasets/) and trained models (src/models/ml) are NOT part of any
# image: the telemetry stream cache polls upstream sources at runtime and the
# disk-backed endpoints degrade gracefully when the files are absent.
# /api/health is liveness-only — it answers 200 OPERATIONAL as soon as the
# listener is up; it does NOT 503 while the stream cache is cold.
# =============================================================================

# ---------- Stage 1: web build (vite bundle) ----------
FROM node:20-alpine AS web-build
# WORKDIR mirrors the repo layout (/repo = repo root) because vite.config.ts
# aliases '@shared' → ../shared (14 src/web modules import @shared/*) — the
# sibling src/shared tree MUST be present at build time (A14/H2).
WORKDIR /repo/src/web
COPY src/web/package.json src/web/package-lock.json ./
RUN npm ci
COPY src/web/ ./
COPY src/shared/ /repo/src/shared/
# W68: VaultViewerModal imports 5 vault markdowns from src/data/vault-snapshot/
# via Vite ?raw. They used to resolve with 5-level `../` escapes into
# ../../OrbitDeckVault, which hard-fails any build context that does not carry
# the vault as a sibling (CI checkouts, Docker). scripts/copy-vault-docs.mjs —
# the same step `npm run build` runs as prebuild — snapshots those 5 docs INTO
# the web package so the app builds from its own tree. The snapshots are
# COMMITTED, not ignored: the root .gitignore deliberately anchors `/data/` at
# repo root only, because an unanchored `data/` used to swallow real source
# under src/web/src/data. Only these two vault directories enter the build
# context; .dockerignore re-includes them at mirrored depth. D-18: a missing or
# renamed source doc now FAILS this build (exit 1) — it previously shipped last
# month's text behind a one-line warning — and the copied set is recorded in
# .vault-doc-digests.json, which `node scripts/copy-vault-docs.mjs --check`
# re-validates against the vault sources.
COPY "OrbitDeckVault/10 Research/" "/repo/OrbitDeckVault/10 Research/"
COPY "OrbitDeckVault/30 Competitors/" "/repo/OrbitDeckVault/30 Competitors/"
RUN node scripts/copy-vault-docs.mjs && npx vite build

# ---------- Stage 2: server production dependencies ----------
FROM node:20-alpine AS server-deps
WORKDIR /build
COPY src/server/package.json src/server/package-lock.json ./
RUN npm ci --omit=dev

# ---------- Stage 3: server build (tsc -> dist/server/src/server.js) ----------
# Mirrors the repo layout (/repo/src/server + /repo/src/shared siblings)
# because tsconfig rootDir ".." and the "../shared/**/*.ts" include both
# depend on that relative structure (A14/H1).
FROM node:20-alpine AS server-build
WORKDIR /repo
COPY src/server/package.json src/server/package-lock.json ./src/server/
RUN cd src/server && npm ci
COPY src/server/tsconfig.json ./src/server/
COPY src/server/src/ ./src/server/src/
COPY src/shared/ ./src/shared/
RUN cd src/server && npm run build

# ---------- Target: server runtime ----------
FROM node:20-alpine AS server
# JWT_SECRET / TOKEN_REGISTRATION_SECRET are intentionally left EMPTY: the
# server aborts at boot in production unless JWT_SECRET (HS256) or an
# JWT_PRIVATE_KEY/JWT_PUBLIC_KEY pair (RS256) is provided (server.ts
# fail-closed check), and privileged token issuance stays disabled while
# TOKEN_REGISTRATION_SECRET is empty. Real values must be provided via
# compose environment / .env — never baked into the image.
ENV NODE_ENV=production \
    PORT=4000 \
    ALLOW_GUEST=false \
    JWT_SECRET= \
    TOKEN_REGISTRATION_SECRET=
WORKDIR /app
COPY --from=server-deps /build/node_modules ./node_modules
# The FULL emitted dist: dist/server/src/** (app code) + dist/shared/**
# (contract modules the app imports via ../../shared/*.js at runtime).
# package.json "main" and the CI dist-parity gate both anchor on
# dist/server/src/server.js.
COPY --from=server-build /repo/src/server/dist ./dist
COPY src/server/package.json ./package.json
# src/server/keys/ (committed dev JWT keypair) is deliberately NOT copied:
# production auth must come from JWT_SECRET (HS256) or JWT_PRIVATE_KEY/
# JWT_PUBLIC_KEY env, not from files baked into an image layer.
USER node
EXPOSE 4000
# busybox wget ships with alpine. /api/health is liveness-only (200 as soon
# as the listener is up); start_period just covers a cold node boot + async
# stream-cache kick-off, it is NOT waiting for the cache to warm.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=5 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "dist/server/src/server.js"]

# ---------- Target: web (nginx statics + API proxy) ----------
FROM nginx:1.27-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /repo/src/web/dist /usr/share/nginx/html
# K7-03: the TLS listener in nginx.conf needs a certificate to exist at config-
# load time, or nginx refuses to start. Ship a self-signed dev certificate so
# `docker compose up` works out of the box; a real deployment mounts its own
# chain over /etc/nginx/certs (see the commented override in docker-compose.yml).
RUN apk add --no-cache openssl \
 && mkdir -p /etc/nginx/certs \
 && openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
      -keyout /etc/nginx/certs/privkey.pem \
      -out    /etc/nginx/certs/fullchain.pem \
      -subj "/CN=orbitdeck.local" \
      -addext "subjectAltName=DNS:localhost,DNS:orbitdeck.local,IP:127.0.0.1" \
 && apk del openssl \
 && chmod 600 /etc/nginx/certs/privkey.pem

EXPOSE 80
EXPOSE 443
