# =============================================================================
# OrbitDeck multi-stage build (post-restructure layout: src/web, src/server)
#
# HONEST TOPOLOGY NOTE — READ BEFORE CHANGING:
# src/server/src/server.ts does NOT serve static files. There is no
# express.static, no res.sendFile and no index.html handling anywhere under
# src/server/src — the HTTP surface is exactly /api/*, /socket.io/* and
# /.well-known/jwks.json. A single "final stage serves server + built web
# statics" image would therefore bake in statics that nothing ever serves.
# This Dockerfile instead produces two targets that docker-compose.yml wires:
#
#   --target server  node:20-alpine runtime running dist/server.js on :4000
#   --target web     nginx:alpine serving the vite bundle and reverse-proxying
#                    /api/, /socket.io/ (WebSocket) and /.well-known/ to the
#                    `server` service (see deploy/nginx.conf)
#
# Datasets (datasets/) are NOT part of any image: the telemetry stream cache
# polls upstream sources at runtime, and /api/health reports 503 while the
# cache is cold (~first 5-10s) or upstreams are unreachable.
# =============================================================================

# ---------- Stage 1: web build (vite bundle) ----------
FROM node:20-alpine AS web-build
# WORKDIR mirrors the repo layout (/repo = repo root) because
# src/web/src/components/vault/VaultViewerModal.tsx imports 5 OrbitDeckVault
# markdowns via Vite ?raw with a 5-level ../ path — those imports resolve at
# BUILD time, so the files must sit at exactly the same relative depth as in
# the real checkout. The rest of the vault stays out of the image (only these
# two directories are copied; the .dockerignore exceptions whitelist them).
WORKDIR /repo/src/web
COPY src/web/package.json src/web/package-lock.json ./
RUN npm ci
COPY src/web/ ./
COPY "OrbitDeckVault/10 Research/" "/repo/OrbitDeckVault/10 Research/"
COPY "OrbitDeckVault/30 Competitors/" "/repo/OrbitDeckVault/30 Competitors/"
RUN npx vite build

# ---------- Stage 2: server production dependencies ----------
FROM node:20-alpine AS server-deps
WORKDIR /build
COPY src/server/package.json src/server/package-lock.json ./
RUN npm ci --omit=dev

# ---------- Stage 3: server build (tsc -> dist/server.js) ----------
FROM node:20-alpine AS server-build
WORKDIR /build
COPY src/server/package.json src/server/package-lock.json ./
RUN npm ci
COPY src/server/tsconfig.json ./
COPY src/server/src/ ./src/
RUN npm run build

# ---------- Target: server runtime ----------
FROM node:20-alpine AS server
# JWT_SECRET / TOKEN_REGISTRATION_SECRET are intentionally left EMPTY: the
# server aborts at boot in production when JWT_SECRET is empty (server.ts
# JWT_SECRET production check), and privileged token issuance stays disabled
# while TOKEN_REGISTRATION_SECRET is empty. Real values must be provided via
# compose environment / .env — never baked into the image.
ENV NODE_ENV=production \
    PORT=4000 \
    ALLOW_GUEST=false \
    JWT_SECRET= \
    TOKEN_REGISTRATION_SECRET=
WORKDIR /app
COPY --from=server-deps /build/node_modules ./node_modules
COPY --from=server-build /build/dist ./dist
COPY src/server/package.json ./package.json
# src/server/keys/ (committed dev JWT keypair) is deliberately NOT copied:
# production auth must come from JWT_SECRET (HS256) or JWT_PRIVATE_KEY/
# JWT_PUBLIC_KEY env, not from files baked into an image layer.
USER node
EXPOSE 4000
# busybox wget ships with alpine. /api/health returns 503 while the stream
# cache warms (~5-10s), hence the generous start_period.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=5 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "dist/server.js"]

# ---------- Target: web (nginx statics + API proxy) ----------
FROM nginx:1.27-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /repo/src/web/dist /usr/share/nginx/html
EXPOSE 80
