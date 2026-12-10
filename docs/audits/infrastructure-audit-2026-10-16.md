# Root & Infrastructure (`.github/workflows/`, Docker, Nginx, Configs) — Issues, Enhancements & Verification Strategy

**Target folder:** Root & Infrastructure (`.github/workflows/ci.yml`, `.github/workflows/srd-protocol.yml`, `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf`, `src/web/vite.config.ts`, `src/web/tsconfig*.json`, `src/server/tsconfig.json`)
**Audit basis:** exhaustive inspection of multi-stage containerization, Nginx reverse proxy configuration, CI pipeline gates (typecheck, lint, coverage, dist-parity, bundle budgets, ONNX digests, docker-smoke), and bundler/compiler configurations.
**Date:** 2026-10-16

---

## PART 1 — Issues & Required Fixes

### INF-01 · Plaintext HTTP exposure on port 80 in `deploy/nginx.conf`
**Category:** Security / TLS transport enforcement
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1 hour | **Dependencies:** None
**Reproduction / evidence:** In `deploy/nginx.conf:39`:
```nginx
listen 80;
listen 443 ssl;
http2 on;
```
The server block serves both port 80 and port 443 within the same configuration block without an automatic 301 redirect from HTTP to HTTPS. If an operator accesses the application via `http://` on an untrusted LAN or public Wi-Fi network, session tokens, passwords, and Socket.IO frames are transmitted unencrypted. While line 37 notes *"In any shared-network deployment, publish 443 and either drop the :80 port mapping or replace this block body with a 301"*, the default container configuration permits plaintext access.
**Expected:** Port 80 dedicated server block with a 301 redirect to `https://$host$request_uri` (or opt-in flag for local development).
**Actual:** Simultaneous dual plaintext/TLS listener on single block.
**Fix:** Provide an explicit production redirect block for port 80 with an environment-driven override for offline testing.

---

### INF-02 · Deprecated `__dirname` usage in `src/web/vite.config.ts`
**Category:** Code quality / bundler forward compatibility
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 15 minutes | **Dependencies:** None
**Reproduction / evidence:** Running any Vite or Vitest command outputs the deprecation warning:
```
(!) Your Vite config uses features that are unsupported by `configLoader: 'native'`, which is planned to become the default in a future major version of Vite:
  - `__dirname` (vite.config.ts:19:31). Use `import.meta.dirname` instead
```
In `vite.config.ts:19`, `@shared` alias is resolved via `path.resolve(__dirname, '../shared')`. In modern Node.js ESM environments, `__dirname` is legacy.
**Expected:** Standard `fileURLToPath(new URL('../shared', import.meta.url))` or `import.meta.dirname`.
**Actual:** Deprecated `__dirname` triggers warning on every test run.
**Fix:** Replace with `fileURLToPath(new URL('../shared', import.meta.url))`.

---

### INF-03 · `docker-compose.yml` missing container restart policies
**Category:** Operational reliability / container lifecycle
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 15 minutes | **Dependencies:** None
**Reproduction / evidence:** In `docker-compose.yml`, neither `server`, `web`, nor `redis` specify `restart: unless-stopped` or `restart: on-failure`. If a container process is terminated by the host OS due to transient memory pressure, the training service remains down until manual operator intervention.
**Expected:** Containers declare `restart: unless-stopped`.
**Actual:** Default restart policy (`no`).
**Fix:** Add `restart: unless-stopped` to services in `docker-compose.yml`.

---

### INF-04 · npm dependency cache layer optimization in `Dockerfile`
**Category:** Build performance / developer experience
**Severity:** **Low** | **Priority:** **P3** | **Effort:** 1 hour | **Dependencies:** None
**Reproduction / evidence:** In `Dockerfile:50-55`, `COPY . .` executes before building `server-deps`. Any source file modification in the repository invalidates the layer cache for `npm ci --omit=dev`, forcing a full redownload of node_modules on subsequent Docker builds.
**Expected:** `COPY src/server/package*.json ./` followed by `npm ci`, and then `COPY . .`.
**Actual:** Unoptimized copy order.
**Fix:** Structure package.json copies before full directory copies in multi-stage builds.

---

## PART 2 — Enhancements & Modifications

### ENH-INF-01 · Modernize Vite Config Path Resolution
- **Approach:** Update `vite.config.ts` to use `fileURLToPath(new URL('../shared', import.meta.url))` to eliminate the `configLoader: 'native'` warning completely.
- **Benefit:** Clean test and build terminal output; future-proofed for Vite 9+.
- **Effort:** 15 minutes.

### ENH-INF-02 · Container Restart Policies & Healthchecks
- **Approach:** Add `restart: unless-stopped` to `docker-compose.yml` for all service definitions.
- **Benefit:** Self-healing service uptime on production training nodes.
- **Effort:** 15 minutes.

---

## PART 3 — Advanced Features

### ADV-INF-01 · Multi-Architecture Container Images (ARM64 / AMD64)
- **Concept:** Build and publish multi-arch Docker manifests (`linux/amd64`, `linux/arm64`) enabling native execution on Apple Silicon (M1/M2/M3/M4) and AWS Graviton edge instances without emulation overhead.
- **Value proposition:** Seamless zero-setup deployment for mobile defense test units and field laptops.
- **Effort:** 2–3 days.

### ADV-INF-02 · Infrastructure-as-Code Terraform Module for AWS GovCloud / Private Cloud
- **Concept:** Provide a turnkey Terraform module that provisions an isolated VPC, ECS Fargate tasks, ElastiCache Redis, and Application Load Balancer with TLS termination.
- **Value proposition:** Enterprise procurement accelerator for government and defense customers.
- **Effort:** 1–2 weeks.

---

## PART 4 — New Additions

### NEW-INF-01 · Production Environment Variable Validator Script
- **Addition:** `tools/validate_env.py` that validates all required production environment variables (`JWT_SECRET` / keypair, `TOKEN_REGISTRATION_SECRET`, `ALLOWED_ORIGINS`, `TRUST_PROXY_HOPS`) before Docker startup, exiting with actionable error messages.
- **Value:** Eliminates misconfigured deployment restarts.
- **Effort:** 1 day.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- CI checks: Server typecheck, vitest JSON, tsc build, dist-parity gate, web typecheck, oxlint, coverage thresholds (68/58), campaign parity, bundle budget (700 KB), asset budgets (GLB 300 KiB, ONNX 800 KiB), preload-set gate, health report fact checker, web E2E Playwright, Docker smoke probe (`/api/health`), ML parity, and C++ twin verification.

### Tests to Add
| Target | Test Description | Priority |
|---|---|---|
| `vite.config.ts` | Verify zero deprecation warnings on `npm run test` | P3 |
| `docker-compose.yml` | Syntax validation with `docker compose config` | P3 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1** | INF-02, ENH-INF-01 | Modernize path resolution in `vite.config.ts` |
| **Phase 2** | INF-03, ENH-INF-02 | Add container restart policies in `docker-compose.yml` |
| **Phase 3** | INF-01 | Add production HTTPS 301 redirect block in `deploy/nginx.conf` |
| **Phase 4** | ADV-INF-01 | Multi-arch Docker build workflow |
